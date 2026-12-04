/**
 * Host-side routes backing the browser settings panel.
 *
 * The panel runs in the browser, but the device key must not: it is created by
 * the relay for this machine and belongs in DSH's credential store. So the
 * panel calls these local routes, and they do the relay-facing work and persist
 * the result.
 *
 * They are registered under `/dsh-plus/*` via `ctx.webServer.register`, which
 * sits **outside** DSH's `/api` fence: the web server matches by path only and
 * never calls `connection.admit()`. That is dangerous for a route with side
 * effects, so every handler re-applies the same fence itself through
 * `ctx.connection.requestRejection()` — Host trust (loopback / `trustedHosts`),
 * `Sec-Fetch-Site` and same-authority `Origin` — and requires the caller to hold
 * the browser session cookie.
 *
 * Without that guard a page the operator merely *visits* can reach these routes
 * (a DNS-rebinding host resolves to 127.0.0.1 while `Host` still names the
 * attacker), which is enough to point the tunnel at an attacker's relay and hand
 * it this machine's launch token.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
// Type-only 且承重：该声明文件携带 `declare module '@deepseek-ai/cordis'`
// 增强，为 ctx 补上 `webServer`。原先这里靠 index.ts 先导入它才能编译，
// 因此本文件单独被 tsc 覆盖时（如 tsconfig.test.json）会报
// "Property 'webServer' does not exist"。显式导入让文件自洽。
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
// Type-only, and load-bearing for the same reason: this declaration file carries
// the `declare module '@deepseek-ai/cordis'` augmentation that adds
// `ctx.connection` (used by `fence()` below). Without it this file only compiles
// when something else in the same program happens to import the package first.
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import { pollBind, relayHttpBase, startBind } from './bind.js'
import {
  clearDeviceCredential,
  readDeviceCredential,
  readStoredRelayUrl,
  resolveInstallationId,
  storeDeviceCredential,
} from './enroll.js'
import type { FrpcState } from './frpc-supervisor.js'

/** Upper bound for a settings request body; the panel only sends a URL and a code. */
const MAX_BODY_BYTES = 64 * 1024

/** Paths served to the settings panel. */
const STATE_PATH = '/dsh-plus/state'
const BIND_START_PATH = '/dsh-plus/bind/start'
const BIND_POLL_PATH = '/dsh-plus/bind/poll'
const UNBIND_PATH = '/dsh-plus/unbind'
const RESYNC_PATH = '/dsh-plus/frpc/resync'

/**
 * Everything the panel needs about the tunnel.
 *
 * The panel's vocabulary is kept stable across data-plane changes: it asks
 * "is the tunnel up?", not "which process supervises it". So `running` maps to
 * `open` and `restarting` maps to `offline` with a retry hint.
 *
 * @param state - the supervisor's current state.
 * @param deniedReason - why the relay refused us, when it did.
 * @returns a JSON-safe summary.
 */
function describeTunnel(
  state: FrpcState | undefined,
  deniedReason: string | undefined,
): Record<string, unknown> {
  if (state === undefined) return { phase: 'idle' }
  if (state.phase === 'running') return { phase: 'open' }
  if (state.phase === 'restarting')
    return { phase: 'offline', retryInMs: state.retryInMs }
  if (state.phase === 'stopped') return { phase: 'idle' }
  return { phase: 'idle', ...(deniedReason === undefined ? {} : { deniedReason }) }
}

/** Write one JSON response. */
function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    // These responses depend on local credential state and must never be cached.
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

/** A refused body carries the status the caller must answer with. */
type BodyResult =
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | { readonly ok: false; readonly status: 413 | 415 }

/**
 * Read and parse a JSON request body, tolerating an empty body.
 *
 * Two bounds are enforced here rather than upstream because these routes bypass
 * the Connection carrier: a body larger than {@link MAX_BODY_BYTES} is refused
 * (an unauthenticated caller would otherwise be able to buffer unbounded
 * memory), and a body declared as anything other than JSON is refused so a
 * cross-site simple request (`text/plain`, no preflight) cannot reach the
 * handlers even if the fence were misconfigured.
 *
 * @param req - the incoming request.
 * @returns the parsed object, or the status to reject it with.
 */
