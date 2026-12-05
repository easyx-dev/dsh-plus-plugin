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
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { relayHttpBase } from './bind.js'
import { FrpcSupervisor, resolveFrpcBinary } from './frpc-supervisor.js'
import { ensureFrpc } from './frpc-download.js'
import { type LocalProxyHandle, listenLocalDshProxy } from './local-dsh-proxy.js'
import { registerSettingsRoutes } from './settings-routes.js'
import { readDeviceCredential, readStoredRelayUrl, resolveStoredCredential } from './enroll.js'

/** How long the port fallback waits before giving up. */
const PORT_POLL_TIMEOUT_MS = 10_000

/** How often the port fallback re-checks an unbound listener. */
const PORT_POLL_INTERVAL_MS = 50

/**
 * Credential-injecting listener for the frp data plane.
 *
 * Module-level because the supervisor outlives the activation that created it,
 * and the settings panel needs to tear it down when the operator re-binds.
 */
let proxyHandle: LocalProxyHandle | undefined

/** Write one diagnostic line to stderr, which the launcher surfaces verbatim. */
function report(message: string): void {
  process.stderr.write(`[dsh-plus/remote] ${message}\n`)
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
 * Where a fetched `frpc` is cached.
 *
 * The published package ships **no** binary any more: an npm tarball carrying
 * four multi-megabyte executables was read by npm's publish-time scanner as
 * malware. The binary is fetched from the upstream frp release on first use and
 * kept here, so a machine pays for it once.
 *
 * `DSH_PLUS_FRPC_DIR` still overrides the root, which is what a build that
 * vendors binaries (or an air-gapped mirror) uses; `frpcPath` remains the
 * highest-priority answer for a single operator-chosen binary.
 *
 * @param ctx - plugin context, for `DSH_HOME`.
 * @returns absolute path to the cache root.
 */
function frpcCacheDir(ctx: Context): string {
  const env = process.env.DSH_PLUS_FRPC_DIR
  if (env !== undefined && env !== '') return env
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'frp', 'bin')
}

/**
 * Find `frpc`, downloading it into the cache when it is not there yet.
 *
 * The priority is the one `resolveFrpcBinary` documents — an explicit
 * `frpcPath` wins, then `PATH`, then the cache — with the download inserted
 * just before the cache lookup: a binary the operator installed is never
 * replaced by one this plugin fetched.
 *
 * @param explicit - the configured `frpcPath`, possibly empty.
 * @param cacheDir - where this plugin keeps a fetched binary.
 * @param report - diagnostic sink, one line per event.
 * @returns an absolute path, or `undefined` after reporting why there is none.
 */
async function resolveOrFetchFrpc(
  explicit: string,
  cacheDir: string,
  report: (message: string) => void,
): Promise<string | undefined> {
  const installed = resolveFrpcBinary(explicit, undefined)
  if (installed !== undefined) return installed

  const fetched = await ensureFrpc(cacheDir, { platform: process.platform, arch: process.arch, report })
  if (fetched.kind === 'ok') return fetched.binary
  if (fetched.kind === 'unsupported') {
    report(
      `no frpc for ${fetched.platform}: the tunnel cannot start. Set frpcPath or put frpc on PATH`,
    )
    return undefined
  }
  report(
    `could not fetch frpc (${fetched.message}): the tunnel cannot start. Set frpcPath, put frpc on PATH, ` +
      'or set DSH_PLUS_FRPC_DIR to a directory holding <platform>/frpc',
  )
  return undefined
}

/**
 * Start the frp data plane for this machine.
 *
 * Requires a bound device: the generated config carries the device key, and the
 * relay only accepts a tunnel from a device it already knows. When the machine
 * is not bound yet this returns undefined and the caller falls back, so a fresh
 * install still activates (the operator binds from the settings panel).
 *
 * @param ctx - plugin context carrying the credential store.
 * @param config - the effective configuration (relay URL already resolved).
 * @param port - the local DSH listener port.
 * @param binary - absolute path to frpc.
 * @returns the running supervisor, or undefined when frp cannot start yet.
 */
async function startFrpDataPlane(
  ctx: Context,
  config: RemoteConfig,
  port: number,
  binary: string,
): Promise<FrpcSupervisor | undefined> {
  const credential =
    config.deviceKey === ''
      ? await readDeviceCredential(ctx)
      : { deviceId: '', deviceKey: config.deviceKey }
  if (credential === undefined || credential.deviceKey === '') {
    report(
      'no device credential yet, so no frp config can be built; ' +
        'bind this machine from the settings panel to enable the frp data plane',
    )
    return undefined
  }

  const authority = browserAuthority(config.relayUrl)
  if (authority === undefined) {
    report('relayUrl has no authority; cannot derive the frp public host')
    return undefined
  }

  // The relay mints the whole config (names, domains, token) so both ends agree;
  // this half only fills in the port it alone knows.
  const template = await fetchFrpTemplate(config.relayUrl, credential.deviceKey)
  if (template === undefined) {
    report('relay did not return an frp config (see the binding response for the reason)')
    return undefined
  }
  // frpc must target the credential proxy, not DSH directly: DSH would answer
  // 401 to every request because no browser ever holds its cookie. The relay
  // hands back a template with `__DSH_PORT__`; that placeholder is filled with
  // the PROXY port, which is also what the listener binds.
  proxyHandle = await listenLocalDshProxy({
    port,
    listenPort: 0,
    authority,
    launchToken: () => readLaunchToken(ctx),
    report,
  })
  report(`credential proxy listening on 127.0.0.1:${String(proxyHandle.port)}`)

  const configText = template.replaceAll('__DSH_PORT__', String(proxyHandle.port))

  const dir = config.frpcDir === '' ? defaultFrpcDir() : config.frpcDir
  const supervisor = new FrpcSupervisor({
    binary,
    dir,
    configText,
    report,
    onState: (state) => report(`frpc ${state.phase}`),
  })
  await supervisor.start()
  return supervisor
}

