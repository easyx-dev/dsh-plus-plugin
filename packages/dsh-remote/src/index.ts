/**
 * dsh-plus · dsh-remote — Host plugin entry.
 *
 * Exposes this machine's DSH listener through a self-hosted relay by dialing
 * outbound. Nothing here handles authentication: the relay admits the browser,
 * and DSH authenticates the forwarded requests itself, because the tunnel
 * replays the original `Host` (docs/01-方案总览.md §3).
 *
 * Design rules carried in from docs/05-工程约定.md:
 *
 *   - Do NOT register application routes. A route registered by a plugin is NOT
 *     covered by DSH's Host/Origin fence (docs/02 V3), so it would be an
 *     unauthenticated entry point. The diagnostic route below stays opt-in.
 *   - Never rewrite `Host`: the browser cookie is bound to the request
 *     authority, so rewriting it breaks authentication (docs/02 V5).
 */

import Schema from '@deepseek-ai/schemastery'
import type { Context } from '@deepseek-ai/cordis'
// Type-only, and load-bearing: this declaration file carries the
// `declare module '@deepseek-ai/cordis'` augmentation that adds `ctx.webServer`.
// The import is erased at emit, so it adds no runtime dependency.
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
import { SUPPORTED_FRAMINGS, type Framing } from './protocol.js'
import { resolveDeviceCredential } from './enroll.js'
import { TunnelClient, type TunnelState } from './tunnel.js'
import { dialTunnel, type CredentialCarrier } from './websocket.js'

/** Plugin name as it appears in loader diagnostics. */
export const name = 'dsh-remote'

/**
 * Wait for the web server before activating, and for the credential store so the
 * device key can be read (or exchanged from an enroll code) before dialing.
 *
 * The `webServer` injection is also what makes `ctx.webServer.port` readable
 * inside `apply()`: DSH binds the listener before providing the service, so a
 * plugin that injects `webServer` observes an already-bound port (docs/02 V1).
 */
export const inject = ['webServer', 'credentials']

/** How long the port fallback waits before giving up. */
const PORT_POLL_TIMEOUT_MS = 10_000

/** How often the port fallback re-checks an unbound listener. */
const PORT_POLL_INTERVAL_MS = 50

/** Framing preference when the operator names one explicitly. */
const FRAMING_CHOICES = {
  /** Prefer binary data frames (production). */
  hybrid: ['hybrid'],
  /** Force base64 JSON data frames so a packet capture stays readable. */
  json: ['json'],
  /** Offer both, most preferred first. */
  auto: SUPPORTED_FRAMINGS,
} as const satisfies Record<string, readonly Framing[]>

export const Config = Schema.object({
  /** Tunnel endpoint on the relay, e.g. `wss://relay.example/tunnel`. */
  relayUrl: Schema.string().default(''),
  /** Public authority browsers use, e.g. `dev.example`. Must match `trustedHosts`. */
  publicHost: Schema.string().default(''),
  /**
   * A device key pinned in configuration.
   *
   * Normally left empty: the key is obtained once from an `enrollCode` and then
   * kept in DSH's credential store (docs/06-隧道协议.md §5). This field exists
   * for environments where the credential store must not be written.
   */
  deviceKey: Schema.string().default(''),
  /**
   * One-time enrollment code issued from the relay's admin page.
   *
   * Used only when no key is stored yet; after a successful exchange the code is
   * spent and this value is ignored on later starts.
   */
  enrollCode: Schema.string().default(''),
  /** Human-readable identity for the relay's logs (not used for authorization). */
  deviceName: Schema.string().default(''),
  /**
   * Data-frame encoding. `auto` offers both; `json` forces the readable form
   * when capturing traffic (docs/06-隧道协议.md §3).
   */
  framing: Schema.union(['auto', 'hybrid', 'json']).default('auto'),
  /**
   * Where to present the credential in the handshake.
   *
   * `header` is the correct place but relies on an undici extension in Node's
   * global `WebSocket` (docs/02 V9); `subprotocol` is the standards-only
   * fallback the relay also accepts.
   */
  credentialCarrier: Schema.union(['header', 'subprotocol']).default('header'),
  /**
   * Diagnostic only. Registers a temporary unauthenticated
   * `GET /dsh-remote-probe` route that echoes the observed `Host`/`Origin`.
   *
   * Leave this off: a plugin-owned route bypasses DSH's browser-trust fence
   * (docs/02 V3) and would expose an unauthenticated endpoint on the listener.
   */
  diagnosticProbeRoute: Schema.boolean().default(false),
})

