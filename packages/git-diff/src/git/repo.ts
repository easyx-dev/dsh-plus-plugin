/**
 * Locating the repository behind a Session's working directory.
 *
 * The browser never names a filesystem path: it names a Session. Everything
 * below starts from `Session.header.cwd` — the absolute directory the Session
 * was created in — and asks git where the repository containing it begins. That
 * intermediate step is what makes a Session started in `repo/src/deep` browse
 * `repo` rather than `repo/src/deep`.
 *
 * Both negative answers are values, not errors. A directory that is not inside
 * a repository, and a machine without git, are ordinary situations the panel
 * renders as an empty state; only a git that fails for an unexplained reason is
 * reported as a failure.
 */

import { basename, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { GitUnavailableReason } from './types.js'
import { resolveGit, runGit } from './run.js'

/** A discovered repository. */
export interface Repository {
  /** Absolute top level; every path the payloads carry is relative to it. */
  root: string
}

/** The directory has no browsable repository. */
export interface NoRepository {
  reason: GitUnavailableReason
}

/** A cached answer, with the instant it stops being reusable. */
interface CachedRepository {
  readonly value: Repository | NoRepository
  readonly expiresAt: number
}

/**
 * How long a discovered root is trusted.
 *
 * Short on purpose: a Session's editor may `git init` between two panel reads,
 * and the panel's own refresh gesture should observe that. The cache exists to
 * keep one panel render (status + diff + log, often three requests) from
 * re-running `rev-parse` three times, not to hold a stale answer.
 */
const CACHE_TTL_MS = 5_000

/** Per-working-directory cache; a working directory belongs to one repository at a time. */
const cache = new Map<string, CachedRepository>()

/**
 * Find the repository containing a working directory.
 *
 * @param ctx - plugin context carrying the subprocess service.
 * @param cwd - absolute Session working directory.
 * @param signal - caller lifetime.
 * @returns the repository, or the reason there is none.
 * @throws when git fails for a reason that is neither "not a repository" nor
 *   "not installed"; the route reports that as a failure rather than an empty state.
 */
export async function resolveRepository(
  ctx: Context,
  cwd: string,
  signal: AbortSignal,
): Promise<Repository | NoRepository> {
  if (!isAbsolute(cwd)) return { reason: 'not-a-repository' }
  const cached = cache.get(cwd)
  if (cached !== undefined && cached.expiresAt > Date.now()) return cached.value

  const executable = await resolveGit(ctx)
  if (executable === undefined) {
    const value: NoRepository = { reason: 'git-unavailable' }
    cache.set(cwd, { value, expiresAt: Date.now() + CACHE_TTL_MS })
    return value
  }

  const result = await runGit(ctx, executable, ['rev-parse', '--show-toplevel'], { cwd, signal })
  if (result.exitCode !== 0) {
    const value: NoRepository = { reason: 'not-a-repository' }
    cache.set(cwd, { value, expiresAt: Date.now() + CACHE_TTL_MS })
    return value
  }

  // git prints the top level with a trailing newline; a path containing a
  // newline is not representable on this side of the fence either, so the first
  // line is the whole value.
  const root = result.stdout.split('\n')[0]?.trim() ?? ''
  if (root === '') return { reason: 'not-a-repository' }
  const value: Repository = { root }
  cache.set(cwd, { value, expiresAt: Date.now() + CACHE_TTL_MS })
  return value
}

/**
 * The final path segment of a repository root, for the panel's header.
 *
 * @param root - absolute top level.
 * @returns its basename, or the whole path when it has none (a root directory).
 */
export function rootName(root: string): string {
  const name = basename(root)
  return name === '' ? root : name
}

/** Forget every cached answer; used by the probe between fixtures. */
export function resetRepositoryCache(): void {
  cache.clear()
}
