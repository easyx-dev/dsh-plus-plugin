/**
 * Real WebSocket transport for the tunnel, built on Node's global `WebSocket`.
 *
 * Using the built-in keeps the plugin at **zero runtime dependencies**, which
 * matters because it has to run on a machine that may not have a package
 * manager handy.
 *
 * ## Two details worth knowing (both measured, see docs/02 V9)
 *
 * 1. **`headers` is an undici extension**, not WHATWG standard. `WebSocket.length`
 *    is `1`, and passing headers as a *third* argument is silently ignored. It
 *    works on Node 24, but basing the credential path on it alone would be
 *    fragile — so {@link dialTunnel} can fall back to carrying the credential in
 *    a subprotocol token.
 * 2. **Text and binary frames are distinguishable** at the transport layer
 *    (`typeof event.data === 'string'` after `binaryType = 'arraybuffer'`), which
 *    is what lets the protocol pick an encoding per frame type with no flag.
 */

import { tunnelSubprotocols, type Framing } from './protocol.js'
import type { TunnelSocket } from './tunnel.js'

/** How the credential should be presented during the handshake. */
export type CredentialCarrier = 'header' | 'subprotocol'

/** Options for one tunnel dial. */
export interface DialOptions {
  /** Tunnel endpoint, e.g. `wss://relay.example/tunnel`. */
  readonly url: string
  /** Framing modes to advertise. Advisory only; the relay decides. */
  readonly framings: readonly Framing[]
  /** The device credential, when the plugin has one. */
  readonly deviceKey?: string
  /** Where to put the credential. Defaults to `header`. */
  readonly carrier?: CredentialCarrier
  /** Identity for the relay's logs. Never used for authorization. */
  readonly device?: string
}

/**
 * The options object Node's `WebSocket` accepts but the DOM type omits.
 *
 * Declared explicitly so the extension is visible at the call site instead of
 * hidden behind a blanket `any`.
 */
interface UndiciWebSocketOptions {
  readonly protocols?: string | readonly string[]
  readonly headers?: Record<string, string>
  readonly dispatcher?: unknown
}

/** The global constructor widened to accept the undici options object. */
type WebSocketCtor = new (url: string, options?: UndiciWebSocketOptions) => WebSocket

/**
 * Open one tunnel socket to the relay.
 *
 * @param options - endpoint, credential placement, and identity.
 * @returns a socket adapted to the {@link TunnelSocket} surface.
 * @throws when the connection cannot be established or is refused.
 */
export function dialTunnel(options: DialOptions): Promise<TunnelSocket> {
  const carrier = options.carrier ?? 'header'
  const Ctor = WebSocket as unknown as WebSocketCtor

  // The credential rides in a second subprotocol token only when headers are
  // unavailable (see the module comment). `tunnelSubprotocols` keeps the token
  // legal for RFC 7230 and mirrors the relay-side decoder.
  const protocols = tunnelSubprotocols(
    carrier === 'subprotocol' ? options.deviceKey : undefined,
  )

  const headers: Record<string, string> = { 'x-dsh-framing': options.framings.join(',') }
  if (options.device !== undefined) headers['x-dsh-device'] = options.device
  if (carrier === 'header' && options.deviceKey !== undefined) {
    headers['authorization'] = `Bearer ${options.deviceKey}`
  }

  return new Promise((resolve, reject) => {
    let socket: WebSocket
    try {
      socket = new Ctor(options.url, { protocols, headers })
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }

    // `arraybuffer` makes binary frames arrive as ArrayBuffer, which keeps the
    // text/binary distinction a plain `typeof` check.
    socket.binaryType = 'arraybuffer'

    const onOpenError = (): void => {
      reject(new Error(`tunnel: WebSocket to ${options.url} failed to open`))
    }

    socket.addEventListener(
      'open',
      () => {
        socket.removeEventListener('error', onOpenError)
        resolve(adapt(socket))
      },
      { once: true },
    )
    socket.addEventListener('error', onOpenError, { once: true })
  })
}

/**
 * Adapt a browser-shaped `WebSocket` to the tunnel's narrower interface.
 *
 * A failed handshake surfaces as a close with a non-1000 code rather than an
 * error event on some paths, so the reason is folded into the close info.
 *
 * @param socket - an open WebSocket.
 * @returns the tunnel-facing socket.
 */
function adapt(socket: WebSocket): TunnelSocket {
  return {
    send(data) {
      socket.send(data)
    },
    close(code, reason) {
      // 1000 is the only code that is always legal to send.
      socket.close(code ?? 1000, reason)
    },
    onText(handler) {
      socket.addEventListener('message', (event: MessageEvent) => {
        if (typeof event.data === 'string') handler(event.data)
      })
    },
    onBinary(handler) {
      socket.addEventListener('message', (event: MessageEvent) => {
        const data: unknown = event.data
        if (data instanceof ArrayBuffer) handler(new Uint8Array(data))
        else if (data instanceof Uint8Array) handler(data)
      })
    },
    onClose(handler) {
      socket.addEventListener('close', (event: CloseEvent) => {
        handler({ code: event.code, reason: event.reason })
      })
    },
    onError(handler) {
      socket.addEventListener('error', () => {
        handler(new Error('tunnel: WebSocket transport error'))
      })
    },
  }
}
