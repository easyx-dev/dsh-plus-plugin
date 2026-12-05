/**
 * Reading a repository's working state the way the panel groups it.
 *
 * The data source is `git status --porcelain=v1 -z` plus the two `--numstat`
 * reads on either side of the index. The `-z` form is the one worth parsing: a
 * path containing a space, a quote or a newline stays one field, and neither
 * side has to guess where a record ends.
 *
 * Line counts are read with `--no-renames`, deliberately. Rename detection would
 * split one entry into a delete plus an add (or emit an empty-path record with
 * two paths), and the panel shows renames as one row anyway; paying for counts
 * on the entries that cannot have them is the wrong trade. A rename therefore
 * reports `null` counts, which the row renders as no numbers rather than "0".
 */

import type { Context } from '@deepseek-ai/cordis'
import type { GitFileChange, GitFileStatus, GitStatusPayload, GitSubmodule } from './types.js'
import { NO_EXTERNAL_DIFF, runGit } from './run.js'
import { rootName } from './repo.js'

/** Entries past which the path list is cut and `truncated` is set. */
export const STATUS_MAX_FILES = 5_000

/**
 * Submodules whose contents are probed for uncommitted work.
 *
 * Telling "the pointer moved" from "there is uncommitted work inside" needs one
 * read *inside* each submodule, which is a directory walk; a repository with
 * hundreds of submodules should not pay for that on every panel refresh. Past
 * this many, the remaining submodules are listed with what the gitlink alone
 * says.
 */
export const STATUS_MAX_SUBMODULES = 20

/** One porcelain XY code pair's meaning, in the vocabulary the panel draws. */
const STATUS_BY_CHAR: Readonly<Record<string, GitFileStatus>> = {
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'typeChanged',
}

/** Line counts for one path, as `--numstat` reported them. */
interface Counts {
  additions: number | null
  deletions: number | null
}

/**
 * Whether an XY pair is an unmerged (conflicted) entry.
 *
 * `git` spells conflicts as any combination involving `U`, plus the two
 * both-sides codes `AA` and `DD`.
 */
function isConflicted(x: string, y: string): boolean {
  return x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')
}

/**
 * Parse one `--numstat -z` stream.
 *
 * Records are `additions<TAB>deletions<TAB>path`; a binary file reports `-` for
 * both counts, which is preserved as `null` rather than coerced to zero.
 */
function parseNumstat(stdout: string): Map<string, Counts> {
  const counts = new Map<string, Counts>()
  for (const record of stdout.split('\0')) {
    if (record === '') continue
    const first = record.indexOf('\t')
    const second = record.indexOf('\t', first + 1)
    if (first < 0 || second < 0) continue
    const additions = record.slice(0, first)
    const deletions = record.slice(first + 1, second)
    counts.set(record.slice(second + 1), {
      additions: additions === '-' ? null : Number(additions),
      deletions: deletions === '-' ? null : Number(deletions),
    })
  }
  return counts
}

/**
 * Build one entry.
 *
 * A renamed or copied path is the one case where the line counts are
 * deliberately dropped even though the read produced them. `--no-renames` makes
 * git report the move as "the whole file was added", so keeping those numbers
 * would show a one-line rename as "+400". The contract says `null` for these
 * entries, and the panel draws a row with no numbers rather than a wrong one.
 */
function changeOf(
  path: string,
  status: GitFileStatus,
  counts: ReadonlyMap<string, Counts>,
  oldPath?: string,
): GitFileChange {
  const counted = status === 'renamed' || status === 'copied' ? undefined : counts.get(path)
  return {
    path,
    ...(oldPath === undefined ? {} : { oldPath }),
    status,
    additions: counted?.additions ?? null,
    deletions: counted?.deletions ?? null,
  }
}

/** One working state, grouped the way the panel draws it. */
export interface StatusGroups {
  staged: GitFileChange[]
  unstaged: GitFileChange[]
  untracked: GitFileChange[]
  conflicted: GitFileChange[]
  submodules: GitSubmodule[]
  truncated: boolean
}

/** The gitlink mode in a tree object. */
const GITLINK_MODE = '160000'

/**
 * Read the paths of a repository's submodules.
 *
 * The gitlink entries in the index are the authoritative list — a submodule is
 * exactly a path recorded in mode 160000 — and reading them from
 * `ls-files --stage -z` avoids the two things that make `git submodule status`
 * awkward to parse: it quotes unusual paths, and it needs `.gitmodules` to
 * agree with the index.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param root - absolute repository top level.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget.
 * @returns path → the commit the index records for it.
 */
