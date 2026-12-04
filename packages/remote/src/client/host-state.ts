/*
 * Host-facing data access shared by the launcher row and its dialog.
 *
 * The browser half never touches the device key: the host process owns it and
 * only ever reports whether one is stored (see `settings-routes.ts`). This file
 * is the one place that knows the `/dsh-plus/*` route shapes, so both
 * components decode the same answers.
 */

/** Call a host action under `/dsh-plus/*` and decode its JSON answer. */
export async function callHost(action: string, payload: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`/dsh-plus/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  })
  if (!response.ok) {
    // The host answers refusals with a JSON `error`; surface it rather than a
    // bare status, which the operator cannot act on.
    const detail = await response.json().catch(() => undefined) as { error?: unknown; message?: unknown } | undefined
    const message = typeof detail?.message === 'string' && detail.message !== ''
      ? detail.message
      : typeof detail?.error === 'string' && detail.error !== '' ? detail.error : `HTTP ${String(response.status)}`
    throw new Error(message)
  }
  return await response.json() as Record<string, unknown>
}

/** Tunnel phase as the panel shows it (the host maps process states onto this). */
export interface TunnelView {
  readonly phase: string
  readonly deniedReason?: string
}

/** Read the current relay / credential / tunnel state from the host half. */
export interface HostState {
  readonly relayUrl: string
  readonly bound: boolean
  readonly deviceId?: string
  readonly tunnel: TunnelView
}

/**
 * Read the persisted state.
 *
 * @returns the current configuration, binding and tunnel summary.
 * @throws when the host route is unreachable or refuses the caller.
 */
export async function readState(): Promise<HostState> {
  const response = await fetch('/dsh-plus/state')
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
  const raw = await response.json() as Record<string, unknown>
  const tunnel = (raw.tunnel ?? {}) as Record<string, unknown>
  return {
    relayUrl: typeof raw.relayUrl === 'string' ? raw.relayUrl : '',
    bound: raw.bound === true,
    ...(typeof raw.deviceId === 'string' ? { deviceId: raw.deviceId } : {}),
    tunnel: {
      phase: typeof tunnel.phase === 'string' ? tunnel.phase : 'idle',
      ...(typeof tunnel.deniedReason === 'string' ? { deniedReason: tunnel.deniedReason } : {}),
    },
  }
}
