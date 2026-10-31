import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TunnelClient, type TunnelSocket } from '../../packages/remote/src/tunnel.ts'
import {
  decodeDataFrame,
  decodeDataFrameJson,
  encodeDataFrame,
  encodeDataFrameJson,
  isBinaryData,
  parseControlFrame,
  PROTOCOL_VERSION,
  type ControlFrame,
  type DataFrame,
  type Framing,
} from '../../packages/remote/src/protocol.ts'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'
import { delay, waitFor } from '../helpers/time.ts'

interface PendingRequest {
  resolve: (value: { status: number; headers: Record<string, string>; body: Buffer }) => void
  reject: (error: Error) => void
  status: number
  headers: Record<string, string>
  chunks: Buffer[]
}

/** In-process relay: negotiates framing and acts as an HTTP client over frames. */
class MockRelay {
  readonly pending = new Map<number, PendingRequest>()
  socket: (TunnelSocket & { deliverText: (text: string) => void; deliverBinary: (bytes: Uint8Array) => void }) | undefined
  framing: Framing | undefined
  upgradeState: { id: number; outcome?: { kind: string; status?: number | undefined; protocol?: string | undefined }; chunks: Buffer[] } | undefined
  private upgradeResolve: (() => void) | undefined
  private nextId = 1

  constructor(private readonly offerFraming: Framing) {}

  makeSocket(): TunnelSocket & { deliverText: (text: string) => void; deliverBinary: (bytes: Uint8Array) => void } {
    const textHandlers: ((text: string) => void)[] = []
    const binaryHandlers: ((bytes: Uint8Array) => void)[] = []
    const closeHandlers: ((info: { code?: number; reason?: string }) => void)[] = []
    const socket = {
      send: (data: string | Uint8Array) => {
        if (typeof data === 'string') {
          const value = JSON.parse(data) as unknown
          const frame = parseControlFrame(value)
          if (frame === undefined) {
            const asData = decodeDataFrameJson(value)
            if (asData !== undefined) this.onData(asData)
            return
          }
          this.onControl(frame)
        } else {
          const frame = decodeDataFrame(data)
          if (frame !== undefined) this.onData(frame)
        }
      },
      close: () => {
        for (const handler of closeHandlers) handler({ code: 1000, reason: 'closed' })
      },
      onText: (handler: (text: string) => void) => { textHandlers.push(handler) },
      onBinary: (handler: (bytes: Uint8Array) => void) => { binaryHandlers.push(handler) },
      onClose: (handler: (info: { code?: number; reason?: string }) => void) => { closeHandlers.push(handler) },
      onError: () => {},
      deliverText: (text: string) => { for (const handler of textHandlers) handler(text) },
      deliverBinary: (bytes: Uint8Array) => { for (const handler of binaryHandlers) handler(bytes) },
    }
    this.socket = socket
    return socket
  }

  onControl(frame: ControlFrame): void {
    if (frame.t === 'hello') {
      this.framing = this.offerFraming
      this.deliver({ t: 'welcome', v: PROTOCOL_VERSION, framing: this.offerFraming })
      return
    }
    if (frame.t === 'res') {
      const entry = this.pending.get(frame.id)
      if (entry !== undefined) {
        entry.status = frame.status
        entry.headers = frame.headers
      }
      return
    }
    if (frame.t === 'done') {
      const entry = this.pending.get(frame.id)
      if (entry !== undefined) {
        this.pending.delete(frame.id)
        entry.resolve({ status: entry.status, headers: entry.headers ?? {}, body: Buffer.concat(entry.chunks) })
      }
      return
    }
    if (frame.t === 'error') {
      const entry = this.pending.get(frame.id)
      if (entry !== undefined) {
        this.pending.delete(frame.id)
        entry.reject(new Error(frame.message))
      }
      if (this.upgradeState?.id === frame.id) {
        this.upgradeState.outcome = { kind: 'error' }
        this.upgradeResolve?.()
      }
      return
    }
    if ((frame.t === 'upgraded' || frame.t === 'refused') && this.upgradeState?.id === frame.id) {
      this.upgradeState.outcome = frame.t === 'upgraded' ? { kind: 'upgraded', protocol: frame.protocol } : { kind: 'refused', status: frame.status }
      this.upgradeResolve?.()
    }
  }

