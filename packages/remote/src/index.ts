/**
 * dsh-plus · remote module — Host half.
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
 *
 * This module is private to the dsh-plus workspace: it is bundled into the
 * published `@easyx/dsh-plus` entry and is never loaded as its own plugin.
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only, and load-bearing: this declaration file carries the
// `declare module '@deepseek-ai/cordis'` augmentation that adds `ctx.webServer`.
// The import is erased at emit, so it adds no runtime dependency.
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
// Type-only, and load-bearing for the same reason as the line above: this
// declaration file carries the `declare module '@deepseek-ai/cordis'`
// augmentation that adds `ctx.connection`.
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type { RemoteConfig } from './config.js'
export { remoteConfigFields } from './config.js'
import { relayTunnelUrl } from './bind.js'
import { registerSettingsRoutes } from './settings-routes.js'
import { readDeviceCredential, readStoredRelayUrl, resolveStoredCredential } from './enroll.js'
import { SUPPORTED_FRAMINGS, type Framing } from './protocol.js'
import { TunnelClient, type TunnelState } from './tunnel.js'
import { dialTunnel, type CredentialCarrier } from './websocket.js'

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

/** Write one diagnostic line to stderr, which the launcher surfaces verbatim. */
function report(message: string): void {
  process.stderr.write(`[dsh-plus/remote] ${message}\n`)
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
 * Read this process's launch token, when the connection service can supply it.
 *
 * The token travels to the relay in the `hello` frame; the relay exchanges it
 * for the DSH session cookie and keeps that cookie server-side. An empty string
 * means the token is unavailable, in which case the relay falls back to
 * proxying the first visit.
 *
 * @param ctx - plugin context carrying the `connection` service.
 * @returns the launch token, or an empty string when unavailable.
 */
function readLaunchToken(ctx: Context): string {
  try {
    // A mount-free base is enough: only the token is read from the result.
    const url = ctx.connection.authenticatedUrl('http://127.0.0.1/')
    return new URL(url).searchParams.get('token') ?? ''
  } catch (error) {
    report(
      `could not read the launch token (${error instanceof Error ? error.message : String(error)}); ` +
        'the relay will fall back to proxying the first visit',
    )
    return ''
  }
}

/**
 * Read the listener port, tolerating the (theoretically possible) case where
 * the listener has not bound yet.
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
 * @param ctx - plugin context carrying the credential store.
 * @param config - validated plugin configuration.
 * @param port - the resolved loopback port.
 * @returns the started client (already dialing), so the caller can dispose/kick it.
 */
async function startTunnelResolvingCredential(
  ctx: Context,
  config: RemoteConfig,
  port: number,
): Promise<TunnelClient> {
  // A key pinned in configuration bypasses the credential store entirely.
  let deviceKey = config.deviceKey

  if (deviceKey === '') {
    const outcome = await resolveStoredCredential(ctx)

    if (outcome.kind === 'existing') {
      report(`using the device key stored in the credential store (device ${outcome.deviceId})`)
      deviceKey = outcome.deviceKey
    } else {
      // Not an error: the operator may be about to bind from the settings panel.
      // The tunnel still starts and keeps retrying, so a key bound while running
      // is picked up by the next dial without a restart.
      report(
        'no device credential yet: open Settings → Relay, enter the relay URL, ' +
          'and click Sign in; the relay refuses the tunnel until then',
      )
    }
  }

  // One input serves two purposes: the HTTP base for binding and the WebSocket
  // endpoint for dialing. Normalize the root path and http(s) here, otherwise a
  // `WebSocket` dials the site root and fails the handshake forever (typing the
  // site root is a perfectly reasonable thing for an operator to do).
  const dialUrl = relayTunnelUrl(config.relayUrl)

  report(
    `dialing ${dialUrl} (framing=${config.framing}, ` +
      `carrier=${config.credentialCarrier}, credential=${deviceKey === '' ? 'none' : 'present'})`,
  )

  // The key is read **per dial**, not captured once: the settings panel can bind
  // this machine while the process is running, and that new key must be picked
  // up by the next reconnect attempt without restarting DSH.
  const resolveKey = async (): Promise<string> => {
    if (config.deviceKey !== '') return config.deviceKey
    if (deviceKey !== '') return deviceKey
    const stored = await readDeviceCredential(ctx)
    if (stored !== undefined) {
      deviceKey = stored.deviceKey
      report(`picked up the device key bound while running (device ${stored.deviceId})`)
    }
    return deviceKey
  }

  const client = new TunnelClient({
    port,
    dial: async () => {
      const key = await resolveKey()
      return dialTunnel({
        url: dialUrl,
        framings: FRAMING_CHOICES[config.framing],
        carrier: config.credentialCarrier as CredentialCarrier,
        ...(key === '' ? {} : { deviceKey: key }),
        ...(config.deviceName === '' ? {} : { device: config.deviceName }),
      })
    },
    offerFramings: FRAMING_CHOICES[config.framing],
    ...(config.deviceName === '' ? {} : { device: config.deviceName }),
    // Read lazily per dial: the token changes when the process restarts, and a
    // reconnect must report the current one.
    launchToken: () => readLaunchToken(ctx),
    report,
    onState: (state) => report(`tunnel ${describeState(state)}`),
  })
  client.start()
  return client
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
        path: '/dsh-plus-probe',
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
    'dsh-plus/remote: diagnostic probe route',
  )
  report(
    'WARNING diagnostic probe route enabled at GET /dsh-plus-probe — ' +
      'it is NOT covered by the DSH Host/Origin fence; never expose it publicly',
  )
}

