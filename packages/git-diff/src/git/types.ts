/**
 * Payload types of the Git workbench routes.
 *
 * These are the exact JSON shapes the Host serves on `/api/git.*`; the browser
 * half mirrors them in `client/payload.ts` because the two halves are built
 * separately (Node tsc vs. the browser bundle) and cannot share a source file.
 * The marker comments below fence the mirrored block: `test/unit/payload-sync.test.ts`
 * normalizes and compares the two copies, so a change on one side alone fails
 * verification instead of surfacing as an untyped `undefined` in the panel.
 *
 * Every path here is repository-relative and `/`-separated; the Host resolves
 * it against the repository root it discovered from the Session's working
 * directory.
 */

// @dsh-git-payload-begin
/** What a path differs as, derived from porcelain codes and diff headers. */
export type GitFileStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typeChanged'
  | 'conflicted'

/** One changed path, with its line counts when git reports them. */
export interface GitFileChange {
  /**
   * Repository-relative path, always slash-separated.
   *
   * An entry that lives inside a submodule carries the whole path from *this*
   * repository's root (`vendor/lib/src/a.ts`), so the change tree can fold the
   * submodule into an ordinary directory — exactly as ucode does.
   */
  readonly path: string
  readonly oldPath?: string
  readonly status: GitFileStatus
  /** Added lines; `null` for untracked, conflicted, binary, and rename entries. */
  readonly additions: number | null
  /** Deleted lines; `null` for untracked, conflicted, binary, and rename entries. */
  readonly deletions: number | null
  /**
   * The submodule this entry lives in, when it does.
   *
   * Present on every entry folded in from a submodule, and on the submodule's
   * own pointer row. The panel draws it as a marker on the row and uses it to
   * address the comparison inside the right repository.
   */
  readonly submodule?: string
  /**
   * The entry is the submodule's pointer itself (a gitlink), not a file inside
   * it. The panel marks those rows so a reader can tell "the pointer moved" from
   * "a file inside changed".
   */
  readonly gitlink?: boolean
}

/**
 * One submodule of the repository being browsed.
 *
 * A submodule appears in `git status` as a single entry whose "change" is a
 * pointer (the gitlink) plus, separately, whatever its own working tree holds.
 * Both are reported here so the tree can draw one node for it and the reader can
 * tell "the pointer moved" (a commit to record) from "there is uncommitted work
 * inside" (nothing to record) — git itself tells the two apart only by the two
 * different reads this payload combines.
 */
export interface GitSubmodule {
  /** Repository-relative path of the submodule's directory. */
  readonly path: string
  /** Final path segment, for the node's label. */
  readonly name: string
  /** The commit the submodule's working tree has checked out, when it is initialized. */
  readonly head?: string
  /** The checked-out commit differs from the one the parent's index records. */
  readonly commitChanged: boolean
  /** The submodule's own working tree has changes of its own. */
  readonly dirty: boolean
  /** The submodule has not been initialized, so its contents cannot be read. */
  readonly uninitialized: boolean
}

/** A repository's working state, grouped the way the panel draws it. */
export interface GitStatusPayload {
  readonly isRepo: true
  /** Absolute repository top level (the submodule's own root when reading one). */
  readonly root: string
  /** Final path segment of {@link GitStatusPayload.root}, for the tab header. */
  readonly rootName: string
  /**
   * Set when this payload describes a submodule rather than the Session's own
   * repository: the submodule's path inside the parent, which is what a
   * comparison inside it has to be addressed by.
   */
  readonly submodulePath?: string
  /** Current branch, absent for an unborn or detached HEAD. */
  readonly branch?: string
  /** Commits this branch has that its upstream does not, absent without an upstream. */
  readonly ahead?: number
  /** Commits the upstream has that this branch does not, absent without an upstream. */
  readonly behind?: number
  readonly staged: readonly GitFileChange[]
  readonly unstaged: readonly GitFileChange[]
  readonly untracked: readonly GitFileChange[]
  readonly conflicted: readonly GitFileChange[]
  /** Submodules this repository has checked out; empty for most repositories. */
  readonly submodules: readonly GitSubmodule[]
  /** How often the panel should re-read, in milliseconds; `0` means it does not. */
  readonly autoRefreshMs?: number
  /** The path list hit the Host's entry cap, so entries are missing. */
  readonly truncated: boolean
}

