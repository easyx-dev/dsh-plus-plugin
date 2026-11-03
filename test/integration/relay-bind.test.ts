import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCheck } from '../helpers/check.ts'
import { nodeRequest } from '../helpers/node-http.ts'
import { runProcess } from '../helpers/process.ts'
import { relayAppPath, relayAvailable, startRelay, type RelayInstance } from '../helpers/relay.ts'

/**
 * relay 侧夹具：以已有管理员身份批准一个待批设备码后退出。
 * 路径须跟随 relay 的目录调整（services/device/*）与单认证模型（db/schema/admin-user）；
 * 旧的 services/tunnel/* 与 client-user 表已在 tunnel→device 重构中删除。
 */
const approveSource = "import { approveBind } from \"../src/services/device/device-bind.server.ts\";\nimport { db } from \"../src/db/index.ts\";\nimport { adminUser } from \"../src/db/schema/index.ts\";\n\nconst code = process.argv[2] ?? \"\";\n\nlet [user] = await db.select({ id: adminUser.id }).from(adminUser).limit(1);\nif (user === undefined) {\n\t[user] = await db\n\t\t.insert(adminUser)\n\t\t.values({\n\t\t\tusername: \"vitest-bind-client\",\n\t\t\temail: \"vitest-bind@example.invalid\",\n\t\t\tpasswordHash: \"not-used-by-test\",\n\t\t\tadminRoleIds: [],\n\t\t\tstatus: \"active\",\n\t\t})\n\t\t.returning({ id: adminUser.id });\n}\nif (user === undefined) {\n\tconsole.log(\"NOUSER\");\n\tprocess.exit(0);\n}\nconsole.log((await approveBind(code, user.id)) ? \"OK\" : \"FAIL\");\nprocess.exit(0);\n"

describe.skipIf(!relayAvailable())('device-code binding (step 2a)', () => {
  let relay: RelayInstance
  const approveScript = join(relayAppPath, 'scripts', '_vitest-approve.ts')

  beforeAll(async () => {
    relay = await startRelay({ seed: true })
  }, 120_000)
  afterAll(async () => {
    rmSync(approveScript, { force: true })
    await relay?.stop()
  })

  const post = (path: string, body: unknown) =>
    nodeRequest(relay.port, path, { host: relay.host, 'content-type': 'application/json' }, {
      method: 'POST',
      body: JSON.stringify(body),
    })

  it('issues a one-time code, waits for approval and dials with the key', async () => {
    const check = createCheck()

    const started = await post('/api/tunnel/bind/start', {
      deviceName: 'vitest-bind',
      platform: 'darwin',
      dshVersion: 'test',
    })
    const startBody = started.json as { code?: string; verifyPath?: string }
    check(started.status === 200 && typeof startBody.code === 'string' && startBody.code !== '', '设备码已签发', started.text.slice(0, 160))
    const code = startBody.code ?? ''
    const verifyPath = startBody.verifyPath ?? ''
    check(verifyPath.includes('/bind?code='), '授权页在根路径下', verifyPath)

    const page = await nodeRequest(relay.port, verifyPath, { host: relay.host })
    check([200, 302, 307].includes(page.status), '授权页可访问', String(page.status))
    check(!page.text.includes('设备码：'), '授权页不展示设备码明文')

    const enroll = await post('/api/tunnel/enroll', { code: 'irrelevant' })
    check([302, 404].includes(enroll.status), '注册码端点已删除', String(enroll.status))

    const pending = await post('/api/tunnel/bind/poll', { code })
    check((pending.json as { state?: string })?.state === 'pending', '未批准返回 pending', pending.text)

    writeFileSync(approveScript, approveSource)
    const approved = await runProcess('npx', ['tsx', 'scripts/_vitest-approve.ts', code], {
      cwd: relayAppPath,
      env: relay.env as NodeJS.ProcessEnv,
    })
    check(approved.stdout.includes('OK'), '管理员批准成功', approved.stdout.trim().slice(-80))

    const claimed = await post('/api/tunnel/bind/poll', { code })
    const claimedBody = claimed.json as { state?: string; deviceKey?: string }
    check(claimedBody.state === 'approved' && typeof claimedBody.deviceKey === 'string', '批准后领取到设备密钥')
    check((claimedBody.deviceKey ?? '').length > 20, '设备密钥长度合理', String(claimedBody.deviceKey?.length))

    const replay = await post('/api/tunnel/bind/poll', { code })
    check((replay.json as { state?: string })?.state === 'gone', '设备码一次性（重放返回 gone）', replay.text)

    // The credential must unlock the frp config: that is what proves the key is
    // usable end to end now that the custom tunnel endpoint is gone.
    const configResponse = await post('/api/tunnel/frp/config', {
      deviceKey: String(claimedBody.deviceKey),
    })
    const configBody = configResponse.json as { config?: string }
    check(
      typeof configBody.config === 'string' && configBody.config.includes('[[proxies]]'),
      '设备密钥可换取 frp 配置',
      String(configBody.config ?? '').slice(0, 60),
    )
    expect((claimedBody.deviceKey ?? '').length).toBeGreaterThan(20)
  }, 120_000)
})
