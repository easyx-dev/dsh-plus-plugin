/**
 * Structural types for the harness services this module talks to.
 *
 * The published plugin deliberately declares **no** `@deepseek-ai/dsh-*`
 * runtime dependency: those packages are provided by the running harness, and
 * pinning one to an exact RC is the documented way to get a plugin silently
 * disabled after an upgrade (docs/05-工程约定.md §2). Types are equally
 * unavailable — the app bundle ships no `.d.ts` — so the seams used here are
 * described structurally and reached through `ctx.get(name)`.
 *
 * Every interface below documents the contract it mirrors. Keep them minimal:
 * an extra field is a claim the harness may not honour.
 */

/** A message content block produced by the composer (image/file references, text). */
export type ContentBlock = Readonly<Record<string, unknown>>

/**
 * The invoking agent, restricted to what a command handler needs.
 *
 * Mirrors `Agent` from `@deepseek-ai/dsh-agent`: `session.header.cwd` is the
 * immutable creation directory, `ctx` is the agent-scoped context (the scope
 * a `commands.register` call latches onto), and `followup` queues one ordinary
 * turn.
 */
export interface CommandAgent {
  readonly id: string
  /** Session header fields this module reads; `cwd` is absent for a session created without one. */
  readonly session: { readonly id: string; readonly header: { readonly cwd?: string } }
  /** Agent-scoped context; service lookups through `get` do not require an `inject` declaration. */
  readonly ctx: { get(name: string): unknown }
  /** Queue one ordinary follow-up turn and wake the driver. */
  followup(message: unknown): void
}

/** One command invocation, mirroring `CommandInvocation` from `@deepseek-ai/dsh-commands`. */
export interface CommandInvocation {
  /** Pairing id the registry already logged for this execution. */
  readonly commandId: string
  readonly agent: CommandAgent
  /** Text after the command name, including its separator whitespace. */
  readonly rawInput: string
  /** Durable blocks admitted because the definition declared `input.attachments`. */
  readonly attachments: readonly ContentBlock[]
  /** Cancellation owned by the dispatching UI request. */
  readonly signal: AbortSignal
}

/** One handler outcome, mirroring `CommandResult`. */
export type CommandResult =
  | { readonly kind: 'success'; readonly text?: string }
  | { readonly kind: 'error'; readonly text: string }

/** A command definition, mirroring `CommandDefinition`. */
export interface CommandDefinition {
  readonly name: string
  readonly description: string
  readonly input?: { readonly hint: string; readonly attachments?: boolean }
  /** Whether `command/run` records the raw input; defaults to true in the registry. */
  readonly recordInput?: boolean
  readonly handler: (invocation: CommandInvocation) => CommandResult | Promise<CommandResult>
}

/** The subset of `CommandRuntime` this module calls. */
export interface CommandRegistry {
  register(definition: CommandDefinition): () => void
  find(agent: CommandAgent, name: string): CommandDefinition | undefined
  list(agent: CommandAgent): readonly { readonly name: string; readonly description: string }[]
}

/** The subset of the `working-directory` service this module calls. */
export interface WorkingDirectoryService {
  get(session: { readonly id: string }): string
}

/** The subset of the `agents` registry this module calls. */
export interface AgentRegistry {
  list(): readonly CommandAgent[]
}

/**
 * Read one optional service from a context.
 *
 * `Context.get` is untyped for names outside the compile-time service map, and
 * this plugin cannot import the map. The cast is confined to this helper so no
 * call site has to repeat it.
 *
 * @param ctx - any context (root or agent-scoped).
 * @param name - service key.
 * @returns the service, or undefined when this composition does not provide it.
 */
export function serviceOf<T>(ctx: { get(name: string): unknown }, name: string): T | undefined {
  try {
    return ctx.get(name) as T | undefined
  } catch {
    // A service that is declared but not yet active throws instead of returning
    // undefined; both mean "unavailable right now" for an optional dependency.
    return undefined
  }
}
