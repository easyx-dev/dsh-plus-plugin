/*
 * The Git panel's body: the change tree, and nothing else.
 *
 * DSH already has a diff surface — its own primitive, its own tab — so this panel
 * does not draw comparisons. It draws *what changed*, and a click opens the
 * comparison as its own tab in the same column. That is the same gesture the rest
 * of the product uses for a changed file, and it keeps this panel a navigation
 * surface rather than a second editor.
 *
 * The tree is shaped like the workspace file tree beside it (ui-sidebar-files):
 * same 38px header, same 5px/10px rows, same 18px indent per level, same hover
 * fill, same folder glyphs, same `FileTypeIcon`. Two trees in one column should
 * not feel like two products. What differs is what a row *says*: the changed-line
 * counts and the status letter, which is the whole reason to open this tree
 * instead of the file tree.
 *
 * The header's controls are the product's split-button pill (the same hairline
 * 24px group the document header uses for its open-in-editor control): the
 * changes/history choice is one pill of two segments and the reload is a second
 * pill, so the two read as one control row instead of a segmented widget dropped
 * next to a round icon button.
 *
 * Submodules are disclosures inside the tree, not places the panel navigates to:
 * opening one shows that repository's changes nested beneath it, so the reader
 * never loses the tree they were reading.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { GitStore, GitState } from './store.js'
import type { GitFileChange } from './payload.js'
import { failureMessage, loadStatus } from './api.js'
import type { DiffTarget } from './diffAddress.js'
import { ChangesView } from './ChangesView.js'
import { HistoryPanel } from './HistoryPanel.js'

/** This package's copy namespace. */
const NS = 'dshGit'

/** Everything the body needs from its registrant. */
export interface GitBodyInjected {
  /** The Session's panel store. */
  readonly store: GitStore;
  /**
   * Open one comparison as its own tab.
   * @param target - which file, which side, and which repository node.
   */
  readonly openDiff: (target: DiffTarget) => void;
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
 * Draw the panel: header, tree, history.
 *
 * @param props - tab runtime (the Session and its lifetime), the store, the
 *   comparison opener, and copy.
 * @returns the panel.
 */
export function GitBody({ useTabInfo, store, openDiff, t, sessionId }: GitBodyProps): ReactNode {
  // One subscription to the store: every read below publishes through it, so two
  // tabs of this kind in one session draw the same repository.
  const [state, setState] = useState<GitState>(() => store.getSnapshot());
  useEffect(() => store.subscribe(() => { setState(store.getSnapshot()) }), [store]);

  const { tab } = useTabInfo();
  const signal = tab.signal;
  const rootRef = useRef<HTMLDivElement | null>(null);

  /** Read the working state for this Session's repository. */
  const refresh = useCallback(async (): Promise<void> => {
    if (signal.aborted) return;
    store.beginStatus();
    const result = await loadStatus(sessionId, undefined, signal);
    if (signal.aborted) return;
    if (result.ok) store.endStatus(result.value);
    else store.failStatus(result.error);
  }, [sessionId, signal, store]);

  // The first read.
  useEffect(() => {
    void refresh();
  }, [refresh]);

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

  const status = state.status;
  const repository = status.kind === 'ready' && status.value.isRepo ? status.value : undefined;

  /**
   * Open one changed file's comparison.
   *
   * The side is chosen here rather than in the tab: a path the index has and the
   * working tree does not is a staged change, and everything else reads the
   * working tree — which is what a reader comparing their own edits expects.
   *
   * @param file - the changed path.
   * @param scope - the submodule it lives in, or `undefined` for the root.
   */
  const openFile = (file: GitFileChange, scope: string | undefined): void => {
    const stagedOnly = scope === undefined && repository !== undefined;
    const stagedEntry = stagedOnly
      && repository.staged.some(entry => entry.path === file.path)
      && !repository.unstaged.some(entry => entry.path === file.path);
    openDiff({
      file: file.path,
      source: stagedEntry ? 'staged' : 'worktree',
      ...(scope === undefined ? {} : { scope }),
    });
  };

  const line = stateLine(status, t);
  if (line !== null) {
    return (
      <div className="dpg-root" ref={rootRef} data-git-state="empty">
        <div className="dpg-header" />
        <div className="dpg-state">{line}</div>
      </div>
    );
  }

  return (
    <div className="dpg-root" ref={rootRef} data-git-root={repository?.root}>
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
        <span className="dpg-pill">
          <button
            type="button"
            className="dpg-pillSegment dpg-pillIcon"
            aria-label={t('reload')}
            data-git-refresh
            onClick={() => { void refresh() }}
          >
            <IconRefreshOutlineRegular />
          </button>
        </span>
      </div>
      <div className="dpg-body">
        {state.view === 'changes' && (
          <div className="dpg-scroll dpg-tree">
            <ChangesView
              status={repository}
              sessionId={sessionId}
              signal={signal}
              collapsed={state.collapsed}
              onToggle={key => { store.toggleCollapsed(key) }}
              onSelect={openFile}
              t={t}
            />
          </div>
        )}
        {state.view === 'history' && (
          <HistoryPanel
            sessionId={sessionId}
            signal={signal}
            onOpenDiff={target => { openDiff(target) }}
            t={t}
          />
        )}
      </div>
    </div>
  );
}
