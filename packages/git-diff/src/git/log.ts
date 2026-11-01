/**
 * Commit history and one commit's file list.
 *
 * Output is parsed with NUL-separated records and an ASCII unit-separator
 * between fields. A commit subject can contain anything a person can type —
 * including tabs and newlines — so a delimiter that cannot appear in it is
 * worth more than a shorter regular expression.
 *
 * Rename and copy detection stays on for the file list, so a commit's entries
 * carry the same vocabulary the working-tree view does; the similarity suffix
 * (`R100`) is dropped to its leading status letter.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { GitCommitDetail, GitCommitSummary, GitFileChange, GitFileStatus, GitLogPayload, GitShowPayload } from './types.js'
import { NO_EXTERNAL_DIFF, runGit } from './run.js'

/** Commits one page carries unless the caller asks for fewer. */
export const LOG_PAGE_SIZE = 100

/** Hard ceiling on one page, so a caller cannot ask for the whole history at once. */
export const LOG_PAGE_MAX = 100

/** Changed paths one commit detail carries. */
export const SHOW_MAX_FILES = 2_000

/** Record-internal field separator; matches the `%x1f` in the log format. */
const FIELD = '\u001f'

/** `git log`'s format: full hash, short hash, subject, author, instant, decorations. */
const LOG_FORMAT = `--format=%H${FIELD}%h${FIELD}%s${FIELD}%an${FIELD}%aI${FIELD}%D`

/** The same plus the body and the parent hashes, which are parsed last. */
const SHOW_FORMAT = `--format=%H${FIELD}%h${FIELD}%s${FIELD}%an${FIELD}%aI${FIELD}%D${FIELD}%b${FIELD}%P`

/** One commit's status letter, in the vocabulary the panel draws. */
const STATUS_BY_CHAR: Readonly<Record<string, GitFileStatus>> = {
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'typeChanged',
  U: 'conflicted',
}

/** Split a decoration list the way git prints it. */
function refsOf(value: string): string[] {
  return value
    .split(',')
    .map(ref => ref.trim())
    .filter(ref => ref !== '')
}

/** Parse one page of `git log` records. */
function parseCommitRecords(stdout: string): GitCommitSummary[] {
  const commits: GitCommitSummary[] = []
  for (const record of stdout.split('\0')) {
    if (record.trim() === '') continue
    const [hash, shortHash, subject, authorName, authoredAt, refs] = record.split(FIELD)
    if (hash === undefined || shortHash === undefined || hash === '') continue
    commits.push({
      hash,
      shortHash,
      subject: subject ?? '',
      authorName: authorName ?? '',
      authoredAt: authoredAt ?? '',
      refs: refsOf(refs ?? ''),
    })
  }
  return commits
}

/**
 * Read one page of history, newest first.
 *
 * One extra record is requested so `hasMore` is a fact rather than a guess.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param root - absolute repository top level.
 * @param limit - page size; clamped to {@link LOG_PAGE_MAX}.
 * @param skip - commits to skip.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget.
 * @returns the page and whether older commits exist.
 * @throws when `git log` fails; an empty repository is a zero-exit empty page.
 */
