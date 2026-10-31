/**
 * Wire protocol between the local tunnel plugin and the relay.
 *
 * One persistent WebSocket multiplexes every logical stream: browser requests,
 * streaming responses, and WebSocket upgrades.
 *
 * ## Control frames vs data frames
 *
 * - **Control frames** travel as JSON **text** frames. They are small, rare,
 *   and they are what you actually read while debugging; encoding them as
 *   binary would need a length-prefixed string codec for no meaningful gain.
 * - **Data frames** (request/response/socket bytes) travel as **binary** frames
 *   with a fixed header. These are the bulk of the traffic, so they avoid the
 *   ~33% cost that base64-in-JSON would add.
 *
 * A receiver tells the two apart by WebSocket frame type alone — no flag, no
 * length sniffing.
 *
 * ## Framing modes
 *
 * Only data frames vary; control frames are always JSON text:
 *
 *   hybrid  data=binary      ~33% smaller than base64 (production default)
 *   json    data=JSON+base64 so a whole session is readable in a packet dump
 *
 * Design constraints that shaped this protocol (see docs/02-验证记录.md):
 *
 *   - `Host` travels verbatim: DSH binds its browser cookie to the request
 *     authority, so the relay forwards the original Host and the plugin replays
 *     it upstream (V5 #3).
 *   - Bodies stream both ways: DSH's upload route declares
 *     `requestBody: 'streaming'` with a 300 MB default cap (V7).
 *   - Upgrades must be proxied: the Remote stream mux lives at
 *     `/api/remote.mux`; without the 101 the GUI never finishes connecting (V7).
 */

/** Identifies one logical stream. Numeric so both encodings share it directly. */
export type StreamId = number

/** Headers as they travel on the wire: lower-cased names, joined values. */
export type WireHeaders = Record<string, string>

// ---------------------------------------------------------------------------
// Framing modes
// ---------------------------------------------------------------------------

/**
 * How data frames are encoded on the wire.
 *
 * `hybrid` is the production default; `json` exists purely so a full session
 * can be captured and read, and a relay may refuse it.
 */
export type Framing = 'hybrid' | 'json'

/** Every framing mode this implementation understands, most preferred first. */
export const SUPPORTED_FRAMINGS: readonly Framing[] = ['hybrid', 'json']

/** Wire protocol version. */
export const PROTOCOL_VERSION = 1

/** Subprotocol offered during the WebSocket handshake. */
export const TUNNEL_SUBPROTOCOL = 'dsh-tunnel.v1'

/** Prefix for the credential-carrying subprotocol fallback. */
export const AUTH_SUBPROTOCOL_PREFIX = 'auth.'

/**
 * Whether a framing mode sends data frames as binary.
 *
 * @param framing - the negotiated mode.
 * @returns true when data frames are binary.
 */
export function isBinaryData(framing: Framing): boolean {
  return framing !== 'json'
}

// ---------------------------------------------------------------------------
// Control frames (JSON)
// ---------------------------------------------------------------------------

/** relay → plugin: a new plain HTTP request begins. */
export interface RequestStartFrame {
  readonly t: 'req'
  readonly id: StreamId
  readonly method: string
  readonly path: string
  readonly headers: WireHeaders
}

/** relay → plugin: request body finished; the upstream response should begin. */
export interface RequestEndFrame {
  readonly t: 'end'
  readonly id: StreamId
}

/** plugin → relay: the upstream response begins. */
export interface ResponseStartFrame {
  readonly t: 'res'
  readonly id: StreamId
  readonly status: number
  readonly headers: WireHeaders
}

/** either direction: a stream finished normally. */
export interface DoneFrame {
  readonly t: 'done'
  readonly id: StreamId
}

/** either direction: abandon a stream; both sides release resources. */
export interface CancelFrame {
  readonly t: 'cancel'
  readonly id: StreamId
  readonly reason?: string
}

/** relay → plugin: this logical stream is a WebSocket upgrade, not plain HTTP. */
export interface UpgradeStartFrame {
  readonly t: 'upgrade'
  readonly id: StreamId
  readonly path: string
  readonly headers: WireHeaders
  /** The subprotocol the browser requested, when present. */
  readonly protocol?: string
}

