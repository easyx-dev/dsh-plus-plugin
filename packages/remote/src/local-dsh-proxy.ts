/**
 * Local DSH proxy: the credential holder.
 *
 * ## Why the credential lives here and not on the relay
 *
 * DSH has exactly one principal (owner) and authenticates browsers with a
 * cookie whose name hashes the request authority. The relay cannot forward that
 * cookie to the browser (same-name collisions across devices) and should not
 * hold it either: a compromised relay would then control every device.
 *
 * So this machine holds its own session: it exchanges the launch token for the
 * `dsh-auth-*` cookie, injects it on the way in, and strips `set-cookie` on the
 * way out. The relay only ever sees browser requests that it has authenticated
 * itself.
 *
 * ## The Host trap
 *
 * The token exchange **must** be sent with the browser-facing authority, because
 * DSH derives the cookie name from `Host`. Node's `fetch` silently ignores a
 * custom `Host` header (undici recomputes it from the URL), so the exchange uses
 * `node:http` and sets the header explicitly. Getting this wrong produces a
 * cookie that never matches and a permanent 401 that is hard to attribute.
 */

import type { Duplex } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'

/** One cached DSH session. */
interface CachedSession {
  /** The token the cookie was minted from; a token change invalidates it. */
  readonly forToken: string
  /** `Cookie` header value, e.g. `dsh-auth-xyz=...`. */
  readonly cookie: string
}

/** Options for one local proxy. */
export interface LocalProxyOptions {
  /** Loopback port DSH listens on. */
  readonly port: number
  /** Authority the browser uses; the cookie is bound to it. */
  readonly authority: string
  /** Reads this process's launch token, or returns empty when unavailable. */
  readonly launchToken: () => string
  /** Diagnostics sink. */
  readonly report: (message: string) => void
  /** Injectable clock and transport, for tests. */
  readonly now?: () => number
  /** Injectable request function, for tests. */
  readonly request?: typeof httpRequest
}

/** A response from DSH, with the body already collected. */
export interface LocalResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body: Buffer
}

/**
 * Milliseconds a forced re-exchange is suppressed for after a 401.
 *
 * Without it, an expired token turns every request into another failed exchange.
 * 5s is enough to cover the gap while the process restarts and re-reports a new
 * token, without making a genuinely recoverable 401 wait long.
 */
const RENEW_COOLDOWN_MS = 5_000
/**
 * Holds this machine's DSH session and forwards requests to the local listener.
 *
 * One instance per DSH process. Because the credential is keyed by this process
 * rather than by a relay-side device id, two DSH instances on one machine cannot
 * fight over a shared session.
 */
export class LocalDshProxy {
  private session: CachedSession | undefined
  /** In-flight exchange, so concurrent requests do not each mint a cookie. */
  private pending: Promise<string | undefined> | undefined
  private lastRenewAt = 0
  private readonly now: () => number
  private readonly request: typeof httpRequest

  /**
   * @param options - port, authority, token reader, and sinks.
   */
  constructor(private readonly options: LocalProxyOptions) {
    this.now = options.now ?? (() => Date.now())
    this.request = options.request ?? httpRequest
  }

  /** Drop the cached session (used when the token changes). */
  invalidate(): void {
    this.session = undefined
    this.lastRenewAt = 0
  }

  /**
   * The `Cookie` header to send upstream, exchanging the token when needed.
   *
   * @returns the cookie, or `undefined` when no token is available yet.
   */
  async cookie(): Promise<string | undefined> {
    const token = this.options.launchToken()
    if (token === '') return undefined

    const cached = this.session
    if (cached !== undefined && cached.forToken === token) return cached.cookie

    if (this.pending !== undefined) return await this.pending
    this.pending = this.exchange(token)
    try {
      return await this.pending
    } finally {
      this.pending = undefined
    }
  }