  onData(frame: DataFrame): void {
    if (this.upgradeState !== undefined && this.upgradeState.id === frame.id) {
      this.upgradeState.chunks.push(Buffer.from(frame.payload))
      return
    }
    const entry = this.pending.get(frame.id)
    if (entry !== undefined) entry.chunks.push(Buffer.from(frame.payload))
  }

  deliver(frame: ControlFrame): void {
    this.socket?.deliverText(JSON.stringify(frame))
  }

  sendData(kind: 'body' | 'data' | 'socket', id: number, payload: Uint8Array): void {
    if (this.framing !== undefined && isBinaryData(this.framing)) {
      this.socket?.deliverBinary(encodeDataFrame(kind, id, payload))
    } else {
      this.socket?.deliverText(encodeDataFrameJson(kind, id, payload))
    }
  }

  request(path: string, headers: Record<string, string>): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
    const id = this.nextId++
    const promise = new Promise<{ status: number; headers: Record<string, string>; body: Buffer }>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, chunks: [], status: 0, headers: {} })
    })
    this.deliver({ t: 'req', id, method: 'GET', path, headers })
    this.deliver({ t: 'end', id })
    return promise
  }

  upgrade(path: string, headers: Record<string, string>): { settled: Promise<void>; send: (payload: Uint8Array) => void; received: () => Buffer } {
    const id = this.nextId++
    this.upgradeState = { id, chunks: [] }
    const settled = new Promise<void>((resolve) => {
      this.upgradeResolve = resolve
    })
    this.deliver({ t: 'upgrade', id, path, headers })
    return {
      settled,
      send: (payload) => this.sendData('socket', id, payload),
      received: () => Buffer.concat(this.upgradeState?.chunks ?? []),
    }
  }
}

describe.skipIf(!dshAvailable())('TunnelClient against a real DSH listener (step 1b)', () => {
  let dsh: DshInstance
  beforeAll(async () => {
    dsh = await startDsh({ plugin: false, trustedHosts: ['dev.example'] })
  }, 90_000)
  afterAll(async () => {
    await dsh?.stop()
  })

  for (const framing of ['hybrid', 'json'] as const) {
    it('carries HTTP, token exchange and the mux upgrade under ' + framing, async () => {
      const relay = new MockRelay(framing)
      const socket = relay.makeSocket()
      const client = new TunnelClient({
        port: dsh.port,
        dial: async () => socket,
        offerFramings: [framing],
      })
      client.start()
      await waitFor(() => client.getState().phase === 'open', { label: 'tunnel open', timeoutMs: 5_000 })
      expect(client.getState()).toMatchObject({ phase: 'open', framing })

      const root = await relay.request('/', { host: 'dev.example' })
      expect(root.status).toBe(401)

      const exchanged = await relay.request('/?token=' + encodeURIComponent(dsh.token), { host: 'dev.example' })
      expect(exchanged.status).toBe(303)
      const cookie = (exchanged.headers['set-cookie'] ?? '').split('\n')[0]?.split(';')[0] ?? ''
      expect(cookie.startsWith('dsh-auth-')).toBe(true)

      const authed = await relay.request('/', { host: 'dev.example', cookie })
      expect(authed.status).toBe(200)
      expect(authed.body.length).toBeGreaterThan(0)

      const upgrade = relay.upgrade('/api/remote.mux', {
        host: 'dev.example',
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
        'sec-websocket-version': '13',
        origin: 'https://dev.example',
        cookie,
      })
      await Promise.race([upgrade.settled, delay(5_000)])
      expect(relay.upgradeState?.outcome?.kind).toBe('upgraded')

      const before = upgrade.received().length
      upgrade.send(Buffer.from([0x89, 0x00]))
      await delay(400)
      expect(upgrade.received().length).toBeGreaterThanOrEqual(before)

      client.dispose()
      await delay(100)
    })
  }
})
