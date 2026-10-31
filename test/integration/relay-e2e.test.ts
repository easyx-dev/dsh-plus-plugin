import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCheck } from '../helpers/check.ts'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'
import { nodeRequest } from '../helpers/node-http.ts'
import { connectTunnel } from '../helpers/relay-plugin.ts'
import { relayAvailable, startRelay, type RelayInstance } from '../helpers/relay.ts'

describe.skipIf(!relayAvailable() || !dshAvailable())('relay end-to-end (step 2a)', () => {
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
  const viaRelay = (path: string, cookie = String(relay.seed?.adminCookie ?? '')) =>
    nodeRequest(relay.port, path, { host: relay.host, ...(cookie === '' ? {} : { cookie }) })

  it('rejects an unauthenticated tunnel and accepts the real device key', async () => {
    await expect(
      connectTunnel({
        relayUrl: relay.url,
        dshPort: dsh.port,
        deviceKey: 'wrong-key',
        token: dsh.token,
      }),
    ).rejects.toBeTruthy()

    const tunnel = await connectTunnel({
      relayUrl: relay.url,
      dshPort: dsh.port,
      deviceKey: String(relay.seed?.deviceKey),
      token: dsh.token,
    })
    expect(tunnel.framing).toBe('hybrid')
    tunnel.close()
  })

  it('serves the relay portal at the root and redirects the device path to login', async () => {
    const check = createCheck()
    const root = await viaRelay('/', '')
    check(root.status === 200, '未登录访问根路径落到 relay 门户', String(root.status))
    const anonymous = await viaRelay(mount(), '')
    check(anonymous.status === 302, '未登录访问设备路径被 302', String(anonymous.status))
    const location = String(anonymous.headers.location ?? '')
    check(location.includes('/login') && location.includes('redirect='), '重定向指向客户端登录页并保留目的地', location)
  })

  it('forwards an authenticated browser request to DSH and keeps its cookie private', async () => {
    const check = createCheck()
    const tunnel = await connectTunnel({
      relayUrl: relay.url,
      dshPort: dsh.port,
      deviceKey: String(relay.seed?.deviceKey),
      token: dsh.token,
    })
    const root = await viaRelay(mount())
    check(root.status === 200, '只带 relay 登录态即可访问 DSH', String(root.status))
    check(root.text.length > 0, '响应体经隧道回传')
    check(root.text.includes('<base href='), '响应是 DSH 的文档')
    const setCookie = root.headers['set-cookie'] ?? []
    const leaked = (Array.isArray(setCookie) ? setCookie : [setCookie]).filter((one) => one.startsWith('dsh-auth-'))
    check(leaked.length === 0, '响应未泄漏 dsh-auth cookie', String(leaked.length))

    const asset = await viaRelay(mount() + 'manifest.webmanifest')
    check(asset.status === 200, '设备前缀下的资源可达（前缀被正确剥离）', String(asset.status))

    const bare = await viaRelay('/d/' + String(relay.seed?.deviceId))
    check(bare.status === 302 && String(bare.headers.location ?? '').endsWith(mount()), '裸前缀被 302 到带尾斜杠形式')
    const unknown = await viaRelay('/d/00000000-0000-0000-0000-000000000000/')
    check(unknown.status === 404, '不存在的设备返回 404', String(unknown.status))
    tunnel.close()
  })
})
