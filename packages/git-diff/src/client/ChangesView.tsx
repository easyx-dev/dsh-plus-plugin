/*
 * The changes list: the working state, grouped and folded into a tree.
 *
 * The tree is shaped like the workspace file tree beside it (ui-sidebar-files):
 * same row metrics, same folder glyphs, same 18px indent per level, same hover
 * fill, same FileTypeIcon — because the two are read by the same person in the
 * same column, and a second tree that looked different would only be a second
 * thing to learn. What differs is what a row says: a file carries its
 * changed-line counts and its status letter, which is the whole reason to look
 * at this tree instead of the file tree.
 *
 * Staged and unstaged are two groups rather than four, matching how the panel is
 * read: untracked and conflicted entries belong to neither side of the index, so
 * they live in the unstaged group and are told apart by their status letter. A
 * group with nothing in it is not drawn at all.
 *
 * ## Submodules open in place, and that is the whole point
 *
 * A submodule is a repository, so a row for it cannot be a file to compare. It is
 * a *disclosure*, exactly like a directory: opening it shows the changes inside
 * that repository, nested under the row, one level deeper. It is deliberately not
 * a place the panel navigates to — a submodule is part of this working tree, and
 * replacing the tree to look inside one would make the reader lose where they
 * were and give them a back button to worry about.
 *
 * A submodule also reports two independent facts — whether its pointer moved (a
 * commit to record in the parent) and whether its own working tree is dirty
 * (nothing to record here). Collapsing those into one "modified" would lose the
 * only thing a reader needs to decide what to do next, so both are drawn.
 *
 * ## The tree starts open
 *
 * Every node — a directory, or a submodule and the directories inside it — is
 * drawn open until the reader closes it. The panel was opened to answer "what
 * changed", and a tree that starts folded answers it with a row per directory
 * instead of a row per file; the reader would be clicking to reveal the very
 * thing they came for. What that costs is bounded: a change set is small by
 * nature, and a submodule's own state is read once per node, when the panel
 * mounts rather than on a click.
 *
 * The open state therefore lives as a set of *closed* keys: the default is not a
 * value to store, and a session that has closed nothing stores nothing.
 */

import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  FileTypeIcon,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconFolderCloseRegular,
  IconFolderOpenRegular,
  IconBranchOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { GitFileChange, GitStatusPayload, GitSubmodule } from './payload.js'
import type { Load } from './store.js'
import { failureMessage, loadStatus } from './api.js'
import { buildTree, countFiles, STATUS_LETTER, totalsOf, type ChangeNode } from './tree.js'

/** How deep submodules are followed before their contents stop being readable. */
const MAX_SUBMODULE_DEPTH = 3

/** One group of the changes list. */
interface Group {
  readonly id: 'staged' | 'unstaged'
  readonly label: 'changes.staged' | 'changes.unstaged'
  readonly files: readonly GitFileChange[]
}

/** The groups a repository state draws, in order, with empty ones dropped. */
function groupsOf(status: GitStatusPayload): Group[] {
  const groups: Group[] = [
    { id: 'staged', label: 'changes.staged', files: status.staged },
    // Untracked and conflicted entries are on neither side of the index, so they
    // join the unstaged group; their status letters distinguish them.
    { id: 'unstaged', label: 'changes.unstaged', files: [...status.unstaged, ...status.untracked, ...status.conflicted] },
  ]
  return groups.filter(group => group.files.length > 0)
}

/** The class a status letter is drawn with, so the row's colour says what it is. */
function markClass(status: GitFileChange['status']): string {
  if (status === 'added') return 'dpg-mark dpg-mark-add'
  if (status === 'deleted') return 'dpg-mark dpg-mark-del'
  return 'dpg-mark dpg-mark-mod'
}

