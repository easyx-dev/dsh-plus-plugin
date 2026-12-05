/*
 * The Git panel's body: the list on the left, the comparison on the right.
 *
 * This is ucode's workbench shape, carried over: a scrolling list of what
 * changed (or of commits), and beside it the one comparison the reader picked.
 * DSH has no separate editor column to open a tab into, so the two panes share
 * the right Sidebar, and the divider between them is draggable — a column the
 * reader may have dragged narrow needs to give the comparison whatever it can.
 *
 * ## Why the list is a pane, not a tab type of its own
 *
 * A comparison is not a second document here; it is the detail of the row the
 * reader is on. Splitting it into its own tab type would mean the tab strip
 * competes with the list for the same narrow column, and every click would move
 * the reader out of the tree they were reading.
 *
 * ## Why a poll does not flash
 *
 * The panel re-reads the repository while it is visible. The store keeps the
 * last good state across that read (`refreshing`), so the tree and the
 * comparison stay mounted and only a subtle busy hint appears. A re-read that
 * dropped to `loading` would blank both panes every few seconds.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconCompareSplitOutlineRegular,
  IconFlatListOutlineRegular,
  IconRefreshOutlineRegular,
  IconWrapLinesOutlineRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { GitStore, GitState } from './store.js'
import type { GitFileChange } from './payload.js'
import { failureMessage, loadStatus } from './api.js'
import { diffKey } from './diffAddress.js'
import type { DiffTarget } from './diffAddress.js'
import { ChangesView, type FileSelection } from './ChangesView.js'
import { useDiffPreferences } from './preferences.js'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { HistoryPanel } from './HistoryPanel.js'
import { DiffSurface } from './DiffSurface.js'
import { CommitTab } from './CommitTab.js'

/** This package's copy namespace. */
const NS = 'dshGit'

/** Where the divider sits between the two panes, remembered across sessions. */
const WIDTH_KEY = 'dsh-plus-git-list-width'

/** The list pane's bounds, in pixels. */
const LIST_MIN = 180
const LIST_MAX = 640
const LIST_DEFAULT = 300

/** Everything the body needs from its registrant. */
export interface GitBodyInjected {
  /** The Session's panel store. */
  readonly store: GitStore;
}

/** The body's composed props. */
export type GitBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & GitBodyInjected & PropsLocale<typeof NS>

/** The one-line state that stands in for a missing repository. */
function stateLine(status: GitState['status'], t: TranslateNS<'dshGit'>): ReactNode {
  if (status.kind === 'idle' || status.kind === 'loading') {
    return <p className="dpg-stateLine" data-git-state="loading">{t('status.loading')}</p>;
  }
  if (status.kind === 'failed') {
    return <p className="dpg-stateLine dpg-noteError" data-git-state="failed">{failureMessage(status.error)}</p>;
  }
  if (status.value.isRepo) return null;
  return (
    <p className="dpg-stateLine" data-git-state={status.value.reason}>
      {status.value.reason === 'git-unavailable' ? t('status.noGit') : t('status.noRepo')}
    </p>
  );
}

/**
 * Read the remembered list width.
 *
 * @returns the width in pixels, clamped to the bounds.
 */
function storedWidth(): number {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(WIDTH_KEY)
    const value = raw === null ? Number.NaN : Number.parseFloat(raw)
    if (!Number.isFinite(value)) return LIST_DEFAULT
    return Math.min(LIST_MAX, Math.max(LIST_MIN, Math.round(value)))
  } catch {
    return LIST_DEFAULT
  }
}

/**
 * Draw the panel: header, the list, the comparison.
 *
 * @param props - tab runtime (the Session and its lifetime), the store, and copy.
 * @returns the panel.
 */
