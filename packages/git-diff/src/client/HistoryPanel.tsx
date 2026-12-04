/*
 * The history list.
 *
 * History keeps its own state inside the panel rather than in the Session store:
 * it is a scrolling list of pages, and the store's job is the repository's
 * working state, which a reader switching to history has not changed. Keeping it
 * here also means a history read is cancelled with the tab instead of outliving
 * it.
 *
 * A commit is a disclosure, exactly like a submodule in the change tree: opening
 * one shows the message and the files it touched, nested under the row. It is
 * deliberately not a place the panel navigates to — replacing the list to look at
 * one commit would cost the reader their place in a history they are scrolling,
 * and give them a back button to think about instead of the next commit.
 *
 * The details are read on first open and then kept, bounded, because walking a
 * long history would otherwise hold every visited commit's file list for the life
 * of the panel.
 */

import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { GitCommitSummary, GitShowPayload } from './payload.js'
import type { Load } from './store.js'
import { loadCommit, loadLog } from './api.js'
import type { DiffTarget } from './diffAddress.js'
import { HistoryView } from './HistoryView.js'

/** Commits one page carries. */
const LOG_PAGE_SIZE = 50

/**
 * Commit details kept in memory.
 *
 * A reader can walk a long history, and every opened commit would otherwise keep
 * its full file list for the life of the panel. Insertion order makes the oldest
 * entry the one to drop.
 */
const DETAIL_CACHE_LIMIT = 20

/** Props of the history panel. */
export interface HistoryPanelProps {
  readonly sessionId: string
  /** The panel's lifetime. */
  readonly signal: AbortSignal
  /**
   * Open one file of one commit as a comparison tab.
   * @param target - the file and the revision to compare against.
   */
  readonly onOpenDiff: (target: DiffTarget) => void
  readonly t: TranslateNS<'dshGit'>
}

/**
 * Draw the history list.
 *
 * @param props - the Session, the panel's lifetime, the comparison opener, and copy.
 * @returns the list, or the state that stands in for it.
 */
export function HistoryPanel({ sessionId, signal, onOpenDiff, t }: HistoryPanelProps): ReactNode {
  const [commits, setCommits] = useState<readonly GitCommitSummary[]>([])
  const [log, setLog] = useState<Load<readonly GitCommitSummary[]>>({ kind: 'idle' })
  const [hasMore, setHasMore] = useState(false)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [details, setDetails] = useState<Readonly<Record<string, Load<GitShowPayload>>>>({})

  /** Read one page, appending when it is not the first. */
  const readPage = useCallback(async (skip: number): Promise<void> => {
    setLog({ kind: 'loading' })
    const result = await loadLog(sessionId, skip, LOG_PAGE_SIZE, undefined, signal)
    if (signal.aborted) return
    if (!result.ok) { setLog({ kind: 'failed', error: result.error }); return }
    setCommits(current => (skip === 0 ? result.value.commits : [...current, ...result.value.commits]))
    setHasMore(result.value.hasMore)
    setLog({ kind: 'ready', value: result.value.commits })
  }, [sessionId, signal])

  // A tab that has just mounted is a different history, so this starts over.
  useEffect(() => {
    setCommits([])
    setExpanded(new Set())
    setDetails({})
    setHasMore(false)
    void readPage(0)
  }, [readPage])

  /** Read one commit's metadata and files, keeping what is already cached. */
  const readCommit = useCallback(async (hash: string): Promise<void> => {
    setDetails(current => ({ ...current, [hash]: { kind: 'loading' } }))
    const result = await loadCommit(sessionId, hash, undefined, signal)
    if (signal.aborted) return
    setDetails(current => {
      const next = {
        ...current,
        [hash]: result.ok
          ? { kind: 'ready' as const, value: result.value }
          : { kind: 'failed' as const, error: result.error },
      }
      // Drop the oldest entries once the cache is over its bound.
      const hashes = Object.keys(next)
      for (const old of hashes.filter(item => item !== hash).slice(0, Math.max(0, hashes.length - DETAIL_CACHE_LIMIT))) {
        delete next[old]
      }
      return next
    })
  }, [sessionId, signal])

  /**
   * Open or close one commit, reading its files the first time it opens.
   * @param hash - the commit's full hash.
   */
  const toggle = (hash: string): void => {
    const open = !expanded.has(hash)
    setExpanded(current => {
      const next = new Set(current)
      if (open) next.add(hash)
      else next.delete(hash)
      return next
    })
    if (open && details[hash] === undefined) void readCommit(hash)
  };

  return (
    <div className="dpg-scroll dpg-tree">
      <HistoryView
        commits={commits}
        log={log}
        hasMore={hasMore}
        expanded={expanded}
        details={details}
        onToggle={toggle}
        onOpenDiff={(hash, file) => { onOpenDiff({ file, source: 'commit', commit: hash }) }}
        onMore={() => { void readPage(commits.length) }}
        onRetry={() => { void readPage(0) }}
        t={t}
      />
    </div>
  );
}
