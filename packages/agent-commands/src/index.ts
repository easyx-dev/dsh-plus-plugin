/**
 * dsh-plus · agent-commands module — Host half.
 *
 * Two sources become ordinary DSH slash commands:
 *
 *   - **Discovered files** — the Markdown commands a repository (or the
 *     operator's shared agent home) keeps under `.agents/commands` and
 *     `.agents/prompts`, so the fixed procedures an operator already documents
 *     for humans are reachable from the composer's `/` menu.
 *   - **Built-ins** — the commands this plugin ships (`/review`), registered
 *     globally so a session without a `.agents` directory still has them. A
 *     discovered file of the same name takes precedence, which is how a
 *     repository adapts a shipped procedure to itself; removing that file
 *     restores the built-in.
 *
 * Invoking either expands the body and hands it to the current agent as a user
 * turn. Harness built-ins (`/goal`, `/compact`, …) are never shadowed.
 *
 * This module is private to the dsh-plus workspace: it is bundled into the
 * published `@easyx/dsh-plus` entry and is never loaded as its own plugin.
 *
 * Design rules carried in from docs/05-工程约定.md:
 *
 *   - Do NOT register application routes. Everything here rides the existing
 *     `commands` service and the composer's own `/` source, both of which are
 *     inside the DSH Host/Origin fence.
 *   - Do NOT declare a `@deepseek-ai/dsh-*` runtime dependency. Those packages
 *     are supplied by the running harness, and pinning one to an exact RC is
 *     the documented way to get a plugin silently disabled after an upgrade
 *     (§2 of the same document). Services are reached through `ctx.get`.
 */

import type { Context } from '@deepseek-ai/cordis'
import { BUILTIN_COMMANDS } from './builtins.js'
import type { AgentCommandsConfig } from './config.js'
export { agentCommandsConfigFields } from './config.js'
import { executeResolved } from './execute.js'
import { createRegistry, type RegistryContext } from './registry.js'
import { resolveAgentsHome } from './scan.js'
import { serviceOf, type CommandRegistry } from './types.js'

/** Write one diagnostic line to stderr, which the launcher surfaces verbatim. */
function report(message: string): void {
  process.stderr.write(`[dsh-plus/agent-commands] ${message}\n`)
}

/**
 * Mount the agent-commands module.
 *
 * Registration waits for the `commands` service through `ctx.inject`, so a
 * composition without a command surface (a headless run, an SDK embedding)
 * activates this plugin and simply registers nothing.
 *
 * @param ctx - plugin context carrying the injected services.
 * @param config - the module's slice of the validated configuration.
 */
export function registerAgentCommands(ctx: Context, config: AgentCommandsConfig): void {
  if (!config.commandFilesEnabled) {
    report('disabled by config (commandFilesEnabled: false)')
    return
  }

  ctx.inject(['commands'], (commandCtx) => {
    const registry = createRegistry({
      ctx: commandCtx as unknown as RegistryContext,
      report,
      config,
      agentsHome: resolveAgentsHome(process.env.DSH_AGENTS_HOME),
    })

    commandCtx.effect(() => {
      registry.start()
      return () => { void registry.dispose() }
    }, 'dsh-plus/agent-commands: registry lifetime')

    // The introspection command is global on purpose: it must answer even for a
    // session whose project has no `.agents` directory, which is exactly the
    // situation an operator reaches for it in.
    //
    // `commands` is reached through `get` rather than the typed property: this
    // package declares no `@deepseek-ai/dsh-commands` dependency, so the Cordis
    // service map has no augmentation for it (see registry.ts's header).
    const commands = serviceOf<CommandRegistry>(commandCtx, 'commands')
    if (commands === undefined) {
      report('the commands service became unavailable before registration')
      return
    }
    commandCtx.effect(() => commands.register({
      name: 'prompts',
      description: 'List the .agents project and user commands in force for this session',
      input: { hint: '[reload]' },
      handler: invocation => registry.introspect(invocation),
    }), 'dsh-plus/agent-commands: /prompts')

    // The plugin's own commands are registered globally, not per agent: they
    // exist so that a session with no `.agents` directory still has them, and
    // that is exactly the case a per-agent scan would have nothing to register
    // in. A file of the same name is registered in the agent's own scope, which
    // takes precedence over this layer — so a repository can replace `/review`
    // with its own procedure, and deleting that file falls back to this body.
    for (const builtin of BUILTIN_COMMANDS) {
      commandCtx.effect(() => commands.register({
        name: builtin.name,
        description: builtin.description,
        input: { hint: builtin.hint, attachments: true },
        handler: invocation => executeResolved(invocation, {
          body: builtin.body,
          name: builtin.name,
          origin: builtin.origin,
          label: builtin.origin,
        }, config.commandFilesAnnotate),
      }), `dsh-plus/agent-commands: /${builtin.name}`)
    }
  })
}
