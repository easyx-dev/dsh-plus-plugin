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

/** A relay endpoint base derived from the configured relay URL (`ws(s)` → `http(s)`). */
export function relayHttpBase(relayUrl: string): string {
	return relayUrl.trim().replace(/^ws:/u, 'http:').replace(/^wss:/u, 'https:').replace(/\/+$/u, '')
}

/** Identity reported when starting a bind, shown to the operator for recognition. */
export interface BindIdentity {
  readonly deviceName?: string
  readonly platform?: string
  readonly dshVersion?: string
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
  const endpoint = new URL('/api/tunnel/bind/start', relayHttpBase(relayUrl))
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...(identity.deviceName === undefined ? {} : { deviceName: identity.deviceName }),
      platform: identity.platform ?? process.platform,
      ...(identity.dshVersion === undefined ? {} : { dshVersion: identity.dshVersion }),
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
  const endpoint = new URL('/api/tunnel/bind/poll', relayHttpBase(relayUrl))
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