/** Why the working directory has no browsable repository. */
export type GitUnavailableReason = 'not-a-repository' | 'git-unavailable'

/** The directory is not inside a repository, or git cannot be run at all. */
export interface GitNotRepositoryPayload {
  readonly isRepo: false
  readonly reason: GitUnavailableReason
}

/** Either answer the status route can give; both are HTTP 200. */
export type GitStatusResult = GitStatusPayload | GitNotRepositoryPayload

/** One unified-diff hunk; `lines` entries keep their ` `/`+`/`-` marker. */
export interface GitDiffHunk {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly lines: readonly string[]
}

/** One file's comparison against a chosen side. */
export interface GitFileDiffPayload {
  readonly path: string
  readonly oldPath?: string
  readonly status: GitFileStatus
  /** Git refused to expand the content (binary file). */
  readonly binary: boolean
  readonly additions: number
  readonly deletions: number
  /** The hunk list hit the Host's line cap. */
  readonly truncated: boolean
  readonly hunks: readonly GitDiffHunk[]
}

/**
 * One side of a whole-file comparison, as `git.contents` serves it.
 *
 * `text` is absent exactly when there is no version on that side (an addition's
 * old side, a deletion's new side) or when the side is binary; `truncated` says
 * the inline cap cut the text. The browser hands the two sides to the diff
 * component, which prints the unchanged regions the hunk payload omits.
 */
export interface GitFileVersion {
  readonly text?: string
  /** The side holds a NUL byte, so there is no text to print. */
  readonly binary: boolean
  /** The side exceeded the inline cap and its text was cut. */
  readonly truncated: boolean
}

/** Both sides of one file's comparison, for expanding unchanged regions. */
export interface GitContentsPayload {
  /** Repository-relative path the comparison was requested for. */
  readonly path: string
  /** The old side; absent when that side has no file. */
  readonly old?: GitFileVersion
  /** The new side; absent when that side has no file. */
  readonly new?: GitFileVersion
}

/** One commit as the history list shows it. */
export interface GitCommitSummary {
  readonly hash: string
  readonly shortHash: string
  readonly subject: string
  readonly authorName: string
  /** ISO-8601 author instant. */
  readonly authoredAt: string
  /** Decorations (branch, tag, `HEAD ->`) as git printed them, split on commas. */
  readonly refs: readonly string[]
}

/** One page of history. */
export interface GitLogPayload {
  readonly commits: readonly GitCommitSummary[]
  /** Older commits exist past this page. */
  readonly hasMore: boolean
}

/** One commit's complete metadata. */
export interface GitCommitDetail extends GitCommitSummary {
  readonly body: string
  readonly parents: readonly string[]
}

/** One commit with the paths it changed. */
export interface GitShowPayload {
  readonly commit: GitCommitDetail
  readonly files: readonly GitFileChange[]
  /** The path list hit the Host's entry cap. */
  readonly truncated: boolean
}
// @dsh-git-payload-end

/** Which side a file comparison reads. */
export type GitDiffSource = 'worktree' | 'staged' | 'commit'

/**
 * The comparison sides one file's `git.contents` request asks for.
 *
 * Shared by the Host reader and both client call sites, so the three ways a
 * comparison can be drawn (worktree, staged, commit) are named once.
 */
export interface GitContentsRequest {
  /** Absolute repository root (the submodule's own root when reading one). */
  readonly root: string
  /** Repository-relative path, already fenced by `assertRepoRelative`. */
  readonly file: string
  readonly source: GitDiffSource
  /** Required when `source` is `commit`. */
  readonly commit?: string
}

/** One error the routes answer with, in the shape `{ error }` carries. */
export type GitErrorCode =
  | 'git/invalid-request'
  | 'git/session-not-found'
  | 'git/not-a-repository'
  | 'git/failed'
  | 'git/timeout'
  | 'git/unavailable'
