/**
 * dsh-plus — Host plugin entry.
 *
 * The published plugin is a thin composition: the outbound tunnel, the
 * `.agents` command bridge and the Git workbench live in the private workspace
 * modules `@dsh-plus/remote`, `@dsh-plus/agent-commands` and
 * `@dsh-plus/git-diff`, and this file only merges their config fields and mounts
 * them. The build bundles the modules into this entry, so an installed
 * `@easyx/dsh-plus` is self-contained.
 *
 * Design rules carried in from docs/05-工程约定.md:
 *
 *   - Do NOT register application routes. A route registered by a plugin is NOT
 *     covered by DSH's Host/Origin fence (docs/02 V3), so it would be an
 *     unauthenticated entry point. The remote module's diagnostic route stays
 *     opt-in.
 *   - Never rewrite `Host`: the browser cookie is bound to the request
 *     authority, so rewriting it breaks authentication (docs/02 V5).
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only, and load-bearing: this declaration file carries the
// `declare module '@deepseek-ai/cordis'` augmentation that adds `ctx.webServer`.
// The import is erased at emit, so it adds no runtime dependency.
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
import Schema from '@deepseek-ai/schemastery'
import { agentCommandsConfigFields, registerAgentCommands } from '@dsh-plus/agent-commands'
import { gitConfigFields, registerGit } from '@dsh-plus/git-diff'
import { registerRemote, remoteConfigFields } from '@dsh-plus/remote'

/** Plugin name as it appears in loader diagnostics. */
export const name = 'dsh-plus'

/**
 * Services the plugin needs.
 *
 * `webServer` / `credentials` / `connection` belong to the remote module (port,
 * device key, launch token and Host-fence diagnostics). Injecting them here waits
 * for all of them before the module mounts — in particular, a bound port is
 * readable from `apply()` (docs/02 V1).
 *
 * `commands` is deliberately NOT listed: the agent-commands module waits for it
 * with its own `ctx.inject`, so a composition with no command surface (a
 * headless run) still activates this plugin instead of being held back.
 *
 * `subprocess` belongs to the Git workbench: git is spawned through the
 * harness's own seam so the credential scrub and the output/time limits apply.
 */
export const inject = ['webServer', 'credentials', 'connection', 'subprocess']

/**
 * The plugin's configuration schema.
 *
 * The fields stay flat and keep their historical names/defaults: moving them
 * between modules must not change what operators write in a profile patch.
 */
export const Config = Schema.object({
  ...remoteConfigFields,
  ...gitConfigFields,
  ...agentCommandsConfigFields,
})

/** Parsed plugin configuration. */
type PluginConfig = ReturnType<typeof Config>

/** Write one diagnostic line to stderr, which the launcher surfaces verbatim. */
function report(message: string): void {
  process.stderr.write(`[dsh-plus] ${message}\n`)
}

/**
 * Mount the plugin.
 *
 * @param ctx - plugin context carrying the injected services.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  report(
    `loaded: host=${ctx.webServer.host} protocol=${ctx.webServer.protocol} ` +
      `port=${String(ctx.webServer.port)}`,
  )

  registerRemote(ctx, config)
  registerGit(ctx, config)
  registerAgentCommands(ctx, config)
}
