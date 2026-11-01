/**
 * Outbound tunnel client: dial the relay, negotiate framing, pump frames.
 *
 * The client is deliberately transport-injectable ({@link TunnelSocket}) so the
 * frame pumping, negotiation, and reconnect logic can be tested against an
 * in-process relay without a network or a real server.
 *
 * Reconnect uses exponential backoff with jitter. It never gives up on its own:
 * a target machine that is offline at boot must still connect once the relay
 * comes back, so a terminal "failed" state would be wrong.
 */

import {
  decodeDataFrame,
  decodeDataFrameJson,
  encodeDataFrame,
  encodeDataFrameJson,
  isBinaryData,
  parseControlFrame,
  PROTOCOL_VERSION,
  SUPPORTED_FRAMINGS,
  type ControlFrame,
  type DataKind,
  type Framing,
  type StreamId,
} from './protocol.js'
import { UpstreamForwarder } from './upstream.js'

/** The minimal WebSocket surface the tunnel needs. */
export interface TunnelSocket {
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  /** Register a text-frame handler. */
  onText(handler: (text: string) => void): void
  /** Register a binary-frame handler. */
  onBinary(handler: (bytes: Uint8Array) => void): void
  /** Register a close handler. */
  onClose(handler: (info: { code?: number; reason?: string }) => void): void
  /** Register an error handler. */
  onError(handler: (error: Error) => void): void
}

/** Opens one tunnel socket. Implementations add credentials as they see fit. */
export type TunnelDialer = () => Promise<TunnelSocket>

/** Reports diagnostics. */
export type Reporter = (message: string) => void

/** Tunnel connection state, for diagnostics and (later) a status UI. */
export type TunnelState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'connecting'; readonly attempt: number }
  | { readonly phase: 'open'; readonly framing: Framing; readonly since: number }
  | { readonly phase: 'backoff'; readonly attempt: number; readonly retryInMs: number }

/** Backoff tuning. */
export interface BackoffOptions {
  readonly initialMs: number
  readonly maxMs: number
  /** Fraction of the delay applied as random jitter, 0–1. */
  readonly jitter: number
}

/** Default backoff: 1s → 30s with ±25% jitter. */
export const DEFAULT_BACKOFF: BackoffOptions = { initialMs: 1_000, maxMs: 30_000, jitter: 0.25 }

/** Tunnel client options. */
export interface TunnelOptions {
  /** Local DSH listener port to forward to. */
  readonly port: number
  /** Opens a socket; called again for every reconnect. */
  readonly dial: TunnelDialer
  /** Framing modes to offer, most preferred first. */
  readonly offerFramings?: readonly Framing[]
  /** Identity reported in the handshake for the relay's logs. */
  readonly device?: string
  /**
   * Reads this process's launch token, reported to the relay in `hello` so the
   * relay can exchange it for the DSH session cookie and keep that cookie
   * server-side. Returning an empty string means "not readable here"; the relay
   * then falls back to proxying the first visit.
   */
  readonly launchToken?: () => string
  /** Diagnostics sink. */
  readonly report?: Reporter
  /** Called whenever the state changes. */
  readonly onState?: (state: TunnelState) => void
  /** Backoff tuning. */
  readonly backoff?: BackoffOptions
}

/**
 * One reconnecting tunnel connection.
 *
 * Frames are pumped between the relay socket and a local
 * {@link UpstreamForwarder}; the class owns negotiation and reconnection.
 */
export class TunnelClient {
  private readonly forwarder: UpstreamForwarder
  private readonly report: Reporter
  private readonly backoff: BackoffOptions
  private readonly offer: readonly Framing[]

  private socket: TunnelSocket | undefined
  private framing: Framing | undefined
  private state: TunnelState = { phase: 'idle' }
  /** Why the relay refused us, once it has. Kept for the settings panel. */
  private denied: string | undefined
  /**
   * The relay made a policy decision against us, so automatic retries would only
   * hammer it. Unlike `disposed`, this state is **reversible**: the settings
   * panel's "reconnect" must be able to resume after the operator fixes the cause
   * (binds a new key, or the relay re-enables the device) — otherwise the only
   * way back is restarting DSH.
   */
  private refused = false
  private attempt = 0
  private disposed = false
  private reconnectTimer: NodeJS.Timeout | undefined
  /** Resolves when the current connection attempt settles; serializes dials. */
  private connecting: Promise<void> | undefined

