/**
 * Unified-diff parsing and the three places a file comparison comes from.
 *
 * The comparison is always asked for **one file at a time** (`git diff -- <path>`
 * or `git show <ref> -- <path>`), so the file's identity is the argument this
 * server passed, never a header line. That matters: `diff --git a/x b/x` is
 * ambiguous for a path containing a space, and a server that parsed it would be
 * guessing which side is which. The headers are read only for status clues
 * (created, deleted, renamed, copied, mode-changed, binary).
 *
 * The hunks are emitted in the shape the browser renders: one string per line
 * with its ` `/`+`/`-` marker kept. That is the same convention
 * `ui-deliverables` uses for its change comparisons, so the two front ends agree
 * on what a diff line is.
 */

import { lstat, open, readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { GitDiffHunk, GitDiffSource, GitFileDiffPayload, GitFileStatus } from './types.js'
import { NO_EXTERNAL_DIFF, runGit } from './run.js'

/** Diff body lines past which the hunk list is cut. */
export const DIFF_MAX_LINES = 4_000

/** Context lines git prints around a change; the panel's own fold handles length. */
const CONTEXT_LINES = 3

/** `@@ -1,3 +1,4 @@ optional section heading`. */
const HUNK_PATTERN = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** What parsing accumulates. */
interface ParseState {
  status: GitFileStatus
  oldPath: string | undefined
  binary: boolean
  additions: number
  deletions: number
  lineCount: number
  truncated: boolean
  hunks: GitDiffHunk[]
}

/**
 * Read a status clue from a diff header line.
 *
 * @param line - one header line before the first hunk.
 * @param state - the accumulation to update.
 * @returns whether the line was a recognised header.
 */
function headerStatus(line: string, state: ParseState): boolean {
  if (line.startsWith('new file mode ')) {
    state.status = 'added'
    return true
  }
  if (line.startsWith('deleted file mode ')) {
    state.status = 'deleted'
    return true
  }
  if (line.startsWith('rename from ')) {
    state.status = 'renamed'
    state.oldPath = line.slice('rename from '.length)
    return true
  }
  if (line.startsWith('copy from ')) {
    state.status = 'copied'
    state.oldPath = line.slice('copy from '.length)
    return true
  }
  // A mode-only change prints no hunks at all, so it is the only clue there is.
  if (line.startsWith('old mode ') || line.startsWith('new mode ')) {
    state.status = 'typeChanged'
    return true
  }
  if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
    state.binary = true
    return true
  }
  return false
}

/**
 * A parsed comparison before the whole-file sides are attached.
 *
 * Separating the two keeps the parser a pure function of git's diff output:
 * the sides come from the object store and the working tree, which the parser
 * has no business reading.
 */
export type ParsedFileDiff = Omit<GitFileDiffPayload, 'oldText' | 'newText' | 'textTruncated'>

/**
 * Parse one file's unified diff.
 *
 * @param path - repository-relative path this diff was requested for.
 * @param stdout - `git diff`/`git show` output limited to that path.
 * @param options - a status to start from, for a diff whose headers cannot say
 *   (an untracked file compared against the null path has no `new file mode`).
 * @returns the parsed comparison.
 */
export function parseUnifiedFileDiff(
  path: string,
  stdout: string,
  options: { status?: GitFileStatus } = {},
): ParsedFileDiff {
  const state: ParseState = {
    status: options.status ?? 'modified',
    oldPath: undefined,
    binary: false,
    additions: 0,
    deletions: 0,
    lineCount: 0,
    truncated: false,
    hunks: [],
  }

  // The open hunk's body collects into a local array and is frozen into the
  // payload when the hunk closes, so the published hunk list stays immutable
  // while the parser still appends one line at a time.
  let open: { hunk: GitDiffHunk; lines: string[] } | undefined

  /** Freeze the open hunk's collected body into the payload. */
  const closeHunk = (): void => {
    if (open === undefined) return
    state.hunks.push({ ...open.hunk, lines: open.lines })
    open = undefined
  }

  for (const line of stdout.split('\n')) {
    if (line === '') continue

    const hunk = HUNK_PATTERN.exec(line)
    if (hunk !== null) {
      closeHunk()
      open = {
        hunk: {
          oldStart: Number(hunk[1] ?? 0),
          // An omitted count means one line, which is what git prints for a
          // single-line window; `-0,0` (an empty side) states its zero itself.
          oldLines: hunk[2] === undefined ? 1 : Number(hunk[2]),
          newStart: Number(hunk[3] ?? 0),
          newLines: hunk[4] === undefined ? 1 : Number(hunk[4]),
          lines: [],
        },
        lines: [],
      }
      continue
    }

    if (open === undefined) {
      headerStatus(line, state)
      continue
    }

    // A body line is prefixed by its marker column, so a context line begins
    // with a space and no interior blank line is ever the empty string.
    const marker = line[0]
    if (marker === '\\') {
      // "\ No newline at end of file" annotates the previous line; it is not one.
      continue
    }
    if (marker !== ' ' && marker !== '+' && marker !== '-') {
      closeHunk()
      headerStatus(line, state)
      continue
    }

    if (state.lineCount >= DIFF_MAX_LINES) {
      state.truncated = true
      break
    }
    state.lineCount += 1

    open.lines.push(`${marker}${line.slice(1)}`)
    if (marker === '+') {
      state.additions += 1
    } else if (marker === '-') {
      state.deletions += 1
    }
  }
  closeHunk()

  return {
    path,
    ...(state.oldPath === undefined ? {} : { oldPath: state.oldPath }),
    status: state.status,
    binary: state.binary,
    additions: state.additions,
    deletions: state.deletions,
    truncated: state.truncated,
    hunks: state.hunks,
  }
}

