/*
 * One file's comparison: fetch the two payloads, hand them to the chunk.
 *
 * The heavy part — the diff component itself — lives in a package-local chunk
 * (`client.diff.js`) that is fetched the first time a comparison is drawn. This
 * file stays in the startup bundle: it owns the reads (`git.diff` for the hunks,
 * `git.contents` for the whole sides), the layout choices, the palette, and the
 * placeholder states while the chunk arrives.
 *
 * ## Why two routes, not one
 *
 * The hunk payload is what the tree and the counts need, and it is small. The
 * whole-file sides are what let the reader expand the unchanged regions and what
 * the component parses the patch against; they can be megabytes, so they are a
 * separate read that only an open comparison issues.
 *
 * ## Why the chunk load is not an error state
 *
 * A first open pays a one-time fetch of the diff chunk (cached by the platform
 * under the package's revision). While it arrives the surface shows a loading
 * line; a failure shows the reason and the reload control retries both the
 * chunk and the two reads.
 *
 * ## Why the component is never re-created on an ordinary re-render
 *
 * The diff component is stateful: it parses the patch once and keeps the parsed
 * file, and a remount re-parses from scratch. The surface therefore keeps the
 * runtime, the payloads and the layout choices in values that only change when
 * the comparison does, and the component is keyed by the target — a poll of the
 * list cannot flash it, because the pane is not re-keyed.
 */

import { createElement, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { DiffTarget } from './diffAddress.js'
import { diffKey } from './diffAddress.js'
import { failureMessage, loadContents, loadFileDiff } from './api.js'
import type { GitFailure } from './api.js'
import type { GitContentsPayload, GitFileDiffPayload } from './payload.js'
import { hunkPatchText } from './patch.js'
import { loadDiffRuntime } from './diff-runtime.js'
import type { DiffRuntime } from './diff-runtime.js'
import { codeFontSize, currentTheme, observeTheme } from './theme-mode.js'
import type { ThemeMode } from './theme-mode.js'
import { useDiffPreferences } from './preferences.js'

/** This package's copy namespace. */
const NS = 'dshGit'

/** A read's lifecycle, the same shape the panel uses. */
type Load<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: T }
  | { readonly kind: 'failed'; readonly error: GitFailure }

/** What the surface needs to draw one comparison. */
export interface DiffSurfaceProps extends PropsLocale<typeof NS> {
  /** Which Session's repository this comparison belongs to. */
  readonly sessionId: string
  /** Which comparison this is: file, side, repository node, revision. */
  readonly target: DiffTarget
  /** The tab's lifetime; aborting it cancels both reads. */
  readonly signal: AbortSignal
  /** Bumped by the panel header's reload control; re-reads both payloads. */
  readonly attempt?: number
  /** Draw the identity row (path and line counts). */
  readonly header?: boolean
}

/**
 * Fetch one comparison and draw it.
 *
 * @param props - the target, the lifetime, and the copy.
 * @returns the comparison, or the state standing in for it.
 */
