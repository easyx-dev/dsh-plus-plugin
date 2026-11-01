import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCheck } from '../helpers/check.ts'
import { nodeRequest } from '../helpers/node-http.ts'
import { relayAvailable, runRelayScript, startRelay, type RelayInstance } from '../helpers/relay.ts'

describe.skipIf(!relayAvailable())('relay transport hardening (step 2c)', () => {
  let relay: RelayInstance
  let deviceId = ''
  let cookie = ''

  const adminHost = 'relay.example.com'
  const tunnelHost = 'dev.example.com'
  const unknownHost = 'random.example'

  beforeAll(async () => {
    relay = await startRelay({
      migrate: true,
      seed: true,
      env: { RELAY_PUBLIC_ORIGIN: 'https://' + adminHost },
    })
    const deviceSeedPath = join(relay.work, 'device.json')
    await runRelayScript(relay.env, 'scripts/e2e-device-seed.ts', [deviceSeedPath])
    const deviceSeed = JSON.parse(readFileSync(deviceSeedPath, 'utf8')) as { id: string }
    deviceId = deviceSeed.id
    cookie = String(relay.seed?.adminCookie ?? '')
  }, 120_000)
  afterAll(async () => {
    await relay?.stop()
  })

  const req = (host: string, xfp: string, path: string, withCookie = false) =>
    nodeRequest(relay.port, path, {
      host,
      'x-forwarded-proto': xfp,
      ...(withCookie ? { cookie } : {}),
    })

  it('enforces HTTPS, exempts health, classifies by path and keeps offline semantics', async () => {
    const check = createCheck()

    check((await req(adminHost, 'http', '/')).status === 301, '明文访问根路径被 301 重定向')
    check((await req(adminHost, 'http', '/admin/login')).status === 301, '明文访问管理端被 301 重定向')
    check((await req('relay.local', 'http', '/health')).status === 200, '健康检查即使明文也放行')

    check((await req(adminHost, 'https', '/')).status === 200, 'relay 门户首页可访问')
    check((await req(unknownHost, 'https', '/admin/login')).status === 200, '任何 Host 都能到达管理端登录页')
    // 兼容层已随单域名模型删除：旧前缀现在与任何未知路径同待遇——404。
    // （带尾斜杠时只会命中 TanStack 通用的「去掉尾斜杠」307，那对 /nope/ 也一样。）
    check((await req(unknownHost, 'https', '/dsh_relay')).status === 404, '旧前缀已删除（404）')
    check((await req(unknownHost, 'https', '/dsh_relay/health')).status === 404, '旧前缀下的路径同样 404')
    check((await req(tunnelHost, 'https', '/d/' + deviceId + '/')).status === 302, '未登录访问设备路径被重定向到登录')

    check((await req(tunnelHost, 'https', '/d/' + deviceId + '/', true)).status === 503, '已注册但离线得到 503')
    check((await req(tunnelHost, 'https', '/d/00000000-0000-0000-0000-000000000000/', true)).status === 404, '不存在的设备得到 404')
    check((await req(tunnelHost, 'https', '/d/' + deviceId, true)).status === 302, '裸设备前缀被重定向到带斜杠形式')
    check((await req(tunnelHost, 'https', '/api/tunnel/bind/start')).status === 405, 'relay 自有端点未被转发')
    const enroll = await req(tunnelHost, 'https', '/api/tunnel/enroll')
    check([302, 404].includes(enroll.status), '注册码端点已删除', String(enroll.status))
    expect(deviceId).not.toBe('')
  })
})
