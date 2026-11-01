/**
 * Upstream forwarding: replay tunnel frames against the local DSH listener.
 *
 * This is the half of the tunnel that can be verified entirely on one machine,
 * so it is kept independent of the relay transport.
 *
 * Two forwarding modes exist because DSH needs both:
 *
 *   - **Plain HTTP** (`req`/body/`end` → `res`/data/`done`) for the RPC bridge,
 *     the static GUI, uploads and downloads.
 *   - **WebSocket upgrade** (`upgrade` → `upgraded`/`refused`) for
 *     `/api/remote.mux`. Without it the GUI never leaves "connecting".
 *
 * The `Host` header is replayed **verbatim**. DSH binds its browser cookie to
 * the request authority, so rewriting `Host` to the loopback address would
 * break authentication (docs/02-验证记录.md V5 #3).
 */

import { request as httpRequest } from 'node:http'
import { connect as netConnect, type Socket } from 'node:net'
import type { ClientRequest, IncomingMessage } from 'node:http'
import type { ControlFrame, DataFrame, DataKind, StreamId, WireHeaders } from './protocol.js'

/**
 * Headers that describe the *inbound* hop and must not be replayed on the
 * fresh loopback connection. `transfer-encoding` is dropped so Node frames the
 * upstream request itself; `content-length` is kept when present, and the
 * replayed body carries exactly that many bytes.
 */
const HOP_BY_HOP = new Set([
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-connection',
  'upgrade',
])

/**
 * Headers dropped from a WebSocket handshake replay.
 *
 * Unlike a plain request, an upgrade **needs** `Connection: Upgrade` and
 * `Upgrade: websocket`: without them Node treats the handshake as an ordinary
 * GET, never emits the server's `upgrade` event, and the request falls through
 * to the app router (observed as a 404 on `/api/remote.mux`). Only headers that
 * describe the inbound hop are removed.
 */
const UPGRADE_DROP = new Set(['transfer-encoding', 'keep-alive', 'proxy-connection'])

/** Sends a control frame toward the relay. */
export type ControlSink = (frame: ControlFrame) => void

/** Sends one data chunk toward the relay. */
export type DataSink = (kind: DataKind, id: StreamId, payload: Uint8Array) => void

/** Reports a diagnostic message. */
export type Reporter = (message: string) => void

/**
 * 单个上游流允许在 Node 侧排队等待写出的字节上限。
 *
 * 隧道不提供端到端反压：relay 会按它自己的节奏推 data 帧。上游比隧道慢时，
 * 未写出的字节只会堆在这个进程的内存里——一次几十 MB 的上传就够把目标机
 * 的 DSH 进程压垮。超过上限直接让这条流失败，比让整个进程 OOM 好。
 */
const MAX_WRITE_BUFFER_BYTES = 16 * 1024 * 1024

/** One in-flight plain HTTP exchange. */
interface HttpStream {
  readonly kind: 'http'
  readonly req: ClientRequest
  settled: boolean
}

/** One in-flight upgraded socket. */
interface SocketStream {
  readonly kind: 'socket'
  readonly socket: Socket
  settled: boolean
}

type Stream = HttpStream | SocketStream

/**
 * Copy wire headers onto a Node request, dropping hop-by-hop names.
 *
 * The returned object keeps `host` intact: that header is the authentication
 * audience and must reach DSH unchanged.
 *
 * @param headers - headers as they arrived from the relay.
 * @returns headers safe to apply to a fresh loopback connection.
 */
export function forwardingHeaders(headers: WireHeaders): WireHeaders {
  const out: WireHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    if (HOP_BY_HOP.has(name.toLowerCase())) continue
    out[name] = value
  }
  return out
}

/**
 * Copy wire headers onto a WebSocket handshake, keeping the upgrade headers.
 *
 * @param headers - handshake headers as they arrived from the relay.
 * @returns headers safe to replay on a fresh loopback socket.
 */
export function upgradeHeaders(headers: WireHeaders): WireHeaders {
  const out: WireHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    if (UPGRADE_DROP.has(name.toLowerCase())) continue
    out[name] = value
  }
  // A handshake is worthless without these two, and a proxy may have
  // normalized or dropped them, so they are asserted rather than assumed.
  const has = (target: string): boolean =>
    Object.keys(out).some((name) => name.toLowerCase() === target)
  if (!has('connection')) out['Connection'] = 'Upgrade'
  if (!has('upgrade')) out['Upgrade'] = 'websocket'
  return out
}

