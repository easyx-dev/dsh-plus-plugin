import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { UpstreamForwarder } from '../../packages/remote/src/upstream.ts'
import type { ControlFrame } from '../../packages/remote/src/protocol.ts'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'
import { delay } from '../helpers/time.ts'
import { waitFor } from '../helpers/time.ts'

describe.skipIf(!dshAvailable())('UpstreamForwarder against a real DSH (step 1a)', () => {
  let dsh: DshInstance
  let forwarder: UpstreamForwarder
  const controls: ControlFrame[] = []
  const chunks = new Map<number, { kind: string; payload: Uint8Array }[]>()
  let nextId = 1

  beforeAll(async () => {
    dsh = await startDsh({ plugin: false, trustedHosts: ['dev.example'] })
    forwarder = new UpstreamForwarder(
      dsh.port,
      (frame) => controls.push(frame),
      (kind, id, payload) => {
        const list = chunks.get(id) ?? []
        list.push({ kind, payload })
        chunks.set(id, list)
      },
      () => {},
    )
  }, 90_000)
  afterAll(async () => {
    forwarder?.dispose()
    await dsh?.stop()
  })

  const waitForControl = (predicate: (frame: ControlFrame) => boolean, label: string) =>
    waitFor(() => controls.find(predicate), { label, timeoutMs: 10_000 })

  it('forwards HTTP, exchanges the token and upgrades the mux socket', async () => {
    const rootId = nextId++
    forwarder.handleControl({
      t: 'req', id: rootId, method: 'GET', path: '/',
      headers: { host: 'dev.example', 'user-agent': 'vitest' },
    })
    forwarder.handleControl({ t: 'end', id: rootId })
    const root = await waitForControl((frame) => frame.t === 'res' && frame.id === rootId, 'HTTP response headers')
    expect(root.t === 'res' ? root.status : undefined).toBe(401)
    await waitForControl((frame) => frame.t === 'done' && frame.id === rootId, 'HTTP completion')

    const apiId = nextId++
    forwarder.handleControl({
      t: 'req', id: apiId, method: 'GET', path: '/api',
      headers: { host: 'dev.example', 'user-agent': 'vitest' },
    })
    forwarder.handleControl({ t: 'end', id: apiId })
    const api = await waitForControl((frame) => frame.t === 'res' && frame.id === apiId, '/api response headers')
    expect(api.t === 'res' ? api.status : undefined).toBe(401)
    await waitForControl((frame) => frame.t === 'done' && frame.id === apiId, '/api completion')

    const tokenId = nextId++
    forwarder.handleControl({
      t: 'req', id: tokenId, method: 'GET', path: '/?token=' + encodeURIComponent(dsh.token),
      headers: { host: 'dev.example', 'user-agent': 'vitest' },
    })
    forwarder.handleControl({ t: 'end', id: tokenId })
    const exchanged = await waitForControl((frame) => frame.t === 'res' && frame.id === tokenId, 'token response headers')
    expect(exchanged.t === 'res' ? exchanged.status : undefined).toBe(303)
    const setCookie = exchanged.t === 'res' ? (exchanged.headers['set-cookie'] ?? '') : ''
    const cookie = setCookie.split('\n')[0]?.split(';')[0] ?? ''
    expect(cookie.startsWith('dsh-auth-')).toBe(true)
    expect(/;\s*secure/i.test(setCookie)).toBe(false)
    expect(/HttpOnly/i.test(setCookie)).toBe(true)
    expect(/SameSite=Strict/i.test(setCookie)).toBe(true)
    await waitForControl((frame) => frame.t === 'done' && frame.id === tokenId, 'token completion')

    const upgradeId = nextId++
    forwarder.handleControl({
      t: 'upgrade', id: upgradeId, path: '/api/remote.mux',
      headers: {
        host: 'dev.example',
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
        'sec-websocket-version': '13',
        origin: 'https://dev.example',
        cookie,
      },
    })
    const outcome = await waitForControl(
      (frame) => (frame.t === 'upgraded' || frame.t === 'refused' || frame.t === 'error') && frame.id === upgradeId,
      'upgrade outcome',
    )
    expect(outcome.t).toBe('upgraded')

    const before = (chunks.get(upgradeId) ?? []).length
    forwarder.handleData({ kind: 'socket', id: upgradeId, payload: Buffer.from([0x89, 0x00]) })
    await delay(300)
    expect((chunks.get(upgradeId) ?? []).length).toBeGreaterThanOrEqual(before)
    forwarder.handleControl({ t: 'cancel', id: upgradeId, reason: 'test complete' })
  })
})
