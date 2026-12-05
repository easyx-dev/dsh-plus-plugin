/*
 * The history list.
 *
 * History keeps its own state inside the panel rather than in the Session store:
 * it is a scrolling list of pages, and the store's job is the repository's
 * working state, which a reader switching to history has not changed. Keeping it
 * here also means a history read is cancelled with the tab instead of outliving
 * it.
 *
 * A commit is a *selection*, like a changed file: clicking one shows it in the
 * right pane and leaves the list where it was, so the next commit is still one
 * row below the one being read. The two panes are one gesture — ucode's
 * workbench draws its commit details the same way, and a disclosure that pushes
 * the list down would lose the reader's place in a long history.
 */

import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { GitCommitSummary } from './payload.js'
import type { Load } from './store.js'
import { loadLog } from './api.js'
import { HistoryView } from './HistoryView.js'

/** Commits one page carries. */
const LOG_PAGE_SIZE = 50

/** Props of the history panel. */
export interface HistoryPanelProps {
  readonly sessionId: string
  /** The panel's lifetime. */
  readonly signal: AbortSignal
  /** The commit the right pane is showing, by full hash. */
  readonly selectedHash: string | undefined
  /**
   * Show one commit in the right pane.
   * @param hash - the commit's full hash.
   */
  readonly onOpenCommit: (hash: string) => void
  readonly t: TranslateNS<'dshGit'>
}

/**
 * Draw the history list.
 *
 * @param props - the Session, the panel's lifetime, the selection, and copy.
 * @returns the list, or the state that stands in for it.
 */
export function HistoryPanel({ sessionId, signal, selectedHash, onOpenCommit, t }: HistoryPanelProps): ReactNode {
  const [commits, setCommits] = useState<readonly GitCommitSummary[]>([])
  const [log, setLog] = useState<Load<readonly GitCommitSummary[]>>({ kind: 'idle' })
  const [hasMore, setHasMore] = useState(false)

  /** Read one page, appending when it is not the first. */
  const readPage = useCallback(async (skip: number): Promise<void> => {
    setLog({ kind: 'loading' })
    const result = await loadLog(sessionId, skip, LOG_PAGE_SIZE, signal)
    if (signal.aborted) return
    if (!result.ok) { setLog({ kind: 'failed', error: result.error }); return }
    setCommits(current => (skip === 0 ? result.value.commits : [...current, ...result.value.commits]))
    setHasMore(result.value.hasMore)
    setLog({ kind: 'ready', value: result.value.commits })
  }, [sessionId, signal])

  // A tab that has just mounted is a different history, so this starts over.
  useEffect(() => {
    setCommits([])
    setHasMore(false)
    void readPage(0)
  }, [readPage])

  return (
    <HistoryView
      commits={commits}
      log={log}
      hasMore={hasMore}
      selectedHash={selectedHash}
      onSelect={onOpenCommit}
      onMore={() => { void readPage(commits.length) }}
      onRetry={() => { void readPage(0) }}
      t={t}
    />
  )
}
