/**
 * Turning a command file into a slash-command name.
 *
 * The harness constrains a command name to `/^[a-z][a-z0-9_-]*$/u` and refuses
 * everything else when the definition is registered — an illegal name does not
 * merely miss the menu, it throws during registration and breaks activation
 * (a failure mode the dsh-remote plugin documents after hitting it in
 * production). Normalization therefore happens here, where a name that cannot
 * be made legal is skipped with a reason instead of reaching the registry.
 */

/** A name that survived normalization, or why the candidate was refused. */
export type NameOutcome =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly reason: string }

/** Longest accepted command name; the composer renders it under the slash. */
const MAX_NAME_LENGTH = 48

/** Legal post-normalization command name, mirroring the registry's own rule. */
const LEGAL_NAME = /^[a-z][a-z0-9_-]*$/u

/**
 * Derive a legal command name from a file's relative path and optional
 * frontmatter override.
 *
 * Chinese and other non-ASCII stems cannot be spelled legally, so an author
 * who wants one supplies `name:` in the frontmatter; the reason returned here
 * says exactly that.
 *
 * @param relativePath - path relative to its scanned source directory, with `/` separators.
 * @param override - frontmatter `name`, when present and non-empty.
 * @returns the legal name, or the reason no legal name exists.
 */
export function toCommandName(relativePath: string, override: string | undefined): NameOutcome {
  const raw = (override !== undefined && override.trim() !== '' ? override : stripExtension(relativePath)).trim()
  // Slashes in a nested path become separators, so `release/v1.md` is
  // `release-v1` rather than a directory-looking command name.
  const flattened = raw.replace(/\.md$/iu, '').replace(/[\\/]+/gu, '-')
  const normalized = flattened
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/-{2,}/gu, '-')
    .replace(/^[-_]+|[-_]+$/gu, '')

  if (normalized === '') {
    return {
      ok: false,
      reason: `"${relativePath}" has no ASCII name; add a frontmatter \`name:\` field`,
    }
  }
  const prefixed = /^[a-z]/u.test(normalized) ? normalized : `cmd-${normalized}`
  if (!LEGAL_NAME.test(prefixed)) {
    return { ok: false, reason: `"${relativePath}" cannot be spelled as a command name (got "${prefixed}")` }
  }
  if (prefixed.length > MAX_NAME_LENGTH) {
    return { ok: false, reason: `"${relativePath}" yields a name longer than ${String(MAX_NAME_LENGTH)} characters` }
  }
  return { ok: true, name: prefixed }
}

/**
 * Drop a trailing `.md` for the name candidate.
 *
 * @param path - relative path of the command file.
 * @returns the same path without its Markdown extension.
 */
function stripExtension(path: string): string {
  return path.replace(/\.md$/iu, '')
}

/**
 * Bound a description for the slash menu.
 *
 * Registration rejects an empty description outright, so the caller always has
 * a fallback; this only keeps an accidentally huge frontmatter value from
 * becoming a menu row.
 *
 * @param value - candidate description text.
 * @returns one non-empty line, bounded in length.
 */
export function toDescription(value: string, fallback: string): string {
  const single = value.replace(/\s+/gu, ' ').trim()
  const text = single === '' ? fallback : single
  return text.length <= 140 ? text : `${text.slice(0, 139)}…`
}
