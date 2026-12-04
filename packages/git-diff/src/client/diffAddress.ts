/**
 * The resource address that names one file comparison.
 *
 * The panel does not draw diffs. It draws the change tree, and a click opens the
 * comparison as its own right-column tab — which is how every other diff in DSH
 * behaves (a changed file in a turn opens a review tab rather than expanding
 * in place). A tab needs an address, and the address has to carry the whole
 * identity of the comparison, because that is what makes reopening the same file
 * reveal the tab already showing it rather than opening a second one.
 *
 * Shape:
 *
 * ```
 * dsh-resource://git-diff/session/<sessionId>/<source>/<scope>/<file>[/<commit>]
 * ```
 *
 * - `source` is `worktree`, `staged`, or `commit` — the side being compared.
 * - `scope` is `-` for the Session's own repository, or the submodule's
 *   repository-relative path when the comparison lives inside one. A submodule is
 *   a repository of its own, so its paths only mean anything next to the root
 *   they are relative to.
 * - `file` and `commit` are component-encoded, so a path carrying `/`, a space,
 *   or a non-ASCII name survives the round trip and each stays one segment.
 */

import type { GitDiffSource } from './payload.js'

/** The scheme and type every comparison address opens with. */
const DIFF_ADDRESS_PREFIX = 'dsh-resource://git-diff/'

/** What the panel addresses a comparison by. */
export interface DiffTarget {
  readonly file: string
  readonly source: GitDiffSource
  /** Revision being compared against; present only for `source: 'commit'`. */
  readonly commit?: string
  /** The submodule the comparison lives in, or `undefined` for the Session's own repository. */
  readonly scope?: string
}

/** Encode one address segment. */
function encode(segment: string): string {
  return encodeURIComponent(segment)
}

/**
 * Build the address of one comparison in one Session.
 *
 * @param sessionId - the Session whose repository the comparison belongs to.
 * @param target - which file, which side, and which repository.
 * @returns the `dsh-resource://git-diff/…` address.
 */
export function diffAddress(sessionId: string, target: DiffTarget): string {
  const scope = target.scope === undefined ? '-' : encode(target.scope)
  const rest = [encode(sessionId), target.source, scope, encode(target.file)]
  if (target.commit !== undefined) rest.push(encode(target.commit))
  return `${DIFF_ADDRESS_PREFIX}session/${rest.join('/')}`
}

/**
 * Read an address back into its parts.
 *
 * @param address - a candidate address.
 * @returns the parts, or `undefined` for any other address.
 */
export function parseDiffAddress(address: string): ({ readonly sessionId: string } & DiffTarget) | undefined {
  if (!address.startsWith(DIFF_ADDRESS_PREFIX)) return undefined
  const rest = address.slice(DIFF_ADDRESS_PREFIX.length)
  // The Session scope is the only one this type serves; anything else is not an
  // address this package minted.
  if (!rest.startsWith('session/')) return undefined
  const parts = rest.slice('session/'.length).split('/')
  if (parts.length < 4 || parts.length > 5) return undefined
  const [sessionId, source, scope, file, commit] = parts as [string, string, string, string, string?]
  if (source !== 'worktree' && source !== 'staged' && source !== 'commit') return undefined
  if (source === 'commit' && commit === undefined) return undefined
  try {
    return {
      sessionId: decodeURIComponent(sessionId),
      file: decodeURIComponent(file),
      source,
      ...(scope === '-' ? {} : { scope: decodeURIComponent(scope) }),
      ...(commit === undefined ? {} : { commit: decodeURIComponent(commit) }),
    }
  } catch {
    // A malformed percent sequence is not an address this package minted.
    return undefined
  }
}

/**
 * The chip text for one comparison address: the file's own name.
 * @param address - a comparison address.
 * @returns the decoded basename, or the address itself when it has none.
 */
export function diffTitle(address: string): string {
  const parsed = parseDiffAddress(address)
  if (parsed === undefined) return address
  return parsed.file.split('/').pop() ?? parsed.file
}
