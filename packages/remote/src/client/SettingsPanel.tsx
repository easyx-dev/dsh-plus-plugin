/**
 * The relay settings panel.
 *
 * Behaviour: fill in the relay address, click "Sign in", approve on the relay
 * page that opens, and the host half stores the device key and connects the
 * tunnel. The device key never reaches this code — the host half does the
 * relay-facing work and persists it.
 *
 * No device code is shown: it is the plugin's own one-time polling credential,
 * useless to the operator, and showing it only made the flow look like a
 * copy-a-code ceremony.
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { SettingsLocaleKey } from './settings-locales.js'

/** Call a host half action under `/dsh-plus/*` and decode its JSON answer. */
async function callHost(action: string, payload: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`/dsh-plus/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  })
  if (!response.ok) throw new Error(`host request failed: HTTP ${String(response.status)}`)
  return await response.json() as Record<string, unknown>
}

/** Read the current relay / credential / tunnel state from the host half. */
interface HostState {
  readonly relayUrl: string
  readonly bound: boolean
  readonly deviceId?: string
  readonly tunnel: { readonly phase: string; readonly deniedReason?: string }
}

async function readState(): Promise<HostState> {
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

/** The relay settings form's props. */
export type RelayPanelProps = PropsLocale<'dshRemote'>

/**
 * The relay settings form.
 *
 * One component with local state: the whole flow is a field and two buttons, so
 * a store or reducer would be more machinery than the problem needs.
 *
 * @param props - the panel's translated copy.
 * @returns the form.
 */
export function RelayPanel({ t }: RelayPanelProps): ReactNode {
  const [relayUrl, setRelayUrl] = useState('')
  const [bound, setBound] = useState(false)
  const [deviceId, setDeviceId] = useState<string | undefined>(undefined)
  const [tunnel, setTunnel] = useState<HostState['tunnel']>({ phase: 'idle' })
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [approvalUrl, setApprovalUrl] = useState('')

  /** Pull the persisted state; called on mount and after every action. */
  const refresh = async (): Promise<void> => {
    try {
      const state = await readState()
      setRelayUrl((current) => (current === '' ? state.relayUrl : current))
      setBound(state.bound)
      setDeviceId(state.deviceId)
      setTunnel(state.tunnel)
    } catch {
      /* Not fatal: the form starts empty and the operator can retype. */
    }
  }

  // Load once, then keep the tunnel badge fresh while the panel is open.
  useEffect(() => {
    let cancelled = false
    const tick = async (): Promise<void> => {
      if (cancelled) return
      await refresh()
    }
    void tick()
    const timer = setInterval(() => { void tick() }, 3000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /**
   * Run the full sign-in flow.
   *
   * Polling (not a callback) because the relay cannot reach this machine: the
   * whole point of the tunnel is that the target sits behind NAT and only makes
   * outbound connections.
   */
  const signIn = async (): Promise<void> => {
    setError('')
    setBusy(true)
    try {
      const trimmed = relayUrl.trim()
      if (trimmed === '') throw new Error(t('needRelay'))

      setStatus(t('requesting'))
      const started = await callHost('bind/start', { relayUrl: trimmed })
      const code = typeof started.code === 'string' ? started.code : ''
      const verifyUrl = typeof started.verifyUrl === 'string' ? started.verifyUrl : ''
      setApprovalUrl(verifyUrl)

      // Open the relay's approval page in a new tab so the operator can sign in
      // there. The relay's login happens in the browser, never here.
      if (verifyUrl !== '') window.open(verifyUrl, '_blank', 'noopener')
      setStatus(t('waitingApproval'))

      // Poll until approved, expired, or the operator gives up.
      const deadline = Date.now() + 10 * 60_000
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 2000))
        const polled = await callHost('bind/poll', { relayUrl: trimmed, code })
        if (polled.state === 'approved') {
          setBound(true)
          setStatus(t('boundTunnel'))
          setApprovalUrl('')
          await refresh()
          return
        }
        if (polled.state === 'gone') throw new Error(t('expired'))
      }
      throw new Error(t('timeout'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setStatus('')
    } finally {
      setBusy(false)
    }
  }

  /** Unbind this machine: clears the local credential and stops the tunnel. */
  const unbind = async (): Promise<void> => {
    setError('')
    setBusy(true)
    try {
      await callHost('unbind', {})
      setBound(false)
      setDeviceId(undefined)
      setStatus(t('unbound'))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Re-fetch the frpc config from the relay and restart frpc.
   *
   * Needed when the relay's template changes (proxy naming, TLS options, and so
   * on): the supervisor otherwise keeps running the config it was started with,
   * which makes a relay-side fix appear to have no effect on this machine.
   */
  const resync = async (): Promise<void> => {
    setError('')
    setBusy(true)
    try {
      await callHost('frpc/resync', {})
      setStatus(t('resynced'))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /** Tunnel phase → one line of copy. */
  const tunnelLine = (): string => {
    if (!bound) return ''
    if (tunnel.phase === 'open') return t('tunnelOpen')
    if (tunnel.phase === 'connecting') return t('tunnelConnecting')
    if (tunnel.phase === 'offline') return t('tunnelOffline')
    if (tunnel.deniedReason !== undefined) return t('tunnelDenied', { reason: tunnel.deniedReason })
    return t('tunnelIdle')
  }

  const row = (label: string, control: ReactNode): ReactNode => (
    <label style={{ display: 'block', marginBottom: 12 }}>
      <span style={{ display: 'block', marginBottom: 4, fontSize: 13 }}>{label}</span>
      {control}
    </label>
  )

  return (
    <div style={{ padding: 16, maxWidth: 520 }}>
      <h2 style={{ fontSize: 16, marginBottom: 12 }}>{t('title')}</h2>
      {row(
        t('relayUrl'),
        <input
          type="text"
          value={relayUrl}
          placeholder="wss://relay.example.com/tunnel"
          disabled={busy || bound}
          onChange={event => { setRelayUrl(event.target.value) }}
          style={{
            width: '100%',
            padding: '6px 8px',
            border: '1px solid var(--dsw-alias-border-l3)',
            background: 'transparent',
            color: 'inherit',
          }}
        />,
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          type="button"
          disabled={busy || bound}
          onClick={() => { void signIn() }}
          style={{ padding: '6px 14px', cursor: busy || bound ? 'default' : 'pointer' }}
        >
          {bound ? t('bound') : busy ? t('processing') : t('signIn')}
        </button>
        {bound && (
          <button
            type="button"
            disabled={busy}
            onClick={() => { void resync() }}
            style={{ padding: '6px 14px', cursor: busy ? 'default' : 'pointer' }}
          >
            {t('resync')}
          </button>
        )}
        {bound && (
          <button
            type="button"
            disabled={busy}
            onClick={() => { void unbind() }}
            style={{ padding: '6px 14px', cursor: busy ? 'default' : 'pointer' }}
          >
            {t('unbind')}
          </button>
        )}
        {status !== '' && <span style={{ fontSize: 13 }}>{status}</span>}
      </div>
      {approvalUrl !== '' && (
        <p style={{ fontSize: 13, marginTop: 8 }}>
          <a href={approvalUrl} target="_blank" rel="noreferrer">{t('openApproval')}</a>
        </p>
      )}
      {bound && (
        <p style={{ fontSize: 13, marginTop: 8 }}>
          {deviceId === undefined ? '' : `${t('deviceId')}: ${deviceId}`}
          {` · ${tunnelLine()}`}
        </p>
      )}
      {error !== '' && (
        <p style={{ color: 'var(--dsw-alias-state-error-primary)', fontSize: 13, marginTop: 8 }}>{error}</p>
      )}
      <p style={{ fontSize: 12, opacity: 0.7, marginTop: 12 }}>{t('hint')}</p>
      <p style={{ fontSize: 12, opacity: 0.7, marginTop: 4 }}>{t('resyncHint')}</p>
      <p style={{ fontSize: 12, opacity: 0.7, marginTop: 4 }}>{t('unbindHint')}</p>
    </div>
  )
}

export type { SettingsLocaleKey }
export type { TranslateNS }
