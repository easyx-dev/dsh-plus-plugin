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
  /** Data-frame encoding; `json` forces the readable form when capturing traffic. */
  framing: Schema.union(['auto', 'hybrid', 'json']).default('auto'),
  /** Where to present the credential in the handshake. */
  credentialCarrier: Schema.union(['header', 'subprotocol']).default('header'),
  /**
   * Diagnostic only. Registers a temporary unauthenticated
   * `GET /dsh-plus-probe` route that echoes the observed `Host`/`Origin`.
   */
  diagnosticProbeRoute: Schema.boolean().default(false),
}

/** The remote module's slice of the plugin configuration. */
export interface RemoteConfig {
  readonly relayUrl: string
  readonly deviceKey: string
  readonly deviceName: string
  readonly framing: 'auto' | 'hybrid' | 'json'
  readonly credentialCarrier: 'header' | 'subprotocol'
  readonly diagnosticProbeRoute: boolean
}