  /**
   * Force a fresh exchange after an upstream 401.
   *
   * Returns `undefined` inside the cooldown window so the caller can surface the
   * 401 instead of hammering a token that is itself dead.
   *
   * @returns the new cookie, or `undefined` when suppressed or failed.
   */
  async renew(): Promise<string | undefined> {
    const token = this.options.launchToken()
    if (token === '') return undefined
    const now = this.now()
    if (now - this.lastRenewAt < RENEW_COOLDOWN_MS) return undefined
    this.lastRenewAt = now
    this.session = undefined
    return await this.exchange(token)
  }
  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /**
   * Exchange the launch token for a session cookie.
   *
   * @param token - the launch token.
   * @returns the cookie, or `undefined` when the exchange failed.
   */
  private async exchange(token: string): Promise<string | undefined> {
    const query = new URLSearchParams({ token }).toString()
    try {
      const response = await this.send({
        path: `/?${query}`,
        method: 'GET',
        headers: {},
        body: undefined,
      })
      const cookie = cookieFromHeaders(response.headers)
      if (cookie === undefined) {
        this.options.report(`launch token exchange returned no dsh-auth cookie (status ${String(response.status)})`)
        return undefined
      }
      this.session = { forToken: token, cookie }
      this.options.report('exchanged the launch token for a DSH session cookie')
      return cookie
    } catch (error) {
      this.options.report(
        `launch token exchange failed: ${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }

  /**
   * Send one request to the local DSH listener.
   *
   * `Host` is set to the browser-facing authority explicitly. This is the whole
   * reason this module does not use `fetch`; see the module comment.
   *
   * @param input - path, method, headers, and body.
   * @returns status, headers, and collected body.
   */
  private async send(input: {
    readonly path: string
    readonly method: string
    readonly headers: Readonly<Record<string, string>>
    readonly body: Buffer | undefined
  }): Promise<LocalResponse> {
    return await new Promise<LocalResponse>((resolve, reject) => {
      const req = this.request({
        host: '127.0.0.1',
        port: this.options.port,
        method: input.method,
        path: input.path,
        headers: { ...input.headers, host: this.options.authority },
      })
      req.on('error', reject)
      req.on('response', (res: IncomingMessage) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 502, headers: res.headers, body: Buffer.concat(chunks) })
        })
        res.on('error', reject)
      })
      if (input.body !== undefined) req.write(input.body)
      req.end()
    })
  }
}

/**
 * Pull the `dsh-auth-*` cookie out of response headers.
 *
 * Only the `name=value` pair is kept: attributes are the proxy's business, and
 * the value never leaves this process.
 *
 * @param headers - response headers.
 * @returns `name=value`, or `undefined` when absent.
 */
export function cookieFromHeaders(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): string | undefined {
  const raw = headers['set-cookie']
  if (raw === undefined) return undefined
  const list = Array.isArray(raw) ? raw : [raw]
  for (const one of list) {
    const pair = one.split(';', 1)[0]?.trim() ?? ''
    if (pair.startsWith('dsh-auth-')) return pair
  }
  return undefined
}
/** A running credential-injecting listener in front of DSH. */
export interface LocalProxyHandle {
  /** Port frpc should target (`localPort` in its config). */
  readonly port: number
  /** Stop accepting and drop the cached session. */
  close(): Promise<void>
}

/**
 * What the listener needs beyond the session holder.
 *
 * `port` in {@link LocalProxyOptions} is the **DSH** port; the listener binds a
 * separate port, because frpc must target the proxy, not DSH directly.
 */
export interface LocalProxyListenOptions extends LocalProxyOptions {
  /** Port to bind; 0 lets the OS pick one (tests). */
  readonly listenPort: number
}
/**
 * Start the credential-injecting listener in front of DSH.
 *
 * ## Why a listener at all
 *
 * frpc dials a `localPort`. If that were DSH itself, every request would arrive
 * without the `dsh-auth-*` cookie — DSH answers 401 and nothing works. So the
 * port frpc targets is this listener, which:
 *
 *   1. mints/reads this machine's DSH session
 *   2. forwards the request to DSH with `Cookie` and the browser-facing `Host`
 *   3. strips `set-cookie` on the way back, so the credential never reaches a
 *      browser (the relay drops the browser cookie on the way in, mirroring this)
 *
 * ## One 401 retry
 *
 * A cached cookie can expire. On 401 the session is re-exchanged once and the
 * request replayed; the cooldown in {@link LocalDshProxy.renew} prevents a dead
 * token from turning into a request storm.
 *
 * @param options - DSH port, listen port, authority, and token reader.
 * @returns a handle carrying the bound port.
 *
 * @remarks
 * Streaming is preserved end to end: request and response bodies are piped, not
 * buffered, so SSE and large uploads behave exactly as they do without the proxy.
 */
export async function listenLocalDshProxy(
  options: LocalProxyListenOptions,
): Promise<LocalProxyHandle> {
  const proxy = new LocalDshProxy(options)
  const server = createServer((req, res) => {
    void forward(proxy, options, req, res).catch(() => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' })
      res.end('local dsh proxy failed')
    })
  })

  // Upgrades take a separate path: the request handler above never sees them,
  // and answering with an ordinary response would turn DSH's mux into a 200
  // where the browser needs a 101.
  server.on('upgrade', (req, socket, head) => {
    void forwardUpgrade(proxy, options, req, socket, head).catch(() => {
      socket.destroy()
    })
  })
  await new Promise<void>((resolve) => server.listen(options.listenPort, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : options.listenPort
  return {
    port,
    close: async () => {
      proxy.invalidate()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/**
 * Forward one request to DSH with the session cookie attached.
 *
 * @param proxy - the session holder.
 * @param options - where DSH listens and which authority to present.
 * @param req - inbound request from frpc.
 * @param res - response back to frpc.
 */
async function forward(
  proxy: LocalDshProxy,
  options: LocalProxyListenOptions,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const cookie = await proxy.cookie()
  // The browser must never receive a DSH credential; it is this machine's secret.
  const headers: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (name === 'cookie' || name === 'set-cookie') continue
    headers[name] = value
  }
  headers.host = options.authority
  if (cookie !== undefined) headers.cookie = cookie

  const send = async (payload: Record<string, string | string[]>) =>
    await new Promise<LocalResponse>((resolve, reject) => {
      const upstream = httpRequest(
        {
          host: '127.0.0.1',
          port: options.port,
          method: req.method ?? 'GET',
          path: req.url ?? '/',
          headers: payload,
        },
        (upstreamRes) => {
          const chunks: Buffer[] = []
          upstreamRes.on('data', (chunk: Buffer) => chunks.push(chunk))
          upstreamRes.on('end', () =>
            resolve({
              status: upstreamRes.statusCode ?? 502,
              headers: upstreamRes.headers,
              body: Buffer.concat(chunks),
            }),
          )
          upstreamRes.on('error', reject)
        },
      )
      upstream.on('error', reject)
      req.pipe(upstream)
    })

  let upstream = await send(headers)
  if (upstream.status === 401) {
    const renewed = await proxy.renew()
    if (renewed !== undefined) {
      headers.cookie = renewed
      upstream = await send(headers)
    }
  }

  const outgoing: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(upstream.headers)) {
    if (value === undefined) continue
    // Dropping set-cookie is what keeps the credential on this machine.
    if (name === 'set-cookie') continue
    outgoing[name] = value
  }
  res.writeHead(upstream.status, outgoing)
  res.end(upstream.body)
}
/**
 * Forward one WebSocket upgrade to DSH, injecting the session cookie.
 *
 * ## Why the handshake is written by hand
 *
 * An upgrade is not expressible with `http.request`: the whole point is to take
 * over the socket rather than receive a response. So the request line and headers
 * are written manually, the 101 is parsed off the socket, and from there the two
 * sockets are piped together.
 *
 * ## What is preserved
 *
 *   - `Host` becomes the browser-facing authority (DSH binds its cookie to it)
 *   - `Sec-WebSocket-*` headers pass through, so DSH's own handshake validation
 *     sees exactly what the browser sent
 *   - the cookie carries this machine's session; a caller-supplied `Cookie` is
 *     dropped, because the browser never legitimately holds one
 *
 * @param proxy - the session holder.
 * @param options - where DSH listens and which authority to present.
 * @param req - the inbound upgrade request from frpc.
 * @param socket - the inbound socket to bridge.
 * @param head - bytes already read past the request head.
 */
async function forwardUpgrade(
  proxy: LocalDshProxy,
  options: LocalProxyListenOptions,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): Promise<void> {
  const cookie = await proxy.cookie()
  const lines = [`GET ${req.url ?? '/'} HTTP/1.1`]
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    const lower = name.toLowerCase()
    if (lower === 'cookie') continue
    if (lower === 'host') continue
    for (const one of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${one}`)
  }
  lines.push(`host: ${options.authority}`)
  if (cookie !== undefined) lines.push(`cookie: ${cookie}`)

  const upstream = netConnect({ host: '127.0.0.1', port: options.port })
  upstream.on('connect', () => {
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
    if (head.length > 0) upstream.write(head)
  })
  upstream.on('error', () => socket.destroy())
  socket.on('error', () => upstream.destroy())
  // Both directions are piped verbatim: framing stays DSH's business, and this
  // hop must not reinterpret it.
  socket.pipe(upstream)
  upstream.pipe(socket)
}
