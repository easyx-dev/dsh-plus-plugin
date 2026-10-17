/**
 * Wire protocol between the local tunnel plugin and the relay.
 *
 * One persistent WebSocket carries many logical streams, so a single outbound
 * connection serves every browser request, every streaming response, and every
 * WebSocket upgrade the GUI needs.
 *
 * Design constraints that shaped this protocol (see docs/02-验证记录.md):
 *
 *   - `Host` must travel verbatim. DSH binds the browser cookie to the request
 *     authority, so the relay forwards the original Host and the plugin replays
 *     it upstream (V5 #3).
 *   - Bodies stream in both directions. DSH's upload route declares
 *     `requestBody: 'streaming'` with a 300 MB default cap, so buffering a whole
 *     request is not acceptable (V7).
 *   - WebSocket upgrades must be proxied. The Remote stream mux lives at
 *     `/api/remote.mux`; without the 101 upgrade the GUI never finishes
 *     connecting (V7).
 *
 * Binary payloads are base64 in JSON frames. That costs ~33% on the wire but
 * keeps the protocol debuggable and avoids mixing text/binary frame semantics
 * across two independent WebSocket implementations. It is the one deliberate
 * throughput compromise for step 1.
 */

/** Identifies one logical stream within the tunnel. */
export type StreamId = string

/** Headers as they travel on the wire: lower-cased names, joined values. */
export type WireHeaders = Record<string, string>

/** Relay → plugin: a new request begins. */
export interface RequestStartFrame {
  readonly t: 'req'
  readonly id: StreamId
  readonly method: string
  readonly path: string
  readonly headers: WireHeaders
}

/** Relay → plugin: one chunk of request body. */
export interface RequestBodyFrame {
  readonly t: 'body'
  readonly id: StreamId
  /** Base64-encoded bytes. */
  readonly chunk: string
}

/** Relay → plugin: request body finished; the upstream response should begin. */
export interface RequestEndFrame {
  readonly t: 'end'
  readonly id: StreamId
}

/** Plugin → relay: the upstream response begins. */
export interface ResponseStartFrame {
  readonly t: 'res'
  readonly id: StreamId
  readonly status: number
  readonly headers: WireHeaders
}

/** Plugin → relay: one chunk of response body. */
export interface ResponseBodyFrame {
  readonly t: 'data'
  readonly id: StreamId
  /** Base64-encoded bytes. */
  readonly chunk: string
}

/** Plugin → relay: the response is complete. */
export interface ResponseEndFrame {
  readonly t: 'done'
  readonly id: StreamId
}

/** Either direction: abandon a stream; both sides release resources. */
export interface CancelFrame {
  readonly t: 'cancel'
  readonly id: StreamId
  readonly reason?: string
}

/** Relay → plugin: this logical stream is a WebSocket upgrade, not plain HTTP. */
export interface UpgradeStartFrame {
  readonly t: 'upgrade'
  readonly id: StreamId
  readonly path: string
  readonly headers: WireHeaders
  /** The subprotocol the browser requested, when present. */
  readonly protocol?: string
}

/** Plugin → relay: the upstream accepted the upgrade; the socket is now open. */
export interface UpgradeOkFrame {
  readonly t: 'upgraded'
  readonly id: StreamId
  /** The subprotocol the upstream selected, when present. */
  readonly protocol?: string
}

/** Either direction: bytes for an upgraded socket. */
export interface SocketFrame {
  readonly t: 'frame'
  readonly id: StreamId
  /** Base64-encoded bytes. */
  readonly chunk: string
}

/** Plugin → relay: the upgrade was refused; `status` is the upstream response. */
export interface UpgradeRefusedFrame {
  readonly t: 'refused'
  readonly id: StreamId
  readonly status: number
  readonly headers: WireHeaders
}

/** A stream failure reported by either side. */
export interface ErrorFrame {
  readonly t: 'error'
  readonly id: StreamId
  readonly message: string
  /** Present when the failure happened before any response began. */
  readonly status?: number
}

