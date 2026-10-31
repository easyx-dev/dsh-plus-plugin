/*
 * The comparison tab's body: one file's diff, arranged and operated the way DSH
 * arranges and operates its own.
 *
 * This is a tab rather than a pane inside the tree because that is what a diff *is*
 * in DSH: a changed file opens the right column with its comparison, backed by its
 * own chip, its own placement, and its own lifetime. The address carries the whole
 * identity — Session, side, repository node, file, and (for a commit) the revision
 * — so the same file always lands on the same tab instead of stacking duplicates.
 *
 * The chrome mirrors `ui-deliverables`' review tab, which is the comparison surface
 * a reader already knows: a 38px header holding the file's path and its counts, and
 * on the right the split/unified and wrap toggles as pressed-state icon buttons with
 * tooltips. The two choices are kept per tab, so switching files does not reset how
 * the reader asked to see diffs.
 */

import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconCompareSplitOutlineRegular,
  IconNowrapFillRegular,
  IconRefreshOutlineRegular,
  IconWrapFillRegular,
  PathLabel,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { GitFileDiffPayload } from './payload.js'
import type { Load } from './store.js'
import { failureMessage, loadFileDiff } from './api.js'
import { parseDiffAddress } from './diffAddress.js'
import { DiffBody } from './DiffBody.js'

/** This package's copy namespace. */
const NS = 'dshGit'

/** The body's composed props. */
export type DiffTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS>

/**
 * Draw one comparison, read from the Host for the address this tab carries.
 *
 * @param props - the tab runtime (address and lifetime) and copy.
 * @returns the comparison, or the state that stands in for it.
 */
export function DiffTab({ useTabInfo, t }: DiffTabProps): ReactNode {
  const { tab } = useTabInfo()
  const { contentId, signal } = tab
  const target = useMemo(() => parseDiffAddress(contentId), [contentId])
  const [state, setState] = useState<Load<GitFileDiffPayload>>({ kind: 'loading' })
  // Layout choices live with the tab, so a reader who asked for split keeps it
  // while moving between files.
  const [split, setSplit] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [attempt, setAttempt] = useState(0)

  // One read per address, re-run when the reader asks to retry. The tab owns the
  // aborted signal, so a tab closed mid-flight takes its request with it.
  useEffect(() => {
    if (target === undefined) return
    setState({ kind: 'loading' })
    void loadFileDiff(target.sessionId, target.file, target.source, target.commit, target.scope, signal)
      .then(result => {
        if (signal.aborted) return
        setState(result.ok ? { kind: 'ready', value: result.value } : { kind: 'failed', error: result.error })
      })
      .catch(() => {
        // An aborted read is the tab closing, which needs no state.
      })
  }, [signal, target, attempt])

  if (target === undefined) {
    return <p className="dpg-diffStatus dpg-noteError" data-git-diff="bad-address">{t('diff.badAddress')}</p>
  }

  const diff = state.kind === 'ready' ? state.value : undefined
  const counts = diff === undefined ? undefined : { additions: diff.additions, deletions: diff.deletions }

  return (
    <div className="dpg-diffRoot" data-git-diff={target.file}>
      <div className="dpg-diffHeader">
        <span className="dpg-diffPath" title={target.file}>
          <PathLabel path={target.file} />
        </span>
        <span className="dpg-diffCounts">
          {counts !== undefined && counts.additions > 0 && <span className="dpg-added" data-git-added>{'+' + String(counts.additions)}</span>}
          {counts !== undefined && counts.deletions > 0 && <span className="dpg-deleted" data-git-deleted>{'-' + String(counts.deletions)}</span>}
        </span>
        <span className="dpg-diffTools">
          <Tooltip label={t(split ? 'diff.unified' : 'diff.split')} side="bottom" delayMs={500}>
            <button
              type="button"
              className="dpg-diffTool"
              aria-pressed={split}
              aria-label={t('diff.splitAria')}
              data-diff-tool="split"
              onClick={() => { setSplit(value => !value) }}
            >
              <IconCompareSplitOutlineRegular className="dpg-compareIcon" />
            </button>
          </Tooltip>
          <Tooltip label={t(wrap ? 'diff.nowrap' : 'diff.wrap')} side="bottom" delayMs={500}>
            <button
              type="button"
              className="dpg-diffTool"
              aria-pressed={wrap}
              aria-label={t('diff.wrapAria')}
              data-diff-tool="wrap"
              onClick={() => { setWrap(value => !value) }}
            >
              {wrap ? <IconNowrapFillRegular /> : <IconWrapFillRegular />}
            </button>
          </Tooltip>
          <Tooltip label={t('reload')} side="bottom" delayMs={500}>
            <button
              type="button"
              className="dpg-diffTool"
              aria-label={t('reload')}
              data-diff-tool="reload"
              onClick={() => { setAttempt(value => value + 1) }}
            >
              <IconRefreshOutlineRegular />
            </button>
          </Tooltip>
        </span>
      </div>
      {state.kind === 'failed'
        ? <p className="dpg-diffStatus dpg-noteError">{failureMessage(state.error)}</p>
        : diff === undefined
          ? <p className="dpg-diffStatus">{t('diff.loading')}</p>
          : diff.binary
            ? <p className="dpg-diffStatus" data-git-diff-body="binary">{t('diff.binary')}</p>
            : diff.hunks.length === 0
              ? <p className="dpg-diffStatus" data-git-diff-body="empty">{t('diff.empty')}</p>
              : diff.textTruncated
                // One side past the content cap would render as a whole-file
                // replacement, which is worse than saying why it is unavailable.
                ? <p className="dpg-diffStatus" data-git-diff-body="too-large">{t('diff.tooLarge')}</p>
                : (
                  <>
                    <DiffBody hunks={diff.hunks} path={diff.path} split={split} wrap={wrap} />
                    {diff.truncated && <p className="dpg-diffNote" data-git-diff-truncated>{t('diff.truncated')}</p>}
                  </>
                )}
    </div>
  )
}
