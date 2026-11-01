import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket as WebSocketClient, type RawData } from 'ws'
import { createCheck } from '../helpers/check.ts'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'
import { connectTunnel } from '../helpers/relay-plugin.ts'
import { relayAvailable, startRelay, type RelayInstance } from '../helpers/relay.ts'
import { delay } from '../helpers/time.ts'

describe.skipIf(!relayAvailable() || !dshAvailable())('relay WebSocket mux (step 2a)', () => {
  let relay: RelayInstance
  let dsh: DshInstance
  beforeAll(async () => {
    relay = await startRelay({ seed: true })
    dsh = await startDsh({ plugin: false })
  }, 120_000)
  afterAll(async () => {
    await dsh?.stop()
    await relay?.stop()
  })

  const mount = () => '/d/' + String(relay.seed?.deviceId) + '/'

  interface MuxOutcome {
    socket: WebSocketClient
    opened: boolean
    error?: string
    closed?: string
    messages: string[]
  }

  function openBrowserMux(cookie: string): Promise<MuxOutcome> {
    return new Promise((resolve) => {
      const socket = new WebSocketClient(relay.url.replace(/^http/u, 'ws') + mount() + 'api/remote.mux', {
        headers: { host: relay.host, ...(cookie === '' ? {} : { cookie }) },
      })
      const outcome: MuxOutcome = { socket, opened: false, messages: [] }
      socket.on('open', () => {
        outcome.opened = true
        resolve(outcome)
      })
      socket.on('error', (error) => {
        outcome.error = error.message
        resolve(outcome)
      })
      socket.on('close', (code, reason) => {
        outcome.closed = String(code) + ' ' + String(reason)
        resolve(outcome)
      })
      socket.on('unexpected-response', (_request, response) => {
        outcome.error = 'HTTP ' + String(response.statusCode)
        resolve(outcome)
      })
      socket.on('message', (data: RawData) => {
        outcome.messages.push(String(data))
      })
      setTimeout(() => resolve(outcome), 6_000)
    })
  }

  it('rejects unauthenticated upgrades and accepts only the relay session', async () => {
    const check = createCheck()
    const tunnel = await connectTunnel({
      relayUrl: relay.url,
      dshPort: dsh.port,
      deviceKey: String(relay.seed?.deviceKey),
      token: dsh.token,
    })
    check(tunnel.framing === 'hybrid', '插件已接入 relay')

    const anonymous = await openBrowserMux('')
    check(!anonymous.opened, '无 Cookie 的 mux 升级未打开', anonymous.error ?? anonymous.closed ?? '')
    anonymous.socket.close()

    const direct = await new Promise<{ opened: boolean; detail: string }>((resolve) => {
      const socket = new WebSocketClient('ws://127.0.0.1:' + String(dsh.port) + '/api/remote.mux', {
        headers: { host: relay.host, connection: 'Upgrade', upgrade: 'websocket' },
      })
      socket.on('open', () => resolve({ opened: true, detail: '' }))
      socket.on('unexpected-response', (_request, response) => resolve({ opened: false, detail: 'HTTP ' + String(response.statusCode) }))
      socket.on('error', (error) => resolve({ opened: false, detail: error.message }))
      setTimeout(() => resolve({ opened: false, detail: 'timeout' }), 4_000)
    })
    check(!direct.opened, '无凭据直连 DSH 的 mux 被拒（对照组）', direct.detail)

    const browser = await openBrowserMux(String(relay.seed?.adminCookie))
    check(browser.opened, 'mux 升级成功（relay 注入了自持的 DSH cookie）', browser.error ?? browser.closed ?? 'timeout')
    if (browser.opened) {
      // 这里刻意不构造 mux 业务报文：那是 DSH 的私有协议，写死一份只会随 DSH
      // 版本腐烂（曾经用 {type:'open',endpoint:'remoteAccess/follow'} 断言，
      // 新版 DSH 直接以 1008 回绝）。这里只断言隧道自己的不变量——升级后的
      // 套接字必须跨过 relay 的 15 秒协商超时仍然保持打开；逐字节的双向存活
      // 由 relay 的单测 app/src/tunnel/__tests__/session.test.ts 精确覆盖。
      await delay(16_000)
      check(
        browser.closed === undefined,
        '跨过协商超时后套接字仍保持打开',
        browser.closed ?? 'open',
      )
      browser.socket.close()
    }
    tunnel.close()
  })
})
