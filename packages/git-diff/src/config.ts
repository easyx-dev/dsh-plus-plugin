/**
 * Configuration fields contributed by the dsh-plus Git module.
 *
 * Merged into the plugin's top-level Config schema by `dsh-plus/src/index.ts`;
 * the field names are part of the user-visible config contract.
 */

import Schema from '@deepseek-ai/schemastery'

/** Flat field map merged into the plugin's top-level Config schema. */
export const gitConfigFields = {
  /**
   * Whether the browser half's Git workbench may read repositories on this
   * machine.
   *
   * The panel is read-only — `status`, `diff`, `contents`, `log`, `show` — but
   * it does expose a repository's contents to whoever the relay admits, so a
   * deployment that does not want that can switch it off here.
   */
  gitEnabled: Schema.boolean().default(true),
  /** Wall-clock budget for one git command the panel runs. */
  gitTimeoutMs: Schema.natural().min(1).max(120_000).default(10_000),
  /**
   * How often the open changes tree re-reads the repository, in milliseconds.
   *
   * A Session's agent edits files while the reader watches, and the status
   * route has no push channel; polling while the tab is visible and the
   * changes view is selected is what keeps the tree honest. `0` turns it off.
   */
  gitAutoRefreshMs: Schema.natural().max(60_000).default(5_000),
}

/** The Git module's slice of the plugin configuration. */
export interface GitConfig {
  readonly gitEnabled: boolean
  readonly gitTimeoutMs: number
  readonly gitAutoRefreshMs: number
}
