/**
 * Configuration fields contributed by the dsh-plus remote module.
 *
 * The published plugin composes these with the Git module's fields into one
 * schema (see `dsh-plus/src/index.ts`), so field names and defaults are part of
 * the user-visible config contract and must not change.
 */

import Schema from '@deepseek-ai/schemastery'

/** Flat field map merged into the plugin's top-level Config schema. */
export const remoteConfigFields = {
  /** Tunnel endpoint on the relay, e.g. `wss://relay.example/tunnel`. */
  relayUrl: Schema.string().default(''),
  /**
   * A device key pinned in configuration.
   *
   * Normally left empty: the key is obtained once by signing in from the settings
   * panel and then kept in DSH's credential store (docs/06-隧道协议.md §5). This
   * field exists for environments where the credential store must not be written.
   */
  deviceKey: Schema.string().default(''),
  /** Human-readable identity for the relay's logs (not used for authorization). */
  deviceName: Schema.string().default(''),
  /**
   * Diagnostic only. Registers a temporary unauthenticated
   * `GET /dsh-plus-probe` route that echoes the observed `Host`/`Origin`.
   */
  diagnosticProbeRoute: Schema.boolean().default(false),
  /**
   * Path to the `frpc` binary.
   *
   * Empty means "look for one next to this plugin's assets, then on `PATH`".
   * Set it explicitly for a pre-installed binary or an air-gapped deployment
   * where the bundled download is not available.
   */
  frpcPath: Schema.string().default(''),
  /**
   * Directory holding the generated `frpc.toml`.
   *
   * Defaults to `<DSH_HOME>/frp`. The file contains the device key in clear
   * text, so it is written with mode 0600 and this directory with 0700.
   */
  frpcDir: Schema.string().default(''),
}

/** The remote module's slice of the plugin configuration. */
export interface RemoteConfig {
  readonly relayUrl: string
  readonly deviceKey: string
  readonly deviceName: string
  readonly diagnosticProbeRoute: boolean
  readonly frpcPath: string
  readonly frpcDir: string
}
