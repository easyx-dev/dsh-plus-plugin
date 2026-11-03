/**
 * Device-code binding against the relay.
 *
 * ## Why a device code instead of the relay password
 *
 * This code runs on the *target* machine. Asking the operator for their relay
 * account here would mean the password passes through this process and its
 * request body — so a compromised target leaks the relay account itself.
 *
 * The device-code flow keeps the password in the relay's own web page: this
 * side asks for a short-lived, single-device code, the operator approves it
 * while signed in on the relay, and this side then receives only the device key
 * it needs. Same shape as `gh auth login`.
 *
 * The host half owns the two relay-facing calls and the polling loop, so the
 * browser panel never holds a credential of any kind.
 */

/** 允许出现在 relay 地址里的协议：只要能派生出 http(s) 与 ws(s) 即可。 */
const RELAY_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])

/**
 * 校验并规整操作员填写的 relay 地址。
 *
 * ## 为什么只做形状校验，不封内网地址
 *
 * 这个值来自设置面板，而面板现在已经过 DSH 的 Host/Origin 栅栏与浏览器认证
 * （见 `settings-routes.ts` 的 `fence()`），所以它不再是"匿名可达的 SSRF"。
 * 反过来说，**本地开发就是把 relay 跑在 `http://127.0.0.1:7788`**，
 * 封掉 loopback 会直接把开发流程打断。因此这里只拒绝形状明显不合法的输入：
 * 非绝对 URL、非 http(s)/ws(s) 协议、URL 里夹带凭据（那会把用户名密码写进
 * 凭据库与日志）。
 *
 * @param relayUrl - 操作员填写的地址。
 * @returns 去掉首尾空白后的原值。
 * @throws 当地址不是可用形状时抛出，消息直接展示给面板。
 */
export function assertRelayUrl(relayUrl: string): string {
  const trimmed = relayUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`relay URL is not an absolute URL: ${trimmed}`)
  }
  if (!RELAY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`relay URL must use http(s) or ws(s), got ${parsed.protocol}`)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('relay URL must not embed credentials')
  }
  return trimmed
}

/** A relay endpoint base derived from the configured relay URL (`ws(s)` → `http(s)`). */
export function relayHttpBase(relayUrl: string): string {
	return relayUrl.trim().replace(/^ws:/u, 'http:').replace(/^wss:/u, 'https:').replace(/\/+$/u, '')
}

/**
 * The tunnel endpoint to dial, derived from the operator-entered relay URL.
 *
 * The settings panel has one input for two purposes: the HTTP base used by the
 * device-code flow, and the WebSocket endpoint dialed by the tunnel. An operator
 * reasonably types the site root (`http://127.0.0.1:7788`), which the bind flow
 * accepts but a raw `WebSocket` cannot use — it would dial the root path and
 * fail the handshake forever. Normalize here so both spellings work:
 *
 * - `http(s)` → `ws(s)`
 * - a root path (empty or `/`) → `/tunnel`
 * - a full endpoint (`…/tunnel`) is left untouched
 *
 * @param relayUrl - the configured or stored relay URL.
 * @returns the endpoint to hand to `WebSocket`.
 */
export function relayTunnelUrl(relayUrl: string): string {
	const trimmed = relayUrl.trim()
	try {
		const url = new URL(trimmed)
		if (url.protocol === 'http:') url.protocol = 'ws:'
		else if (url.protocol === 'https:') url.protocol = 'wss:'
		if (url.pathname === '' || url.pathname === '/') url.pathname = '/tunnel'
		url.hash = ''
		return url.toString()
	} catch {
		// Not a parseable absolute URL: hand it over unchanged so the dial error
		// names exactly what the operator typed.
		return trimmed
	}
}

/** Identity reported when starting a bind, shown to the operator for recognition. */
export interface BindIdentity {
  readonly deviceName?: string
  readonly platform?: string
  readonly dshVersion?: string
  /**
   * 本机安装标识（见 `resolveInstallationId`）。
   *
   * relay 据此判断「这台机器之前绑定过，应复用原设备」，从而让 `/d/<id>/`
   * 地址在重绑后保持稳定。缺省时退化为一律新建设备。
   */
  readonly installationId?: string
}

/** A binding that the operator has yet to approve. */
export interface PendingBind {
  /** The code shown to the operator; also the polling credential. */
  readonly code: string
  /** Relay-relative path the operator opens to approve. */
  readonly verifyPath: string
  /** Expiry, as reported by the relay. */
  readonly expiresAt: string
}

/**
 * Result of one poll.
 *
 * `gone` is terminal: the code expired, was already claimed, or never existed.
 * The caller should start a new bind rather than keep polling.
 */
export type BindPoll =
  | { readonly state: 'pending' }
  | { readonly state: 'gone' }
  | { readonly state: 'approved'; readonly deviceId: string; readonly deviceKey: string; readonly name: string }

/**
 * Ask the relay for a device code.
 *
 * @param relayUrl - Configured relay URL (`ws(s)://` or `http(s)://`).
 * @param identity - Display-only facts that help the operator recognise the machine.
 * @returns The pending binding.
 * @throws When the relay rejects the request.
 */
export async function startBind(
  relayUrl: string,
  identity: BindIdentity,
): Promise<PendingBind> {
  const endpoint = new URL('/api/tunnel/bind/start', relayHttpBase(assertRelayUrl(relayUrl)))
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...(identity.deviceName === undefined ? {} : { deviceName: identity.deviceName }),
      platform: identity.platform ?? process.platform,
      ...(identity.dshVersion === undefined ? {} : { dshVersion: identity.dshVersion }),
      ...(identity.installationId === undefined
        ? {}
        : { installationId: identity.installationId }),
    }),
    signal: AbortSignal.timeout(20_000),
  })

  if (!response.ok) {
    throw new Error(`relay refused to start binding: HTTP ${String(response.status)}`)
  }

  const body = (await response.json()) as Partial<PendingBind>
  if (typeof body.code !== 'string' || typeof body.verifyPath !== 'string') {
    throw new Error('relay returned an unexpected binding response')
  }
  return {
    code: body.code,
    verifyPath: body.verifyPath,
    expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : '',
  }
}

/**
 * Poll a pending binding once.
 *
 * @param relayUrl - Configured relay URL.
 * @param code - The device code from {@link startBind}.
 * @returns The binding state; `approved` carries the device key.
 * @throws When the relay is unreachable or answers unexpectedly.
 */
export async function pollBind(relayUrl: string, code: string): Promise<BindPoll> {
  const endpoint = new URL('/api/tunnel/bind/poll', relayHttpBase(assertRelayUrl(relayUrl)))
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
    signal: AbortSignal.timeout(20_000),
  })

  if (!response.ok) {
    throw new Error(`relay refused the poll: HTTP ${String(response.status)}`)
  }

  const body = (await response.json()) as { state?: unknown; deviceId?: unknown; deviceKey?: unknown; name?: unknown }
  if (body.state === 'pending') return { state: 'pending' }
  if (body.state === 'gone') return { state: 'gone' }
  if (body.state === 'approved') {
    if (typeof body.deviceId !== 'string' || typeof body.deviceKey !== 'string') {
      throw new Error('relay approved without returning a device key')
    }
    return {
      state: 'approved',
      deviceId: body.deviceId,
      deviceKey: body.deviceKey,
      name: typeof body.name === 'string' ? body.name : 'unnamed',
    }
  }
  throw new Error(`relay returned an unknown binding state: ${String(body.state)}`)
}