/** Parsed plugin configuration. */
export type RemoteConfig = ReturnType<typeof Config>

/** Write one diagnostic line to stderr, which the launcher surfaces verbatim. */
function report(message: string): void {
  process.stderr.write(`[dsh-remote] ${message}\n`)
}

/** One short line describing a tunnel state, for the log. */
function describeState(state: TunnelState): string {
  switch (state.phase) {
    case 'idle':
      return 'idle'
    case 'connecting':
      return `connecting (attempt ${String(state.attempt)})`
    case 'open':
      return `open (framing=${state.framing})`
    case 'backoff':
      return `backoff (attempt ${String(state.attempt)}, retry in ${String(state.retryInMs)}ms)`
    default:
      return 'unknown'
  }
}

/**
 * Read the listener port, tolerating the (theoretically possible) case where
 * the listener has not bound yet.
 *
 * `webServer.port` is observed to be populated by `apply()` time, but the
 * source documents `getOrigin()` throwing before binding, so the port is still
 * treated as possibly absent instead of assumed present.
 *
 * @param ctx - plugin context carrying the `webServer` service.
 * @returns the bound port, or `undefined` after the timeout elapses.
 */
async function resolvePort(ctx: Context): Promise<number | undefined> {
  const immediate = ctx.webServer.port
  if (immediate !== undefined) return immediate

  report(`webServer.port not bound yet; polling for up to ${String(PORT_POLL_TIMEOUT_MS)}ms`)
  const deadline = Date.now() + PORT_POLL_TIMEOUT_MS
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, PORT_POLL_INTERVAL_MS))
    const port = ctx.webServer.port
    if (port !== undefined) return port
  }
  return undefined
}

/**
 * Resolve the device credential, then dial the relay and keep retrying.
 *
 * Split out of `apply()` so the async credential step does not make the plugin's
 * activation async: `apply()` must return synchronously.
 *
 * @param ctx - plugin context carrying the credential store.
 * @param config - validated plugin configuration.
 * @param port - the resolved loopback port.
 * @param publish - receives the started client so the caller can dispose it.
 */
async function resolveCredentialThenDial(
  ctx: Context,
  config: RemoteConfig,
  port: number,
  publish: (client: TunnelClient) => void,
): Promise<void> {
  // A key pinned in configuration bypasses the credential store entirely.
  let deviceKey = config.deviceKey

  if (deviceKey === '') {
    const outcome = await resolveDeviceCredential(ctx, {
      relayUrl: config.relayUrl,
      enrollCode: config.enrollCode,
      ...(config.deviceName === '' ? {} : { deviceName: config.deviceName }),
    })

    switch (outcome.kind) {
      case 'existing':
        report(`using the device key stored in the credential store (device ${outcome.deviceId})`)
        deviceKey = outcome.deviceKey
        break
      case 'enrolled':
        report(
          `enrolled as device ${outcome.deviceId}; the key is now in DSH's credential ` +
            'store, so enrollCode can be removed from configuration',
        )
        deviceKey = outcome.deviceKey
        break
      case 'none':
        report(
          'no device credential: set enrollCode (issued from the relay admin page) ' +
            'or deviceKey; the relay will refuse the tunnel',
        )
        break
      case 'failed':
        // Report and keep going: the reconnect loop will retry the dial, and the
        // relay's rejection is visible in its logs. Retrying the exchange here
        // would spend an enroll code repeatedly on a transient network fault.
        report(`enrollment failed: ${outcome.reason}`)
        break
    }
  }

  report(
    `dialing ${config.relayUrl} (framing=${config.framing}, ` +
      `carrier=${config.credentialCarrier}, credential=${deviceKey === '' ? 'none' : 'present'})`,
  )

  const client = new TunnelClient({
    port,
    dial: () =>
      dialTunnel({
        url: config.relayUrl,
        framings: FRAMING_CHOICES[config.framing],
        carrier: config.credentialCarrier as CredentialCarrier,
        ...(deviceKey === '' ? {} : { deviceKey }),
        ...(config.deviceName === '' ? {} : { device: config.deviceName }),
      }),
    offerFramings: FRAMING_CHOICES[config.framing],
    ...(config.deviceName === '' ? {} : { device: config.deviceName }),
    report,
    onState: (state) => report(`tunnel ${describeState(state)}`),
  })
  publish(client)
  client.start()
}