async function readJsonBody(req: IncomingMessage): Promise<BodyResult> {
  const declared = (req.headers['content-type'] ?? '').split(';', 1)[0] ?? ''
  const type = declared.trim().toLowerCase()
  if (type !== '' && type !== 'application/json') {
    // 先把请求体读掉再回绝，避免连接因未消费的 body 被重置。
    req.resume()
    return { ok: false, status: 415 }
  }

  const chunks: Buffer[] = []
  let size = 0
  let overflowed = false
  await new Promise<void>((resolve) => {
    req.on('data', (chunk: Buffer | string) => {
      if (overflowed) return
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += bytes.byteLength
      if (size > MAX_BODY_BYTES) {
        overflowed = true
        chunks.length = 0
        return
      }
      chunks.push(bytes)
    })
    req.on('end', () => {
      resolve()
    })
  })
  if (overflowed) return { ok: false, status: 413 }

  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (raw === '') return { ok: true, body: {} }
  try {
    const parsed: unknown = JSON.parse(raw)
    return {
      ok: true,
      body: parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {},
    }
  } catch {
    return { ok: true, body: {} }
  }
}

/**
 * Apply DSH's own Host/Origin fence plus browser authentication to one request.
 *
 * These routes live under `/dsh-plus/*` and are therefore not covered by the
 * `/api` carrier, but the operator's browser is already authenticated for the
 * GUI itself — so requiring the same admission costs nothing and closes the
 * cross-site hole described at the top of this file.
 *
 * @param ctx - plugin context carrying the `connection` service.
 * @param req - the incoming request (its headers carry Host/Origin/Cookie).
 * @param res - response used to report the refusal.
 * @returns whether the handler may proceed.
 */
function fence(ctx: Context, req: IncomingMessage, res: ServerResponse): boolean {
  const rejection = ctx.connection.requestRejection({ headers: req.headers })
  if (rejection === undefined) return true
  sendJson(res, rejection, {
    error: rejection === 403 ? 'untrusted_authority' : 'unauthorized',
  })
  return false
}

/** Read a string field, or undefined when absent/blank/not a string. */
function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key]
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/** What the panel needs from the host half, beyond the credential store. */
export interface SettingsRouteDeps {
  /** Reads the relay URL this process is configured with. */
  readonly currentRelayUrl: () => string
  /** Reads the tunnel client's current state, when one is running. */
  readonly currentState: () => { state: FrpcState | undefined; deniedReason: string | undefined }
  /**
   * Reconnects immediately, or starts the tunnel when one is not running yet.
   *
   * Used right after a key is bound: on a fresh deployment activation found no
   * relay URL and therefore never created a client.
   */
  readonly kick: () => void | Promise<void>
  /** Drops the running tunnel (used when the operator unbinds). */
  readonly disconnect: () => void
  /** Display name reported to the relay, so the approval page is recognisable. */
  readonly deviceName: () => string
}

/**
 * Register the settings-panel routes.
 *
 * @param ctx - Plugin context carrying the `webServer` service.
 * @param report - Diagnostic sink (one line per event, surfaced by the launcher).
 * @param deps - callbacks into the running tunnel and configuration.
 */
