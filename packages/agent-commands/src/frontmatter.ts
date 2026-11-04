/**
 * Minimal frontmatter reader for `.agents` command files.
 *
 * The repository convention for these files is a single `---` fenced block
 * holding flat `key: value` pairs (`description:` in every existing file). This
 * parser supports exactly that subset plus the two block scalar indicators,
 * because pulling a full YAML implementation into the plugin would add a
 * runtime dependency for three string fields.
 *
 * Everything unsupported is ignored rather than rejected: a command file with a
 * nested mapping still loads, using whatever flat fields were recognized. A
 * block that never closes is not frontmatter at all.
 */

/** One parsed command file: recognized frontmatter fields plus the body. */
export interface ParsedFrontmatter {
  /** Flat scalar fields, keys kept verbatim. */
  readonly fields: Readonly<Record<string, string>>
  /** Everything after the closing fence, or the whole file when there is none. */
  readonly body: string
  /** Whether the file actually opened with a frontmatter block. */
  readonly present: boolean
}

/** Frontmatter that carries no recognized fields and no body of its own. */
const EMPTY: ParsedFrontmatter = Object.freeze({ fields: Object.freeze({}), body: '', present: false })

/**
 * Split a command file into its optional frontmatter fields and its body.
 *
 * @param raw - complete file text, as read from disk.
 * @returns the parsed fields and body; `present` is false when the file has no
 *   fenced block (the whole text is then the body).
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
  const lines = text.split('\n')
  if ((lines[0] ?? '').replace(/\r$/u, '') !== '---') {
    return { fields: EMPTY.fields, body: text, present: false }
  }
  let closing = -1
  for (let index = 1; index < lines.length; index += 1) {
    if ((lines[index] ?? '').replace(/\r$/u, '') === '---') {
      closing = index
      break
    }
  }
  if (closing < 0) return { fields: EMPTY.fields, body: text, present: false }

  const fields: Record<string, string> = {}
  const block = lines.slice(1, closing)
  for (let index = 0; index < block.length; index += 1) {
    const line = (block[index] ?? '').replace(/\r$/u, '')
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    // Only top-level pairs: an indented line belongs to a structure this parser
    // does not model, so it is skipped instead of being mistaken for a key.
    if (/^\s/u.test(line)) continue
    const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/u.exec(line)
    if (match === null) continue
    const key = match[1] as string
    const rest = match[2] ?? ''
    if (rest === '|' || rest === '>') {
      const collected: string[] = []
      let cursor = index + 1
      while (cursor < block.length) {
        const next = (block[cursor] ?? '').replace(/\r$/u, '')
        if (next.trim() !== '' && !/^\s/u.test(next)) break
        collected.push(next.trim())
        cursor += 1
      }
      index = cursor - 1
      fields[key] = rest === '|' ? collected.join('\n').trim() : collected.join(' ').trim()
      continue
    }
    fields[key] = unquote(rest)
  }
  return { fields: Object.freeze(fields), body: lines.slice(closing + 1).join('\n'), present: true }
}

/**
 * Strip matching quotes or a trailing comment from one scalar value.
 *
 * @param value - raw text after the colon.
 * @returns the scalar the author meant, without the YAML trivia around it.
 */
function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    if ((first === '"' || first === "'") && trimmed.endsWith(first)) {
      const inner = trimmed.slice(1, -1)
      return first === '"' ? inner.replace(/\\"/gu, '"') : inner.replace(/''/gu, "'")
    }
  }
  // An unquoted value may carry a trailing `# comment`; a quoted one never does.
  const comment = trimmed.search(/\s#/u)
  return (comment < 0 ? trimmed : trimmed.slice(0, comment)).trim()
}
