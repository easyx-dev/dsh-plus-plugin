/*
 * The commit list, with each commit as a disclosure.
 *
 * Rows follow the same metrics as the change tree above them: a commit is one row
 * of the same list, so a reader switching between the two is not relearning the
 * column. The subject is the row's label, and the hash, author, and time are the
 * second line, because the subject is what a reader scans for.
 *
 * Opening a commit shows its message and the files it touched, nested under the
 * row. Nothing navigates: the list stays where it was, and the next commit is
 * still one row below the one being read.
 */

import type { ReactNode } from 'react'
import {
  FileTypeIcon,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { GitCommitSummary, GitShowPayload } from './payload.js'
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

/** One commit's opened contents: its message and the files it changed. */
function CommitFiles({ detail, hash, onOpenDiff, t }: {
  readonly detail: Load<GitShowPayload> | undefined;
  readonly hash: string;
  readonly onOpenDiff: (hash: string, file: string) => void;
  readonly t: TranslateNS<'dshGit'>;
}): ReactNode {
  if (detail === undefined || detail.kind === 'loading' || detail.kind === 'idle') {
    return <p className="dpg-note" data-git-commit="loading">{t('history.loading')}</p>
  }
  if (detail.kind === 'failed') {
    return <p className="dpg-note dpg-noteError" data-git-commit="failed">{failureMessage(detail.error)}</p>
  }
  const { commit, files } = detail.value
  const meta = [commit.authorName, shortTime(commit.authoredAt)].filter(part => part !== '').join(' · ')
  return (
    <div data-git-commit="ready">
      {commit.body.trim() !== '' && <p className="dpg-note dpg-commitMessage">{commit.body.trim()}</p>}
      <div className="dpg-groupLabel">
        <span className="dpg-groupName">{t('history.files')}</span>
        <span className="dpg-groupMeta">
          <span className="dpg-groupCount">{String(files.length)}</span>
          <span className="dpg-meta">{meta}</span>
        </span>
      </div>
      {files.length === 0 && <p className="dpg-note">{t('diff.empty')}</p>}
      <ul className="dpg-level">
        {files.map(file => (
          <li className="dpg-item" key={file.path}>
            <button
              type="button"
              className="dpg-row"
              data-git-file={file.path}
              title={file.oldPath === undefined ? file.path : file.oldPath + ' \u2192 ' + file.path}
              onClick={() => { onOpenDiff(hash, file.path) }}
            >
              <FileTypeIcon path={file.path} size={16} className="dpg-fileIcon" />
              <span className="dpg-name">{file.path}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** One commit row: the subject, its facts, and its disclosure. */
function CommitRow({ commit, open, detail, onToggle, onOpenDiff, t }: {
  readonly commit: GitCommitSummary;
  readonly open: boolean;
  readonly detail: Load<GitShowPayload> | undefined;
  readonly onToggle: (hash: string) => void;
  readonly onOpenDiff: (hash: string, file: string) => void;
  readonly t: TranslateNS<'dshGit'>;
}): ReactNode {
  return (
    <li className="dpg-item">
      <button
        type="button"
        className="dpg-commit"
        aria-expanded={open}
        data-git-commit-row={commit.hash}
        onClick={() => { onToggle(commit.hash) }}
      >
        <span className="dpg-commitHead">
          {open
            ? <IconChevronDownOutlineRegular className="dpg-caret" />
            : <IconChevronRightOutlineRegular className="dpg-caret" />}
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
      {open && (
        <div className="dpg-level dpg-commitOpen" data-git-commit-body={commit.hash}>
          <CommitFiles detail={detail} hash={commit.hash} onOpenDiff={onOpenDiff} t={t} />
        </div>
      )}
    </li>
  )
}

/** Props of the commit list. */
export interface HistoryViewProps {
  readonly commits: readonly GitCommitSummary[];
  readonly log: Load<readonly GitCommitSummary[]>;
  readonly hasMore: boolean;
  /** The commits whose contents are open, by full hash. */
  readonly expanded: ReadonlySet<string>;
  /** Commit details read so far, by full hash. */
  readonly details: Readonly<Record<string, Load<GitShowPayload>>>;
  readonly onToggle: (hash: string) => void;
  readonly onOpenDiff: (hash: string, file: string) => void;
  readonly onMore: () => void;
  readonly onRetry: () => void;
  readonly t: TranslateNS<'dshGit'>;
}

/**
 * Draw the commit list.
 *
 * @param props - the loaded pages, the open commits, and copy.
 * @returns the list, or the state that stands in for one.
 */
export function HistoryView({
  commits, log, hasMore, expanded, details, onToggle, onOpenDiff, onMore, onRetry, t,
}: HistoryViewProps): ReactNode {
  if (log.kind === 'failed') {
    return (
      <p className="dpg-note dpg-noteError" data-git-history="failed">
        {failureMessage(log.error)}
        <button type="button" className="dpg-more" onClick={onRetry}>{t('reload')}</button>
      </p>
    );
  }
  if (log.kind === 'loading' && commits.length === 0) {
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
            open={expanded.has(commit.hash)}
            detail={details[commit.hash]}
            onToggle={onToggle}
            onOpenDiff={onOpenDiff}
            t={t}
          />
        ))}
      </ul>
      {hasMore && (
        <button type="button" className="dpg-more" onClick={onMore} data-git-history-more>{t('history.more')}</button>
      )}
    </div>
  );
}
