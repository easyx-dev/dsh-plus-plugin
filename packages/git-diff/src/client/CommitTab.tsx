/*
 * One commit, in the right pane: its facts first, then every file it changed.
 *
 * This is the commit's detail view, not a place the panel navigates to: the list
 * stays on the left with the row selected, so the next commit is one click below
 * the one being read. The files are their own cards with a folded comparison
 * each — a commit can touch dozens of files, and every comparison is drawn by the
 * same component a working-tree file uses.
 */

import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { failureMessage, loadCommit } from './api.js'
import type { GitFailure } from './api.js'
import type { GitShowPayload } from './payload.js'
import type { Load } from './store.js'
import { DiffSurface } from './DiffSurface.js'
import { PathLabel } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

/** How one commit's files are later re-read when the reader asks. */
type CommitLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: GitShowPayload }
  | { readonly kind: 'failed'; readonly error: GitFailure }

/** Props of the commit detail pane. */
export interface CommitTabProps {
  readonly sessionId: string
  /** The commit's full hash. */
  readonly hash: string
  /** The panel's lifetime; closing it cancels the read. */
  readonly signal: AbortSignal
  readonly t: TranslateNS<'dshGit'>
}

/**
 * Shorten an ISO instant for a one-line header.
 * @param iso - the instant as git printed it.
 * @returns a local date-and-time reading, or the input when it is not a date.
 */
function shortTime(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  return String(at.getFullYear()) + '-' + pad(at.getMonth() + 1) + '-' + pad(at.getDate())
    + ' ' + pad(at.getHours()) + ':' + pad(at.getMinutes())
}

/**
 * Draw one commit and its files.
 *
 * @param props - the Session, the hash, the lifetime, and copy.
 * @returns the commit's metadata and a comparison card per changed file.
 */
export function CommitTab({ sessionId, hash, signal, t }: CommitTabProps): ReactNode {
  const [state, setState] = useState<CommitLoad>({ kind: 'loading' })
  useEffect(() => {
    setState({ kind: 'loading' })
    void loadCommit(sessionId, hash, signal)
      .then(result => {
        if (signal.aborted) return
        setState(result.ok ? { kind: 'ready', value: result.value } : { kind: 'failed', error: result.error })
      })
      .catch(() => {
        // An aborted read is the pane going away, which needs no state.
      })
  }, [sessionId, hash, signal])

  const detail = state.kind === 'ready' ? state.value : undefined
  const files = useMemo(() => detail?.files ?? [], [detail])

  if (state.kind === 'failed') {
    return <p className="dpg-diffStatus dpg-noteError" data-git-commit-detail="failed">{failureMessage(state.error)}</p>
  }
  if (state.kind === 'loading' || detail === undefined) {
    return <p className="dpg-diffStatus" data-git-commit-detail="loading">{t('history.loading')}</p>
  }
  const commit = detail.commit
  return (
    <div className="dpg-commitPane" data-git-commit-detail={commit.hash}>
      <div className="dpg-diffHeader">
        <span className="dpg-commitHash">{commit.shortHash}</span>
        <span className="dpg-diffPath" title={commit.subject}>{commit.subject === '' ? t('history.empty') : commit.subject}</span>
      </div>
      <p className="dpg-commitMeta">
        <span>{commit.authorName}</span>
        <span className="dpg-meta">{shortTime(commit.authoredAt)}</span>
        {commit.parents.length > 1 && <span className="dpg-meta">{commit.parents.join(' ')}</span>}
      </p>
      {commit.body.trim() !== '' && <pre className="dpg-commitBody">{commit.body.trim()}</pre>}
      <div className="dpg-commitFiles">
        {files.length === 0
          ? <p className="dpg-note">{t('diff.empty')}</p>
          : files.map(file => (
            <section key={file.path} className="dpg-commitFile" data-git-commit-file={file.path}>
              <div className="dpg-commitFileHead">
                <PathLabel path={file.path} />
              </div>
              <DiffSurface
                sessionId={sessionId}
                target={{ file: file.path, source: 'commit', commit: commit.hash }}
                signal={signal}
                header={false}
                t={t}
              />
            </section>
          ))}
        {detail.truncated && <p className="dpg-note">{t('changes.truncated')}</p>}
      </div>
    </div>
  )
}
