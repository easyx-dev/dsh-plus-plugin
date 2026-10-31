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
  readonly path: string
  readonly oldPath?: string
  readonly status: GitFileStatus
  /** Added lines; `null` for untracked, conflicted, binary, and rename entries. */
  readonly additions: number | null
  /** Deleted lines; `null` for untracked, conflicted, binary, and rename entries. */
  readonly deletions: number | null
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
  /**
   * The whole file on the old side, or `null` when that side has no file (an
   * addition) or the comparison is binary.
   *
   * The browser does not diff these itself: it hands both sides to the
   * platform's own comparison primitive, the one `ui-deliverables` and the tool
   * cards use, so a diff here looks and behaves exactly like every other diff in
   * the product.
   */
  readonly oldText: string | null
  /** The whole file on the new side, or `null` when that side has no file (a deletion). */
  readonly newText: string | null
  /** One or both sides exceeded the content cap, so the comparison below is partial. */
  readonly textTruncated: boolean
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
  const { path, oldPath, status, additions, deletions } = value
  return isText(path)
    && typeof status === 'string' && STATUSES.has(status)
    && isCountOrNull(additions) && isCountOrNull(deletions)
    && (oldPath === undefined || isText(oldPath))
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
  const { root, rootName, submodulePath, branch, ahead, behind, staged, unstaged, untracked, conflicted, submodules, truncated } = value
  return isText(root) && isText(rootName) && typeof truncated === 'boolean'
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
  const { path, oldPath, status, binary, additions, deletions, truncated, hunks, oldText, newText, textTruncated } = value
  return isText(path)
    && typeof status === 'string' && STATUSES.has(status)
    && typeof binary === 'boolean' && typeof truncated === 'boolean'
    && isCount(additions) && isCount(deletions)
    && (oldPath === undefined || isText(oldPath))
    && Array.isArray(hunks) && hunks.every(isHunk)
    && (oldText === null || typeof oldText === 'string')
    && (newText === null || typeof newText === 'string')
    && typeof textTruncated === 'boolean'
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
