/**
 * Per-agent registration of `.agents` commands.
 *
 * One agent is the unit of registration because that is the harness's own
 * scope: a `commands.register` call latches onto the calling context's scope,
 * so registering through an agent's context makes the command visible in that
 * agent's `/` menu only — verified against the live runtime, and the same shape
 * `plan-mode` and `permission-presets` use for their agent-scoped commands.
 *
 * Four invariants this module holds:
 *
 *   - **A harness built-in is never shadowed.** A name the harness already owns
 *     (its own built-ins, or another plugin's registration) is skipped with a
 *     reason, so a repository cannot replace `/goal` or `/compact` by dropping a
 *     file into `.agents/commands`.
 *   - **A plugin built-in is a baseline, and a file may replace it.** `/review`
 *     ships with the plugin so a session with no `.agents` directory still has
 *     it; a project- or user-level file of the same name wins, and removing that
 *     file restores the built-in body. This is the one place the ordering is
 *     file-over-builtin rather than builtin-over-file.
 *   - **Nothing is registered until its body can be read.** A file registration
 *     binds a name to a path and the body is read on each invocation, so an
 *     editor save takes effect without re-registration, and a file deleted
 *     mid-session reports an error instead of sending stale text to the model.
 *   - **A resync is a no-op when nothing changed.** The scan is reduced to a
 *     signature (names, descriptions, hints, paths, refusals) so polling a
 *     directory does not churn the composer menu.
 */

import { BUILTIN_COMMANDS } from './builtins.js'
import type { BuiltinCommand } from './builtins.js'
import { executeFile, executeResolved } from './execute.js'
import { EMPTY_SCAN, scanCommandFiles, scanSignature } from './scan.js'
import type { ScanResult, ScannedCommand } from './scan.js'
import type { AgentCommandsConfig } from './config.js'
import { serviceOf } from './types.js'
import type {
  AgentRegistry,
  CommandAgent,
  CommandInvocation,
  CommandDefinition,
  CommandRegistry,
  CommandResult,
  WorkingDirectoryService,
} from './types.js'

/** Write one diagnostic line to stderr, which the launcher surfaces verbatim. */
export type Report = (message: string) => void

/** Names the harness owns and this module never shadows. */
const HARNESS_COMMAND_NAMES: ReadonlySet<string> = new Set([
  'compact',
  'export',
  'feedback',
  'goal',
  'permission',
  'plan',
])

/** This module's own command; a file named `prompts.md` cannot replace it. */
const INTROSPECTION_COMMAND = 'prompts'

/** Names no `.agents` file may take over: the harness's, plus this module's. */
const RESERVED_COMMAND_NAMES: ReadonlySet<string> = new Set([
  ...HARNESS_COMMAND_NAMES,
  INTROSPECTION_COMMAND,
])

/**
 * The registration a name currently holds.
 *
 * Tracking *what* is registered — not just how to undo it — is what lets the
 * built-in be restored when a file that used to override it disappears.
 */
interface HeldCommand {
  /** Undo handle from `register`. */
  readonly dispose: () => void
  /** `builtin` is this plugin's own command; `file` is a discovered file. */
  readonly source: 'builtin' | 'file'
  /** File path for a `file` entry, used to detect the override going away. */
  readonly path: string | undefined
}

/** One agent's live registration state. */
interface AgentEntry {
  /** The registration each command name currently holds. */
  readonly held: Map<string, HeldCommand>
  /** The scan that produced the current registrations. */
  scan: ScanResult
  /** Signature of {@link AgentEntry.scan}; an unchanged signature skips a resync. */
  signature: string
}

/** The context surface this module needs; narrower than the real `Context`. */
export interface RegistryContext {
  get(name: string): unknown
  on(event: string, listener: (...args: never[]) => unknown, options?: { global?: boolean }): unknown
}

/** Everything the registry needs from its environment. */
export interface RegistryOptions {
  /** Root plugin context, used for service lookups and lifecycle events. */
  readonly ctx: RegistryContext
  readonly report: Report
  readonly config: AgentCommandsConfig
  /** Shared agent home that holds user-level commands. */
  readonly agentsHome: string
}