/**
 * Bytes of whole-file text one side may contribute.
 *
 * The browser renders the comparison with the platform's diff primitive, which
 * takes both versions of the file; sending a 40 MB lock file's two sides over
 * the tunnel to draw a two-line change is not a trade worth making. A side past
 * this cap is cut and the payload says so, and the panel falls back to the hunk
 * list for that file.
 */
const MAX_SIDE_BYTES = 2 * 1024 * 1024

/**
 * Stderr spellings git uses when a path simply does not exist on that side.
 *
 * Deliberately narrow: matching any non-zero exit would turn a corrupt object
 * store into "the file was added", which is a wrong answer rather than a
 * failure the panel can report.
 */
const MISSING_OBJECT = /does not exist|exists on disk, but not in/i

/** One side's whole text, or the fact that it is too large to send. */
interface SideText {
  readonly text: string | null
  readonly truncated: boolean
}

/**
 * Read one blob' whole text from the repository.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param root - repository top level.
 * @param spec - a rev:path or stage:path object name git can resolve.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget.
 * @returns the text, or `null` when that object does not exist (an addition's
 *   old side, a deletion's new side); `truncated` when the cap cut it.
 */
async function readBlob(
  ctx: Context,
  executable: string,
  root: string,
  spec: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<SideText> {
  const result = await runGit(ctx, executable, ['show', ...NO_EXTERNAL_DIFF, spec], {
    cwd: root,
    signal,
    timeoutMs,
    maxBytes: MAX_SIDE_BYTES + 64,
  })
  // A missing object is one of the two sides not existing, which is ordinary:
  // a newly added file has no old version, a deleted one no new version. Only
  // the spellings git uses for "there is no such path in this tree" qualify;
  // a corrupt object store or a permission failure must surface as a failure
  // instead of silently rendering one side as an addition/deletion.
  if (result.exitCode !== 0) {
    if (MISSING_OBJECT.test(result.stderr)) return { text: null, truncated: false }
    throw new Error(`git show failed: ${result.stderr.trim().split('\n')[0] ?? ''}`)
  }
  const truncated = result.truncated || result.stdout.length > MAX_SIDE_BYTES
  return { text: truncated ? result.stdout.slice(0, MAX_SIDE_BYTES) : result.stdout, truncated }
}

/**
 * Read a working-tree file's text.
 *
 * The path came from a repository listing, but the working tree is still
 * writable by whatever the Session is working on: a symlink there would make
 * this read a file outside the repository, and a FIFO would block the request
 * forever. `lstat` keeps the read on the entry itself, and only a regular file
 * has a whole text to compare.
 *
 * @param absolute - absolute path of the file on disk.
 * @returns its text, or `null` when it is gone, not a regular file, or
 *   unreadable as text.
 */
async function readWorkingFile(absolute: string): Promise<SideText> {
  try {
    const info = await lstat(absolute)
    if (!info.isFile()) return { text: null, truncated: false }
    const truncated = info.size > MAX_SIDE_BYTES
    const buffer = truncated ? await readHead(absolute, MAX_SIDE_BYTES) : await readFile(absolute)
    // A NUL byte is how every text tool decides a file is not text, and it is
    // what the browser's highlighter would choke on.
    if (buffer.includes(0)) return { text: null, truncated: false }
    return { text: buffer.toString('utf8'), truncated }
  } catch {
    return { text: null, truncated: false }
  }
}

/**
 * Read the first `length` bytes of a file.
 * @param absolute - absolute path.
 * @param length - how many bytes to take.
 * @returns the head of the file.
 */
async function readHead(absolute: string, length: number): Promise<Buffer> {
  const file = await open(absolute)
  try {
    const chunk = Buffer.alloc(length)
    const { bytesRead } = await file.read(chunk, 0, length, 0)
    return chunk.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

/** The three reads one comparison can come from. */
export interface FileDiffRequest {
  readonly root: string
  readonly file: string
  readonly source: GitDiffSource
  /** Required when `source` is `commit`. */
  readonly commit?: string
}

/**
 * The null path a `--no-index` comparison uses as its old side.
 *
 * `git diff --no-index` needs a concrete second path; comparing against the
 * platform's null device is how an untracked file is shown as a whole-file
 * addition. git understands `/dev/null` on Windows too, but saying `NUL` there
 * costs nothing and reads better in a packet capture.
 */
function nullPath(): string {
  return process.platform === 'win32' ? 'NUL' : '/dev/null'
}

/**
 * Read one file's comparison.
 *
 * The worktree source is the only one that can be empty for a reason the caller
 * did not ask for: a tracked file with no working-tree change genuinely has no
 * diff, while an untracked file has no diff because `git diff` does not look at
 * it. The two are told apart from the caller's own status result — that is why
 * this function takes `allowUntracked` rather than probing again.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param request - root, path, and which side to read.
 * @param allowUntracked - the path is currently untracked, so an empty worktree
 *   diff means "new file" rather than "no change".
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget per git command.
 * @returns the parsed comparison.
 * @throws when the requested side cannot be read; the route reports a failure.
 */
export async function readFileDiff(
  ctx: Context,
  executable: string,
  request: FileDiffRequest,
  allowUntracked: boolean,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<GitFileDiffPayload> {
  const context = `-U${String(CONTEXT_LINES)}`

  /** Attach the whole-file sides to a parsed comparison. */
  const withSides = async (
    parsed: ParsedFileDiff,
    oldSpec: string | undefined,
    newSpec: string | undefined,
    workingPath: string | undefined,
  ): Promise<GitFileDiffPayload> => {
    // A binary comparison carries no text at all: neither side would render.
    if (parsed.binary) return { ...parsed, oldText: null, newText: null, textTruncated: false }
    const [oldSide, newSide] = await Promise.all([
      oldSpec === undefined ? Promise.resolve<SideText>({ text: null, truncated: false }) : readBlob(ctx, executable, request.root, oldSpec, signal, timeoutMs),
      newSpec !== undefined
        ? readBlob(ctx, executable, request.root, newSpec, signal, timeoutMs)
        : workingPath === undefined
          ? Promise.resolve<SideText>({ text: null, truncated: false })
          : readWorkingFile(workingPath),
    ])
    return {
      ...parsed,
      oldText: oldSide.text,
      newText: newSide.text,
      textTruncated: oldSide.truncated || newSide.truncated,
    }
  }

  if (request.source === 'commit') {
    const commit = request.commit ?? ''
    const result = await runGit(
      ctx,
      executable,
      ['show', ...NO_EXTERNAL_DIFF, context, '--format=', commit, '--', request.file],
      { cwd: request.root, signal, timeoutMs },
    )
    if (result.exitCode !== 0) {
      throw new Error(`git show failed: ${result.stderr.trim().split('\n')[0] ?? ''}`)
    }
    const parsed = parseUnifiedFileDiff(request.file, result.stdout)
    // A commit's sides are the commit and its first parent, both read from the
    // object store; the parent may not exist for a root commit.
    const parent = await runGit(ctx, executable, ['rev-parse', `${commit}^`], { cwd: request.root, signal, timeoutMs })
    const oldSpec = parent.exitCode === 0 ? `${parent.stdout.trim()}:${request.file}` : undefined
    return await withSides(parsed, oldSpec, `${commit}:${request.file}`, undefined)
  }

  if (request.source === 'staged') {
    const result = await runGit(
      ctx,
      executable,
      ['diff', '--cached', ...NO_EXTERNAL_DIFF, context, '--', request.file],
      { cwd: request.root, signal, timeoutMs },
    )
    if (result.exitCode !== 0) {
      throw new Error(`git diff --cached failed: ${result.stderr.trim().split('\n')[0] ?? ''}`)
    }
    const parsed = parseUnifiedFileDiff(request.file, result.stdout)
    // The staged side compares HEAD against the index, so the sides are the
    // committed blob and the staged blob.
    return await withSides(parsed, `HEAD:${request.file}`, `:${request.file}`, undefined)
  }

  const result = await runGit(ctx, executable, ['diff', ...NO_EXTERNAL_DIFF, context, '--', request.file], {
    cwd: request.root,
    signal,
    timeoutMs,
  })
  if (result.exitCode !== 0) {
    throw new Error(`git diff failed: ${result.stderr.trim().split('\n')[0] ?? ''}`)
  }
  const absolute = `${request.root}/${request.file}`
  if (result.stdout.trim() !== '') {
    // The working-tree side compares the index against the file on disk.
    const parsed = parseUnifiedFileDiff(request.file, result.stdout)
    return await withSides(parsed, `:${request.file}`, undefined, absolute)
  }
  if (!allowUntracked) {
    return await withSides(parseUnifiedFileDiff(request.file, ''), undefined, undefined, absolute)
  }

  const untracked = await runGit(
    ctx,
    executable,
    ['diff', ...NO_EXTERNAL_DIFF, context, '--no-index', '--', nullPath(), absolute],
    { cwd: request.root, signal, timeoutMs },
  )
  // `--no-index` exits 1 whenever the two sides differ, which is exactly the
  // case being read; only a missing file is a real failure.
  if (untracked.exitCode !== 0 && !untracked.stdout.trim().startsWith('diff --git')) {
    throw new Error(`git diff --no-index failed: ${untracked.stderr.trim().split('\n')[0] ?? ''}`)
  }
  // An untracked file has no old version at all, which is what `null` says.
  const added = parseUnifiedFileDiff(request.file, untracked.stdout, { status: 'added' })
  return await withSides(added, undefined, undefined, absolute)
}
