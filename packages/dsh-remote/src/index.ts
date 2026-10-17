/**
 * dsh-plus · dsh-remote (step 0: skeleton + load verification)
 *
 * This file intentionally contains **no tunnel logic yet**. Its only job is to
 * prove, on a real DSH instance, that:
 *
 *   1. the package loads as a Host plugin and passes `engines.dsh` admission;
 *   2. `ctx.webServer.port` is readable from `apply()` (see docs/02 V1);
 *   3. an inbound request's `Host` header survives to the Host side unchanged.
 *
 * Design rules carried in from docs/05-工程约定.md:
 *
 *   - Do NOT register application routes. Routes registered by a plugin are NOT
 *     covered by DSH's Host/Origin fence (docs/02 V3), so a plugin-owned route
 *     would be an unauthenticated entry point. The diagnostic route below is
 *     therefore opt-in and off by default.
 *   - Never rewrite `Host`: the browser cookie is bound to the request
 *     authority, so rewriting it breaks authentication (docs/02 V5).
 */

import Schema from '@deepseek-ai/schemastery'
import type { Context } from '@deepseek-ai/cordis'
// Type-only, and load-bearing: this declaration file carries the
// `declare module '@deepseek-ai/cordis'` augmentation that adds `ctx.webServer`.
// The import is erased at emit, so it adds no runtime dependency.
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'

/** Plugin name as it appears in loader diagnostics. */
export const name = 'dsh-remote'

/**
 * Wait for the web server before activating.
 *
 * This injection is also what makes `ctx.webServer.port` readable inside
 * `apply()`: DSH binds the listener before providing the service, so a plugin
 * that injects `webServer` observes an already-bound port (docs/02 V1).
 */
export const inject = ['webServer']

/** How often the port fallback re-checks an unbound listener. */
const PORT_POLL_INTERVAL_MS = 50

/** How long the port fallback waits before giving up. */
const PORT_POLL_TIMEOUT_MS = 10_000

export const Config = Schema.object({
  /** Tunnel endpoint on the relay, e.g. `wss://relay.example.com/tunnel`. */
  relayUrl: Schema.string().default(''),
  /** Public authority browsers use, e.g. `dev.example`. Must match `trustedHosts`. */
  publicHost: Schema.string().default(''),
  /**
   * Diagnostic only. Registers a temporary unauthenticated `GET /dsh-remote-probe`
   * route that echoes the observed `Host`/`Origin` headers.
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
 * Mount the plugin.
 *
 * @param ctx - plugin context carrying the injected services.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: RemoteConfig): void {
  report(
    `step 0 loaded: host=${ctx.webServer.host} protocol=${ctx.webServer.protocol} ` +
      `port=${String(ctx.webServer.port)}`,
  )

  if (config.relayUrl === '') {
    report('relayUrl is not configured; tunnel is not started (expected at step 0)')
  } else {
    report(`relayUrl configured as ${config.relayUrl}; tunnel implementation lands in step 1`)
  }

  if (config.publicHost === '') {
    report('publicHost is not configured; set it to the browser-facing authority (must be in trustedHosts)')
  } else {
    report(`publicHost=${config.publicHost} (must appear in connection.trustedHosts, otherwise /api returns 403)`)
  }

  if (config.diagnosticProbeRoute) registerDiagnosticRoute(ctx)

  // Async verification is intentionally detached: `apply()` stays synchronous so
  // plugin activation never blocks on a probe. Failures are reported, not thrown.
  resolvePort(ctx)
    .then((port) => {
      if (port === undefined) {
        report('FAILED to observe webServer.port before the timeout')
        return
      }
      report(`PORT READY: ${String(port)} — upstream target is http://127.0.0.1:${String(port)}`)
    })
    .catch((error: unknown) => {
      report(`port resolution failed: ${error instanceof Error ? error.message : String(error)}`)
    })
}