export function DiffSurface({ sessionId, target, signal, attempt = 0, header = true, t }: DiffSurfaceProps): ReactNode {
  const [diff, setDiff] = useState<Load<GitFileDiffPayload>>({ kind: 'loading' })
  const [contents, setContents] = useState<Load<GitContentsPayload>>({ kind: 'loading' })
  const [runtime, setRuntime] = useState<DiffRuntime | undefined>(undefined)
  const [chunkError, setChunkError] = useState<string | undefined>(undefined)
  const [theme, setTheme] = useState<ThemeMode>(() => currentTheme())
  // The layout choices are the panel header's controls; the surface only draws.
  const { mode, wrap } = useDiffPreferences()

  // A read that resolves after the pane moved on must not overwrite the newer
  // one: every read carries the generation it started in.
  const generation = useRef(0)

  // The palette is a prop on the component, so it is observed here.
  useEffect(() => observeTheme(setTheme), [])

  // Both reads share the tab's lifetime: closing it cancels them. The reads are
  // keyed by the target's *fields*, not by the object, so a parent re-render that
  // rebuilds the same target does not re-fetch.
  useEffect(() => {
    generation.current += 1
    const mine = generation.current
    setDiff({ kind: 'loading' })
    setContents({ kind: 'loading' })
    void loadFileDiff(sessionId, target.file, target.source, target.commit, signal)
      .then(result => {
        if (signal.aborted || generation.current !== mine) return
        setDiff(result.ok ? { kind: 'ready', value: result.value } : { kind: 'failed', error: result.error })
      })
      .catch(() => {})
    void loadContents(sessionId, target.file, target.source, target.commit, signal)
      .then(result => {
        if (signal.aborted || generation.current !== mine) return
        setContents(result.ok ? { kind: 'ready', value: result.value } : { kind: 'failed', error: result.error })
      })
      .catch(() => {})
  }, [sessionId, target.file, target.source, target.commit, signal, attempt])

  // The chunk is fetched once per page; a failure is recoverable by retrying.
  // The retry is the header's reload, so the previous failure is cleared first:
  // a stale message must not outlive the attempt that fixes it.
  useEffect(() => {
    if (runtime !== undefined) return
    let cancelled = false
    setChunkError(undefined)
    void loadDiffRuntime()
      .then(loaded => { if (!cancelled) setRuntime(loaded) })
      .catch((error: unknown) => {
        if (!cancelled) setChunkError(error instanceof Error ? error.message : String(error))
      })
    return () => { cancelled = true }
  }, [runtime, attempt])

  // The component's inputs, memoized on their own values: the chunk re-renders
  // whenever the surface does, and handing it a fresh patch object every time
  // makes it re-parse the patch (which reads as a flicker on a timer).
  const patch = useMemo(
    () => (diff.kind === 'ready' && !diff.value.binary ? hunkPatchText(target.file, diff.value.hunks) : ''),
    [diff, target.file],
  )
  const oldContent = contents.kind === 'ready' ? contents.value.old?.text ?? '' : ''
  const newContent = contents.kind === 'ready' ? contents.value.new?.text ?? '' : ''

  return (
    <div className="dpg-single" data-git-diff={target.file}>
      {header && (
        <div className="dpg-diffHeader">
          <span className="dpg-diffPath" title={target.file}>{target.file}</span>
          <span className="dpg-diffCounts">
            {diff.kind === 'ready' && diff.value.additions > 0 && (
              <span className="dpg-added" data-git-added>{'+' + String(diff.value.additions)}</span>
            )}
            {diff.kind === 'ready' && diff.value.deletions > 0 && (
              <span className="dpg-deleted" data-git-deleted>{'-' + String(diff.value.deletions)}</span>
            )}
          </span>
        </div>
      )}
      <div className="dpg-singleBody">
        {diff.kind === 'failed'
          ? <p className="dpg-diffStatus dpg-noteError">{failureMessage(diff.error)}</p>
          : chunkError !== undefined && runtime === undefined
            // Only a failure that still stands: a chunk that arrived after a
            // failed attempt must win over the message that attempt left.
            ? <p className="dpg-diffStatus dpg-noteError">{t('diff.chunkFailed', { message: chunkError })}</p>
            : diff.kind === 'loading' || runtime === undefined
              ? <p className="dpg-diffStatus">{t('diff.loading')}</p>
              : diff.value.binary
                ? <p className="dpg-diffStatus" data-git-diff-body="binary">{t('diff.binary')}</p>
                : patch === ''
                  ? <p className="dpg-diffStatus" data-git-diff-body="empty">{t('diff.empty')}</p>
                  : createElement(runtime.DiffPane as never, {
                    // The key is the comparison's identity. The pane itself is
                    // already keyed by the same fields (GitBody), so this one is
                    // belt and braces: a re-render that only changed the layout
                    // must not throw away the parsed diff.
                    key: diffKey(target),
                    fileName: target.file,
                    oldContent,
                    newContent,
                    patch,
                    split: mode === 'split',
                    wrap,
                    fontSize: codeFontSize(),
                    theme,
                  })}
      </div>
    </div>
  )
}
