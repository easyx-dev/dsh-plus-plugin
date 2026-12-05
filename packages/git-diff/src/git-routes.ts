/**
 * The Git panel's Host routes.
 *
 * ## Why these are `ctx.connection.fetch` routes and not webserver routes
 *
 * A route a plugin registers on `ctx.webServer` sits **outside** DSH's
 * Host/Origin fence (docs/02 V3): anything that can reach the port can call it,
 * with no browser cookie and no authority check. These routes read a repository
 * on this machine, so they must be inside the fence. Connection's exact-route
 * registry does exactly that — the shared `/api` carrier admits a request
 * (Host/Origin plus browser authentication) before it dispatches, and it answers
 * 403 for any principal that is not this deployment's owner.
 *
 * ## Why the browser names a Session and never a path
 *
 * Every request carries `sessionId`; the working directory comes from that
 * Session's header. A path the browser does send (`file`) is additionally
 * checked against the result set the Host itself produced for the same request,
 * so the panel can only ask about changes it was already shown.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { readContents } from './git/contents.js'
import { readFileDiff } from './git/diff.js'
import { readCommit, readLog } from './git/log.js'
import { assertListed, assertRef, assertRepoRelative, changedPaths, GitRequestError, submoduleOf } from './git/paths.js'
import { resolveRepository } from './git/repo.js'
import { resolveGit } from './git/run.js'
import { statusPayload, readStatus, readSubmodules } from './git/status.js'
import type { GitDiffSource } from './git/types.js'

/** The routes this module owns. */
export const GIT_STATUS_PATH = '/api/git.status'
export const GIT_DIFF_PATH = '/api/git.diff'
export const GIT_CONTENTS_PATH = '/api/git.contents'
export const GIT_LOG_PATH = '/api/git.log'
export const GIT_SHOW_PATH = '/api/git.show'

/** Facts the routes need from the plugin. */
export interface GitRouteOptions {
  /** Wall-clock budget for one git command, from the plugin's config. */
  readonly timeoutMs: number
  /**
   * The panel's auto-refresh interval, echoed on every status answer so the
   * browser keeps one number instead of a private copy.
   */
  readonly autoRefreshMs: number
  /** Diagnostic sink, one line per reported event. */
  readonly report: (message: string) => void
}

/** One error the routes answer with. */
class GitHttpError extends Error {
  /**
   * @param status - HTTP status to answer with.
   * @param code - machine-readable `git/*` code.
   * @param message - human-readable detail.
   */
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'GitHttpError'
  }
}

/** Write one JSON response. */
function sendJson(status: number, value: unknown): Response {
  return Response.json(value, {
    status,
    headers: {
      // Every answer depends on live repository state.
      'cache-control': 'no-store',
    },
  })
}

/** Translate any thrown value into the route's error response. */
function failure(error: unknown): Response {
  if (error instanceof GitHttpError) {
    return sendJson(error.status, { error: { code: error.code, message: error.message } })
  }
  if (error instanceof GitRequestError) {
    // A timeout is a 504 even though it also comes from this class; only a
    // caller mistake is a 400. The thrown message names the subcommand and the
    // category, never the argv.
    return error.kind === 'timeout'
      ? sendJson(504, { error: { code: 'git/timeout', message: error.message } })
      : sendJson(400, { error: { code: 'git/invalid-request', message: error.message } })
  }
  const message = error instanceof Error ? error.message : String(error)
  return sendJson(500, { error: { code: 'git/failed', message } })
}

/** Read one required query parameter. */
function required(params: URLSearchParams, name: string): string {
  const value = params.get(name)
  if (value === null || value === '') {
    throw new GitHttpError(400, 'git/invalid-request', `missing query parameter: ${name}`)
  }
  return value
}

/** Read an optional non-negative integer query parameter. */
function optionalCount(params: URLSearchParams, name: string, fallback: number): number {
  const raw = params.get(name)
  if (raw === null || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new GitHttpError(400, 'git/invalid-request', `${name} must be a non-negative integer`)
  }
  return value
}

/** What one routed request resolves to before any git runs. */
interface Scope {
  /** Absolute directory to run git in: the repository root, or a submodule's. */
  readonly root: string
  readonly executable: string
  /**
   * The submodule's path inside the Session's repository, when the request
   * browsed into one. Every path in the answers is relative to
   * {@link Scope.root} either way; this only tells the panel which repository
   * the answer came from.
   */
  readonly submodulePath?: string
}