/** One file row. */
function FileRow({ file, scope, onSelect, t }: {
  readonly file: GitFileChange;
  /** The submodule this file lives in, or `undefined` for the Session's repository. */
  readonly scope: string | undefined;
  readonly onSelect: (file: GitFileChange, scope: string | undefined) => void;
  readonly t: TranslateNS<'dshGit'>;
}): ReactNode {
  const name = file.path.split('/').pop() ?? file.path
  const additions = file.additions ?? 0;
  const deletions = file.deletions ?? 0;
  // A rename is worth showing as its two names: the row draws the new one, and
  // the tooltip is the only place the old one fits.
  const title = file.oldPath === undefined ? file.path : file.oldPath + ' \u2192 ' + file.path
  return (
    <li className="dpg-item">
      <button
        type="button"
        className="dpg-row"
        data-git-file={file.path}
        title={title}
        onClick={() => { onSelect(file, scope) }}
      >
        <FileTypeIcon path={name} size={16} className="dpg-fileIcon" />
        <span className="dpg-name">{name}</span>
        {additions > 0 && <span className="dpg-added" data-git-added>{'+' + String(additions)}</span>}
        {deletions > 0 && <span className="dpg-deleted" data-git-deleted>{'-' + String(deletions)}</span>}
        <span className={markClass(file.status)} data-git-status={file.status} title={t('changes.status', { status: file.status })}>
          {STATUS_LETTER[file.status]}
        </span>
      </button>
    </li>
  )
}

/**
 * One node's rows, recursing into directories.
 *
 * A directory is open unless the reader closed it: the change list is short and
 * the question the panel answers is "what changed", which a fully folded tree
 * answers with a row per directory instead of a row per file.
 */
function Node({ node, scope, collapsed, onToggle, onSelect, t }: {
  readonly node: ChangeNode<GitFileChange>;
  readonly scope: string | undefined;
  readonly collapsed: ReadonlySet<string>;
  readonly onToggle: (path: string) => void;
  readonly onSelect: (file: GitFileChange, scope: string | undefined) => void;
  readonly t: TranslateNS<'dshGit'>;
}): ReactNode {
  if (node.file !== undefined) return <FileRow file={node.file} scope={scope} onSelect={onSelect} t={t} />
  const open = !collapsed.has(keyOf(scope, node.path))
  return (
    <li className="dpg-item">
      <button
        type="button"
        className="dpg-row"
        aria-expanded={open}
        data-git-dir={node.path}
        onClick={() => { onToggle(keyOf(scope, node.path)) }}
      >
        {open ? <IconChevronDownOutlineRegular className="dpg-caret" /> : <IconChevronRightOutlineRegular className="dpg-caret" />}
        {open ? <IconFolderOpenRegular className="dpg-icon" /> : <IconFolderCloseRegular className="dpg-icon" />}
        <span className="dpg-name">{node.name}</span>
        <span className="dpg-count">{countFiles(node)}</span>
      </button>
      {open && (
        <ul className="dpg-level">
          {node.children.map(child => (
            <Node key={child.path} node={child} scope={scope} collapsed={collapsed} onToggle={onToggle} onSelect={onSelect} t={t} />
          ))}
        </ul>
      )}
    </li>
  )
}

/**
 * The tree's key for one path.
 *
 * A directory inside a submodule and one in the parent can share a name, so open
 * state is keyed by the repository it belongs to, not by the path alone.
 *
 * @param scope - the submodule the path lives in, or `undefined` for the root.
 * @param path - the repository-relative path.
 * @returns the key to store in the closed set.
 */
function keyOf(scope: string | undefined, path: string): string {
  return scope === undefined ? path : scope + '/' + path
}

/**
 * Read one submodule's own working state, once, when its node is first drawn.
 *
 * Nodes start open, so this read happens as the panel mounts rather than on a
 * click; what it deliberately does *not* do is repeat on every refresh, because
 * a repository with a dozen submodules would then pay for a dozen repository
 * reads each time the tree reloads. A node the reader has closed keeps its answer
 * for when they reopen it.
 *
 * @param path - the submodule's repository-relative path.
 * @param open - whether the node is drawn open.
 * @param sessionId - the Session the panel belongs to.
 * @param signal - the panel's lifetime.
 * @returns the read's state, starting idle.
 */