/** Every frame in the protocol. */
export type Frame =
  | RequestStartFrame
  | RequestBodyFrame
  | RequestEndFrame
  | ResponseStartFrame
  | ResponseBodyFrame
  | ResponseEndFrame
  | CancelFrame
  | UpgradeStartFrame
  | UpgradeOkFrame
  | UpgradeRefusedFrame
  | SocketFrame
  | ErrorFrame

/** Encode bytes for a JSON-carried chunk. */
export function encodeChunk(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

/** Decode a JSON-carried chunk. */
export function decodeChunk(chunk: string): Buffer {
  return Buffer.from(chunk, 'base64')
}

/**
 * Parse an untrusted frame received from the tunnel.
 *
 * The relay is a separate deployment across a network boundary, so the plugin
 * validates every frame instead of trusting the wire.
 *
 * @param value - a value decoded from the tunnel WebSocket.
 * @returns the validated frame, or `undefined` when it is not a known frame.
 */
export function parseFrame(value: unknown): Frame | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const frame = value as Record<string, unknown>
  const t = frame['t']
  if (typeof t !== 'string') return undefined

  const withId = (): string | undefined => {
    const id = frame['id']
    return typeof id === 'string' && id.length > 0 ? id : undefined
  }

  const headers = (): WireHeaders | undefined => {
    const raw = frame['headers']
    if (typeof raw !== 'object' || raw === null) return undefined
    const out: WireHeaders = {}
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'string') out[key] = value
    }
    return out
  }

  switch (t) {
    case 'req': {
      const id = withId()
      const method = frame['method']
      const path = frame['path']
      const h = headers()
      if (id === undefined || typeof method !== 'string' || typeof path !== 'string' || h === undefined) return undefined
      return { t: 'req', id, method, path, headers: h }
    }
    case 'body': {
      const id = withId()
      const chunk = frame['chunk']
      if (id === undefined || typeof chunk !== 'string') return undefined
      return { t: 'body', id, chunk }
    }
    case 'end': {
      const id = withId()
      return id === undefined ? undefined : { t: 'end', id }
    }
    case 'cancel': {
      const id = withId()
      if (id === undefined) return undefined
      const reason = frame['reason']
      return typeof reason === 'string' ? { t: 'cancel', id, reason } : { t: 'cancel', id }
    }
    case 'upgrade': {
      const id = withId()
      const path = frame['path']
      const h = headers()
      if (id === undefined || typeof path !== 'string' || h === undefined) return undefined
      const protocol = frame['protocol']
      return typeof protocol === 'string'
        ? { t: 'upgrade', id, path, headers: h, protocol }
        : { t: 'upgrade', id, path, headers: h }
    }
    case 'frame': {
      const id = withId()
      const chunk = frame['chunk']
      if (id === undefined || typeof chunk !== 'string') return undefined
      return { t: 'frame', id, chunk }
    }
    case 'res':
    case 'refused': {
      const id = withId()
      const status = frame['status']
      const h = headers()
      if (id === undefined || typeof status !== 'number' || h === undefined) return undefined
      if (t === 'res') return { t: 'res', id, status, headers: h }
      return { t: 'refused', id, status, headers: h }
    }
    case 'data': {
      const id = withId()
      const chunk = frame['chunk']
      if (id === undefined || typeof chunk !== 'string') return undefined
      return { t: 'data', id, chunk }
    }
    case 'done': {
      const id = withId()
      return id === undefined ? undefined : { t: 'done', id }
    }
    case 'upgraded': {
      const id = withId()
      if (id === undefined) return undefined
      const protocol = frame['protocol']
      return typeof protocol === 'string' ? { t: 'upgraded', id, protocol } : { t: 'upgraded', id }
    }
    case 'error': {
      const id = withId()
      const message = frame['message']
      if (id === undefined || typeof message !== 'string') return undefined
      const status = frame['status']
      return typeof status === 'number' ? { t: 'error', id, message, status } : { t: 'error', id, message }
    }
    default:
      return undefined
  }
}
