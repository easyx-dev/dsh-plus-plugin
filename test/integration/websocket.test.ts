import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { dialTunnel } from '../../packages/remote/src/websocket.ts'
import { TunnelClient } from '../../packages/remote/src/tunnel.ts'
import {
  decodeDataFrame,
  decodeDataFrameJson,
  deviceKeyFromSubprotocols,
  encodeDataFrame,
  parseControlFrame,
} from '../../packages/remote/src/protocol.ts'
import { delay } from '../helpers/time.ts'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

interface MockRelay {
  readonly url: string
  readonly connected: Promise<void>
  ws(): WebSocket
  authorization: string | undefined
  headers: Record<string, string | string[] | undefined>
  subprotocols: string[]
  selectedProtocol: string | false | undefined
  controls: unknown[]
  binary: Buffer[]
  jsonData: { id: number; kind: string; payload: Uint8Array }[]
  close(): Promise<void>
}

/** Start a relay-shaped WebSocket server on a loopback port. */
function startRelay(options: { allowedFraming?: 'hybrid' | 'json'; answerHello?: boolean } = {}): Promise<MockRelay> {
  const allowedFraming = options.allowedFraming ?? 'hybrid'
  const answerHello = options.answerHello ?? true
  return new Promise((resolve) => {
    const state = {
      authorization: undefined as string | undefined,
      headers: {} as Record<string, string | string[] | undefined>,
      subprotocols: [] as string[],
      selectedProtocol: undefined as string | false | undefined,
      controls: [] as unknown[],
      binary: [] as Buffer[],
      jsonData: [] as { id: number; kind: string; payload: Uint8Array }[],
      ws: undefined as WebSocket | undefined,
    }
    let markConnected: () => void = () => {}
    const connected = new Promise<void>((done) => {
      markConnected = done
    })
    const wss = new WebSocketServer({
      port: 0,
      handleProtocols: (protocols) => {
        state.subprotocols = [...protocols]
        const chosen = [...protocols].find((p) => p === 'dsh-tunnel.v1')
        state.selectedProtocol = chosen ?? false
        return chosen ?? false
      },
    })
    wss.on('connection', (ws, req) => {
      state.ws = ws
      state.authorization = req.headers.authorization
      state.headers = req.headers
      markConnected()
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          state.binary.push(Buffer.from(data as Buffer))
          return
        }
        const value = JSON.parse(String(data))
        const asData = decodeDataFrameJson(value)
        if (asData !== undefined) {
          state.jsonData.push(asData)
          return
        }
        const frame = parseControlFrame(value)
        if (frame !== undefined) state.controls.push(frame)
        if (answerHello && frame?.t === 'hello') {
          ws.send(JSON.stringify({ t: 'welcome', v: 1, framing: allowedFraming }))
        }
      })
    })
    wss.on('listening', () => {
      const address = wss.address()
      const port = typeof address === 'string' || address === null ? 0 : address.port
      closers.push(() => new Promise<void>((done) => wss.close(() => done())))
      resolve({
        url: 'ws://127.0.0.1:' + String(port) + '/tunnel',
        connected,
        ws: () => {
          if (state.ws === undefined) throw new Error('relay is not connected yet')
          return state.ws
        },
        get authorization() { return state.authorization },
        get headers() { return state.headers },
        get subprotocols() { return state.subprotocols },
        get selectedProtocol() { return state.selectedProtocol },
        get controls() { return state.controls },
        get binary() { return state.binary },
        get jsonData() { return state.jsonData },
        close: async () => {
          for (const close of closers.splice(0)) await close()
        },
      })
    })
  })
}

/** Start a throwaway HTTP listener that echoes the Host and path it saw. */
async function startFakeUpstream(): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('upstream saw host=' + String(req.headers.host) + ' path=' + String(req.url))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'string' || address === null ? 0 : address.port
  closers.push(() => new Promise<void>((done) => server.close(() => done())))
  return { port, close: () => new Promise<void>((done) => server.close(() => done())) }
}

async function waitOpen(client: TunnelClient): Promise<void> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    if (client.getState().phase === 'open') return
    await delay(25)
  }
  throw new Error('tunnel did not open: ' + JSON.stringify(client.getState()))
}

