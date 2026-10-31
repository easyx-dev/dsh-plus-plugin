import { dialTunnel } from '../../packages/remote/src/websocket.ts'
import { UpstreamForwarder } from '../../packages/remote/src/upstream.ts'
import {
  decodeDataFrame,
  decodeDataFrameJson,
  encodeDataFrame,
  encodeDataFrameJson,
  isBinaryData,
  parseControlFrame,
  type Framing,
} from '../../packages/remote/src/protocol.ts'
import { waitFor } from './time.ts'

export interface RelayTunnel {
  readonly framing: Framing | undefined
  readonly forwarder: UpstreamForwarder
  readText: (handler: (text: string) => void) => void
  readBinary: (handler: (bytes: Uint8Array) => void) => void
  send: (text: string) => void
  close(): void
}

/**
 * Connect to the relay as the plugin would, then forward frames to a local DSH.
 *
 * Uses the shipped `dialTunnel` + `UpstreamForwarder`, so the acceptance tests
 * exercise the real handshake and frame code rather than a reimplementation.
 */
export async function connectTunnel(options: {
  relayUrl: string
  dshPort: number
  deviceKey: string
  token: string
  device?: string
}): Promise<RelayTunnel> {
  const socket = await dialTunnel({
    url: options.relayUrl.replace(/^http/u, 'ws') + '/tunnel',
    framings: ['hybrid'],
    deviceKey: options.deviceKey,
    device: options.device ?? 'vitest-relay',
  })
  let framing: Framing | undefined
  const forwarder = new UpstreamForwarder(
    options.dshPort,
    (frame) => socket.send(JSON.stringify(frame)),
    (kind, id, payload) => {
      if (isBinaryData(framing ?? 'hybrid')) socket.send(encodeDataFrame(kind, id, payload))
      else socket.send(encodeDataFrameJson(kind, id, payload))
    },
    () => {},
  )
  socket.onText((text) => {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      return
    }
    const asData = decodeDataFrameJson(value)
    if (asData !== undefined) {
      forwarder.handleData(asData)
      return
    }
    const frame = parseControlFrame(value)
    if (frame === undefined) return
    if (frame.t === 'welcome') framing = frame.framing
    forwarder.handleControl(frame)
  })
  socket.onBinary((bytes) => {
    const frame = decodeDataFrame(bytes)
    if (frame !== undefined) forwarder.handleData(frame)
  })
  socket.send(
    JSON.stringify({
      t: 'hello',
      v: 1,
      framing: ['hybrid'],
      ...(options.token === '' ? {} : { token: options.token }),
    }),
  )
  await waitFor(() => framing !== undefined, { label: 'relay welcome', timeoutMs: 5_000 })

  return {
    get framing() {
      return framing
    },
    forwarder,
    readText: (handler) => socket.onText(handler),
    readBinary: (handler) => socket.onBinary(handler),
    send: (text) => socket.send(text),
    close() {
      forwarder.dispose()
      socket.close(1000, 'test done')
    },
  }
}