  constructor(private readonly options: TunnelOptions) {
    this.report = options.report ?? (() => {})
    this.backoff = options.backoff ?? DEFAULT_BACKOFF
    this.offer = options.offerFramings ?? SUPPORTED_FRAMINGS
    this.forwarder = new UpstreamForwarder(
      options.port,
      (frame) => this.sendControl(frame),
      (kind, id, payload) => this.sendData(kind, id, payload),
      this.report,
    )
  }

  /** Current connection state. */
  getState(): TunnelState {
    return this.state
  }

  /** The relay's refusal reason, when it refused this machine. */
  getDeniedReason(): string | undefined {
    return this.denied
  }

  /** Begin connecting, and keep reconnecting until {@link dispose}. */
  start(): void {
    if (this.disposed) throw new Error('tunnel: start() after dispose()')
    if (this.connecting !== undefined || this.socket !== undefined) return
    void this.connect()
  }

  /**
   * Reconnect now, skipping any pending backoff.
   *
   * Used when the settings panel binds this machine while the process is running:
   * without it the new key would only be used on the next scheduled retry, which
   * can be up to 30 seconds away and looks like "binding did nothing".
   *
   * A no-op while a connection is already up (or a dial is in flight) — the
   * reconnect loop owns the state machine, so this only nudges it.
   */
  kick(): void {
    if (this.disposed) return
    if (this.socket !== undefined || this.connecting !== undefined) return
    // 被拒绝过也要放手重试：拒绝是策略判定，策略可以被操作员改回来。
    this.refused = false
    this.denied = undefined
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    this.attempt = 0
    void this.connect()
  }

  /** Stop reconnecting and drop the current connection. */
  dispose(): void {
    this.disposed = true
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    this.teardown('disposed')
  }

  // -------------------------------------------------------------------------
  // Connection lifecycle
  // -------------------------------------------------------------------------

  private async connect(): Promise<void> {
    if (this.disposed || this.refused) return
    this.attempt += 1
    this.publish({ phase: 'connecting', attempt: this.attempt })

    const run = (async () => {
      try {
        const socket = await this.options.dial()
        if (this.disposed) {
          socket.close(1000, 'disposed')
          return
        }
        this.socket = socket
        this.framing = undefined
        this.wire(socket)
        // The relay drives negotiation: it answers `hello` with `welcome`.
        this.sendText(
          JSON.stringify({
            t: 'hello',
            v: PROTOCOL_VERSION,
            framing: this.offer,
            ...(this.options.device === undefined ? {} : { device: this.options.device }),
            ...(() => {
              // The launch token lets the relay hold the DSH cookie itself. When
              // it cannot be read, the relay falls back to proxying the first
              // visit instead — no other field is needed.
              const token = this.options.launchToken?.() ?? ''
              return token === '' ? {} : { token }
            })(),
          }),
        )
      } catch (error) {
        this.report(`dial failed: ${error instanceof Error ? error.message : String(error)}`)
        this.scheduleReconnect()
      } finally {
        this.connecting = undefined
      }
    })()

    this.connecting = run
    await run
  }