/** plugin → relay: the upstream accepted the upgrade; the socket is open. */
export interface UpgradedFrame {
  readonly t: 'upgraded'
  readonly id: StreamId
  /** The subprotocol the upstream selected, when present. */
  readonly protocol?: string
}

/** plugin → relay: the upgrade was refused; `status` is the upstream response. */
export interface RefusedFrame {
  readonly t: 'refused'
  readonly id: StreamId
  readonly status: number
  readonly headers: WireHeaders
}

/** either direction: a stream failed. */
export interface ErrorFrame {
  readonly t: 'error'
  readonly id: StreamId
  readonly message: string
  /** Present when the failure happened before any response began. */
  readonly status?: number
}

/** plugin → relay: opening handshake, always sent as JSON text. */
export interface HelloFrame {
  readonly t: 'hello'
  readonly v: number
  readonly framing: readonly Framing[]
  /** Free-form identity for the relay's logs; never used for authorization. */
  readonly device?: string
  /**
   * This process's launch token, so the relay can exchange it for the DSH
   * session cookie and keep that cookie server-side — the browser never sees a
   * DSH credential. Omitted when the plugin cannot read it; the relay then
   * falls back to proxying the first visit.
   */
  readonly token?: string
}

/** relay → plugin: accepted; the negotiated mode applies from the next frame. */
export interface WelcomeFrame {
  readonly t: 'welcome'
  readonly v: number
  readonly framing: Framing
}

/** relay → plugin: refused; the connection is closing. */
export interface DeniedFrame {
  readonly t: 'denied'
  readonly reason: string
}

/** Control frames: always JSON, regardless of framing mode. */
export type ControlFrame =
  | RequestStartFrame
  | RequestEndFrame
  | ResponseStartFrame
  | DoneFrame
  | CancelFrame
  | UpgradeStartFrame
  | UpgradedFrame
  | RefusedFrame
  | ErrorFrame
  | HelloFrame
  | WelcomeFrame
  | DeniedFrame

// ---------------------------------------------------------------------------
// Data frames (binary header, or JSON+base64 under `json` framing)
// ---------------------------------------------------------------------------

/** Data frame kinds, as they appear in the binary header. */
export const DATA_KIND = {
  /** relay → plugin: request body chunk. */
  body: 0x01,
  /** plugin → relay: response body chunk. */
  data: 0x02,
  /** either direction: bytes for an upgraded socket. */
  socket: 0x03,
} as const

/** One kind of data frame. */
export type DataKind = keyof typeof DATA_KIND

/** Reverse lookup from the wire byte to its kind. */
const KIND_BY_CODE: Record<number, DataKind> = {
  [DATA_KIND.body]: 'body',
  [DATA_KIND.data]: 'data',
  [DATA_KIND.socket]: 'socket',
}

/** A data frame in decoded form. */
export interface DataFrame {
  readonly kind: DataKind
  readonly id: StreamId
  readonly payload: Uint8Array
}

/** Bytes of the fixed binary header: 1 kind + 4 stream id. */
const DATA_HEADER_BYTES = 5

/**
 * Encode a data frame as a binary WebSocket payload.
 *
 * Layout (big-endian): `[kind:uint8][streamId:uint32][payload...]`.
 *
 * @param kind - which stream-level channel this chunk belongs to.
 * @param id - the logical stream.
 * @param payload - raw bytes.
 * @returns the frame body to send as a binary WebSocket frame.
 */
export function encodeDataFrame(kind: DataKind, id: StreamId, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(DATA_HEADER_BYTES + payload.byteLength)
  const view = new DataView(out.buffer)
  view.setUint8(0, DATA_KIND[kind])
  view.setUint32(1, id, false)
  out.set(payload, DATA_HEADER_BYTES)
  return out
}

/**
 * Decode a binary data frame.
 *
 * @param bytes - the binary WebSocket payload.
 * @returns the decoded frame, or `undefined` when the header is malformed.
 */
