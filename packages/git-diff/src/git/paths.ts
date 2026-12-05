/**
 * Validation for the two values a browser hands to a git command: a revision
 * and a repository-relative path.
 *
 * Both are refused as `GitRequestError` rather than sanitized: a request that
 * does not name something this server would itself have produced is a bug or an
 * attack, and silently rewriting it would hide both.
 */

/**
 * How a rejected request should be answered.
 *
 * `invalid` is a caller mistake (a malformed revision, a path outside the
 * repository); `timeout` is the command outliving its budget. The route maps
 * the kind to a status code, so a timeout cannot be reported as a bad request.
 */
export type GitRequestErrorKind = 'invalid' | 'timeout'

/** A rejected request, carrying the message the route answers with. */
export class GitRequestError extends Error {
  /**
   * @param message - why the value was refused; served to the browser verbatim.
   * @param kind - the category the route maps to an HTTP status.
   */
  constructor(
    message: string,
    readonly kind: GitRequestErrorKind = 'invalid',
  ) {
    super(message)
    this.name = 'GitRequestError'
  }
}

/**
 * Git revision spellings this server accepts: a leading alphanumeric segment
 * followed by the characters `git rev-parse` itself treats as a name.
 *
 * Deliberately narrow. A leading `-` would make the value an option the moment
 * git parses it (`git diff -U3 --` is safe, but a differently-shaped later
 * command may not be); a leading `.` admits `.git/…`; and `..` admits both
 * revision ranges and any escape the caller can spell.
 */
const REF_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._\-\/~^@{}+]*$/

/**
 * Reject anything that is not a plain git revision.
 *
 * @param value - the caller's `commit` parameter.
 * @returns the same string, narrowed.
 * @throws {GitRequestError} when the spelling is not one this server produces.
 */
export function assertRef(value: string): string {
  if (value === '' || !REF_PATTERN.test(value) || value.includes('..')) {
    throw new GitRequestError(`not a usable git revision: ${JSON.stringify(value)}`)
  }
  return value
}

/** Windows treats both separators as separators, so both must be checked. */
const SEPARATORS = /[/\\]/

/**
 * Reject anything that is not a repository-relative path.
 *
 * The result is always used as an argument after `--`, so option injection is
 * not the risk here; escaping the repository is. Git also refuses paths outside
 * the work tree, but the fence belongs on this side: the browser is the untrusted
 * party, and a `..` segment here means the caller is addressing a file the
 * panel never listed.
 *
 * Payload paths are always `/`-separated, so a backslash is refused outright
 * rather than treated as a separator that could hide a `..` segment from the
 * segment check (`a\..\..\etc` is one `/`-segment but three Windows ones).
 *
 * @param value - the caller's `file` parameter.
 * @returns the same string, narrowed.
 * @throws {GitRequestError} when the value is absolute, empty, or climbs out.
 */
export function assertRepoRelative(value: string): string {
  if (value === '' || value.includes('\0')) {
    throw new GitRequestError('file must be a non-empty repository-relative path')
  }
  if (SEPARATORS.test(value[0] ?? '') || /^[A-Za-z]:/.test(value)) {
    throw new GitRequestError(`file must be repository-relative: ${JSON.stringify(value)}`)
  }
  if (value.includes('\\')) {
    throw new GitRequestError(`file must use '/'-separated repository paths: ${JSON.stringify(value)}`)
  }
  const segments = value.split(/[/\\]/)
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new GitRequestError(`file must not contain empty, '.' or '..' segments: ${JSON.stringify(value)}`)
  }
  return value
}

/**
 * Reject a path that is not itself the change being read.
 *
 * `assertRepoRelative` only proves the shape. This proves the caller is asking
 * about something this server actually listed for the same session, which is
 * what keeps the route from becoming a "read any file in the repository"
 * endpoint: the panel never learns a path it was not already given.
 *
 * @param value - the caller's `file` parameter.
 * @param listed - repository-relative paths the same request's result set carried.
 * @returns the same string, narrowed.
 * @throws {GitRequestError} when the value is not among `listed`.
 */
export function assertListed(value: string, listed: Iterable<string>): string {
  assertRepoRelative(value)
  for (const candidate of listed) {
    if (candidate === value) return value
  }
  throw new GitRequestError(`file is not among this session's changed paths: ${JSON.stringify(value)}`)
}

/**
 * Every changed path one status result carries, de-duplicated.
 *
 * An entry folded in from a submodule is listed under the *parent's* path (that
 * is what the tree draws) but is compared inside the submodule's repository, so
 * both halves have to survive: the caller proves the path was listed here and
 * then addresses the comparison with the submodule it came from.
 */
export function changedPaths(payload: {
  staged: readonly { path: string; submodule?: string }[]
  unstaged: readonly { path: string; submodule?: string }[]
  untracked: readonly { path: string; submodule?: string }[]
  conflicted: readonly { path: string; submodule?: string }[]
}): Set<string> {
  const paths = new Set<string>()
  for (const group of [payload.staged, payload.unstaged, payload.untracked, payload.conflicted]) {
    for (const file of group) {
      paths.add(file.path)
      const old = (file as { oldPath?: string }).oldPath
      if (old !== undefined) paths.add(old)
    }
  }
  return paths
}

/**
 * Find the submodule one changed path belongs to.
 *
 * @param payload - the status result the path came from.
 * @param path - a changed path from that result.
 * @returns the submodule's path, or `undefined` for the session's own repository.
 */
export function submoduleOf(payload: {
  staged: readonly { path: string; submodule?: string }[]
  unstaged: readonly { path: string; submodule?: string }[]
  untracked: readonly { path: string; submodule?: string }[]
  conflicted: readonly { path: string; submodule?: string }[]
}, path: string): string | undefined {
  for (const group of [payload.staged, payload.unstaged, payload.untracked, payload.conflicted]) {
    const entry = group.find(file => file.path === path)
    if (entry !== undefined) return entry.submodule
  }
  return undefined
}