async function readGitlinks(
  ctx: Context,
  executable: string,
  root: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<Map<string, string>> {
  const listed = await runGit(ctx, executable, ['ls-files', '--stage', '-z'], { cwd: root, signal, timeoutMs })
  const links = new Map<string, string>()
  if (listed.exitCode !== 0) return links
  // Records are `<mode> <sha> <stage>\t<path>`, NUL-separated.
  for (const record of listed.stdout.split('\0')) {
    if (record === '') continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const fields = record.slice(0, tab).split(' ')
    const path = record.slice(tab + 1)
    if (fields[0] === GITLINK_MODE && path !== '') links.set(path, fields[1] ?? '')
  }
  return links
}

/**
 * Describe one submodule by reading inside it.
 *
 * Two questions are being answered, and git answers them from two different
 * places: whether the checked-out commit still matches the one the parent's
 * index records (a change worth recording), and whether the submodule's own
 * working tree holds uncommitted work (not a change to the parent at all). Both
 * are reported, because a reader deciding what to do next needs to tell them
 * apart.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param directory - absolute path of the submodule's working tree.
 * @param recorded - the commit the parent's index records for it.
 * @param path - the submodule's repository-relative path.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget.
 * @returns the submodule's description.
 */
async function describeSubmodule(
  ctx: Context,
  executable: string,
  directory: string,
  recorded: string,
  path: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<GitSubmodule> {
  const name = path.split('/').pop() ?? path
  const head = await runGit(ctx, executable, ['rev-parse', 'HEAD'], { cwd: directory, signal, timeoutMs })
  // A deinitialized submodule leaves an empty directory behind, so "not a
  // repository" is the shape an uninitialized one has from here.
  if (head.exitCode !== 0) {
    return { path, name, commitChanged: false, dirty: false, uninitialized: true }
  }
  const checkedOut = head.stdout.trim()
  const dirty = await runGit(ctx, executable, ['status', '--porcelain', '-z'], { cwd: directory, signal, timeoutMs })
  return {
    path,
    name,
    head: checkedOut,
    commitChanged: checkedOut !== recorded,
    // Only uncommitted work counts: the pointer comparison is reported apart.
    dirty: dirty.exitCode === 0 && dirty.stdout !== '',
    uninitialized: false,
  }
}

/**
 * Read every submodule this repository has checked out.
 *
 * A repository without submodules costs one index read and nothing else, which
 * is the common case and the reason this is a separate step rather than folded
 * into the porcelain parse.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param root - absolute repository top level.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget.
 * @returns the submodules, in index order.
 */
export async function readSubmodules(
  ctx: Context,
  executable: string,
  root: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<GitSubmodule[]> {
  const links = await readGitlinks(ctx, executable, root, signal, timeoutMs)
  if (links.size === 0) return []
  return await describeSubmodules(ctx, executable, root, links, signal, timeoutMs)
}

/**
 * Parse `git status --porcelain=v1 -z`.
 *
 * Rename and copy records carry the original path as the *next* NUL-separated
 * field, so the loop advances by two for them. Unmerged entries are grouped
 * separately because they belong to neither side of the index.
 */
export function parseStatus(
  stdout: string,
  stagedCounts: ReadonlyMap<string, Counts>,
  unstagedCounts: ReadonlyMap<string, Counts>,
  maxFiles: number,
): StatusGroups {
  const groups: StatusGroups = { staged: [], unstaged: [], untracked: [], conflicted: [], submodules: [], truncated: false }
  const records = stdout.split('\0')
  let emitted = 0

  /** Record one entry, cutting the list once the cap is reached. */
  const push = (into: GitFileChange[], entry: GitFileChange): boolean => {
    if (emitted >= maxFiles) {
      groups.truncated = true
      return false
    }
    into.push(entry)
    emitted += 1
    return true
  }

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? ''
    if (record === '') continue
    const x = record[0] ?? ' '
    const y = record[1] ?? ' '
    const path = record.slice(3)

    if (x === '?') {
      if (!push(groups.untracked, changeOf(path, 'added', new Map()))) break
      continue
    }
    // `!` marks an ignored path, which this panel does not show.
    if (x === '!') continue

    if (isConflicted(x, y)) {
      if (!push(groups.conflicted, changeOf(path, 'conflicted', unstagedCounts))) break
      continue
    }

    let oldPath: string | undefined
    if (x === 'R' || x === 'C') {
      index += 1
      oldPath = records[index]
    }

    if (x !== ' ') {
      if (!push(groups.staged, changeOf(path, STATUS_BY_CHAR[x] ?? 'modified', stagedCounts, oldPath))) break
    }
    if (y !== ' ') {
      if (!push(groups.unstaged, changeOf(path, STATUS_BY_CHAR[y] ?? 'modified', unstagedCounts, oldPath))) break
    }
  }

  return groups
}

/**
 * Read the branch name and its divergence from the upstream.
 *
 * Every failure here is tolerated: an unborn HEAD has no branch, a branch with
 * no upstream has nothing to diverge from, and neither is an error the panel
 * should report. A detached HEAD prints `HEAD`, which is reported as no branch
 * rather than as a branch literally named HEAD.
 */
async function readBranch(
  ctx: Context,
  executable: string,
  root: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<Pick<GitStatusPayload, 'branch' | 'ahead' | 'behind'>> {
  const head = await runGit(ctx, executable, ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, signal, timeoutMs })
  const branch = head.exitCode === 0 ? head.stdout.trim() : ''
  if (branch === '' || branch === 'HEAD') return {}

  const counts = await runGit(
    ctx,
    executable,
    ['rev-list', '--count', '--left-right', '@{upstream}...HEAD'],
    { cwd: root, signal, timeoutMs },
  )
  if (counts.exitCode !== 0) return { branch }
  const [behindText = '', aheadText = ''] = counts.stdout.trim().split(/\s+/)
  const behind = Number(behindText)
  const ahead = Number(aheadText)
  if (!Number.isSafeInteger(behind) || !Number.isSafeInteger(ahead)) return { branch }
  return { branch, ahead, behind }
}

/**
 * Read a repository's complete working state.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param executable - resolved git path.
 * @param root - absolute repository top level.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget per git command.
 * @returns the grouped state and the branch facts.
 * @throws when `git status` itself fails; the route reports that as a failure.
 */
export async function readStatus(
  ctx: Context,
  executable: string,
  root: string,
  signal: AbortSignal,
  timeoutMs: number,
  options: { readonly mergeSubmodules?: boolean } = {},
): Promise<Omit<GitStatusPayload, 'isRepo' | 'root' | 'rootName'>> {
  // The three reads are independent; running them together keeps one panel
  // refresh from costing three sequential round trips to the filesystem.
  const [status, unstagedNumstat, stagedNumstat] = await Promise.all([
    runGit(ctx, executable, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: root, signal, timeoutMs }),
    runGit(ctx, executable, ['diff', ...NO_EXTERNAL_DIFF, '--numstat', '-z', '--no-renames'], { cwd: root, signal, timeoutMs }),
    runGit(ctx, executable, ['diff', '--cached', ...NO_EXTERNAL_DIFF, '--numstat', '-z', '--no-renames'], { cwd: root, signal, timeoutMs }),
  ])
  if (status.exitCode !== 0) {
    throw new Error(`git status failed: ${status.stderr.trim().split('\n')[0] ?? ''}`)
  }
  // A truncated stream keeps only its tail, so the first record is a fragment.
  // Parsing it would invent a path; the honest answer is to report the limit.
  if (status.truncated) {
    throw new Error('git status output exceeded the output limit; refusing to parse a partial status')
  }
  // Line counts are optional data, but a failed or truncated numstat read is not
  // "this file has no counts": it would silently turn every count into null.
  const numstatReads = [
    ['unstaged', unstagedNumstat],
    ['staged', stagedNumstat],
  ] as const
  for (const [label, result] of numstatReads) {
    if (result.exitCode !== 0) {
      throw new Error(
        `git diff --numstat (${label}) failed: ${result.stderr.trim().split('\n')[0] ?? ''}`,
      )
    }
    if (result.truncated) {
      throw new Error(`git diff --numstat (${label}) output exceeded the output limit`)
    }
  }

  const parsed = parseStatus(
    status.stdout,
    parseNumstat(stagedNumstat.stdout),
    parseNumstat(unstagedNumstat.stdout),
    STATUS_MAX_FILES,
  )
  const links = await readGitlinks(ctx, executable, root, signal, timeoutMs)
  const [branch, submodules, folded] = await Promise.all([
    readBranch(ctx, executable, root, signal, timeoutMs),
    describeSubmodules(ctx, executable, root, links, signal, timeoutMs),
    // A nested read does not expand its own submodules: one level is what the
    // panel draws, and a recursive walk would multiply the reads per refresh.
    options.mergeSubmodules === false
      ? Promise.resolve(parsed)
      : mergeSubmodules(ctx, executable, root, parsed, links, signal, timeoutMs),
  ])
  return { ...folded, submodules, ...branch }
}

/* ------------------------------------------------------------------------- *
 * Submodules, folded into the same buckets
 * ------------------------------------------------------------------------- */

/**
 * Whether a submodule is reported as changed by the porcelain.
 *
 * Only submodules the porcelain mentions are expanded: git honours the
 * repository's own `diff.ignoreSubmodules`, and a submodule git considers clean
 * should cost nothing.
 *
 * @param groups - the parsed working state.
 * @param path - the submodule's path.
 * @returns whether any bucket holds an entry for it.
 */
function appearsIn(groups: StatusGroups, path: string): boolean {
  return groups.staged.some(entry => entry.path === path)
    || groups.unstaged.some(entry => entry.path === path)
    || groups.conflicted.some(entry => entry.path === path)
}

/** Re-sort by path: several sources contribute, and each is only sorted on its own. */
function byPath(a: GitFileChange, b: GitFileChange): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

/**
 * Fold every changed submodule's own entries into the parent's buckets.
 *
 * A submodule's contents are part of this working tree — ucode draws them in the
 * same change tree, with the submodule path as an ordinary directory — and the
 * panel follows that: an entry inside a submodule is listed at
 * `<submodule>/<path>` and carries the submodule it came from, so a row can be
 * marked and a comparison can be addressed inside the right repository.
 *
 * The submodule's own porcelain row is kept only when the **pointer** moved. A
 * row that merely says "contains modified content" would duplicate what the
 * folded entries already say, and hiding it is what makes the tree read as one
 * tree instead of a stub row plus a detached list.
 *
 * Buckets keep their own index semantics: an entry staged inside a submodule is
 * staged here too, which is what lets the same `staged` / `worktree`
 * comparison pair apply inside the submodule.
 *
 * @param ctx - plugin context.
 * @param executable - resolved git path.
 * @param root - absolute repository top level.
 * @param groups - the parsed working state.
 * @param links - gitlink paths → the commit the parent's index records.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget per git command.
 * @returns the state with submodule contents folded in.
 */
async function mergeSubmodules(
  ctx: Context,
  executable: string,
  root: string,
  groups: StatusGroups,
  links: ReadonlyMap<string, string>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<StatusGroups> {
  if (links.size === 0) return groups
  const targets = [...links.keys()].filter(path => appearsIn(groups, path)).slice(0, STATUS_MAX_SUBMODULES)
  if (targets.length === 0) return groups

  const expanded = new Set(targets)
  const merged: StatusGroups = {
    staged: groups.staged.filter(entry => !expanded.has(entry.path)),
    unstaged: groups.unstaged.filter(entry => !expanded.has(entry.path)),
    untracked: [...groups.untracked],
    conflicted: [...groups.conflicted],
    submodules: groups.submodules,
    truncated: groups.truncated,
  }

  const folded = await Promise.all(targets.map(async (path) => {
    const recorded = links.get(path) ?? ''
    const directory = `${root}/${path}`
    const head = await runGit(ctx, executable, ['rev-parse', 'HEAD'], { cwd: directory, signal, timeoutMs })
    // A deinitialized submodule leaves an empty directory behind: there is
    // nothing inside to fold, but the parent still records a gitlink for it, so
    // both pointer rows are kept below.
    if (head.exitCode !== 0) {
      return { path, recorded, headCommit: recorded, checkedOut: '', inner: undefined, initialized: false }
    }
    const checkedOut = head.stdout.trim()
    const atHead = await runGit(ctx, executable, ['rev-parse', `HEAD:${path}`], { cwd: root, signal, timeoutMs })
    const headCommit = atHead.exitCode === 0 ? atHead.stdout.trim() : ''
    let inner: StatusGroups | undefined
    try {
      const nested = await readStatus(ctx, executable, directory, signal, timeoutMs, { mergeSubmodules: false })
      // The nested read answers with the full payload shape; only the buckets
      // and its own pointer facts are folded here.
      inner = {
        staged: [...nested.staged],
        unstaged: [...nested.unstaged],
        untracked: [...nested.untracked],
        conflicted: [...nested.conflicted],
        submodules: [...nested.submodules],
        truncated: nested.truncated,
      }
    } catch {
      // A submodule that cannot be read must not take the whole panel with it:
      // the pointer row stays, which is what the parent itself reported.
      inner = undefined
    }
    return { path, recorded, headCommit, checkedOut, inner, initialized: true }
  }))

  for (const item of folded) {
    // Two pointer facts, and they are different changes: the parent's index
    // against the parent's HEAD is *this* repository's staged pointer change,
    // while the checked-out commit against the index is the unstaged one. A row
    // that merely says "contains modified content" is dropped — the folded
    // entries below already say exactly what changed inside.
    // A deinitialized submodule can still have its pointer staged (the checkout
    // that would move it has not run), so that row is kept as-is rather than
    // compared against a HEAD it cannot read.
    const stagedRow = groups.staged.find(entry => entry.path === item.path)
    if (stagedRow !== undefined && (!item.initialized || item.recorded !== item.headCommit)) {
      merged.staged.push({ ...stagedRow, submodule: item.path, gitlink: true })
    }
    const unstagedRow = groups.unstaged.find(entry => entry.path === item.path)
    const pointerMoved = !item.initialized || item.checkedOut !== item.recorded
    if (unstagedRow !== undefined && pointerMoved) {
      merged.unstaged.push({ ...unstagedRow, submodule: item.path, gitlink: true })
    }
    if (item.inner === undefined) continue
    const prefix = `${item.path}/`
    /** Re-address one inner entry as a path of this repository. */
    const fold = (entry: GitFileChange): GitFileChange => ({
      ...entry,
      path: prefix + entry.path,
      ...(entry.oldPath === undefined ? {} : { oldPath: prefix + entry.oldPath }),
      submodule: item.path,
    })
    merged.staged.push(...item.inner.staged.map(fold))
    merged.unstaged.push(...item.inner.unstaged.map(fold))
    merged.untracked.push(...item.inner.untracked.map(fold))
    merged.conflicted.push(...item.inner.conflicted.map(fold))
  }

  return {
    staged: merged.staged.sort(byPath),
    unstaged: merged.unstaged.sort(byPath),
    untracked: merged.untracked.sort(byPath),
    conflicted: merged.conflicted.sort(byPath),
    submodules: merged.submodules,
    truncated: merged.truncated,
  }
}

/**
 * Describe every submodule the repository records, from an already-read index.
 *
 * @param ctx - plugin context.
 * @param executable - resolved git path.
 * @param root - absolute repository top level.
 * @param links - gitlink paths → the commit the index records.
 * @param signal - caller lifetime.
 * @param timeoutMs - wall-clock budget per git command.
 * @returns the submodules, in index order.
 */
async function describeSubmodules(
  ctx: Context,
  executable: string,
  root: string,
  links: ReadonlyMap<string, string>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<GitSubmodule[]> {
  const probed = [...links].slice(0, STATUS_MAX_SUBMODULES)
  return await Promise.all(
    probed.map(([path, recorded]) =>
      describeSubmodule(ctx, executable, `${root}/${path}`, recorded, path, signal, timeoutMs),
    ),
  )
}

/**
 * Compose the route payload from a discovered root and a status read.
 *
 * @param root - absolute repository top level.
 * @param groups - the grouped working state.
 * @param submodulePath - the submodule being read, when the answer is about one.
 * @param autoRefreshMs - the configured refresh interval, echoed to the browser.
 * @returns the `isRepo: true` payload.
 */
export function statusPayload(
  root: string,
  groups: Omit<GitStatusPayload, 'isRepo' | 'root' | 'rootName' | 'submodulePath' | 'autoRefreshMs'>,
  submodulePath?: string,
  autoRefreshMs?: number,
): GitStatusPayload {
  return {
    isRepo: true,
    root,
    rootName: rootName(root),
    ...(submodulePath === undefined ? {} : { submodulePath }),
    ...(autoRefreshMs === undefined ? {} : { autoRefreshMs }),
    ...groups,
  }
}