export async function readLog(
  ctx: Context,
  executable: string,
  root: string,
  limit: number,
  skip: number,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<GitLogPayload> {
  const page = Math.max(1, Math.min(LOG_PAGE_MAX, Math.trunc(limit)))
  const result = await runGit(
    ctx,
    executable,
    ['log', LOG_FORMAT, '-z', `--max-count=${String(page + 1)}`, `--skip=${String(Math.max(0, skip))}`],
    { cwd: root, signal, timeoutMs },
  )
  // An unborn HEAD has no history at all and git says so with a non-zero exit;
  // that is an empty page, not a failure the panel should report.
  if (result.exitCode !== 0) {
    if (result.stderr.includes('does not have any commits yet')) return { commits: [], hasMore: false }
    throw new Error(`git log failed: ${result.stderr.trim().split('\n')[0] ?? ''}`)
  }
  // The collected tail has lost its head, i.e. the newest commits. Parsing it
  // would answer with older commits than the caller asked for and compute
  // `hasMore` from the wrong end of the history.
  if (result.truncated) {
    throw new Error('git log output exceeded the output limit; refusing to return a partial page')
  }
  const records = parseCommitRecords(result.stdout)
  return { commits: records.slice(0, page), hasMore: records.length > page }
}

/**
 * Parse `--name-status -z` output.
 *
 * A rename or copy record carries its original path as an extra field
 * (`R100\0old\0new`), so this reads a field stream rather than a record stream.
 */
export function parseNameStatus(stdout: string): GitFileChange[] {
  const fields = stdout.split('\0').filter(field => field !== '')
  const changes: GitFileChange[] = []
  for (let index = 0; index < fields.length; index += 1) {
    const statusField = fields[index] ?? ''
    // A similarity suffix is allowed (`R100`); anything longer is not a status.
    if (statusField.length === 0 || statusField.length > 5) continue
    const status = STATUS_BY_CHAR[statusField[0] ?? '']
    if (status === undefined) continue
    if (statusField[0] === 'R' || statusField[0] === 'C') {
      index += 1
      const oldPath = fields[index]
      index += 1
      const path = fields[index]
      if (path === undefined) break
      changes.push({
        path,
        ...(oldPath === undefined ? {} : { oldPath }),
        status,
        additions: null,
        deletions: null,
      })
      continue
    }
    index += 1
    const path = fields[index]
    if (path === undefined) break
    changes.push({ path, status, additions: null, deletions: null })
  }
  return changes
}

/**
 * Read one commit's metadata and the paths it changed.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param root - absolute repository top level.
 * @param ref - a revision already narrowed by `assertRef`.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget.
 * @returns the commit, its changed files, and whether the list was cut.
 * @throws when the revision does not exist or git fails.
 */
export async function readCommit(
  ctx: Context,
  executable: string,
  root: string,
  ref: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<GitShowPayload> {
  const [meta, names] = await Promise.all([
    runGit(ctx, executable, ['show', ...NO_EXTERNAL_DIFF, '--no-patch', SHOW_FORMAT, '-z', ref], { cwd: root, signal, timeoutMs }),
    runGit(ctx, executable, ['show', ...NO_EXTERNAL_DIFF, '--name-status', '-z', '--format=', ref], { cwd: root, signal, timeoutMs }),
  ])
  if (meta.exitCode !== 0) {
    throw new Error(`unknown revision: ${ref}`)
  }
  // `show <ref>` prints the commit header before the file list, so truncation
  // can leave either read without its head. A partial file list is not "this
  // commit changed fewer files".
  if (meta.truncated) {
    throw new Error('git show output exceeded the output limit; refusing to return a partial commit')
  }
  if (names.exitCode !== 0) {
    throw new Error(`git show --name-status failed: ${names.stderr.trim().split('\n')[0] ?? ''}`)
  }
  if (names.truncated) {
    throw new Error('git show --name-status output exceeded the output limit; refusing to return a partial file list')
  }

  // The body can contain the field separator, so the last two fields are split
  // off from the end rather than read positionally from the front.
  const fields = (meta.stdout.split('\0')[0] ?? '').split(FIELD)
  const parentsField = fields.pop() ?? ''
  const body = fields.pop() ?? ''
  const [hash = '', shortHash = '', subject = '', authorName = '', authoredAt = '', refs = ''] = fields
  if (hash === '') throw new Error(`unknown revision: ${ref}`)

  const commit: GitCommitDetail = {
    hash,
    shortHash,
    subject,
    authorName,
    authoredAt,
    refs: refsOf(refs),
    body,
    parents: parentsField.split(' ').filter(parent => parent !== ''),
  }

  const files = parseNameStatus(names.stdout)
  return { commit, files: files.slice(0, SHOW_MAX_FILES), truncated: files.length > SHOW_MAX_FILES }
}