/**
 * Register the opt-in diagnostic route that echoes inbound request headers.
 *
 * @param ctx - plugin context carrying the `webServer` service.
 */
function registerDiagnosticRoute(ctx: Context): void {
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-remote-probe',
        handler: (req, res) => {
          const host = req.headers.host
          const origin = req.headers.origin
          const forwardedHost = req.headers['x-forwarded-host']
          report(
            `probe ${req.method ?? 'GET'} host=${String(host)} ` +
              `origin=${String(origin)} x-forwarded-host=${String(forwardedHost)}`,
          )
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(`host=${String(host)}\norigin=${String(origin)}\n`)
        },
      }),
    'dsh-remote: diagnostic probe route',
  )
  report(
    'WARNING diagnostic probe route enabled at GET /dsh-remote-probe — ' +
      'it is NOT covered by the DSH Host/Origin fence; never expose it publicly',
  )
}

/**
 * Warn about configurations that will fail in ways that are hard to diagnose.
 *
 * @param config - the validated plugin configuration.
 */
function checkConfiguration(config: RemoteConfig): void {
  if (config.publicHost === '') {
    report(
      'publicHost is not set; set it to the browser-facing authority and add that ' +
        'same authority to connection.trustedHosts, otherwise /api answers 403',
    )
  }
  if (config.credentialCarrier === 'header') {
    report(
      'deviceKey travels in the Authorization header, which Node supports via an ' +
        'undici extension (docs/02 V9); set credentialCarrier: subprotocol if the ' +
        'handshake is refused without reaching the relay',
    )
  }
}

/**
 * Mount the plugin.
 *
 * @param ctx - plugin context carrying the injected services.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: RemoteConfig): void {
  report(
    `loaded: host=${ctx.webServer.host} protocol=${ctx.webServer.protocol} ` +
      `port=${String(ctx.webServer.port)}`,
  )

  if (config.diagnosticProbeRoute) registerDiagnosticRoute(ctx)

  let client: TunnelClient | undefined
  let stopped = false

  // Port resolution is async, but `apply()` must stay synchronous so activation
  // never blocks. Failures are reported rather than thrown.
  //
  // The port is reported even when the tunnel is not configured: an operator
  // debugging "why is nothing connecting" needs to see what the plugin saw.
  resolvePort(ctx)
    .then((port) => {
      if (stopped) return
      if (port === undefined) {
        report('FAILED to observe webServer.port before the timeout; tunnel not started')
        return
      }
      report(`upstream target is http://127.0.0.1:${String(port)}`)

      if (config.relayUrl === '') {
        report('relayUrl is not set; tunnel not started (plugin is inert)')
        return
      }

      checkConfiguration(config)

      // Resolve the device credential before dialing: a configured key wins,
      // otherwise a stored one is used, otherwise the enroll code is exchanged
      // once and the result is kept in DSH's credential store.
      void resolveCredentialThenDial(ctx, config, port, (active) => {
        client = active
      })
    })
    .catch((error: unknown) => {
      report(`startup failed: ${error instanceof Error ? error.message : String(error)}`)
    })

  // The tunnel must not outlive the plugin's fiber.
  ctx.effect(
    () => () => {
      stopped = true
      client?.dispose()
    },
    'dsh-remote: tunnel lifetime',
  )
}
