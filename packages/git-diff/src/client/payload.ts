/**
 * The payload shapes the Git routes answer with, mirrored from the Host.
 *
 * ## Why this file duplicates `src/git/types.ts`
 *
 * The two halves of this package are built by different toolchains — the Host
 * half by `tsc` against Node, the browser half by esbuild against the platform
 * module table — and they cannot import each other: a client bundle that pulled
 * `../src/git/types.ts` would drag the Host's module graph into the browser.
 * The repository's convention for exactly this situation is to keep the copy and
 * verify it (`docs/05` §8): the block below is fenced by the same markers as its
 * Host twin, and `test/unit/payload-sync.test.ts` compares the two token streams, so a
 * one-sided edit fails verification instead of surfacing as an untyped field.
 *
 * Everything is `readonly` and JSON-shaped: these values arrive from `fetch`.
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

/** One malformed response; the panel shows its message and offers a retry. */
export class GitPayloadError extends Error {
  /**
   * @param message - what about the payload was wrong.
   */
  constructor(message: string) {
    super(message)
    this.name = 'GitPayloadError'
  }
}

/** Whether a value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a value is a non-empty string. */
function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

/** Whether a value is a safe non-negative integer. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Whether a field is either a safe integer or `null`. */
function isCountOrNull(value: unknown): value is number | null {
  return value === null || isCount(value)
}

/** Every status this client can draw. */
const STATUSES: ReadonlySet<string> = new Set<GitFileStatus>([
  'modified',
  'added',
  'deleted',
  'renamed',
  'copied',
  'typeChanged',
  'conflicted',
])

/**
 * Validate one changed-file record.
 * @param value - decoded JSON.
 * @returns whether it carries a path, a known status, and line counts.
 */
export function isFileChange(value: unknown): value is GitFileChange {
  if (!isRecord(value)) return false
  const { path, oldPath, status, additions, deletions, submodule, gitlink } = value
  return isText(path)
    && typeof status === 'string' && STATUSES.has(status)
    && isCountOrNull(additions) && isCountOrNull(deletions)
    && (oldPath === undefined || isText(oldPath))
    && (submodule === undefined || isText(submodule))
    && (gitlink === undefined || typeof gitlink === 'boolean')
}

/** Validate a list of changed-file records. */
function isFileChanges(value: unknown): value is readonly GitFileChange[] {
  return Array.isArray(value) && value.every(isFileChange)
}

/** Validate one submodule record. */
export function isSubmodule(value: unknown): value is GitSubmodule {
  if (!isRecord(value)) return false
  const { path, name, head, commitChanged, dirty, uninitialized } = value
  return isText(path) && isText(name)
    && (head === undefined || isText(head))
    && typeof commitChanged === 'boolean' && typeof dirty === 'boolean' && typeof uninitialized === 'boolean'
}

/**
 * Validate the status route's answer.
 * @param value - decoded JSON.
 * @returns whether the value is the repository state or the empty-state answer.
 */
export function isStatusResult(value: unknown): value is GitStatusResult {
  if (!isRecord(value)) return false
  if (value.isRepo === false) return value.reason === 'not-a-repository' || value.reason === 'git-unavailable'
  if (value.isRepo !== true) return false
  const { root, rootName, submodulePath, branch, ahead, behind, staged, unstaged, untracked, conflicted, submodules, truncated, autoRefreshMs } = value
  return isText(root) && isText(rootName) && typeof truncated === 'boolean'
    && (autoRefreshMs === undefined || isCount(autoRefreshMs))
    && (submodulePath === undefined || isText(submodulePath))
    && (branch === undefined || typeof branch === 'string')
    && (ahead === undefined || isCount(ahead))
    && (behind === undefined || isCount(behind))
    && isFileChanges(staged) && isFileChanges(unstaged)
    && isFileChanges(untracked) && isFileChanges(conflicted)
    && Array.isArray(submodules) && submodules.every(isSubmodule)
}

/** One hunk's line array: every entry keeps a body marker. */
function isHunk(value: unknown): value is GitDiffHunk {
  if (!isRecord(value)) return false
  const { oldStart, oldLines, newStart, newLines, lines } = value
  return isCount(oldStart) && isCount(oldLines) && isCount(newStart) && isCount(newLines)
    && Array.isArray(lines) && lines.every(line => typeof line === 'string' && /^[+ -]/.test(line))
}

/**
 * Validate one comparison.
 * @param value - decoded JSON.
 * @returns whether the value carries a path, a status, and well-formed hunks.
 */
export function isFileDiffPayload(value: unknown): value is GitFileDiffPayload {
  if (!isRecord(value)) return false
  const { path, oldPath, status, binary, additions, deletions, truncated, hunks } = value
  return isText(path)
    && typeof status === 'string' && STATUSES.has(status)
    && typeof binary === 'boolean' && typeof truncated === 'boolean'
    && isCount(additions) && isCount(deletions)
    && (oldPath === undefined || isText(oldPath))
    && Array.isArray(hunks) && hunks.every(isHunk)
}

/** Validate one side of a contents answer. */
function isFileVersion(value: unknown): value is GitFileVersion {
  if (!isRecord(value)) return false
  const { text, binary, truncated } = value
  return (text === undefined || typeof text === 'string')
    && typeof binary === 'boolean' && typeof truncated === 'boolean'
}

/**
 * Validate the contents route's answer.
 * @param value - decoded JSON.
 * @returns whether the value names a path and at most two well-formed sides.
 */
export function isContentsPayload(value: unknown): value is GitContentsPayload {
  if (!isRecord(value)) return false
  const { path, old, new: next } = value
  return isText(path)
    && (old === undefined || isFileVersion(old))
    && (next === undefined || isFileVersion(next))
}

/** Validate one commit summary. */
function isCommitSummary(value: unknown): value is GitCommitSummary {
  if (!isRecord(value)) return false
  const { hash, shortHash, subject, authorName, authoredAt, refs } = value
  return isText(hash) && isText(shortHash) && typeof subject === 'string'
    && typeof authorName === 'string' && typeof authoredAt === 'string'
    && Array.isArray(refs) && refs.every(ref => typeof ref === 'string')
}

/**
 * Validate one history page.
 * @param value - decoded JSON.
 * @returns whether the value is a complete page.
 */
export function isLogPayload(value: unknown): value is GitLogPayload {
  if (!isRecord(value)) return false
  return typeof value.hasMore === 'boolean'
    && Array.isArray(value.commits) && value.commits.every(isCommitSummary)
}

/**
 * Validate one commit detail.
 * @param value - decoded JSON.
 * @returns whether the value carries the commit and its changed paths.
 */
export function isShowPayload(value: unknown): value is GitShowPayload {
  if (!isRecord(value)) return false
  const { commit, files, truncated } = value
  if (!isCommitSummary(commit)) return false
  return typeof truncated === 'boolean'
    && Array.isArray(files) && files.every(isFileChange)
    && (typeof (commit as { body?: unknown }).body === 'string')
    && Array.isArray((commit as { parents?: unknown }).parents)
}