export function registerSettingsRoutes(
  ctx: Context,
  report: (message: string) => void,
  deps: SettingsRouteDeps,
): void {
  const register = (
    path: string,
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
  ): void => {
    ctx.effect(
      () => ctx.webServer.register({ kind: 'exact', path, handler }),
      `dsh-plus/remote: settings route ${path}`,
    )
  }

  // Current configuration, for the panel to render on open. Deliberately
  // reports only whether a device key is stored — never the key, and never any
  // relay-side credential (there is none on this side).
  register(STATE_PATH, async (req, res) => {
    if (!fence(ctx, req, res)) return
    const stored = await readDeviceCredential(ctx)
    // 配置里没写 relayUrl 时回退到凭据库里记下的那个：用户可能只用设置页绑定过，
    // 面板重开时必须还能看到「连的是哪个 relay」，否则会以为配置丢了。
    const configured = deps.currentRelayUrl()
    const relayUrl =
      configured !== '' ? configured : ((await readStoredRelayUrl(ctx)) ?? '')
    const { state, deniedReason } = deps.currentState()
    sendJson(res, 200, {
      relayUrl,
      bound: stored !== undefined,
      // 只回设备 id，不回密钥——密钥不出主机进程。
      ...(stored === undefined ? {} : { deviceId: stored.deviceId }),
      tunnel: describeTunnel(state, deniedReason),
    })
  })

  register(BIND_START_PATH, async (req, res) => {
    if (!fence(ctx, req, res)) return
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' })
      return
    }
    const parsed = await readJsonBody(req)
    if (!parsed.ok) {
      sendJson(res, parsed.status, {
        error: parsed.status === 413 ? 'body_too_large' : 'unsupported_media_type',
      })
      return
    }
    const relayUrl = stringField(parsed.body, 'relayUrl')
    if (relayUrl === undefined) {
      sendJson(res, 400, { error: 'missing_relay_url' })
      return
    }

    try {
      // 带上安装标识，让同一台机器的重绑复用原设备（/d/<id>/ 地址稳定、
      // 管理端不会堆出同名幽灵设备）。取值失败不应阻断绑定，因此单独兜底。
      const installationId = await resolveInstallationId(ctx).catch(() => undefined)
      const pending = await startBind(relayUrl, {
        deviceName: deps.deviceName(),
        ...(installationId === undefined ? {} : { installationId }),
      })
      // The browser needs an absolute http(s) URL: the configured `relayUrl` is a
      // `ws(s)://` tunnel endpoint it cannot open, and the approval page sits
      // under the relay's admin base prefix, which the relay reports as a path.
      const verifyUrl = new URL(pending.verifyPath, relayHttpBase(relayUrl)).href
      report(`binding started; open ${verifyUrl} on the relay to approve`)
      sendJson(res, 200, { ...pending, verifyUrl })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      report(`binding could not start: ${message}`)
      sendJson(res, 502, { error: 'relay_unreachable', message })
    }
  })

  register(BIND_POLL_PATH, async (req, res) => {
    if (!fence(ctx, req, res)) return
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' })
      return
    }
    const parsed = await readJsonBody(req)
    if (!parsed.ok) {
      sendJson(res, parsed.status, {
        error: parsed.status === 413 ? 'body_too_large' : 'unsupported_media_type',
      })
      return
    }
    const relayUrl = stringField(parsed.body, 'relayUrl')
    const code = stringField(parsed.body, 'code')
    if (relayUrl === undefined || code === undefined) {
      sendJson(res, 400, { error: 'missing_parameters' })
      return
    }

    try {
      const result = await pollBind(relayUrl, code)
      if (result.state === 'approved') {
        // Persist here, in the host process: the key never reaches the browser.
        // The relay URL is stored alongside so a later restart can dial without
        // the operator ever editing the config file.
        await storeDeviceCredential(ctx, result.deviceId, result.deviceKey, relayUrl)
        report(`bound to device ${result.deviceId}; the key is now in DSH's credential store`)
        // 绑定成功立刻重拨：否则要等下一次退避重试（最长 30s），
        // 用户点完授权会觉得「什么都没发生」。首次绑定时隧道客户端还没创建，
        // kick 会在这一步把它拉起来。
        // 启动失败不应把「已成功写入密钥」的绑定报成失败，只记诊断。
        try {
          await deps.kick()
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          report(`tunnel start after binding failed: ${message}`)
        }
      }
      // Respond without the key even on approval — the host owns it.
      sendJson(res, 200, { state: result.state })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      report(`binding poll failed: ${message}`)
      sendJson(res, 502, { error: 'relay_unreachable', message })
    }
  })

  // 解除绑定：只清本机凭据并停隧道。relay 上的设备记录与归属不动——
  // 「本机不再拨号」与「relay 吊销设备」是两件事，后者在 relay 管理端做。
  register(UNBIND_PATH, async (req, res) => {
    if (!fence(ctx, req, res)) return
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' })
      return
    }
    try {
      await clearDeviceCredential(ctx)
      deps.disconnect()
      report('device credential cleared; the tunnel is stopped on this machine')
      sendJson(res, 200, { ok: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      report(`unbind failed: ${message}`)
      sendJson(res, 500, { error: 'unbind_failed', message })
    }
  })

  // 重新拉取 relay 下发的 frpc 配置模板并重启 frpc。
  //
  // 存在的理由：配置模板由 **relay** 生成（代理名、虚拟域名、token、tcpMux 等），
  // 插件原先只在「重新绑定」时才会重拉。于是 relay 升级后改了模板，已绑定的机器
  // 会一直用旧配置运行，且没有任何入口更新它——症状是「relay 修好了，目标机没变」。
  //
  // 这里不加新的权限面：复用与其它设置路由相同的 fence（Host/Origin 栅栏 +
  // 浏览器认证），只接受 POST，且不回传任何密钥。
  register(RESYNC_PATH, async (req, res) => {
    if (!fence(ctx, req, res)) return
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' })
      return
    }
    try {
      // 未绑定时没有密钥可取，重拉必然失败；直接给出可操作的原因，
      // 而不是让面板看到一个笼统的 500。
      const stored = await readDeviceCredential(ctx)
      if (stored === undefined) {
        sendJson(res, 409, { error: 'not_bound' })
        return
      }
      await deps.kick()
      report('frpc config re-fetched from the relay; supervisor restarted')
      sendJson(res, 200, { ok: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      report(`resync failed: ${message}`)
      sendJson(res, 500, { error: 'resync_failed', message })
    }
  })
  report(
    'settings routes are registered outside the /api carrier and re-apply the ' +
      'Host/Origin fence plus browser authentication per request',
  )
}
