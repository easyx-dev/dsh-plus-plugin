/**
 * Talking to the Host's Git routes.
 *
 * Every route is a plain `GET` under `/api`, which is what the browser's own
 * cookie already authenticates — the panel holds no credential of its own and
 * the Host holds no path. The Session id, plus the submodule being browsed, is
 * the whole address.
 *
 * Two of these reads answer a *tab* rather than the panel: a comparison
 * (`loadFileDiff`) is fetched by the diff tab for the one file it was opened on.
 * That is why the reads take an explicit scope argument instead of reading a
 * shared store: a tab restored from persistence must be able to load its own
 * content without a panel ever having been mounted.
 *
 * A response is decoded once, here, into a discriminated result: a transport
 * failure, a refusal the Host explained, or a payload the validators accepted.
 * Nothing above this module sees a `Response`, so a malformed answer becomes a
 * message the surface can show rather than an `undefined` three components later.
 */

import type { GitContentsPayload, GitDiffSource, GitFileDiffPayload, GitLogPayload, GitShowPayload, GitStatusResult } from './payload.js'
import {
  GitPayloadError,
  isContentsPayload,
  isFileDiffPayload,
  isLogPayload,
  isShowPayload,
  isStatusResult,
} from './payload.js'

/** Why a read produced no payload. */
export type GitFailureKind = 'transport' | 'refused' | 'malformed'

/** A read that produced no payload. */
export interface GitFailure {
  readonly kind: GitFailureKind
  /** The Host's `git/*` code when it refused the request. */
  readonly code?: string
  readonly message: string
}

/** Either a payload or the reason there is none. */
export type GitResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: GitFailure }

/** The browser-relative routes the Host registers inside the Connection fence. */
const ROUTES = {
  status: 'api/git.status',
  diff: 'api/git.diff',
  contents: 'api/git.contents',
  log: 'api/git.log',
  show: 'api/git.show',
} as const

/**
 * Build one route URL with its query parameters.
 *
 * @param route - browser-relative route.
 * @param params - query parameters; an `undefined` value is omitted entirely.
 * @returns the document-relative URL.
 */
function routeUrl(route: string, params: Readonly<Record<string, string | undefined>>): string {
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) query.set(name, value)
  }
  return `${route}?${query.toString()}`
}

/**
 * Read and decode one JSON answer.
 *
 * @param url - document-relative route URL.
 * @param decode - validator for this route's payload.
 * @param signal - the caller's lifetime.
 * @returns the payload, or why there is none.
 */
async function readJson<T>(
  url: string,
  decode: (value: unknown) => value is T,
  signal: AbortSignal,
): Promise<GitResult<T>> {
  let response: Response
  try {
    response = await fetch(url, { signal, headers: { accept: 'application/json' } })
  } catch (error: unknown) {
    // An aborted read is the tab going away, not a failure worth drawing.
    if (signal.aborted) throw error
    return { ok: false, error: { kind: 'transport', message: error instanceof Error ? error.message : String(error) } }
  }

  let value: unknown
  try {
    value = await response.json()
  } catch {
    return { ok: false, error: { kind: 'malformed', message: `HTTP ${String(response.status)}: not JSON` } }
  }

  if (!response.ok) {
    const body = value as { error?: { code?: unknown; message?: unknown } } | null
    const code = typeof body?.error?.code === 'string' ? body.error.code : undefined
    const message = typeof body?.error?.message === 'string' ? body.error.message : `HTTP ${String(response.status)}`
    return { ok: false, error: { kind: 'refused', ...(code === undefined ? {} : { code }), message } }
  }
  if (!decode(value)) {
    return { ok: false, error: { kind: 'malformed', message: 'the Host answer did not match the Git payload shape' } }
  }
  return { ok: true, value }
}

/**
 * Read one Session's working state.
 *
 * @param sessionId - the Session the panel belongs to.
 * @param signal - the caller's lifetime.
 * @returns the state, or the empty-state answer, or why there is none.
 */
export function loadStatus(
  sessionId: string,
  signal: AbortSignal,
): Promise<GitResult<GitStatusResult>> {
  return readJson(routeUrl(ROUTES.status, { sessionId }), isStatusResult, signal)
}

/**
 * Read one file's comparison.
 *
 * @param sessionId - the Session the comparison belongs to.
 * @param file - repository-relative path, as the status result listed it.
 * @param source - which side to compare against.
 * @param commit - revision, required for `source: 'commit'`.
 * @param signal - the caller's lifetime.
 * @returns the comparison, or why there is none.
 */
export function loadFileDiff(
  sessionId: string,
  file: string,
  source: GitDiffSource,
  commit: string | undefined,
  signal: AbortSignal,
): Promise<GitResult<GitFileDiffPayload>> {
  return readJson(
    routeUrl(ROUTES.diff, { sessionId, file, source, commit }),
    isFileDiffPayload,
    signal,
  )
}

/**
 * Read both sides of one comparison, for the diff component's unchanged regions.
 *
 * The parameters are the same pair `loadFileDiff` takes, because the two routes
 * describe the same comparison: hunks on one, whole text on the other.
 *
 * @param sessionId - the Session the comparison belongs to.
 * @param file - repository-relative path, as the status result listed it.
 * @param source - which side to compare against.
 * @param commit - revision, required for `source: 'commit'`.
 * @param signal - the caller's lifetime.
 * @returns the two sides, or why there is none.
 */
export function loadContents(
  sessionId: string,
  file: string,
  source: GitDiffSource,
  commit: string | undefined,
  signal: AbortSignal,
): Promise<GitResult<GitContentsPayload>> {
  return readJson(
    routeUrl(ROUTES.contents, { sessionId, file, source, commit }),
    isContentsPayload,
    signal,
  )
}

/**
 * Read one page of history.
 *
 * @param sessionId - the Session the panel belongs to.
 * @param skip - commits to skip.
 * @param limit - page size.
 * @param signal - the caller's lifetime.
 * @returns the page, or why there is none.
 */
export function loadLog(
  sessionId: string,
  skip: number,
  limit: number,
  signal: AbortSignal,
): Promise<GitResult<GitLogPayload>> {
  return readJson(
    routeUrl(ROUTES.log, { sessionId, skip: String(skip), limit: String(limit) }),
    isLogPayload,
    signal,
  )
}

/**
 * Read one commit's metadata and changed paths.
 *
 * @param sessionId - the Session the panel belongs to.
 * @param commit - revision.
 * @param signal - the caller's lifetime.
 * @returns the commit, or why there is none.
 */
export function loadCommit(
  sessionId: string,
  commit: string,
  signal: AbortSignal,
): Promise<GitResult<GitShowPayload>> {
  return readJson(routeUrl(ROUTES.show, { sessionId, commit }), isShowPayload, signal)
}

/** A message for one failure, in the reader's terms rather than HTTP's. */
export function failureMessage(error: GitFailure): string {
  switch (error.kind) {
    case 'transport':
      return `无法连接宿主：${error.message}`
    case 'refused':
      return error.message
    default:
      return error.message
  }
}

export { GitPayloadError }