export function decodeDataFrame(bytes: Uint8Array): DataFrame | undefined {
  if (bytes.byteLength < DATA_HEADER_BYTES) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kind = KIND_BY_CODE[view.getUint8(0)]
  if (kind === undefined) return undefined
  const id = view.getUint32(1, false)
  return { kind, id, payload: bytes.subarray(DATA_HEADER_BYTES) }
}

/**
 * Encode a data frame for `json` framing: base64 inside a JSON text frame.
 *
 * @param kind - the data channel.
 * @param id - the logical stream.
 * @param payload - raw bytes.
 * @returns a JSON text frame.
 */
export function encodeDataFrameJson(kind: DataKind, id: StreamId, payload: Uint8Array): string {
  return JSON.stringify({ t: kind, id, chunk: Buffer.from(payload).toString('base64') })
}

/**
 * Decode a `json`-framed data frame.
 *
 * @param value - a parsed JSON value.
 * @returns the decoded frame, or `undefined` when it is not a data frame.
 */
export function decodeDataFrameJson(value: unknown): DataFrame | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const frame = value as Record<string, unknown>
  const t = frame['t']
  if (t !== 'body' && t !== 'data' && t !== 'socket') return undefined
  const id = frame['id']
  const chunk = frame['chunk']
  if (typeof id !== 'number' || typeof chunk !== 'string') return undefined
  return { kind: t, id, payload: new Uint8Array(Buffer.from(chunk, 'base64')) }
}

// ---------------------------------------------------------------------------
// Control frame parsing
// ---------------------------------------------------------------------------

/** Every control frame tag, for validation. */
const CONTROL_TAGS = new Set([
  'req',
  'end',
  'res',
  'done',
  'cancel',
  'upgrade',
  'upgraded',
  'refused',
  'error',
  'hello',
  'welcome',
  'denied',
])

/** Read a positive integer stream id. */
function readId(value: unknown): StreamId | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** Read a header map, keeping only string values. */
function readHeaders(value: unknown): WireHeaders | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const out: WireHeaders = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') out[key] = entry
  }
  return out
}

/** Read an optional string field. */
function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * Parse an untrusted control frame.
 *
 * The relay is a separate deployment across a network boundary, so every frame
 * is validated instead of trusted.
 *
 * @param value - a value decoded from a JSON text frame.
 * @returns the validated frame, or `undefined` when it is not a known control frame.
 */