function useSubmoduleStatus(
  path: string,
  open: boolean,
  sessionId: string,
  signal: AbortSignal,
): Load<GitStatusPayload> {
  const [state, setState] = useState<Load<GitStatusPayload>>({ kind: 'idle' })
  useEffect(() => {
    if (!open || state.kind !== 'idle') return
    setState({ kind: 'loading' })
    void loadStatus(sessionId, path, signal)
      .then(result => {
        if (signal.aborted) return
        if (!result.ok) { setState({ kind: 'failed', error: result.error }); return }
        if (!result.value.isRepo) {
          setState({ kind: 'failed', error: { kind: 'refused', message: result.value.reason } });
          return;
        }
        setState({ kind: 'ready', value: result.value });
      })
      .catch(() => {
        // An aborted read is the panel closing, which needs no state.
      });
  }, [open, path, sessionId, signal, state.kind])
  return state
}

/** One submodule: a repository inside this one, opened in place. */
function SubmoduleNode({ submodule, scope, depth, collapsed, onToggle, onSelect, sessionId, signal, t }: {
  readonly submodule: GitSubmodule;
  /** The submodule this one is nested in, for keying and for the diff address. */
  readonly scope: string | undefined;
  readonly depth: number;
  readonly collapsed: ReadonlySet<string>;
  readonly onToggle: (path: string) => void;
  readonly onSelect: (file: GitFileChange, scope: string | undefined) => void;
  readonly sessionId: string;
  readonly signal: AbortSignal;
  readonly t: TranslateNS<'dshGit'>;
}): ReactNode {
  // The diff address names the repository node the file belongs to, so a nested
  // submodule contributes its whole path, not just its own name.
  const here = scope === undefined ? submodule.path : scope + '/' + submodule.path;
  const key = keyOf(scope, submodule.path)
  // Submodules are open by default too: a repository inside this one is part of
  // the same change set, and hiding it behind a click would hide its files.
  const open = !collapsed.has(key)
  const inner = useSubmoduleStatus(here, open, sessionId, signal)
  // The two facts are independent, and each has its own word: the pointer moved
  // is a change to record in the parent, uncommitted work inside is not.
  const state = submodule.uninitialized
    ? t('submodule.uninitialized')
    : [submodule.commitChanged ? t('submodule.moved') : '', submodule.dirty ? t('submodule.dirty') : '']
      .filter(part => part !== '').join(' · ')
  return (
    <li className="dpg-item">
      <button
        type="button"
        className="dpg-row dpg-submodule"
        aria-expanded={open}
        data-git-submodule={here}
        title={here}
        onClick={() => { onToggle(key) }}
      >
        {open ? <IconChevronDownOutlineRegular className="dpg-caret" /> : <IconChevronRightOutlineRegular className="dpg-caret" />}
        <IconBranchOutlineRegular className="dpg-icon" />
        <span className="dpg-name">{submodule.name}</span>
        {state !== '' && <span className="dpg-submoduleState" data-git-submodule-state>{state}</span>}
      </button>
      {open && (
        <div className="dpg-level dpg-submoduleBody" data-git-submodule-body={here}>
          {submodule.uninitialized
            ? <p className="dpg-note">{t('submodule.notCheckedOut')}</p>
            : inner.kind === 'failed'
              ? <p className="dpg-note dpg-noteError">{failureMessage(inner.error)}</p>
              : inner.kind !== 'ready'
                ? <p className="dpg-note">{t('status.loading')}</p>
                : <TreeOf status={inner.value} scope={here} depth={depth + 1} collapsed={collapsed} onToggle={onToggle} onSelect={onSelect} sessionId={sessionId} signal={signal} t={t} />}
        </div>
      )}
    </li>
  )
}

/**
 * One group's header: its name, and what the group adds up to.
 *
 * The totals ride the header rather than the rows alone because that is the
 * question a header answers — "is the staged half worth reading first?" — and
 * because a directory row already shows its own file count in the same slot, so
 * the eye learns one place to look for a summary.
 *
 * @param props - the group's name and either its line totals or its entry count.
 * @returns the header row.
 */
