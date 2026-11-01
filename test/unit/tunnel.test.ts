import { describe, expect, it } from 'vitest'
import { TunnelClient, type TunnelSocket } from '../../packages/remote/src/tunnel.ts'
import { PROTOCOL_VERSION } from '../../packages/remote/src/protocol.ts'
import { delay, waitFor } from '../helpers/time.ts'

/** In-process socket that records what the client sends and lets a test reply. */
class MockSocket implements TunnelSocket {
  readonly text: string[] = []
  readonly binary: Uint8Array[] = []
  closed = false
  private textHandlers: ((text: string) => void)[] = []
  private binaryHandlers: ((bytes: Uint8Array) => void)[] = []
  private closeHandlers: ((info: { code?: number; reason?: string }) => void)[] = []
  private errorHandlers: ((error: Error) => void)[] = []

  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.text.push(data)
    else this.binary.push(data)
  }

  close(): void {
    this.closed = true
    for (const handler of this.closeHandlers) handler({ code: 1000, reason: 'closed' })
  }

  onText(handler: (text: string) => void): void {
    this.textHandlers.push(handler)
  }

  onBinary(handler: (bytes: Uint8Array) => void): void {
    this.binaryHandlers.push(handler)
  }

  onClose(handler: (info: { code?: number; reason?: string }) => void): void {
    this.closeHandlers.push(handler)
  }

  onError(handler: (error: Error) => void): void {
    this.errorHandlers.push(handler)
  }

  deliver(value: unknown): void {
    const text = JSON.stringify(value)
    for (const handler of this.textHandlers) handler(text)
  }
}

describe('TunnelClient state machine', () => {
  it('sends hello, opens on welcome, and reports the negotiated framing', async () => {
    const socket = new MockSocket()
    const states: string[] = []
    const client = new TunnelClient({
      port: 1,
      dial: async () => socket,
      offerFramings: ['hybrid'],
      device: 'test-device',
      launchToken: () => 'launch-token',
      onState: (state) => states.push(state.phase),
    })
    client.start()

    await waitFor(() => socket.text.length > 0, { label: 'hello frame' })
    const hello = JSON.parse(socket.text[0] ?? '{}')
    expect(hello).toEqual({
      t: 'hello',
      v: PROTOCOL_VERSION,
      framing: ['hybrid'],
      device: 'test-device',
      token: 'launch-token',
    })

    socket.deliver({ t: 'welcome', v: PROTOCOL_VERSION, framing: 'hybrid' })
    await waitFor(() => client.getState().phase === 'open', { label: 'open state' })
    expect(client.getState()).toMatchObject({ phase: 'open', framing: 'hybrid' })
    expect(states).toEqual(['connecting', 'open'])
    client.dispose()
  })

  it('stops after a relay denial instead of retrying', async () => {
    const sockets: MockSocket[] = []
    const client = new TunnelClient({
      port: 1,
      dial: async () => {
        const socket = new MockSocket()
        sockets.push(socket)
        return socket
      },
    })
    client.start()
    await waitFor(() => sockets[0]?.text.length, { label: 'hello frame' })
    sockets[0]?.deliver({ t: 'denied', reason: 'device revoked' })

    await waitFor(() => client.getState().phase === 'idle', { label: 'idle after denial' })
    expect(client.getDeniedReason()).toBe('device revoked')
    expect(sockets.length).toBe(1)
    expect(sockets[0]?.closed).toBe(true)
    await delay(50)
    expect(sockets.length).toBe(1)
  })

  it('resumes after a denial when the operator asks to reconnect', async () => {
    let dials = 0
    const sockets: MockSocket[] = []
    const client = new TunnelClient({
      port: 1,
      dial: async () => {
        dials += 1
        const socket = new MockSocket()
        sockets.push(socket)
        return socket
      },
    })
    client.start()
    await waitFor(() => sockets[0]?.text.length !== undefined, { label: 'hello frame' })
    sockets[0]?.deliver({ t: 'denied', reason: 'device revoked' })
    await waitFor(() => client.getState().phase === 'idle', { label: 'idle after denial' })
    expect(client.getDeniedReason()).toBe('device revoked')

    // 拒绝不是终态：面板上的「重新连接」必须真的能恢复，否则换了密钥也要重启进程。
    client.kick()
    await waitFor(() => dials === 2, { label: 'redial after kick' })
    expect(client.getDeniedReason()).toBeUndefined()

    sockets[1]?.deliver({ t: 'welcome', v: PROTOCOL_VERSION, framing: 'hybrid' })
    await waitFor(() => client.getState().phase === 'open', { label: 'open after kick' })
    client.dispose()
  })

  it('reconnects after a failed dial when the backoff elapses', async () => {
    let dials = 0
    const sockets: MockSocket[] = []
    const client = new TunnelClient({
      port: 1,
      backoff: { initialMs: 20, maxMs: 20, jitter: 0 },
      dial: async () => {
        dials += 1
        if (dials === 1) throw new Error('connection refused')
        const socket = new MockSocket()
        sockets.push(socket)
        return socket
      },
    })
    client.start()
    await waitFor(() => dials >= 2, { label: 'second dial', timeoutMs: 3_000 })
    expect(sockets.length).toBe(1)
    client.dispose()
  })

  it('dispose cancels a pending reconnect', async () => {
    let dials = 0
    const client = new TunnelClient({
      port: 1,
      backoff: { initialMs: 100, maxMs: 100, jitter: 0 },
      dial: async () => {
        dials += 1
        throw new Error('down')
      },
    })
    client.start()
    await waitFor(() => client.getState().phase === 'backoff', { label: 'backoff state' })
    expect(dials).toBe(1)
    client.dispose()
    await delay(150)
    expect(dials).toBe(1)
  })
})
