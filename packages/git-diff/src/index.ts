/**
 * dsh-plus · git-diff module — Host half.
 *
 * Registers the read-only Git routes the browser workbench calls through
 * `ctx.connection.fetch` (`/api/git.*`), so the Host/Origin fence and the
 * owner-principal check still apply. This module is private to the dsh-plus
 * workspace: it is bundled into the published `@easyx/dsh-plus` entry.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { GitConfig } from './config.js'
export { gitConfigFields } from './config.js'
import { registerGitRoutes } from './git-routes.js'

/** Write one diagnostic line to stderr, which the launcher surfaces verbatim. */
function report(message: string): void {
  process.stderr.write(`[dsh-plus/git-diff] ${message}\n`)
}

/**
 * Mount the Git module.
 *
 * @param ctx - plugin context carrying `connection`/`subprocess`.
 * @param config - the Git module's slice of the validated configuration.
 */
export function registerGit(ctx: Context, config: GitConfig): void {
  if (!config.gitEnabled) {
    report('git workbench routes are disabled by config (gitEnabled: false)')
    return
  }
  registerGitRoutes(ctx, {
    timeoutMs: config.gitTimeoutMs,
    autoRefreshMs: config.gitAutoRefreshMs,
    report,
  })
}
