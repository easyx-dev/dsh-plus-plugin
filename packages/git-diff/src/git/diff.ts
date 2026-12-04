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

import type { Context } from '@deepseek-ai/cordis'
import type { GitDiffHunk, GitFileDiffPayload, GitFileStatus } from './types.js'
import { NO_EXTERNAL_DIFF, runGit } from './run.js'

/** Diff body lines past which the hunk list is cut. */
export const DIFF_MAX_LINES = 4_000

/** Context lines git prints around a change; the panel's own fold handles length. */
export const CONTEXT_LINES = 3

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
export type ParsedFileDiff = GitFileDiffPayload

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