/**
 * The absolute working directory of one Session.
 *
 * @param ctx - plugin context.
 * @param sessionId - the Session the panel belongs to.
 * @returns its working directory.
 * @throws {GitHttpError} when the Session service is absent or the Session has
 *   no working directory.
 */
function sessionCwd(ctx: Context, sessionId: string): string {
  const sessions = ctx.get('sessions')
  if (sessions === undefined) {
    throw new GitHttpError(503, 'git/unavailable', 'the Session service is not available in this deployment')
  }
  const cwd = sessions.get(sessionId as SessionId)?.header.cwd
  if (cwd === undefined) {
    throw new GitHttpError(404, 'git/session-not-found', `no Session with a working directory: ${sessionId}`)
  }
  return cwd
}

/**
 * Resolve the Session's working directory, its repository, and the git binary.
 *
 * @param ctx - plugin context.
 * @param sessionId - the Session the panel belongs to.
 * @param signal - request lifetime.
 * @param timeoutMs - wall-clock budget.
 * @returns the repository root and the git executable.
 * @throws {GitHttpError} when there is no Session, no repository, or no git.
 */
async function scopeOf(
  ctx: Context,
  sessionId: string,
  signal: AbortSignal,
  timeoutMs: number,
  submodule?: string,
): Promise<Scope> {
  const cwd = sessionCwd(ctx, sessionId)
  const repository = await resolveRepository(ctx, cwd, signal)
  if ('reason' in repository) {
    // Both answers are ordinary states the panel renders as an empty view; the
    // status route serves them as 200, and every other route reports the same
    // facts as its error body.
    throw new GitHttpError(404, 'git/not-a-repository', repository.reason)
  }
  const executable = await resolveGit(ctx)
  if (executable === undefined) {
    throw new GitHttpError(503, 'git/unavailable', 'git is not installed on this machine')
  }
  if (submodule === undefined) return { root: repository.root, executable }

  // A submodule is addressed by its path inside the repository this Session
  // already resolved, and the path is checked against the submodules the
  // repository actually has — the same fence the file parameter gets.
  assertRepoRelative(submodule)
  const links = await readSubmodules(ctx, executable, repository.root, signal, timeoutMs)
  if (!links.some(link => link.path === submodule)) {
    throw new GitHttpError(404, 'git/not-a-repository', `not a submodule of this repository: ${submodule}`)
  }
  return { root: `${repository.root}/${submodule}`, executable, submodulePath: submodule }
}

/**
 * Split a changed path into the repository it lives in and the path inside it.
 *
 * An entry folded in from a submodule is listed under the parent's path
 * (`vendor/lib/src/a.ts`) because that is what the tree shows, but git has to
 * run inside the submodule and be asked for `src/a.ts`. The in-repo path is
 * derived from the submodule path the status entry carries, never from string
 * arithmetic on the caller's input: a submodule named like a prefix of another
 * path must not be able to swallow it.
 *
 * The submodule's **own** pointer row is the one path that must stay in the
 * parent: `sub` carries `submodule: 'sub'`, but what changed there is the
 * gitlink recorded in *this* repository, so a comparison of it reads
 * `Subproject commit <old>` → `<new>` from here. Only a path strictly inside
 * the submodule (`sub/src/a.ts`) moves to the submodule's own repository.
 *
 * @param root - the Session repository's root.
 * @param path - a changed path from the status result.
 * @param submodule - the submodule the status entry says it came from.
 * @returns where to run git, and the path to name inside that repository.
 */
function targetOf(root: string, path: string, submodule: string | undefined): { root: string; file: string } {
  // The pointer row: the change is the gitlink, and the gitlink lives here.
  if (submodule === undefined || path === submodule) return { root, file: path }
  assertRepoRelative(submodule)
  if (!path.startsWith(submodule + '/')) {
    throw new GitHttpError(400, 'git/invalid-request', `path is not inside its submodule: ${path}`)
  }
  const file = assertRepoRelative(path.slice(submodule.length + 1))
  return { root: `${root}/${submodule}`, file }
}

/**
 * Read the working state, which several routes need for its changed-path set.
 *
 * @param ctx - plugin context.
 * @param scope - resolved repository and executable.
 * @param signal - request lifetime.
 * @param timeoutMs - wall-clock budget.
 * @returns the grouped state and the composed payload.
 */
async function readWorkingState(
  ctx: Context,
  scope: Scope,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ paths: Set<string>; groups: Awaited<ReturnType<typeof readStatus>> }> {
  const groups = await readStatus(ctx, scope.executable, scope.root, signal, timeoutMs)
  return { paths: changedPaths(groups), groups }
}

