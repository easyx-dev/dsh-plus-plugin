/*
 * The changes list: the working state, grouped and folded into a tree.
 *
 * The tree is shaped like the workspace file tree beside it (ui-sidebar-files):
 * same row metrics, same folder glyphs, same 18px indent per level, same hover
 * fill, same FileTypeIcon — because the two are read by the same person in the
 * same column, and a second tree that looked different would only be a second
 * thing to learn. What differs is what a row says: a file carries its
 * changed-line counts and its status letter, and the row the right pane is
 * showing stays selected — the same two-pane gesture ucode's workbench uses.
 *
 * Staged and unstaged are two groups rather than four, matching how the panel is
 * read: untracked and conflicted entries belong to neither side of the index, so
 * they live in the unstaged group and are told apart by their status letter. A
 * group with nothing in it is not drawn at all.
 *
 * ## A submodule is an ordinary directory with a mark
 *
 * A submodule's changes are folded into this repository's change set (the Host
 * addresses them with the submodule in the path), so the tree does **not** get a
 * separate "submodules" section: the submodule is a directory like any other,
 * and its files are listed under it with the paths they have inside it. Its
 * pointer change — the gitlink — is a row of its own, listed first under the
 * directory, exactly as ucode draws it.
 *
 * The one thing that sets it apart is the mark: the directory row draws the
 * branch glyph and a small "sub" badge, so a reader can tell a repository
 * nested in this one from a plain folder without opening anything. A pointer
 * row carries its own mark too, because "the pointer moved" and "a file inside
 * changed" are different changes.
 *
 * ## The tree starts open
 *
 * Every node is drawn open until the reader closes it. The panel was opened to
 * answer "what changed", and a tree that starts folded answers it with a row per
 * directory instead of a row per file.
 *
 * The open state therefore lives as a set of *closed* keys: the default is not a
 * value to store, and a session that has closed nothing stores nothing.
 */

