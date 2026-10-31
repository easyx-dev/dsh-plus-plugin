/**
 * Host-side routes backing the browser settings panel.
 *
 * The panel runs in the browser, but the device key must not: it is created by
 * the relay for this machine and belongs in DSH's credential store. So the
 * panel calls these local routes, and they do the relay-facing work and persist
 * the result.
 *
 * They are registered under `/dsh-plus/*`, which sits **outside** DSH's
 * Host/Origin API fence (that fence only guards `/api`) — the same property the
 * diagnostic probe relies on. Consequently these routes must not expose
 * sensitive data on their own: `state` returns only whether a key exists, the
 * configured relay URL, and the tunnel's connection phase — never the key itself.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { pollBind, relayHttpBase, startBind } from './bind.js'
import { readDeviceCredential, readStoredRelayUrl, storeDeviceCredential, clearDeviceCredential } from './enroll.js'
import type { TunnelState } from './tunnel.js'

/** Paths served to the settings panel. */
const STATE_PATH = '/dsh-plus/state'
const BIND_START_PATH = '/dsh-plus/bind/start'
const BIND_POLL_PATH = '/dsh-plus/bind/poll'
const UNBIND_PATH = '/dsh-plus/unbind'

/**
 * Everything the panel needs about the tunnel.
 *
 * @param state - the client's current state.
 * @param deniedReason - why the relay refused us, when it did.
 * @returns a JSON-safe summary.
 */
function describeTunnel(
  state: TunnelState | undefined,
  deniedReason: string | undefined,
): Record<string, unknown> {
  if (state === undefined) return { phase: 'idle' }
  if (state.phase === 'open') return { phase: 'open', framing: state.framing }
  if (state.phase === 'backoff') return { phase: 'offline', retryInMs: state.retryInMs }
  if (state.phase === 'connecting') return { phase: 'connecting' }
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

/** Read and parse a JSON request body, tolerating an empty body. */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  await new Promise<void>((resolve) => {
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    req.on('end', () => {
      resolve()
    })
  })
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (raw === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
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
  readonly currentState: () => { state: TunnelState | undefined; deniedReason: string | undefined }
  /** Reconnects immediately (used right after a key is bound). */
  readonly kick: () => void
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
  register(STATE_PATH, async (_req, res) => {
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
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' })
      return
    }
    const body = await readJsonBody(req)
    const relayUrl = stringField(body, 'relayUrl')
    if (relayUrl === undefined) {
      sendJson(res, 400, { error: 'missing_relay_url' })
      return
    }

    try {
      const pending = await startBind(relayUrl, { deviceName: deps.deviceName() })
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
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' })
      return
    }
    const body = await readJsonBody(req)
    const relayUrl = stringField(body, 'relayUrl')
    const code = stringField(body, 'code')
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
        // 用户点完授权会觉得「什么都没发生」。
        deps.kick()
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

  report(
    'WARNING settings routes are served outside the DSH Host/Origin fence ' +
      '(/dsh-plus/*); they expose binding state only, never a device key',
  )
}