/**
 * Replay tunnel frames against one loopback listener.
 *
 * A single instance serves every logical stream on one tunnel connection.
 */
export class UpstreamForwarder {
  private readonly streams = new Map<StreamId, Stream>()

  /**
   * @param port - the loopback port DSH bound.
   * @param controls - control frame sink.
   * @param data - data chunk sink.
   * @param report - diagnostic sink.
   */
  constructor(
    private readonly port: number,
    private readonly controls: ControlSink,
    private readonly data: DataSink,
    private readonly report: Reporter,
  ) {}

  /** Number of streams currently open; used by diagnostics. */
  get openStreams(): number {
    return this.streams.size
  }

  /**
   * Handle one validated control frame from the relay.
   *
   * @param frame - a frame produced by `parseControlFrame`.
   */
  handleControl(frame: ControlFrame): void {
    switch (frame.t) {
      case 'req':
        this.startHttp(frame.id, frame.method, frame.path, frame.headers)
        return
      case 'end':
        this.endHttpBody(frame.id)
        return
      case 'upgrade':
        this.startUpgrade(frame.id, frame.path, frame.headers)
        return
      case 'cancel':
        this.cancel(frame.id)
        return
      // Reply-only or handshake frames are not meaningful inbound here.
      case 'res':
      case 'done':
      case 'upgraded':
      case 'refused':
      case 'error':
      case 'hello':
      case 'welcome':
      case 'denied':
        this.report(`ignoring inbound ${frame.t} frame`)
        return
      default:
        return
    }
  }

  /**
   * Handle one validated data chunk from the relay.
   *
   * @param frame - a frame produced by `decodeDataFrame`.
   */
  handleData(frame: DataFrame): void {
    switch (frame.kind) {
      case 'body':
        this.writeHttpBody(frame.id, frame.payload)
        return
      case 'socket':
        this.writeSocket(frame.id, frame.payload)
        return
      // `data` is plugin → relay only.
      case 'data':
        this.report(`ignoring inbound data frame for stream ${String(frame.id)}`)
        return
      default:
        return
    }
  }

  /** Release every stream; called when the tunnel drops. */
  dispose(): void {
    for (const id of [...this.streams.keys()]) {
      this.release(id)
    }
  }

  private startHttp(id: StreamId, method: string, path: string, headers: WireHeaders): void {
    if (this.streams.has(id)) {
      this.report(`duplicate stream id ${String(id)}; refusing`)
      return
    }
    const req = httpRequest({
      host: '127.0.0.1',
      port: this.port,
      method,
      path,
      headers: forwardingHeaders(headers),
    })

    const stream: HttpStream = { kind: 'http', req, settled: false }
    this.streams.set(id, stream)

    req.on('response', (res) => {
      if (stream.settled) return
      // Response headers are forwarded verbatim, including `set-cookie` and
      // `content-length`; the body is streamed rather than buffered.
      this.controls({ t: 'res', id, status: res.statusCode ?? 502, headers: flattenHeaders(res) })
      res.on('data', (chunk: Buffer) => {
        if (stream.settled) return
        this.data('data', id, chunk)
      })
      res.on('end', () => {
        if (stream.settled) return
        stream.settled = true
        this.streams.delete(id)
        this.controls({ t: 'done', id })
      })
      res.on('error', (error: Error) => {
        this.fail(id, `upstream response error: ${error.message}`)
      })
    })

    req.on('error', (error: Error) => {
      this.fail(id, `upstream request error: ${error.message}`)
    })
  }