/** The registry facade the module entry drives. */
export interface AgentCommandsRegistry {
  /** Start observing agents; registers nothing until an agent exists. */
  start(): void
  /** Re-scan one agent from disk, registering and disposing as needed. */
  sync(agent: CommandAgent, options?: { readonly force?: boolean }): Promise<void>
  /** The `/prompts` handler body, exposed for the module entry to register. */
  introspect(invocation: CommandInvocation): Promise<CommandResult>
  /** Stop polling and drop every registration. */
  dispose(): Promise<void>
}

/**
 * Build the registry.
 *
 * @param options - context, configuration, and diagnostics.
 * @returns the registry facade.
 */
export function createRegistry(options: RegistryOptions): AgentCommandsRegistry {
  const { ctx, config, report } = options
  const entries = new Map<CommandAgent, AgentEntry>()
  let timer: ReturnType<typeof setInterval> | undefined
  let disposed = false
  let polling = false

  /** Read the session's effective working directory, tolerating an absent service. */
  const workingDirectoryOf = (agent: CommandAgent): string | undefined => {
    const service = serviceOf<WorkingDirectoryService>(ctx, 'workingDirectory')
    if (service !== undefined) {
      try {
        return service.get(agent.session)
      } catch {
        // A disposed agent can no longer resolve a directory; its header still can.
      }
    }
    return agent.session.header.cwd
  }

  /** Scan both roots for one agent. */
  const scanFor = (agent: CommandAgent): Promise<ScanResult> => scanCommandFiles({
    projectCwd: workingDirectoryOf(agent),
    projectSources: config.commandFilesSources,
    agentsHome: options.agentsHome,
    userSources: config.commandFilesUserSources,
    maxBytes: config.commandFilesMaxBytes,
  })

  /**
   * Attach one lifecycle listener.
   *
   * A harness that no longer dispatches an event must cost freshness, never
   * activation, so an unknown name is swallowed rather than thrown.
   */
  const listen = (event: string, listener: (...args: never[]) => void): void => {
    try {
      ctx.on(event, listener, { global: true })
    } catch {
      report(`could not subscribe to ${event}; .agents commands will not refresh on it`)
    }
  }

  /**
   * Register one command definition in the agent's scope.
   *
   * The registry throws on a duplicate name in one layer, and on a definition it
   * refuses; either way the command is skipped rather than fatal.
   *
   * @param agent - agent whose scope receives the command.
   * @param definition - the complete definition to register.
   * @param source - what backs the definition, recorded in the entry.
   * @param path - the backing file for a `file` entry.
   * @returns the undo handle, or undefined when registration was refused.
   */
  const registerDefinition = (
    agent: CommandAgent,
    definition: CommandDefinition,
    source: HeldCommand['source'],
    path: string | undefined,
  ): HeldCommand | undefined => {
    const registry = serviceOf<CommandRegistry>(agent.ctx, 'commands')
    if (registry === undefined) return undefined
    try {
      return { dispose: registry.register(definition), source, path }
    } catch (error) {
      report(`command "${definition.name}" could not be registered: ${messageOf(error)}`)
      return undefined
    }
  }

  /** The definition of one file-backed command. */
  const fileDefinition = (command: ScannedCommand): CommandDefinition => ({
    name: command.name,
    description: command.description,
    input: { hint: command.hint, attachments: true },
    handler: (invocation: CommandInvocation) =>
      executeFile(invocation, command, config.commandFilesAnnotate, config.commandFilesMaxBytes),
  })

  /**
   * The definition of one built-in command.
   *
   * A built-in has no file, so its body is read from the module and no byte
   * bound applies — the bound exists to keep a repository from feeding an
   * oversized file to the model, and there is no such file here.
   */
  const builtinDefinition = (builtin: BuiltinCommand): CommandDefinition => ({
    name: builtin.name,
    description: builtin.description,
    input: { hint: builtin.hint },
    handler: (invocation: CommandInvocation) =>
      executeResolved(invocation, {
        body: builtin.body,
        name: builtin.name,
        origin: builtin.origin,
        label: builtin.origin,
      }, config.commandFilesAnnotate),
  })

  /**
   * Bring one agent's registrations in line with what is on disk.
   *
   * @param agent - agent whose scope receives the commands.
   * @param syncOptions - `force` re-registers even when the signature is unchanged.
   */
  const sync = async (agent: CommandAgent, syncOptions: { readonly force?: boolean } = {}): Promise<void> => {
    if (disposed) return
    const registry = serviceOf<CommandRegistry>(agent.ctx, 'commands')
    if (registry === undefined) return

    const scan = await scanFor(agent)
    const signature = scanSignature(scan)
    const entry = entries.get(agent)
    if (syncOptions.force !== true && entry !== undefined && entry.signature === signature) return
    const state: AgentEntry = entry ?? { held: new Map(), scan: EMPTY_SCAN, signature: '' }

    // Names the harness or another plugin owns. This module's own names are
    // excluded, because it is their owner: `prompts` and the built-ins are
    // registered globally by the module entry, and treating a built-in as
    // "someone else's" would refuse the very file meant to override it.
    const ownNames = new Set([INTROSPECTION_COMMAND, ...BUILTIN_COMMANDS.map(builtin => builtin.name)])
    const takenByOthers = new Set(
      registry.list(agent)
        .map(descriptor => descriptor.name)
        .filter(name => state.held.get(name) === undefined && !ownNames.has(name)),
    )

    /**
     * Register one definition, replacing whatever holds the name.
     *
     * A name held by another plugin is left alone: that plugin's registration is
     * not this module's to move, and the collision is reported instead.
     */
    const install = (
      definition: CommandDefinition,
      source: HeldCommand['source'],
      path: string | undefined,
    ): void => {
      if (source === 'file' && takenByOthers.has(definition.name)) {
        report(`skipped ${path ?? definition.name}: "/${definition.name}" is already registered by another plugin`)
        return
      }
      state.held.get(definition.name)?.dispose()
      state.held.delete(definition.name)
      const held = registerDefinition(agent, definition, source, path)
      if (held !== undefined) state.held.set(definition.name, held)
    }

    // Files first: a file that overrides a built-in must be installed at the same
    // moment the built-in would have been, so the unregister window stays inside
    // this loop rather than spanning the whole pass.
    const fileNames = new Set(scan.commands.map(command => command.name))
    for (const command of scan.commands) {
      if (RESERVED_COMMAND_NAMES.has(command.name)) {
        report(`skipped ${command.path}: "/${command.name}" is a built-in command and is never overridden`)
        continue
      }
      const held = state.held.get(command.name)
      if (held?.source === 'file') {
        const previous = state.scan.commands.find(known => known.name === command.name)
        const unchanged = previous !== undefined
          && previous.description === command.description
          && previous.hint === command.hint
        if (unchanged) continue
      }
      install(fileDefinition(command), 'file', command.path)
    }

    // Built-ins fill the names no file took, and re-take any name whose file
    // disappeared — which is what makes deleting an override restore the
    // shipped body instead of leaving the command missing.
    for (const builtin of BUILTIN_COMMANDS) {
      if (fileNames.has(builtin.name)) continue
      const held = state.held.get(builtin.name)
      if (held?.source === 'builtin') continue
      install(builtinDefinition(builtin), 'builtin', undefined)
    }

    // Retire what this scan no longer contains: a file that is gone (unless a
    // built-in reclaimed the name just above), or a built-in that became
    // overridden. A reservation collision keeps its holder for the same reason.
    const liveNames = new Set([...fileNames, ...BUILTIN_COMMANDS.map(builtin => builtin.name)])
    for (const [name, held] of [...state.held]) {
      if (liveNames.has(name)) continue
      if (RESERVED_COMMAND_NAMES.has(name)) continue
      held.dispose()
      state.held.delete(name)
    }

    state.scan = scan
    state.signature = signature
    entries.set(agent, state)
  }

  /** Drop one agent's registrations and forget its state. */
  const forget = (agent: CommandAgent): void => {
    const entry = entries.get(agent)
    if (entry === undefined) return
    for (const held of entry.held.values()) held.dispose()
    entries.delete(agent)
  }

  /** Re-scan every tracked agent; an agent that no longer exists is dropped. */
  const syncAll = async (): Promise<void> => {
    const live = new Set(serviceOf<AgentRegistry>(ctx, 'agents')?.list() ?? [])
    for (const agent of [...entries.keys()]) {
      if (live.size > 0 && !live.has(agent)) {
        forget(agent)
        continue
      }
      await sync(agent)
    }
  }

  /** Run one guarded rescan, reporting rather than throwing. */
  const rescan = (label: string): void => {
    if (polling) return
    polling = true
    void syncAll()
      .catch((error: unknown) => { report(`${label}: ${messageOf(error)}`) })
      .finally(() => { polling = false })
  }

  const start = (): void => {
    if (disposed) return
    listen('agent/created', (payload: { readonly agent: CommandAgent }) => {
      void sync(payload.agent).catch((error: unknown) => {
        report(`could not scan .agents commands: ${messageOf(error)}`)
      })
    })
    listen('agent/disposed', (payload: { readonly agent: CommandAgent }) => { forget(payload.agent) })
    // A session that moves to another directory resolves a different project
    // root, so its command set has to be rebuilt from the new one.
    listen('session/event', (session: { readonly id: string }, event: { readonly type?: string }) => {
      if (event?.type !== 'working-directory/change') return
      for (const agent of [...entries.keys()]) {
        if (agent.session.id !== session.id) continue
        void sync(agent, { force: true }).catch((error: unknown) => {
          report(`could not rescan .agents commands after a directory change: ${messageOf(error)}`)
        })
      }
    })

    // An agent that already existed before this plugin loaded (a resumed
    // session, or a plugin installed into a running harness) gets its scan too.
    for (const agent of serviceOf<AgentRegistry>(ctx, 'agents')?.list() ?? []) {
      void sync(agent).catch((error: unknown) => {
        report(`could not scan .agents commands: ${messageOf(error)}`)
      })
    }

    if (config.commandFilesWatch && timer === undefined) {
      timer = setInterval(() => { rescan('watcher scan failed') }, config.commandFilesPollMs)
      // A polling timer must not hold the process open when the harness exits.
      timer.unref?.()
    }
  }

  /**
   * Describe the commands in force for the invoking agent.
   *
   * Reads state only — it never re-registers — so it is safe to call while the
   * composer is open. `reload` forces a rescan first.
   */
  const introspect = async (invocation: CommandInvocation): Promise<CommandResult> => {
    const action = invocation.rawInput.trim().toLowerCase()
    if (action !== '' && action !== 'reload') {
      return { kind: 'error', text: `Usage: /${INTROSPECTION_COMMAND} [reload]` }
    }
    if (action === 'reload') await sync(invocation.agent, { force: true })
    const entry = entries.get(invocation.agent)
    const scan = entry?.scan ?? EMPTY_SCAN

    // "Which source wins /review right now?" is the question this command is
    // opened for, so the override is marked on the winning file row instead of
    // leaving the built-in invisible in the listing.
    const overridden = new Set(scan.commands.map(command => command.name))
    const lines: string[] = []
    if (scan.commands.length === 0) {
      const roots = scan.directories.length === 0
        ? 'no .agents source directory exists for this session'
        : `scanned ${scan.directories.join(', ')}`
      lines.push(`No .agents commands found (${roots}).`)
    } else {
      lines.push(
        `Project commands (${String(scan.commands.length)}):`,
        ...scan.commands.map(command => {
          const overrides = BUILTIN_COMMANDS.some(builtin => builtin.name === command.name)
            ? ' · overrides the built-in command of the same name'
            : ''
          return `  /${command.name} — ${command.description}\n      ${command.origin} · ${command.relativePath}${overrides}`
        }),
      )
    }
    const builtins = BUILTIN_COMMANDS.filter(builtin => !overridden.has(builtin.name))
    if (builtins.length > 0) {
      lines.push(
        '',
        `Built-in commands (${String(builtins.length)}):`,
        ...builtins.map(builtin => `  /${builtin.name} — ${builtin.description}\n      ${builtin.origin}`),
      )
    }
    if (scan.skipped.length > 0) {
      lines.push('', `Skipped (${String(scan.skipped.length)}):`, ...scan.skipped.map(entry => `  ${entry.path} — ${entry.reason}`))
    }
    if (scan.directories.length === 0) lines.push('', 'No user-level .agents directory was found either.')
    return { kind: 'success', text: lines.join('\n') }
  }

  const dispose = async (): Promise<void> => {
    disposed = true
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
    for (const agent of [...entries.keys()]) forget(agent)
  }

  return { start, sync, introspect, dispose }
}

/** Render any thrown value without trusting its `toString`. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<unrenderable error>'
  }
}