describe('dialTunnel over real TCP', () => {
  it('carries the credential in the Authorization header and advertises framing', async () => {
    const relay = await startRelay()
    const socket = await dialTunnel({
      url: relay.url,
      framings: ['hybrid'],
      deviceKey: 'device-key-aaa.bbb.ccc',
      device: 'workstation',
    })
    await delay(200)

    expect(relay.authorization).toBe('Bearer device-key-aaa.bbb.ccc')
    expect(relay.subprotocols).toContain('dsh-tunnel.v1')
    expect(relay.headers['x-dsh-device']).toBe('workstation')
    expect(relay.headers['x-dsh-framing']).toBe('hybrid')
    expect(relay.subprotocols).toHaveLength(1)

    socket.close(1000, 'done')
  })

  it('falls back to a subprotocol token without an Authorization header', async () => {
    const relay = await startRelay()
    const secret = 'fallback-key/with+chars='
    const socket = await dialTunnel({
      url: relay.url,
      framings: ['hybrid'],
      deviceKey: secret,
      carrier: 'subprotocol',
    })
    await delay(200)

    expect(relay.authorization).toBeUndefined()
    expect(deviceKeyFromSubprotocols(relay.subprotocols)).toBe(secret)
    expect(relay.subprotocols.every((token) => /^[A-Za-z0-9._~-]+$/.test(token))).toBe(true)
    expect(relay.selectedProtocol).toBe('dsh-tunnel.v1')

    socket.close(1000, 'done')
  })
})

describe('TunnelClient over real TCP', () => {
  it('drives an HTTP request through the tunnel and preserves Host', async () => {
    const relay = await startRelay({ allowedFraming: 'hybrid' })
    const upstream = await startFakeUpstream()
    const client = new TunnelClient({
      port: upstream.port,
      dial: () => dialTunnel({ url: relay.url, framings: ['hybrid'], deviceKey: 'k' }),
      offerFramings: ['hybrid'],
    })
    client.start()
    await relay.connected
    await waitOpen(client)

    relay.controls.length = 0
    relay.binary.length = 0
    relay.ws().send(JSON.stringify({ t: 'req', id: 7, method: 'GET', path: '/hello', headers: { host: 'dev.example' } }))
    relay.ws().send(JSON.stringify({ t: 'end', id: 7 }))
    await delay(400)

    const response = relay.controls.find(
      (frame) => (frame as { t?: string; id?: number }).t === 'res' && (frame as { id?: number }).id === 7,
    ) as { status?: number } | undefined
    expect(response?.status).toBe(200)
    expect(relay.controls.some((frame) => (frame as { t?: string; id?: number }).t === 'done' && (frame as { id?: number }).id === 7)).toBe(true)

    const bodyFrame = relay.binary.find((bytes) => decodeDataFrame(bytes)?.id === 7)
    const body = bodyFrame === undefined ? '' : Buffer.from(decodeDataFrame(bodyFrame)?.payload ?? []).toString()
    expect(body).toContain('host=dev.example')

    client.dispose()
  })

  it('keeps binary payloads byte-for-byte', async () => {
    const relay = await startRelay({ allowedFraming: 'hybrid' })
    const socket = await dialTunnel({ url: relay.url, framings: ['hybrid'], deviceKey: 'k' })
    await relay.connected
    await delay(200)

    const payload = Buffer.from(Array.from({ length: 256 }, (_, i) => i))
    socket.send(encodeDataFrame('data', 42, payload))
    await delay(250)

    expect(relay.binary).toHaveLength(1)
    const received = relay.binary[0]
    expect(received?.subarray(5).equals(payload)).toBe(true)
    expect(received?.readUInt8(0)).toBe(2)
    expect(received?.readUInt32BE(1)).toBe(42)
    socket.close(1000, 'done')
  })

  it('sends data frames as JSON text under json framing', async () => {
    const relay = await startRelay({ allowedFraming: 'json' })
    const upstream = await startFakeUpstream()
    const client = new TunnelClient({
      port: upstream.port,
      dial: () => dialTunnel({ url: relay.url, framings: ['json'], deviceKey: 'k' }),
      offerFramings: ['json'],
    })
    client.start()
    await relay.connected
    await waitOpen(client)

    relay.controls.length = 0
    relay.binary.length = 0
    relay.ws().send(JSON.stringify({ t: 'req', id: 9, method: 'GET', path: '/', headers: { host: 'dev.example' } }))
    relay.ws().send(JSON.stringify({ t: 'end', id: 9 }))
    await delay(400)

    expect(relay.binary).toHaveLength(0)
    const frame = relay.jsonData.find((entry) => entry.id === 9)
    expect(frame).toBeDefined()
    expect(Buffer.from(frame?.payload ?? []).toString()).toContain('host=dev.example')
    client.dispose()
  })
})
