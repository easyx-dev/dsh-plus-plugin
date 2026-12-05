/**
 * The two sides of one file comparison, for expanding the unchanged regions.
 *
 * `git.diff` serves hunks with three context lines; a reader who wants to see
 * what sits between them needs the file itself. This route serves exactly that:
 * the same comparison pair `git.diff` was asked for, as whole text.
 *
 * The pairing is the one the browser half also names, because a comparison is
 * defined by its two sides and nothing else:
 *
 *   - `worktree` — the index (stage 0) against the file on disk;
 *   - `staged`   — `HEAD` against the index;
 *   - `commit`   — the commit's first parent against the commit.
 *
 * A side that has no file (an addition's old side, a deletion's new side, the
 * parent of a root commit) is omitted rather than sent as empty text. Binary
 * sides are flagged instead of decoded, and a side over the inline cap is cut
 * and flagged, so a 40 MB artefact never crosses the tunnel to draw two lines.
 *
 * Reading the working tree is done with `lstat`: the directory is writable by
 * whatever the Session is working on, and following a symlink here would serve a
 * file outside the repository, while opening a FIFO would block the request.
 */

import { lstat, open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { GitContentsPayload, GitContentsRequest, GitFileVersion } from './types.js'
import { NO_EXTERNAL_DIFF, runGit } from './run.js'

/** Bytes of one side this route will inline. */
export const CONTENTS_MAX_SIDE_BYTES = 2 * 1024 * 1024

/**
 * Stderr spellings git uses when a path simply does not exist on that side.
 *
 * Deliberately narrow: matching any non-zero exit would turn a corrupt object
 * store into "the file was added", which is a wrong answer rather than a
 * failure worth reporting. Every alternative below is a *name resolution*
 * failure — git could not say which object `<rev>:<path>` means — and never a
 * corrupt-object error, which reads differently ("loose object … is corrupt",
 * "unable to read tree"):
 *
 *   - `does not exist` / `exists on disk, but not in` — the ordinary absent side.
 *   - `bad object`, `invalid object name`, `Not a valid object name` — a side
 *     that has no such entry at all: a *gitlink* (`HEAD:sub` names a commit in
 *     another repository, not a blob here, so git refuses the path), and
 *     `HEAD:<path>` in a repository that has no commit yet.
 */
const MISSING_OBJECT = /does not exist|exists on disk, but not in|bad object|invalid object name|not a valid object name/i

/** One side's whole text, or the fact that it cannot be sent. */
interface SideText {
  readonly text: string | null
  readonly truncated: boolean
}

/**
 * Read one blob's whole text from the repository.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param root - repository top level.
 * @param spec - a `rev:path` or `stage:path` git can resolve.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget.
 * @returns the text, or `null` when that object does not exist (an addition's
 *   old side, a deletion's new side). A binary blob is a side flagged
 *   `binary`, not an absent one.
 */
async function readBlob(
  ctx: Context,
  executable: string,
  root: string,
  spec: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<SideText | null> {
  const result = await runGit(ctx, executable, ['show', ...NO_EXTERNAL_DIFF, spec], {
    cwd: root,
    signal,
    timeoutMs,
    maxBytes: CONTENTS_MAX_SIDE_BYTES + 64,
  })
  if (result.exitCode !== 0) {
    if (MISSING_OBJECT.test(result.stderr)) return null
    throw new Error(`git show failed: ${result.stderr.trim().split('\n')[0] ?? ''}`)
  }
  const truncated = result.truncated || result.stdout.length > CONTENTS_MAX_SIDE_BYTES
  const text = truncated ? result.stdout.slice(0, CONTENTS_MAX_SIDE_BYTES) : result.stdout
  // A NUL byte is how every text tool decides a blob is not text.
  if (text.includes('\u0000')) return { text: null, truncated }
  return { text, truncated }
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

/**
 * Read a working-tree file's text.
 *
 * @param absolute - absolute path of the file on disk.
 * @returns its text, or `null` when there is no regular file at the path (a
 *   deletion, a directory, a symlink). A file that exists but is binary or too
 *   large still comes back as a side, flagged, so the reader can say why.
 */
async function readWorkingFile(absolute: string): Promise<SideText | null> {
  let info
  try {
    info = await lstat(absolute)
  } catch {
    return null
  }
  // Only a regular file has a whole text to compare; a symlink would point
  // outside the repository and a FIFO would block the read.
  if (!info.isFile()) return null
  const truncated = info.size > CONTENTS_MAX_SIDE_BYTES
  const buffer = truncated ? await readHead(absolute, CONTENTS_MAX_SIDE_BYTES) : await readFile(absolute)
  // A NUL byte is how every text tool decides a file is not text.
  if (buffer.includes(0)) return { text: null, truncated }
  return { text: buffer.toString('utf8'), truncated }
}

/**
 * Turn one side's text into the payload shape, or omit the side entirely.
 *
 * @param side - the side's text, or `null` when git reported no object there.
 * @returns the side's version, or `undefined` for "there is no file here".
 */
function versionOf(side: SideText | null): GitFileVersion | undefined {
  if (side === null) return undefined
  if (side.text === null) return { binary: true, truncated: side.truncated }
  return { text: side.text, binary: false, truncated: side.truncated }
}

/**
 * Read both sides of one comparison.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param request - repository root, path, and which pair to read.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget per git command.
 * @returns the two sides, each present only when that file exists there.
 */
export async function readContents(
  ctx: Context,
  executable: string,
  request: GitContentsRequest,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<GitContentsPayload> {
  const absolute = join(request.root, request.file)

  if (request.source === 'commit') {
    const commit = request.commit ?? ''
    const parent = await runGit(ctx, executable, ['rev-parse', `${commit}^`], { cwd: request.root, signal, timeoutMs })
    const oldSpec = parent.exitCode === 0 ? `${parent.stdout.trim()}:${request.file}` : null
    const [oldSide, newSide] = await Promise.all([
      oldSpec === null ? Promise.resolve<SideText | null>(null) : readBlob(ctx, executable, request.root, oldSpec, signal, timeoutMs),
      readBlob(ctx, executable, request.root, `${commit}:${request.file}`, signal, timeoutMs),
    ])
    const old = versionOf(oldSide)
    const current = versionOf(newSide)
    return {
      path: request.file,
      ...(old === undefined ? {} : { old }),
      ...(current === undefined ? {} : { new: current }),
    }
  }

  if (request.source === 'staged') {
    const [oldSide, newSide] = await Promise.all([
      readBlob(ctx, executable, request.root, `HEAD:${request.file}`, signal, timeoutMs),
      readBlob(ctx, executable, request.root, `:${request.file}`, signal, timeoutMs),
    ])
    const old = versionOf(oldSide)
    const current = versionOf(newSide)
    return {
      path: request.file,
      ...(old === undefined ? {} : { old }),
      ...(current === undefined ? {} : { new: current }),
    }
  }

  const [oldSide, workingSide] = await Promise.all([
    readBlob(ctx, executable, request.root, `:${request.file}`, signal, timeoutMs),
    readWorkingFile(absolute),
  ])
  // A working-tree read that found nothing (deleted, a directory, a symlink)
  // is an absent side, not an empty one; a file that exists but is binary or
  // oversized comes back flagged so the reader can say why it is not drawn.
  const old = versionOf(oldSide)
  const current = versionOf(workingSide)
  return {
    path: request.file,
    ...(old === undefined ? {} : { old }),
    ...(current === undefined ? {} : { new: current }),
  }
}