/**
 * Rebuild the frpc config text after a re-bind.
 *
 * Reuses the running credential proxy's port when there is one: frpc targets
 * that port, and restarting frpc must not orphan it.
 *
 * @param ctx - plugin context carrying the credential store.
 * @param config - the validated configuration.
 * @returns config text, or undefined when it cannot be built.
 */
async function rebuildConfigText(
  ctx: Context,
  config: RemoteConfig,
): Promise<string | undefined> {
  const credential =
    config.deviceKey === '' ? await readDeviceCredential(ctx) : { deviceKey: config.deviceKey }
  if (credential === undefined || credential.deviceKey === '') return undefined
  const template = await fetchFrpTemplate(config.relayUrl, credential.deviceKey)
  if (template === undefined) return undefined
  const port = proxyHandle?.port
  if (port === undefined) return undefined
  return template.replaceAll('__DSH_PORT__', String(port))
}

/**
 * Ask the relay for this device's frp config template.
 *
 * The relay is the single source of truth for proxy names and virtual domains:
 * duplicating those rules here would let the two ends drift, and drift shows up
 * as "the tunnel is online but every page 404s".
 *
 * @param relayUrl - configured relay address.
 * @param deviceKey - this machine's device key.
 * @returns the template text, or undefined when the relay cannot provide one.
 */
async function fetchFrpTemplate(
  relayUrl: string,
  deviceKey: string,
): Promise<string | undefined> {
  try {
    // Resolve the endpoint the way the bind flow does, with `new URL` against an
    // absolute path. String concatenation is what broke this once: the operator
    // may store the tunnel endpoint (`wss://host/tunnel`), and `base + path`
    // then requests `/tunnel/api/tunnel/frp/config` — a 404 that reads like a
    // relay bug rather than a URL bug.
    const endpoint = new URL('/api/tunnel/frp/config', relayHttpBase(relayUrl))
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceKey }),
    })
    if (!response.ok) {
      report(`relay refused the frp config request (status ${String(response.status)})`)
      return undefined
    }
    const body = (await response.json()) as { config?: unknown }
    return typeof body.config === 'string' ? body.config : undefined
  } catch (error) {
    report(`could not fetch the frp config: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

/**
 * Where `frpc.toml` lives when the operator does not override it.
 *
 * @returns an absolute path under the DSH home when known, else under the OS
 *   temp directory (still 0700, so the key is not exposed to other users).
 */
function defaultFrpcDir(): string {
  const home = process.env.DSH_HOME
  const base = home === undefined || home === '' ? join(tmpdir(), 'dsh-plus-frp') : join(home, 'frp')
  return base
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
  let frpc: FrpcSupervisor | undefined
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
    if (stopped || frpc !== undefined) return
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

        // frp is the only data plane now: the built-in protocol client is gone
        // (docs/08-frp-数据面方案.md §10). A missing binary is therefore a real
        // problem, reported rather than silently downgraded.
        const binary = await resolveOrFetchFrpc(config.frpcPath, frpcCacheDir(ctx), report)
        if (binary === undefined) return

        frpc = await startFrpDataPlane(ctx, effectiveConfig, port, binary)
        if (frpc === undefined) {
          report('frp data plane could not start; see the message above')
        }
      } finally {
        starting = undefined
      }
    })()

    return starting
  }

  registerSettingsRoutes(ctx, report, {
    currentRelayUrl: () => config.relayUrl,
    currentState: () => ({ state: frpc?.getState(), deniedReason: undefined }),
    // Called after a key is bound. The generated config carries the key, so the
    // supervisor must be (re)started to pick it up.
    kick: async () => {
      if (frpc === undefined) {
        await startIfNeeded()
        return
      }
      // Re-binding changes the device key, which lives in `metadatas` — frpc can
      // only pick that up by restarting, not by `reload`. Re-fetching the template
      // also picks up any proxy-name change the relay made.
      const rebuilt = await rebuildConfigText(ctx, config)
      if (rebuilt !== undefined) await frpc.reconfigure(rebuilt)
    },
    disconnect: () => {
      frpc?.dispose()
      frpc = undefined
      void proxyHandle?.close()
      proxyHandle = undefined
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
      frpc?.dispose()
      void proxyHandle?.close()
      proxyHandle = undefined
    },
    'dsh-plus/remote: tunnel lifetime',
  )
}
