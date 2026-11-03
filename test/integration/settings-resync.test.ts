/**
 * `/dsh-plus/frpc/resync` 的端到端行为。
 *
 * 这条路由解决一个真实问题：frpc 配置模板由 relay 生成，插件原先只在「重新绑定」
 * 时才重拉。于是 relay 侧改了模板（本次是 tcpMux / TLS 选项）后，已绑定的机器会
 * 一直用旧配置运行——现象是「relay 修好了，目标机没变」，只能重启 DSH 才能恢复。
 *
 * ## 这里只能验到栅栏，验不到成功路径
 *
 * settings 路由挂在 `/dsh-plus/*` 且**刻意**不像诊断路由那样豁免栅栏——它们必须
 * 经过浏览器认证（见 settings-routes.ts 的说明）。测试进程没有 DSH 的浏览器凭据，
 * 因此任何请求都会先被 401 拦下，走不到方法检查与凭据读取。
 *
 * 所以本文件断言的是「栅栏在、路由已注册」；「已绑定时返回 200 且触发 kick」由
 * test/unit/settings-resync.test.ts 用桩覆盖。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'
import { nodeRequest } from '../helpers/node-http.ts'

describe.skipIf(!dshAvailable())('settings route: frpc resync', () => {
  let dsh: DshInstance
  beforeAll(async () => {
    dsh = await startDsh({ trustedHosts: ['dev.example'] })
  }, 90_000)
  afterAll(async () => {
    await dsh?.stop()
  })

  it('路由已注册：请求被栅栏处理（401）而不是 404', async () => {
    const response = await nodeRequest(
      dsh.port,
      '/dsh-plus/frpc/resync',
      { host: 'dev.example', origin: 'https://dev.example' },
      { method: 'POST' },
    )
    // 404 说明路由没注册；401 说明已注册且被认证栅栏拦下（无浏览器凭据）。
    expect(response.status).not.toBe(404)
    expect(response.status).toBe(401)
  })

  it('不可信 authority 同样被拒（Host/Origin 栅栏生效）', async () => {
    const response = await nodeRequest(
      dsh.port,
      '/dsh-plus/frpc/resync',
      { host: 'evil.example', origin: 'https://evil.example' },
      { method: 'POST' },
    )
    expect([401, 403]).toContain(response.status)
  })

  it('与已有的 state 路由行为一致（同一套栅栏）', async () => {
    const state = await nodeRequest(dsh.port, '/dsh-plus/state', {
      host: 'dev.example',
      origin: 'https://dev.example',
    })
    const resync = await nodeRequest(
      dsh.port,
      '/dsh-plus/frpc/resync',
      { host: 'dev.example', origin: 'https://dev.example' },
      { method: 'POST' },
    )
    // 两者都应在缺凭据时被同样拦下——resync 没有引入新的权限面。
    expect(resync.status).toBe(state.status)
  })
})