export function parseControlFrame(value: unknown): ControlFrame | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const frame = value as Record<string, unknown>
  const t = frame['t']
  if (typeof t !== 'string' || !CONTROL_TAGS.has(t)) return undefined

  switch (t) {
    case 'req': {
      const id = readId(frame['id'])
      const method = frame['method']
      const path = frame['path']
      const headers = readHeaders(frame['headers'])
      if (id === undefined || typeof method !== 'string' || typeof path !== 'string') return undefined
      if (headers === undefined) return undefined
      return { t: 'req', id, method, path, headers }
    }
    case 'end':
    case 'done': {
      const id = readId(frame['id'])
      return id === undefined ? undefined : t === 'end' ? { t: 'end', id } : { t: 'done', id }
    }
    case 'cancel': {
      const id = readId(frame['id'])
      if (id === undefined) return undefined
      const reason = readOptionalString(frame['reason'])
      return reason === undefined ? { t: 'cancel', id } : { t: 'cancel', id, reason }
    }
    case 'res':
    case 'refused': {
      const id = readId(frame['id'])
      const status = frame['status']
      const headers = readHeaders(frame['headers'])
      if (id === undefined || typeof status !== 'number' || headers === undefined) return undefined
      return t === 'res' ? { t: 'res', id, status, headers } : { t: 'refused', id, status, headers }
    }
    case 'upgrade': {
      const id = readId(frame['id'])
      const path = frame['path']
      const headers = readHeaders(frame['headers'])
      if (id === undefined || typeof path !== 'string' || headers === undefined) return undefined
      const protocol = readOptionalString(frame['protocol'])
      return protocol === undefined
        ? { t: 'upgrade', id, path, headers }
        : { t: 'upgrade', id, path, headers, protocol }
    }
    case 'upgraded': {
      const id = readId(frame['id'])
      if (id === undefined) return undefined
      const protocol = readOptionalString(frame['protocol'])
      return protocol === undefined ? { t: 'upgraded', id } : { t: 'upgraded', id, protocol }
    }
    case 'error': {
      const id = readId(frame['id'])
      const message = frame['message']
      if (id === undefined || typeof message !== 'string') return undefined
      const status = frame['status']
      return typeof status === 'number'
        ? { t: 'error', id, message, status }
        : { t: 'error', id, message }
    }
    case 'hello': {
      const v = frame['v']
      const framing = frame['framing']
      if (typeof v !== 'number' || !Array.isArray(framing)) return undefined
      const modes = framing.filter((mode): mode is Framing =>
        SUPPORTED_FRAMINGS.includes(mode as Framing),
      )
      if (modes.length === 0) return undefined
      const device = readOptionalString(frame['device'])
      const token = readOptionalString(frame['token'])
      return {
        t: 'hello',
        v,
        framing: modes,
        ...(device === undefined ? {} : { device }),
        ...(token === undefined ? {} : { token }),
      }
    }
    case 'welcome': {
      const v = frame['v']
      const framing = frame['framing']
      if (typeof v !== 'number') return undefined
      if (!SUPPORTED_FRAMINGS.includes(framing as Framing)) return undefined
      return { t: 'welcome', v, framing: framing as Framing }
    }
    case 'denied': {
      const reason = frame['reason']
      if (typeof reason !== 'string') return undefined
      return { t: 'denied', reason }
    }
    default:
      return undefined
  }
}

/**
 * Pick the framing mode to use from what both sides support.
 *
 * @param offered - modes the plugin can speak, in preference order.
 * @param allowed - modes the relay is willing to accept, in preference order.
 * @returns the chosen mode, or `undefined` when there is no overlap.
 */
export function negotiateFraming(
  offered: readonly Framing[],
  allowed: readonly Framing[] = SUPPORTED_FRAMINGS,
): Framing | undefined {
  for (const mode of offered) {
    if (allowed.includes(mode)) return mode
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Credential carriage during the handshake
// ---------------------------------------------------------------------------

/** base64url without padding, which is a legal RFC 7230 token. */
function base64urlEncode(value: string): string {
  return Buffer.from(value, 'utf8')
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

/**
 * Build the subprotocol list to offer during a handshake.
 *
 * The version token is always present (its proper purpose is negotiation). The
 * credential is appended as a second token **only** when the caller cannot set
 * request headers — see docs/02 V9: `headers` works on Node 24 through undici
 * but is not standard, so the relay accepts either carriage.
 *
 * @param deviceKey - the credential, when subprotocol carriage is needed.
 * @returns subprotocol tokens to offer.
 */
export function tunnelSubprotocols(deviceKey?: string): string[] {
  if (deviceKey === undefined) return [TUNNEL_SUBPROTOCOL]
  return [TUNNEL_SUBPROTOCOL, `${AUTH_SUBPROTOCOL_PREFIX}${base64urlEncode(deviceKey)}`]
}

/**
 * Extract a device credential from an offered subprotocol list.
 *
 * @param protocols - subprotocol tokens from the handshake.
 * @returns the decoded credential, or `undefined` when none was offered.
 */
export function deviceKeyFromSubprotocols(protocols: readonly string[]): string | undefined {
  for (const token of protocols) {
    if (!token.startsWith(AUTH_SUBPROTOCOL_PREFIX)) continue
    const encoded = token.slice(AUTH_SUBPROTOCOL_PREFIX.length)
    if (encoded === '') continue
    const padded = encoded.replaceAll('-', '+').replaceAll('_', '/')
    const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4))
    try {
      return Buffer.from(padded + pad, 'base64').toString('utf8')
    } catch {
      return undefined
    }
  }
  return undefined
}