  private wire(socket: TunnelSocket): void {
    socket.onText((text) => {
      let value: unknown
      try {
        value = JSON.parse(text)
      } catch {
        this.report('received a text frame that is not JSON; ignoring')
        return
      }

      // Data frames may arrive as JSON under `json` framing.
      const asData = this.framing === 'json' ? decodeDataFrameJson(value) : undefined
      if (asData !== undefined) {
        this.forwarder.handleData(asData)
        return
      }

      const frame = parseControlFrame(value)
      if (frame === undefined) {
        this.report('received an unrecognized control frame; ignoring')
        return
      }
      this.handleControl(frame)
    })

    socket.onBinary((bytes) => {
      if (this.framing === undefined) {
        this.report('binary frame before negotiation; ignoring')
        return
      }
      // `isBinaryData` already excludes `json`, which never sends binary frames.
      if (!isBinaryData(this.framing)) {
        this.report(`binary frame under ${this.framing} framing; ignoring`)
        return
      }
      const frame = decodeDataFrame(bytes)
      if (frame === undefined) {
        this.report('malformed binary data frame; ignoring')
        return
      }
      this.forwarder.handleData(frame)
    })

    socket.onClose((info) => {
      this.report(
        `tunnel closed (code=${String(info.code ?? '?')} reason=${info.reason ?? ''})`.trim(),
      )
      this.teardown('closed')
      this.scheduleReconnect()
    })

    socket.onError((error) => {
      this.report(`tunnel error: ${error.message}`)
    })
  }

  private handleControl(frame: ControlFrame): void {
    if (frame.t === 'welcome') {
      if (frame.v !== PROTOCOL_VERSION) {
        this.report(`relay protocol v${String(frame.v)} != v${String(PROTOCOL_VERSION)}; closing`)
        this.socket?.close(1002, 'protocol version mismatch')
        return
      }
      this.framing = frame.framing
      this.denied = undefined
      this.attempt = 0
      this.publish({ phase: 'open', framing: frame.framing, since: Date.now() })
      this.report(`tunnel open, framing=${frame.framing}`)
      return
    }

    if (frame.t === 'denied') {
      // A refusal is a policy decision, not a transient fault: stop retrying,
      // but stay resumable through kick().
      this.refused = true
      this.denied = frame.reason
      this.report(`relay denied the tunnel: ${frame.reason}`)
      this.teardown('denied')
      this.publish({ phase: 'idle' })
      return
    }

    // Data-bearing frames only make sense once negotiated.
    if (this.framing === undefined) {
      this.report(`control frame ${frame.t} before negotiation; ignoring`)
      return
    }
    this.forwarder.handleControl(frame)
  }

  private teardown(reason: string): void {
    const socket = this.socket
    this.socket = undefined
    this.framing = undefined
    this.forwarder.dispose()
    if (socket !== undefined) {
      try {
        socket.close(1000, reason)
      } catch {
        // A socket that is already gone needs no closing.
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.refused || this.reconnectTimer !== undefined) return
    const delay = this.nextDelay()
    this.publish({ phase: 'backoff', attempt: this.attempt, retryInMs: delay })
    this.report(`reconnecting in ${String(delay)}ms (attempt ${String(this.attempt)})`)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      void this.connect()
    }, delay)
    // Do not hold the process open just to retry.
    this.reconnectTimer.unref?.()
  }

  /** Exponential backoff with jitter, capped at `maxMs`. */
  private nextDelay(): number {
    const exponential = Math.min(
      this.backoff.maxMs,
      this.backoff.initialMs * 2 ** Math.max(0, this.attempt - 1),
    )
    const jitter = exponential * this.backoff.jitter
    return Math.round(exponential - jitter + Math.random() * jitter * 2)
  }

  private publish(state: TunnelState): void {
    this.state = state
    this.options.onState?.(state)
  }

  // -------------------------------------------------------------------------
  // Outbound frames
  // -------------------------------------------------------------------------

  private sendControl(frame: ControlFrame): void {
    this.sendText(JSON.stringify(frame))
  }

  private sendData(kind: DataKind, id: StreamId, payload: Uint8Array): void {
    const socket = this.socket
    if (socket === undefined || this.framing === undefined) return
    try {
      if (isBinaryData(this.framing)) {
        socket.send(encodeDataFrame(kind, id, payload))
      } else {
        socket.send(encodeDataFrameJson(kind, id, payload))
      }
    } catch (error) {
      this.report(`send failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private sendText(text: string): void {
    const socket = this.socket
    if (socket === undefined) return
    try {
      socket.send(text)
    } catch (error) {
      this.report(`send failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