/**
 * Derive the authority a browser will use to reach this machine through the relay.
 *
 * @param relayUrl - the configured tunnel endpoint.
 * @returns the authority, or undefined when it cannot be derived.
 */
function browserAuthority(relayUrl: string): string | undefined {
  try {
    const url = new URL(relayUrl)
    return url.host === '' ? undefined : url.host
  } catch {
    return undefined
  }
}

/**
 * Warn about configurations that will fail in ways that are hard to diagnose.
 *
 * @param config - the validated plugin configuration.
 * @param ctx - plugin context carrying the `connection` service.
 */
function checkConfiguration(config: RemoteConfig, ctx: Context): void {
  // The Host fence only guards `/api` (and the WebSocket mux under it). When the
  // browser's authority is absent from DSH's `trustedHosts`, every `/api` call is
  // refused with **403** — the GUI then sits at "reconnecting" forever, because
  // the index page still loads (200) and gives no hint. This is the single most
  // confusing failure mode of a relay deployment, so check it at startup.
  const authority = browserAuthority(config.relayUrl)
  if (authority !== undefined) {
    checkAuthorityTrusted(authority, ctx)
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
 * Report whether the relay's authority would pass this deployment's Host fence.
 *
 * @param authority - the authority a browser will send in `Host`.
 * @param ctx - plugin context carrying the `connection` service.
 */
function checkAuthorityTrusted(authority: string, ctx: Context): void {
  let rejection: 401 | 403 | undefined
  try {
    rejection = ctx.connection.requestRejection({ headers: { host: authority } })
  } catch {
    // Never let a diagnostic break activation.
    return
  }
  if (rejection !== 403) return
  report(
    `WARNING authority ${authority} is NOT in this deployment's trustedHosts: ` +
      'DSH will answer 403 to every /api call, so the browser UI will stay at ' +
      '"reconnecting" even though the page itself loads. Add it, e.g. ' +
      `connection.config.trustedHosts: [...ctx.webStartup.trustedHosts, '${authority}']`,
  )
}

/**
 * Mount the tunnel module.
 *
 * Registers the settings routes unconditionally: the operator usually arrives
 * with neither a device key nor a configured `relayUrl` (the panel asks for it),
 * so waiting for a started tunnel would leave the panel unable to read state.
 *
 * @param ctx - plugin context carrying the injected services.
 * @param config - the remote module's slice of the validated configuration.
 */
export function registerRemote(ctx: Context, config: RemoteConfig): void {
  let client: TunnelClient | undefined
  let stopped = false
  let starting: Promise<void> | undefined

  // Port resolution is async, but activation must stay synchronous. The promise
  // is kept so a later start (settings-panel binding) can reuse the same answer.
  const portPromise = resolvePort(ctx)

  /**
   * Start the tunnel if it is not running yet.
   *
   * This has to be repeatable: a fresh deployment usually activates **without**
   * a relay URL or a device key (the operator binds from the settings panel), and
   * the panel's "bound, redial now" path must be able to create the client that
   * activation never created.
   */
  const startIfNeeded = async (): Promise<void> => {
    if (stopped || client !== undefined) return
    if (starting !== undefined) return starting

    starting = (async () => {
      try {
        const port = await portPromise
        if (stopped) return
        if (port === undefined) {
          report('FAILED to observe webServer.port before the timeout; tunnel not started')
          return
        }
        report(`upstream target is http://127.0.0.1:${String(port)}`)

        // The relay URL may only exist in the credential store: the operator
        // binds from the settings panel and never edits the config file.
        // Explicit configuration wins over the stored record.
        const storedRelayUrl = config.relayUrl === '' ? await readStoredRelayUrl(ctx) : undefined
        const effectiveRelayUrl = config.relayUrl === '' ? storedRelayUrl : config.relayUrl

        if (effectiveRelayUrl === undefined || effectiveRelayUrl === '') {
          report('relayUrl is not set; tunnel not started (plugin is inert)')
          return
        }
        if (config.relayUrl === '') {
          report('using the relay URL stored by the settings panel')
        }

        const effectiveConfig: RemoteConfig = { ...config, relayUrl: effectiveRelayUrl }
        checkConfiguration(effectiveConfig, ctx)

        client = await startTunnelResolvingCredential(ctx, effectiveConfig, port)
      } finally {
        starting = undefined
      }
    })()

    return starting
  }

  registerSettingsRoutes(ctx, report, {
    currentRelayUrl: () => config.relayUrl,
    currentState: () => ({
      state: client?.getState(),
      deniedReason: client?.getDeniedReason(),
    }),
    // Called after a key is bound. With a running client this reconnects
    // immediately so the next dial reads the new key; without one (the common
    // first-time path) it creates the client activation could not create.
    kick: async () => {
      if (client === undefined) {
        await startIfNeeded()
        return
      }
      client.kick()
    },
    disconnect: () => {
      client?.dispose()
      client = undefined
    },
    deviceName: () => (config.deviceName === '' ? 'DSH' : config.deviceName),
  })

  if (config.diagnosticProbeRoute) registerDiagnosticRoute(ctx)

  void startIfNeeded().catch((error: unknown) => {
    report(`startup failed: ${error instanceof Error ? error.message : String(error)}`)
  })

  // The tunnel must not outlive the plugin's fiber.
  ctx.effect(
    () => () => {
      stopped = true
      client?.dispose()
    },
    'dsh-plus/remote: tunnel lifetime',
  )
}