/**
 * `GET /api/git.status`.
 *
 * @param ctx - plugin context.
 * @param url - the request URL.
 * @param signal - request lifetime.
 * @param options - timeout and diagnostics.
 * @returns the working state, or the empty-state answer.
 */
async function handleStatus(
  ctx: Context,
  url: URL,
  signal: AbortSignal,
  options: GitRouteOptions,
): Promise<Response> {
  const sessionId = required(url.searchParams, 'sessionId')
  const cwd = sessionCwd(ctx, sessionId)
  const repository = await resolveRepository(ctx, cwd, signal)
  if ('reason' in repository) {
    // The panel's empty state: a directory that is not a repository, or a
    // machine without git, is not an error worth a failure banner.
    return sendJson(200, { isRepo: false, reason: repository.reason })
  }
  const executable = await resolveGit(ctx)
  if (executable === undefined) return sendJson(200, { isRepo: false, reason: 'git-unavailable' })
  const scope = await scopeOf(ctx, sessionId, signal, options.timeoutMs, url.searchParams.get('submodule') ?? undefined)
  const groups = await readStatus(ctx, executable, scope.root, signal, options.timeoutMs)
  options.report(`git status: ${scope.root} (${String(groups.staged.length)} staged, ${String(groups.unstaged.length)} unstaged)`)
  return sendJson(200, statusPayload(scope.root, groups, scope.submodulePath, options.autoRefreshMs))
}

/**
 * `GET /api/git.diff`.
 *
 * @param ctx - plugin context.
 * @param url - the request URL.
 * @param signal - request lifetime.
 * @param options - timeout and diagnostics.
 * @returns one file's comparison.
 */
async function handleDiff(
  ctx: Context,
  url: URL,
  signal: AbortSignal,
  options: GitRouteOptions,
): Promise<Response> {
  const sessionId = required(url.searchParams, 'sessionId')
  const file = required(url.searchParams, 'file')
  const sourceText = required(url.searchParams, 'source')
  if (sourceText !== 'worktree' && sourceText !== 'staged' && sourceText !== 'commit') {
    throw new GitHttpError(400, 'git/invalid-request', `unknown diff source: ${sourceText}`)
  }
  const source: GitDiffSource = sourceText
  const commit = url.searchParams.get('commit') ?? undefined
  if (source === 'commit' && commit === undefined) {
    throw new GitHttpError(400, 'git/invalid-request', 'source=commit requires commit')
  }

  const scope = await scopeOf(ctx, sessionId, signal, options.timeoutMs, url.searchParams.get('submodule') ?? undefined)

  // The path must be one the Host itself listed for this session. A commit
  // comparison is checked against that commit's own file list instead.
  let allowUntracked = false
  if (source === 'commit') {
    const ref = assertRef(commit ?? '')
    const show = await readCommit(ctx, scope.executable, scope.root, ref, signal, options.timeoutMs)
    assertListed(file, show.files.map(entry => entry.path))
    options.report(`git diff: ${ref}:${file}`)
    return sendJson(200, await readFileDiff(ctx, scope.executable, { root: scope.root, file, source, commit: ref }, false, signal, options.timeoutMs))
  }

  const state = await readWorkingState(ctx, scope, signal, options.timeoutMs)
  assertListed(file, state.paths)
  const where = targetOf(scope.root, file, submoduleOf(state.groups, file))
  allowUntracked = state.groups.untracked.some(entry => entry.path === file)
  options.report(`git diff: ${source}:${file}`)
  return sendJson(200, await readFileDiff(ctx, scope.executable, { root: where.root, file: where.file, source }, allowUntracked, signal, options.timeoutMs))
}

/**
 * `GET /api/git.contents`.
 *
 * The two sides `git.diff` compared, as whole text, so the browser can print
 * the unchanged regions its hunks leave out. Every fence the diff route applies
 * to `file` applies here too: the path must be one the Host itself listed.
 *
 * @param ctx - plugin context.
 * @param url - the request URL.
 * @param signal - request lifetime.
 * @param options - timeout and diagnostics.
 * @returns the two sides of the comparison.
 */
