/**
 * 设置路由中「重新同步 frpc 配置」（`/dsh-plus/frpc/resync`）的行为。
 *
 * 这条路由存在的理由：frpc 配置模板由 **relay** 生成。插件原先只在「重新绑定」
 * 时才重拉模板，于是 relay 侧改了模板（代理命名、TLS 选项等）后，已绑定的机器
 * 会一直用旧配置运行——症状是「relay 修好了，目标机没变」。这里验证它确实能
 * 触发重拉，并且未绑定时给出可操作的原因而不是笼统 500。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import {
  registerSettingsRoutes,
  type SettingsRouteDeps,
} from '../../packages/remote/src/settings-routes.ts'

interface Captured {
  status: number
  body: Record<string, unknown>
}

/** Minimal request/response doubles: the handlers only read headers and write JSON. */
function makeReqRes(method = 'POST'): {
  req: IncomingMessage
  res: ServerResponse
  captured: Promise<Captured>
} {
  const req = { method, headers: {} } as unknown as IncomingMessage
  let settle: (value: Captured) => void
  const captured = new Promise<Captured>((resolve) => {
    settle = resolve
  })
  const res = {
    statusCode: 200,
    setHeader: () => res,
    end: (payload?: string) => {
      settle({
        status: (res as unknown as { statusCode: number }).statusCode,
        body: payload === undefined || payload === '' ? {} : (JSON.parse(payload) as Record<string, unknown>),
      })
    },
    writeHead: (code: number) => {
      ;(res as unknown as { statusCode: number }).statusCode = code
      return res
    },
  } as unknown as ServerResponse
  return { req, res, captured }
}

/** Stored device record, shaped as `readDeviceCredential` expects. */
const STORED_DEVICE = {
  kind: 'grant',
  payload: { version: 1, deviceId: 'dev-1', deviceKey: 'key-1', relayUrl: 'http://127.0.0.1:7788' },
}

/** Build a context whose routes are reachable by path, plus a no-op fence. */
function makeCtx(bound = false): {
  ctx: Context
  routes: Map<string, (req: IncomingMessage, res: ServerResponse) => void | Promise<void>>
} {
  const routes = new Map<string, (req: IncomingMessage, res: ServerResponse) => void | Promise<void>>()
  const ctx = {
    // Fence passes: no rejection means the caller is trusted for this probe.
    connection: { requestRejection: () => undefined },
    // Credential store: `bound` decides whether resync should proceed.
    credentials: {
      readRecord: async () => (bound ? STORED_DEVICE : undefined),
    },
    effect: (fn: () => unknown) => {
      fn()
    },
    webServer: {
      register: ({ path, handler }: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void> }) => {
        routes.set(path, handler)
        return () => {}
      },
    },
  }
  // The double implements only what these handlers touch; the cast is the seam.
  return { ctx: ctx as unknown as Context, routes }
}

function makeDeps(overrides: Partial<SettingsRouteDeps> = {}): SettingsRouteDeps & { kicks: number } {
  const state = { kicks: 0 }
  const deps = {
    currentRelayUrl: () => '',
    currentState: () => ({ state: undefined, deniedReason: undefined }),
    kick: async () => {
      state.kicks += 1
    },
    disconnect: () => {},
    deviceName: () => 'test',
    ...overrides,
  }
  Object.defineProperty(deps, 'kicks', { get: () => state.kicks })
  return deps as SettingsRouteDeps & { kicks: number }
}

const RESYNC = '/dsh-plus/frpc/resync'

describe('settings route: frpc resync', () => {
  it('已绑定时触发一次 kick（重拉配置 + 重启 frpc）', async () => {
    const { ctx, routes } = makeCtx(true)
    const deps = makeDeps()
    registerSettingsRoutes(ctx, () => {}, deps)

    const handler = routes.get(RESYNC)
    expect(handler).toBeDefined()

    const { req, res, captured } = makeReqRes()
    await handler?.(req, res)
    const result = await captured

    expect(result.status).toBe(200)
    expect(result.body.ok).toBe(true)
    // 关键：确实调用了 kick —— 它才是「重拉模板 + reconfigure」的入口。
    expect(deps.kicks).toBe(1)
  })

  it('未绑定时返回 409 not_bound（可操作的原因，不是 500）', async () => {
    const { ctx, routes } = makeCtx(false)
    const deps = makeDeps()
    registerSettingsRoutes(ctx, () => {}, deps)
    const handler = routes.get(RESYNC)
    const { req, res, captured } = makeReqRes()
    await handler?.(req, res)
    const result = await captured
    expect(result.status).toBe(409)
    expect(result.body.error).toBe('not_bound')
    // 没绑定时不应去动 frpc。
    expect(deps.kicks).toBe(0)
  })

  it('只接受 POST', async () => {
    const { ctx, routes } = makeCtx(true)
    registerSettingsRoutes(ctx, () => {}, makeDeps())
    const handler = routes.get(RESYNC)
    const { req, res, captured } = makeReqRes('GET')
    await handler?.(req, res)
    const result = await captured
    expect(result.status).toBe(405)
  })

  it('注册了 resync 路径', () => {
    const { ctx, routes } = makeCtx()
    registerSettingsRoutes(ctx, () => {}, makeDeps())
    expect(routes.has(RESYNC)).toBe(true)
  })
})