import { useMemo } from 'react'
import type { ReactNode } from 'react'
import {
  FileTypeIcon,
  IconBranchOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconFolderCloseRegular,
  IconFolderOpenRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { GitFileChange, GitStatusPayload } from './payload.js'
import { buildTree, countFiles, marksOf, STATUS_LETTER, totalsOf, type ChangeNode } from './tree.js'

/** Which side a file's comparison reads. */
type FileSource = 'worktree' | 'staged'

/** One row's selection identity: the file, the side, and the repository it lives in. */
export interface FileSelection {
  readonly file: string
  readonly source: FileSource
}

/** One group of the changes list. */
interface Group {
  readonly id: 'staged' | 'unstaged'
  readonly label: 'changes.staged' | 'changes.unstaged'
  readonly files: readonly GitFileChange[]
  /** Which side every file of this group compares. */
  readonly source: FileSource
}

/** The groups a repository state draws, in order, with empty ones dropped. */
function groupsOf(status: GitStatusPayload): Group[] {
  const groups: Group[] = [
    { id: 'staged', label: 'changes.staged', files: status.staged, source: 'staged' },
    // Untracked and conflicted entries are on neither side of the index, so they
    // join the unstaged group; their status letters distinguish them.
    {
      id: 'unstaged',
      label: 'changes.unstaged',
      files: [...status.unstaged, ...status.untracked, ...status.conflicted],
      source: 'worktree',
    },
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
function FileRow({ file, source, selected, onSelect, t }: {
  readonly file: GitFileChange;
  readonly source: FileSource;
  readonly selected: boolean;
  readonly onSelect: (file: GitFileChange, source: FileSource) => void;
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
        aria-selected={selected}
        data-git-file={file.path}
        data-git-gitlink={file.gitlink === true ? '' : undefined}
        title={title}
        onClick={() => { onSelect(file, source) }}
      >
        {file.gitlink === true
          ? <IconBranchOutlineRegular className="dpg-fileIcon dpg-submoduleGlyph" />
          : <FileTypeIcon path={name} size={16} className="dpg-fileIcon" />}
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

/** Props every tree level shares. */
interface LevelProps {
  readonly collapsed: ReadonlySet<string>
  readonly selected: FileSelection | undefined
  readonly onToggle: (path: string) => void
  readonly onSelect: (file: GitFileChange, source: FileSource) => void
  readonly t: TranslateNS<'dshGit'>
}

/**
 * The submodule one directory node stands for, if it stands for one.
 *
 * A submodule is not marked by having a pointer row — the pointer is often clean
 * while files inside it changed — but by its entries naming it as their
 * repository. The shallowest such entry wins, which is the submodule itself.
 *
 * @param node - a directory node.
 * @returns the submodule's repository-relative path, or `undefined` for a plain folder.
 */
function submoduleNodeOf(node: ChangeNode<GitFileChange>): string | undefined {
  let marked = false
  const collect = (current: ChangeNode<GitFileChange>): void => {
    // Entries inside a submodule name it; a subdirectory of one names the same
    // repository, so the comparison against this node's own path is what tells
    // the submodule's root from a folder inside it.
    if (current.file?.submodule === node.path) marked = true
    for (const child of current.children) collect(child)
  }
  collect(node)
  return marked ? node.path : undefined
}

/**
 * One node's rows, recursing into directories.
 *
 * A node that is both a change of its own and a directory — a submodule — draws
 * as a directory, with its pointer row listed first underneath: that pointer is
 * the change a parent commit records, and hiding it inside the list would make
 * "the pointer moved" look like an ordinary file edit.
 */
function Node({ node, source, level }: {
  readonly node: ChangeNode<GitFileChange>;
  readonly source: FileSource;
  readonly level: LevelProps;
}): ReactNode {
  const { collapsed, selected, onToggle, onSelect, t } = level
  const open = !collapsed.has(node.path)
  const entry = node.file
  // A submodule's directory row carries its own static state words: the pointer
  // moved is a commit to record here, uncommitted work inside is not.
  if (node.children.length === 0) {
    return entry === undefined
      ? null
      : (
        <FileRow
          file={entry}
          source={source}
          selected={selected !== undefined && selected.file === entry.path && selected.source === source}
          onSelect={onSelect}
          t={t}
        />
      )
  }
  const marks = marksOf(node, file => (file.gitlink === true ? 'T' : STATUS_LETTER[file.status]))
  // A submodule node is the one whose entries name it as their repository — not
  // only the pointer row, which is absent when the pointer is clean and only the
  // files inside moved.
  const isSubmodule = submoduleNodeOf(node) !== undefined
  return (
    <li className="dpg-item">
      <button
        type="button"
        className="dpg-row"
        aria-expanded={open}
        data-git-dir={node.path}
        data-git-submodule={isSubmodule ? node.path : undefined}
        title={node.path}
        onClick={() => { onToggle(node.path) }}
      >
        {open ? <IconChevronDownOutlineRegular className="dpg-caret" /> : <IconChevronRightOutlineRegular className="dpg-caret" />}
        {isSubmodule
          ? <IconBranchOutlineRegular className="dpg-icon dpg-submoduleGlyph" />
          : open ? <IconFolderOpenRegular className="dpg-icon" /> : <IconFolderCloseRegular className="dpg-icon" />}
        <span className="dpg-name">{node.name}</span>
        {isSubmodule && <span className="dpg-submoduleBadge" data-git-submodule-badge>{t('submodule.badge')}</span>}
        <span className="dpg-dirMarks">
          {marks.map(letter => <span key={letter} className="dpg-mark dpg-mark-mod">{letter}</span>)}
        </span>
        <span className="dpg-count">{countFiles(node)}</span>
      </button>
      {open && (
        <ul className="dpg-level">
          {entry !== undefined && (
            <FileRow
              file={entry}
              source={source}
              selected={selected !== undefined && selected.file === entry.path && selected.source === source}
              onSelect={onSelect}
              t={t}
            />
          )}
          {node.children.map(child => (
            <Node key={child.path} node={child} source={source} level={level} />
          ))}
        </ul>
      )}
    </li>
  )
}

/**
 * One group's header: its name, and what the group adds up to.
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

/** Props of the changes list. */
export interface ChangesViewProps {
  /** The Session's state, or `undefined` while it reads. */
  readonly status: GitStatusPayload | undefined;
  /** The nodes the reader closed; everything else is open. */
  readonly collapsed: ReadonlySet<string>;
  /** The row the right pane is showing. */
  readonly selected: FileSelection | undefined;
  readonly onToggle: (key: string) => void;
  readonly onSelect: (file: GitFileChange, source: FileSource) => void;
  readonly t: TranslateNS<'dshGit'>;
}

/**
 * Draw the working state.
 *
 * @param props - the state, the tree's open nodes, and copy.
 * @returns the tree, or the clean-tree note.
 */
export function ChangesView({ status, collapsed, selected, onToggle, onSelect, t }: ChangesViewProps): ReactNode {
  const levels = useMemo(() => (status === undefined ? [] : groupsOf(status).map(group => ({
    group,
    tree: buildTree(group.files),
    totals: totalsOf(group.files),
  }))), [status])

  if (status === undefined) return <p className="dpg-note" data-git-changes="loading">{t('status.loading')}</p>
  return (
    <div data-git-changes="tree">
      {levels.length === 0
        ? <p className="dpg-note" data-git-changes="clean">{t('changes.clean')}</p>
        : levels.map(({ group, tree, totals }) => (
          <section key={group.id} className="dpg-group" data-git-group={group.id}>
            <GroupLabel label={t(group.label)} totals={totals} />
            <ul className="dpg-level">
              {tree.children.map(child => (
                <Node
                  key={child.path}
                  node={child}
                  source={group.source}
                  level={{ collapsed, selected, onToggle, onSelect, t }}
                />
              ))}
            </ul>
          </section>
        ))}
      {status.truncated && <p className="dpg-note">{t('changes.truncated')}</p>}
    </div>
  )
}