export function GitBody({ useTabInfo, store, t, sessionId }: GitBodyProps): ReactNode {
  // One subscription to the store: every read below publishes through it, so two
  // tabs of this kind in one session draw the same repository.
  const [state, setState] = useState<GitState>(() => store.getSnapshot());
  useEffect(() => store.subscribe(() => { setState(store.getSnapshot()) }), [store]);

  const { tab } = useTabInfo();
  const signal = tab.signal;
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The comparison is re-read from the header; the counter is part of this
  // component's state so the surface re-fetches without remounting.
  const [diffAttempt, setDiffAttempt] = useState(0);
  const { mode, wrap, selectMode, toggleWrap } = useDiffPreferences();

  /** Read the working state for this Session's repository. */
  const refresh = useCallback(async (): Promise<void> => {
    if (signal.aborted) return;
    store.beginStatus();
    const result = await loadStatus(sessionId, signal);
    if (signal.aborted) return;
    if (result.ok) store.endStatus(result.value);
    else store.failStatus(result.error);
  }, [sessionId, signal, store]);

  /** Re-read the repository *and* the open comparison: one button, both panes. */
  const refreshAll = useCallback(async (): Promise<void> => {
    setDiffAttempt(value => value + 1)
    await refresh()
  }, [refresh]);

  const status = state.status;
  const repository = status.kind === 'ready' && status.value.isRepo ? status.value : undefined;

  // The first read.
  useEffect(() => {
    void refresh();
    // A tab that has just mounted is a different history: the list starts over.
    return () => { store.select(undefined) };
  }, [refresh, store]);

  // The tab framework offers one page operation to whoever owns the tab's
  // toolbar; a refresh here re-reads the repository from the same place the
  // header's button does.
  useEffect(() => tab.actions.bindCommands({ refresh: () => { void refreshAll() } }), [tab.actions, refreshAll]);

  // While the reader is looking at changes, poll: the agent edits files with no
  // push channel to announce it. The interval comes from the Host (config), and
  // 0 means the operator turned polling off.
  useEffect(() => {
    const interval = repository?.autoRefreshMs ?? 0;
    if (interval <= 0 || state.view === 'history') return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, interval);
    return () => { clearInterval(timer) };
  }, [repository?.autoRefreshMs, state.view, refresh]);

  // A reader who alt-tabbed to an editor and came back should not be looking at a
  // working tree from before their save. Watching the tree itself would cost more
  // than the panel is worth; this is the cheap half of the same courtesy.
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => { document.removeEventListener('visibilitychange', onVisible) };
  }, [refresh]);

  /**
   * Show one changed file's comparison in the right pane.
   *
   * The side comes from the group the row is in: an entry the index has and the
   * working tree does not is a staged change, and everything else reads the
   * working tree — which is what a reader comparing their own edits expects.
   *
   * @param file - the changed path, spelled from this repository's root.
   * @param source - which side the row's group compares.
   */
  const selectFile = useCallback((file: GitFileChange, source: 'worktree' | 'staged'): void => {
    store.select({ kind: 'file', file: file.path, source })
  }, [store])

  // The comparison target is derived from the selection, so it keeps its identity
  // across polls and the pane does not re-mount (or re-fetch) on every tick.
  //
  // A row inside a submodule is listed under this repository's path and compared
  // from the same path: the Host splits the submodule off itself, so the client
  // never carries a second path space.
  const target = useMemo<DiffTarget | undefined>(() => {
    const selection = state.selection
    if (selection === undefined || selection.kind !== 'file') return undefined
    return { file: selection.file, source: selection.source }
  }, [state.selection])

  const commitHash = state.selection?.kind === 'commit' ? state.selection.hash : undefined

  // The list pane's width, remembered so the divider stays where it was left.
  const [listWidth, setListWidth] = useState(storedWidth)
  const dragging = useRef(false)
  const frame = useRef<number | undefined>(undefined)

  /** Remember the width and repaint the panes on the next frame. */
  const resize = useCallback((next: number): void => {
    const clamped = Math.min(LIST_MAX, Math.max(LIST_MIN, Math.round(next)))
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => { setListWidth(clamped) })
  }, [])

  // Where the drag started: the pointer's x and the width it started from, so
  // the divider tracks the pointer exactly instead of accumulating deltas.
  const dragStart = useRef<{ readonly x: number; readonly width: number } | undefined>(undefined)

  /** Follow the pointer while the divider is held. */
  const beginDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    dragging.current = true
    dragStart.current = { x: event.clientX, width: listWidth }
    event.currentTarget.setPointerCapture(event.pointerId)
  }, [listWidth])

  useEffect(() => {
    const onMove = (event: PointerEvent): void => {
      const start = dragStart.current
      if (!dragging.current || start === undefined) return
      resize(start.width + (event.clientX - start.x))
    }
    const onUp = (): void => {
      if (!dragging.current) return
      dragging.current = false
      dragStart.current = undefined
      setListWidth((current) => {
        try { localStorage.setItem(WIDTH_KEY, String(current)) } catch { /* storage may be unavailable */ }
        return current
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    }
  }, [resize])

  /** Reset the divider to its default width (double click). */
  const resetWidth = useCallback((): void => {
    setListWidth(LIST_DEFAULT)
    try { localStorage.setItem(WIDTH_KEY, String(LIST_DEFAULT)) } catch { /* storage may be unavailable */ }
  }, [])

  const line = stateLine(status, t);
  if (line !== null) {
    return (
      <div className="dpg-root" ref={rootRef} data-git-state="empty">
        <div className="dpg-header" />
        <div className="dpg-state">{line}</div>
      </div>
    );
  }

  const selection: FileSelection | undefined = state.selection === undefined || state.selection.kind === 'commit'
    ? undefined
    : { file: state.selection.file, source: state.selection.source }

  return (
    <div className="dpg-root" ref={rootRef} data-git-root={repository?.root} data-git-busy={state.refreshing || undefined}>
      <div className="dpg-header">
        <span className="dpg-repo">
          <span className="dpg-repoName" data-git-repo title={repository?.root}>
            {repository?.rootName}
          </span>
        </span>
        {repository?.branch !== undefined && <span className="dpg-branch" data-git-branch>{repository.branch}</span>}
        {((repository?.ahead ?? 0) > 0 || (repository?.behind ?? 0) > 0) && (
          <span className="dpg-divergence" data-git-divergence>
            {(repository?.ahead ?? 0) > 0 ? '\u2191' + String(repository?.ahead) : ''}
            {(repository?.behind ?? 0) > 0 ? '\u2193' + String(repository?.behind) : ''}
          </span>
        )}
        <span className="dpg-spacer" />
        <span className="dpg-pill" role="group" aria-label={t('view.changes')} data-git-view-group>
          <button
            type="button"
            className="dpg-pillSegment"
            aria-pressed={state.view === 'changes'}
            data-git-view="changes"
            onClick={() => { store.setView('changes') }}
          >
            {t('view.changes')}
          </button>
          <button
            type="button"
            className="dpg-pillSegment"
            aria-pressed={state.view === 'history'}
            data-git-view="history"
            onClick={() => { store.setView('history') }}
          >
            {t('view.history')}
          </button>
        </span>
        {/* One control row for the whole panel. The comparison's layout choices
            and the reload are *panel* controls, not per-comparison ones: they
            stay drawn whether or not a file is open, because a reader reaching
            for them should not have to find out that the row changes shape. The
            reload is a single button — a second one inside the comparison would
            be two icons meaning the same thing. */}
        <span className="dpg-pill" role="group" aria-label={t('diff.group')} data-git-diff-group>
          <Tooltip label={t(mode === 'split' ? 'diff.unified' : 'diff.split')} side="bottom" delayMs={500}>
            <button
              type="button"
              className="dpg-pillSegment dpg-pillIcon"
              aria-pressed={mode === 'split'}
              aria-label={t('diff.splitAria')}
              data-diff-tool="split"
              onClick={() => { selectMode(mode === 'split' ? 'unified' : 'split') }}
            >
              {mode === 'split' ? <IconCompareSplitOutlineRegular /> : <IconFlatListOutlineRegular />}
            </button>
          </Tooltip>
          <Tooltip label={t(wrap ? 'diff.nowrap' : 'diff.wrap')} side="bottom" delayMs={500}>
            <button
              type="button"
              className="dpg-pillSegment dpg-pillIcon"
              aria-pressed={wrap}
              aria-label={t('diff.wrapAria')}
              data-diff-tool="wrap"
              onClick={toggleWrap}
            >
              <IconWrapLinesOutlineRegular />
            </button>
          </Tooltip>
          <Tooltip label={t('reload')} side="bottom" delayMs={500}>
            <button
              type="button"
              className="dpg-pillSegment dpg-pillIcon"
              aria-label={t('reload')}
              data-git-refresh
              onClick={() => { void refreshAll() }}
            >
              <IconRefreshOutlineRegular />
            </button>
          </Tooltip>
        </span>
      </div>
      <div className="dpg-split">
        <div className="dpg-list" style={{ width: listWidth + 'px' }} data-git-list>
          <div className="dpg-scroll dpg-tree">
            {state.view === 'changes' && (
              <ChangesView
                status={repository}
                collapsed={state.collapsed}
                selected={selection}
                onToggle={key => { store.toggleCollapsed(key); }}
                onSelect={selectFile}
                t={t}
              />
            )}
            {state.view === 'history' && (
              <HistoryPanel
                sessionId={sessionId}
                signal={signal}
                selectedHash={commitHash}
                onOpenCommit={hash => { store.select({ kind: 'commit', hash }) }}
                t={t}
              />
            )}
          </div>
        </div>
        {/* The divider: a 9px hit area straddling the seam, with the visible
            hairline drawn inside it, so the two panes read as one surface. */}
        <div
          className="dpg-divider"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('split.resize')}
          aria-valuemin={LIST_MIN}
          aria-valuemax={LIST_MAX}
          aria-valuenow={listWidth}
          data-git-divider
          onPointerDown={beginDrag}
          onDoubleClick={resetWidth}
        />
        <div className="dpg-detail" data-git-detail>
          {/* The pane key carries the whole target, so switching files remounts
              the surface (fresh reads, fresh scroll) while a poll of the list
              leaves it alone: the selected file did not change. */}
          {target !== undefined && (
            <DiffSurface
              key={'file:' + diffKey(target)}
              sessionId={sessionId}
              target={target}
              signal={signal}
              attempt={diffAttempt}
              t={t}
            />
          )}
          {target === undefined && commitHash !== undefined && (
            <CommitTab
              key={'commit:' + commitHash}
              sessionId={sessionId}
              hash={commitHash}
              signal={signal}
              t={t}
            />
          )}
          {target === undefined && commitHash === undefined && (
            <p className="dpg-diffStatus" data-git-detail="empty">{t('diff.pickFile')}</p>
          )}
        </div>
      </div>
    </div>
  );
}