function GroupLabel({ label, totals, count }: {
  readonly label: string;
  readonly totals?: { readonly additions: number; readonly deletions: number };
  readonly count?: number;
}): ReactNode {
  const additions = totals?.additions ?? 0
  const deletions = totals?.deletions ?? 0
  return (
    <div className="dpg-groupLabel">
      <span className="dpg-groupName">{label}</span>
      <span className="dpg-groupMeta">
        {count !== undefined && <span className="dpg-groupCount">{String(count)}</span>}
        {additions > 0 && <span className="dpg-added" data-git-added>{'+' + String(additions)}</span>}
        {deletions > 0 && <span className="dpg-deleted" data-git-deleted>{'-' + String(deletions)}</span>}
      </span>
    </div>
  )
}

/**
 * The contents of one repository node: its submodules, then its groups.
 *
 * @param props - the state, which node it belongs to, and the tree's callbacks.
 * @returns the groups, or the clean-tree note.
 */
function TreeOf({ status, scope, depth, collapsed, onToggle, onSelect, sessionId, signal, t }: {
  readonly status: GitStatusPayload;
  readonly scope: string | undefined;
  readonly depth: number;
  readonly collapsed: ReadonlySet<string>;
  readonly onToggle: (path: string) => void;
  readonly onSelect: (file: GitFileChange, scope: string | undefined) => void;
  readonly sessionId: string;
  readonly signal: AbortSignal;
  readonly t: TranslateNS<'dshGit'>;
}): ReactNode {
  const groups = useMemo(() => groupsOf(status), [status])
  const trees = useMemo(
    // Each group's header states its own totals: a reader deciding whether the
    // staged half is worth reviewing should not have to add up row by row.
    () => groups.map(group => ({ group, tree: buildTree(group.files), totals: totalsOf(group.files) })),
    [groups],
  )
  const submodules = depth >= MAX_SUBMODULE_DEPTH ? [] : status.submodules
  if (groups.length === 0 && submodules.length === 0) {
    return <p className="dpg-note" data-git-changes="clean">{t('changes.clean')}</p>
  }
  return (
    <>
      {trees.map(({ group, tree, totals }) => (
        <section key={group.id} className="dpg-group" data-git-group={group.id}>
          <GroupLabel label={t(group.label)} totals={totals} />
          <ul className="dpg-level">
            {tree.children.map(child => (
              <Node key={child.path} node={child} scope={scope} collapsed={collapsed} onToggle={onToggle} onSelect={onSelect} t={t} />
            ))}
          </ul>
        </section>
      ))}
      {/* Submodules sit below the file groups: they are the least frequently
          opened node and the most expensive one to read, so the ordinary changes
          stay where the eye lands first. */}
      {submodules.length > 0 && (
        <section className="dpg-group" data-git-group="submodules">
          <GroupLabel label={t('changes.submodules')} count={submodules.length} />
          <ul className="dpg-level">
            {submodules.map(submodule => (
              <SubmoduleNode
                key={submodule.path}
                submodule={submodule}
                scope={scope}
                depth={depth}
                collapsed={collapsed}
                onToggle={onToggle}
                onSelect={onSelect}
                sessionId={sessionId}
                signal={signal}
                t={t}
              />
            ))}
          </ul>
        </section>
      )}
      {status.truncated && <p className="dpg-note">{t('changes.truncated')}</p>}
    </>
  )
}

/** Props of the changes list. */
export interface ChangesViewProps {
  /** The Session's state, or `undefined` while it reads. */
  readonly status: GitStatusPayload | undefined;
  readonly sessionId: string;
  readonly signal: AbortSignal;
  /** The nodes the reader closed; everything else is open. */
  readonly collapsed: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  readonly onSelect: (file: GitFileChange, scope: string | undefined) => void;
  readonly t: TranslateNS<'dshGit'>;
}

/**
 * Draw the working state.
 *
 * @param props - the state, the tree's open nodes, and copy.
 * @returns the tree, or the clean-tree note.
 */
export function ChangesView({ status, sessionId, signal, collapsed, onToggle, onSelect, t }: ChangesViewProps): ReactNode {
  if (status === undefined) return <p className="dpg-note" data-git-changes="loading">{t('status.loading')}</p>
  return (
    <div data-git-changes="tree">
      <TreeOf
        status={status}
        scope={undefined}
        depth={0}
        collapsed={collapsed}
        onToggle={onToggle}
        onSelect={onSelect}
        sessionId={sessionId}
        signal={signal}
        t={t}
      />
    </div>
  )
}
