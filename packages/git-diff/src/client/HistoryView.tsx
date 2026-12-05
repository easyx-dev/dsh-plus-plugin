/*
 * The commit list, with the selected commit marked.
 *
 * Rows follow the same metrics as the change tree beside them: a commit is one
 * row of the same list, so a reader switching between the two is not relearning
 * the column. The subject is the row's label, and the hash, author, and time are
 * the second line, because the subject is what a reader scans for.
 *
 * Nothing navigates and nothing expands: the commit opens in the right pane,
 * exactly as a changed file does, so the list stays where it was.
 */

import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { GitCommitSummary } from './payload.js'
import type { Load } from './store.js'
import { failureMessage } from './api.js'

/**
 * Shorten an ISO instant for a one-line commit label.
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

/** One commit row. */
function CommitRow({ commit, selected, onSelect }: {
  readonly commit: GitCommitSummary;
  readonly selected: boolean;
  readonly onSelect: (hash: string) => void;
}): ReactNode {
  return (
    <li className="dpg-item">
      <button
        type="button"
        className="dpg-commit"
        aria-selected={selected}
        data-git-commit-row={commit.hash}
        onClick={() => { onSelect(commit.hash) }}
      >
        <span className="dpg-commitHead">
          <span className="dpg-subject">{commit.subject === '' ? commit.shortHash : commit.subject}</span>
        </span>
        <span className="dpg-meta">
          {[commit.shortHash, commit.authorName, shortTime(commit.authoredAt)].filter(part => part !== '').join(' \u00b7 ')}
        </span>
        {commit.refs.length > 0 && (
          <span className="dpg-refs">
            {commit.refs.map(ref => <span key={ref} className="dpg-ref">{ref}</span>)}
          </span>
        )}
      </button>
    </li>
  )
}

/** Props of the commit list. */
export interface HistoryViewProps {
  readonly commits: readonly GitCommitSummary[];
  readonly log: Load<readonly GitCommitSummary[]>;
  readonly hasMore: boolean;
  /** The commit the right pane is showing, by full hash. */
  readonly selectedHash: string | undefined;
  readonly onSelect: (hash: string) => void;
  readonly onMore: () => void;
  readonly onRetry: () => void;
  readonly t: TranslateNS<'dshGit'>;
}

/**
 * Draw the commit list.
 *
 * @param props - the loaded pages, the selection, and copy.
 * @returns the list, or the state that stands in for one.
 */
export function HistoryView({
  commits, log, hasMore, selectedHash, onSelect, onMore, onRetry, t,
}: HistoryViewProps): ReactNode {
  if (log.kind === 'failed') {
    return (
      <p className="dpg-note dpg-noteError" data-git-history="failed">
        {failureMessage(log.error)}
        <button type="button" className="dpg-more" onClick={onRetry}>{t('reload')}</button>
      </p>
    );
  }
  if ((log.kind === 'loading' || log.kind === 'idle') && commits.length === 0) {
    return <p className="dpg-note" data-git-history="loading">{t('history.loading')}</p>;
  }
  if (commits.length === 0) return <p className="dpg-note" data-git-history="empty">{t('history.empty')}</p>;
  return (
    <div data-git-history="list">
      <ul className="dpg-level">
        {commits.map(commit => (
          <CommitRow
            key={commit.hash}
            commit={commit}
            selected={commit.hash === selectedHash}
            onSelect={onSelect}
          />
        ))}
      </ul>
      {hasMore && (
        <button type="button" className="dpg-more" onClick={onMore} data-git-history-more>{t('history.more')}</button>
      )}
    </div>
  );
}
