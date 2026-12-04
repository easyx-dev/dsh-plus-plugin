/*
 * The sidebar-foot relay entry and its configuration dialog.
 *
 * Behaviour: click the icon, fill in the relay address, click "Sign in",
 * approve on the relay page that opens, and the host half stores the device key
 * and connects the tunnel. The device key never reaches this code — the host
 * half does the relay-facing work and persists it.
 *
 * No device code is shown: it is the plugin's own one-time polling credential,
 * useless to the operator, and showing it only made the flow look like a
 * copy-a-code ceremony.
 *
 * ## One icon, beside the account row
 *
 * The seat is `sidebar.footer.action`, whose platform contract is "actions
 * beside Settings at the sidebar foot". The shipped shell still stacks the seat
 * above the account row, so `styles.ts` folds the two into one row with
 * `:has()` on the stable `data-slot` attributes (`styles.ts` explains the
 * fallback). The entry itself is icon-only: the row's business is the account,
 * and a label would push the avatar aside.
 *
 * ## Focus and dismissal
 *
 * Dismissal belongs entirely to `Modal`: its mask click closes, and
 * `useModalLayer` owns Escape, Tab cycling and focus return. Deliberately no
 * outside-pointer hook — the dialog is body-portaled, so a wrapper ref around
 * the call site would contain nothing and every click inside would read as
 * "clicked away".
 */

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconGlobeOutlineMedium,
  IconGlobeOutlineRegular,
  Modal,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { TunnelView } from './host-state.js'
import type { SettingsLocaleKey } from './settings-locales.js'
import { callHost, readState } from './host-state.js'

/** Full props composed by the sidebar footer-action slot plus this namespace's copy. */
export type RelayLauncherProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'dshRemote'>

/** Tunnel phase → the one-line status the icon's accessible name carries. */
function phaseLabel(tunnel: TunnelView, bound: boolean): SettingsLocaleKey {
  if (!bound) return 'tunnelIdle'
  if (tunnel.phase === 'open') return 'tunnelOpen'
  if (tunnel.phase === 'connecting') return 'tunnelConnecting'
  if (tunnel.phase === 'offline') return 'tunnelOffline'
  return 'tunnelIdle'
}

/**
 * The relay launcher icon and the dialog it opens.
 *
 * One component with local state: the whole flow is a field and three buttons,
 * so a store or reducer would be more machinery than the problem needs.
 *
 * @param props - the column state and the panel's translated copy.
 * @returns the footer icon plus the dialog.
 */
export function RelayLauncher({ wide, t }: RelayLauncherProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [relayUrl, setRelayUrl] = useState('')
  const [bound, setBound] = useState(false)
  const [deviceId, setDeviceId] = useState<string | undefined>(undefined)
  const [tunnel, setTunnel] = useState<TunnelView>({ phase: 'idle' })
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [approvalUrl, setApprovalUrl] = useState('')
  /** Whether the operator has touched the field yet; a poll must not overwrite typing. */
  const edited = useRef(false)

  /** Pull the persisted state; called on mount, when the dialog opens, and after every action. */
  const refresh = async (): Promise<void> => {
    try {
      const state = await readState()
      // Only seed the field while the operator has not typed anything: a poll
      // must not overwrite an address they are halfway through editing.
      if (!edited.current) setRelayUrl(state.relayUrl)
      setBound(state.bound)
      setDeviceId(state.deviceId)
      setTunnel(state.tunnel)
    } catch {
      /* Not fatal: the form starts empty and the operator can retype. */
    }
  }

  // Keep the state fresh even while the dialog is closed: the icon's name must
  // say whether the tunnel is up without the operator opening anything.
  useEffect(() => {
    let cancelled = false
    const tick = async (): Promise<void> => {
      if (cancelled) return
      await readState().then((state) => {
        if (cancelled) return
        setBound(state.bound)
        setDeviceId(state.deviceId)
        setTunnel(state.tunnel)
        if (!edited.current) setRelayUrl(state.relayUrl)
      }).catch(() => {})
    }
    void tick()
    const timer = setInterval(() => { void tick() }, 5000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  // Refresh right when the dialog opens, so it never shows the previous
  // visit's binding state.
  useEffect(() => {
    if (open) void refresh()
  }, [open])

  /**
   * Run the full sign-in flow.
   *
   * Polling (not a callback) because the relay cannot reach this machine: the
   * whole point of the tunnel is that the target sits behind NAT and only makes
   * outbound connections.
   */
  const signIn = async (): Promise<void> => {
    setError('')
    setStatus('')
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

  const title = t('title')
  // The icon is the only visible affordance, so its accessible name carries
  // both what it opens and whether the tunnel is up.
  const name = title + ' · ' + t(phaseLabel(tunnel, bound))

  return (
    <>
      <div className={wide ? 'dsh-relay-layer' : 'dsh-relay-layer dsh-relay-rail'}>
        <Tooltip label={name} side="top" delayMs={500}>
          <button
            type="button"
            className="dsh-relay-trigger"
            aria-label={name}
            aria-haspopup="dialog"
            aria-expanded={open}
            data-dsh-relay-trigger
            data-dsh-relay-phase={bound ? tunnel.phase : 'unbound'}
            onClick={() => { setOpen(value => !value) }}
          >
            {wide
              ? <IconGlobeOutlineMedium size={16} />
              : <IconGlobeOutlineRegular size={18} />}
          </button>
        </Tooltip>
      </div>
      <Modal
        open={open}
        onClose={() => { setOpen(false) }}
        title={title}
        closeLabel={t('close')}
      >
        <div className="dsh-relay-dialog">
          <label className="dsh-relay-field">
            <span>{t('relayUrl')}</span>
            <input
              type="text"
              className="dsh-relay-input"
              value={relayUrl}
              placeholder={t('relayPlaceholder')}
              disabled={busy || bound}
              data-modal-autofocus
              onChange={event => {
                edited.current = true
                setRelayUrl(event.target.value)
              }}
            />
          </label>
          <div className="dsh-relay-actions">
            <button
              type="button"
              className="dsh-relay-button"
              disabled={busy || bound}
              onClick={() => { void signIn() }}
            >
              {bound ? t('bound') : busy ? t('processing') : t('signIn')}
            </button>
            {bound && (
              <button
                type="button"
                className="dsh-relay-button"
                disabled={busy}
                onClick={() => { void resync() }}
              >
                {t('resync')}
              </button>
            )}
            {bound && (
              <button
                type="button"
                className="dsh-relay-button"
                disabled={busy}
                onClick={() => { void unbind() }}
              >
                {t('unbind')}
              </button>
            )}
          </div>
          {status !== '' && <span className="dsh-relay-status">{status}</span>}
          {approvalUrl !== '' && (
            <span className="dsh-relay-status">
              <a href={approvalUrl} target="_blank" rel="noreferrer">{t('openApproval')}</a>
            </span>
          )}
          {bound && (
            <span className="dsh-relay-status">
              {deviceId === undefined ? null : (
                <>
                  <strong>{t('deviceId')}</strong>
                  <span className="dsh-relay-material">{deviceId}</span>
                  <span aria-hidden>·</span>
                </>
              )}
              <span>{tunnelLine()}</span>
            </span>
          )}
          {error !== '' && <span className="dsh-relay-error" role="alert">{error}</span>}
          <p className="dsh-relay-note">{t('hint')}</p>
          <p className="dsh-relay-note">{t('resyncHint')}</p>
          <p className="dsh-relay-note">{t('unbindHint')}</p>
        </div>
      </Modal>
    </>
  )
}