  private writeHttpBody(id: StreamId, payload: Uint8Array): void {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http') {
      this.report(`body chunk for unknown http stream ${String(id)}`)
      return
    }
    if (stream.req.writableEnded) return
    if (stream.req.writableLength > MAX_WRITE_BUFFER_BYTES) {
      this.fail(
        id,
        `upstream is not draining the request body (${String(stream.req.writableLength)} bytes queued)`,
      )
      return
    }
    stream.req.write(payload)
  }

  private endHttpBody(id: StreamId): void {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http') {
      this.report(`end frame for unknown http stream ${String(id)}`)
      return
    }
    if (!stream.req.writableEnded) stream.req.end()
  }

  /**
   * Perform a WebSocket upgrade by hand on a raw loopback socket.
   *
   * `http.request` cannot express "take over this socket", so the upgrade
   * request is written manually and the 101 response parsed from the socket.
   * The original `Host` and the browser's `Sec-WebSocket-*` headers are
   * replayed so DSH applies the same trust and authentication checks it would
   * for a direct browser connection.
   */
  private startUpgrade(id: StreamId, path: string, headers: WireHeaders): void {
    if (this.streams.has(id)) {
      this.report(`duplicate stream id ${String(id)}; refusing`)
      return
    }

    const socket = netConnect({ host: '127.0.0.1', port: this.port })
    const stream: SocketStream = { kind: 'socket', socket, settled: false }
    this.streams.set(id, stream)

    socket.on('connect', () => {
      const lines = [`GET ${path} HTTP/1.1`]
      for (const [name, value] of Object.entries(upgradeHeaders(headers))) {
        lines.push(`${name}: ${value}`)
      }
      socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    })

    // The 101 handshake is parsed before switching to raw frame forwarding.
    let buffer = Buffer.alloc(0)
    let upgraded = false
    socket.on('data', (chunk: Buffer) => {
      if (stream.settled) return
      if (upgraded) {
        this.data('socket', id, chunk)
        return
      }
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end === -1) return
      const head = buffer.subarray(0, end).toString('latin1')
      const rest = buffer.subarray(end + 4)
      const statusLine = head.split('\r\n', 1)[0] ?? ''
      const match = /^HTTP\/1\.[01] (\d{3})/.exec(statusLine)
      const status = match?.[1] === undefined ? 502 : Number(match[1])

      if (status !== 101) {
        stream.settled = true
        this.streams.delete(id)
        this.controls({ t: 'refused', id, status, headers: parseHeadHeaders(head) })
        socket.destroy()
        return
      }

      upgraded = true
      const selected = parseHeadHeaders(head)['sec-websocket-protocol']
      this.controls(
        selected === undefined ? { t: 'upgraded', id } : { t: 'upgraded', id, protocol: selected },
      )
      if (rest.length > 0) this.data('socket', id, rest)
    })

    socket.on('error', (error: Error) => this.fail(id, `upstream socket error: ${error.message}`))
    socket.on('close', () => {
      if (stream.settled) return
      stream.settled = true
      this.streams.delete(id)
      this.controls({ t: 'done', id })
    })
  }

  private writeSocket(id: StreamId, payload: Uint8Array): void {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'socket') {
      this.report(`socket chunk for unknown stream ${String(id)}`)
      return
    }
    if (stream.settled || stream.socket.destroyed) return
    if (stream.socket.writableLength > MAX_WRITE_BUFFER_BYTES) {
      this.fail(
        id,
        `upstream socket is not draining (${String(stream.socket.writableLength)} bytes queued)`,
      )
      return
    }
    stream.socket.write(payload)
  }

  private cancel(id: StreamId): void {
    if (!this.streams.has(id)) return
    this.release(id)
  }

  private fail(id: StreamId, message: string): void {
    if (!this.streams.has(id)) return
    this.controls({ t: 'error', id, message })
    this.release(id)
  }

  private release(id: StreamId): void {
    const stream = this.streams.get(id)
    if (stream === undefined) return
    stream.settled = true
    this.streams.delete(id)
    if (stream.kind === 'http') {
      if (!stream.req.destroyed) stream.req.destroy()
    } else if (!stream.socket.destroyed) {
      stream.socket.destroy()
    }
  }
}

/**
 * Flatten Node response headers into the wire shape.
 *
 * `set-cookie` is deliberately kept as separate entries joined by `\n`, the
 * convention Node itself uses for that header; the relay must split it back
 * into multiple `Set-Cookie` lines when replying.
 *
 * @param res - the upstream response.
 * @returns wire headers.
 */
export function flattenHeaders(res: IncomingMessage): WireHeaders {
  const out: WireHeaders = {}
  for (const [name, value] of Object.entries(res.headers)) {
    if (value === undefined) continue
    out[name.toLowerCase()] = Array.isArray(value) ? value.join('\n') : value
  }
  return out
}

/**
 * Parse the header lines of a raw HTTP response head.
 *
 * @param head - the head, without the terminating blank line.
 * @returns lower-cased wire headers.
 */
export function parseHeadHeaders(head: string): WireHeaders {
  const out: WireHeaders = {}
  const lines = head.split('\r\n')
  lines.shift()
  for (const line of lines) {
    const at = line.indexOf(':')
    if (at <= 0) continue
    out[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim()
  }
  return out
}