async function handleContents(
  ctx: Context,
  url: URL,
  signal: AbortSignal,
  options: GitRouteOptions,
): Promise<Response> {
  const sessionId = required(url.searchParams, 'sessionId')
  const file = required(url.searchParams, 'file')
  const sourceText = required(url.searchParams, 'source')
  if (sourceText !== 'worktree' && sourceText !== 'staged' && sourceText !== 'commit') {
    throw new GitHttpError(400, 'git/invalid-request', `unknown diff source: ${sourceText}`)
  }
  const source: GitDiffSource = sourceText
  const commit = url.searchParams.get('commit') ?? undefined
  if (source === 'commit' && commit === undefined) {
    throw new GitHttpError(400, 'git/invalid-request', 'source=commit requires commit')
  }

  const scope = await scopeOf(ctx, sessionId, signal, options.timeoutMs, url.searchParams.get('submodule') ?? undefined)

  if (source === 'commit') {
    const ref = assertRef(commit ?? '')
    const show = await readCommit(ctx, scope.executable, scope.root, ref, signal, options.timeoutMs)
    assertListed(file, show.files.map(entry => entry.path))
    return sendJson(200, await readContents(ctx, scope.executable, { root: scope.root, file, source, commit: ref }, signal, options.timeoutMs))
  }

  const state = await readWorkingState(ctx, scope, signal, options.timeoutMs)
  assertListed(file, state.paths)
  const where = targetOf(scope.root, file, submoduleOf(state.groups, file))
  return sendJson(200, await readContents(ctx, scope.executable, { root: where.root, file: where.file, source }, signal, options.timeoutMs))
}

/**
 * `GET /api/git.log`.
 *
 * @param ctx - plugin context.
 * @param url - the request URL.
 * @param signal - request lifetime.
 * @param options - timeout and diagnostics.
 * @returns one page of history.
 */
async function handleLog(
  ctx: Context,
  url: URL,
  signal: AbortSignal,
  options: GitRouteOptions,
): Promise<Response> {
  const sessionId = required(url.searchParams, 'sessionId')
  const limit = optionalCount(url.searchParams, 'limit', 50)
  const skip = optionalCount(url.searchParams, 'skip', 0)
  const scope = await scopeOf(ctx, sessionId, signal, options.timeoutMs, url.searchParams.get('submodule') ?? undefined)
  const page = await readLog(ctx, scope.executable, scope.root, limit, skip, signal, options.timeoutMs)
  options.report(`git log: ${scope.root} (skip=${String(skip)}, ${String(page.commits.length)} commits)`)
  return sendJson(200, page)
}

/**
 * `GET /api/git.show`.
 *
 * @param ctx - plugin context.
 * @param url - the request URL.
 * @param signal - request lifetime.
 * @param options - timeout and diagnostics.
 * @returns one commit's metadata and changed paths.
 */
async function handleShow(
  ctx: Context,
  url: URL,
  signal: AbortSignal,
  options: GitRouteOptions,
): Promise<Response> {
  const sessionId = required(url.searchParams, 'sessionId')
  const ref = assertRef(required(url.searchParams, 'commit'))
  const scope = await scopeOf(ctx, sessionId, signal, options.timeoutMs, url.searchParams.get('submodule') ?? undefined)
  const detail = await readCommit(ctx, scope.executable, scope.root, ref, signal, options.timeoutMs)
  options.report(`git show: ${ref} (${String(detail.files.length)} files)`)
  return sendJson(200, detail)
}

/**
 * Register the five Git routes on the authenticated `/api` carrier.
 *
 * @param ctx - plugin context carrying the Connection service.
 * @param options - timeout and diagnostics.
 */
export function registerGitRoutes(ctx: Context, options: GitRouteOptions): void {
  const routes: readonly (readonly [string, (ctx: Context, url: URL, signal: AbortSignal, options: GitRouteOptions) => Promise<Response>])[] = [
    [GIT_STATUS_PATH, handleStatus],
    [GIT_DIFF_PATH, handleDiff],
    [GIT_CONTENTS_PATH, handleContents],
    [GIT_LOG_PATH, handleLog],
    [GIT_SHOW_PATH, handleShow],
  ]

  for (const [path, handler] of routes) {
    ctx.effect(
      () =>
        ctx.connection.fetch.register({
          path,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async (request: Request): Promise<Response> => {
            try {
              return await handler(ctx, new URL(request.url), request.signal, options)
            } catch (error: unknown) {
              return failure(error)
            }
          },
        }),
      `dsh-plus/git-diff: git route ${path}`,
    )
  }

  options.report(
    'git routes are served inside the Connection fence (/api): Host/Origin checked, ' +
      'owner principal only, and the browser names a Session rather than a path',
  )
}
