/**
 * Deciding whether a rendered code block is a Mermaid diagram.
 *
 * ## Why this is not just a class check
 *
 * The platform renders every fence through `CodeBlock`. Measured on DSH
 * 0.2.1-rc.5, the `<code>` element carries **no** `language-*` class in any
 * case, and the fence info string never reaches the DOM: a ```mermaid block and
 * a ```js block produce structurally identical markup. The only surviving hint
 * is the code-card banner, which prints the language for known grammars and the
 * localized "Code" label for everything else.
 *
 * So a block can only be claimed when the banner is generic *and* the source
 * actually is Mermaid. The second half is answered by Mermaid's own parser
 * rather than by a list of diagram keywords: a keyword list both drifts and
 * misfires (`graph = new Graph()`, `pie = 3.14`, `block = 5` are ordinary
 * code that a keyword scan would hijack).
 *
 * ## Two stages
 *
 * Stage one is free and rejects almost everything, because a real Mermaid
 * diagram is never a single short line and never starts with `const`/`def`.
 * Stage two loads the runtime and asks `mermaid.parse`, which costs a chunk
 * download on first use — hence the prefilter.
 */

/**
 * Cheap structural prefilter.
 *
 * Deliberately permissive: it only rejects shapes that cannot be a diagram, so
 * a real diagram is never lost here. The accurate judgement is {@link isMermaid}.
 *
 * @param source - the block's text exactly as rendered (info string excluded).
 * @returns whether the source is worth asking Mermaid about.
 */
export function looksLikeMermaid(source: string): boolean {
  const text = source.trim()
  if (text === '') return false
  const lines = text.split('\n')
  // A one-line block is never worth a diagram: it carries no shape. Mermaid
  // itself accepts a bare `graph`, which is exactly what we do not want to claim.
  if (lines.filter((line) => line.trim() !== '').length < 2) return false
  // Statements that can never begin a diagram: they end the text right after a
  // declaration keyword and are by far the most common short fences.
  if (/^(?:const|let|var|function|class|def|import|from|export|package|using|#include)\b/.test(text)) {
    return false
  }
  return true
}

/** The part of a Mermaid runtime this module needs. */
export interface MermaidParser {
  /**
   * Validate one source. Mermaid rejects by throwing; the `suppressErrors`
   * option turns rejects into resolutions and is therefore NOT used here.
   *
   * @param source - candidate diagram source.
   * @returns resolves when the source is a diagram Mermaid accepts.
   */
  parse(source: string, onReject?: (reason: string) => void): Promise<unknown>
}

/**
 * Ask Mermaid whether it accepts the source.
 *
 * @param parser - loaded runtime.
 * @param source - candidate diagram source.
 * @returns whether the source parses as a diagram.
 */
export async function isMermaid(parser: MermaidParser, source: string): Promise<boolean> {
  try {
    await parser.parse(source.trim())
    return true
  } catch {
    return false
  }
}

/**
 * Labels the platform prints when a fence has no grammar it can name.
 *
 * The banner shows the language only for grammars the highlighter supports and
 * its localized "code block" title for everything else, which is the case for
 * Mermaid. Both shipped locales are listed rather than reading the platform's
 * own markdown labels (they are not exposed as a module), and the comparison is
 * case-insensitive so a copy change in capitalization cannot break detection.
 */
const GENERIC_CODE_LABELS = new Set(['code', '代码', 'code block', '代码块'])

/**
 * Read the language a code card advertises.
 *
 * Mermaid blocks arrive here as generic: the platform has no Mermaid grammar,
 * so the banner falls back to its untitled label. A banner naming a real
 * grammar is proof the author asked for that language, which is why this is
 * checked before the source is inspected at all.
 *
 * @param bannerText - the banner's text content, or null when there is no banner.
 * @returns the advertised language, or undefined when the card is generic.
 */
export function advertisedLanguage(bannerText: string | null): string | undefined {
  const text = (bannerText ?? '').trim()
  if (text === '') return undefined
  if (GENERIC_CODE_LABELS.has(text.toLowerCase())) return undefined
  return text
}

/**
 * Language hints that name Mermaid in a fence the platform kept.
 *
 * The platform currently drops the info string, so this is a fallback for a
 * future version that preserves it — and for blocks the model wrote with a
 * literal fence line inside the content.
 */
const MERMAID_HINTS = new Set(['mermaid', 'mermaidjs', 'mmd'])

/**
 * Whether a fence advertises Mermaid explicitly.
 *
 * @param language - language read from the banner or a literal fence line.
 * @returns whether it names Mermaid.
 */
export function isMermaidLanguage(language: string | undefined): boolean {
  return language !== undefined && MERMAID_HINTS.has(language.toLowerCase())
}

/**
 * Recover the language from a source that still opens with a fence line.
 *
 * @param source - block text that may begin with ```lang.
 * @returns the language, or undefined.
 */
export function literalFenceLanguage(source: string): string | undefined {
  const match = /^\s*\u0060{3,}\s*([A-Za-z][\w-]*)/.exec(source)
  return match?.[1]?.toLowerCase()
}
/**
 * Diagram headers Mermaid recognises.
 *
 * Used for one decision only: when Mermaid rejects a source that clearly opened
 * with a diagram header, the reader is told why instead of silently getting a
 * plain code block. Getting this list out of date therefore costs a missing
 * error message, never a hijacked code block — which is why a list is
 * acceptable here and was not acceptable for claiming blocks.
 */
const DIAGRAM_HEADERS = new Set([
  'graph', 'flowchart', 'sequencediagram', 'classdiagram', 'statediagram',
  'statediagram-v2', 'erdiagram', 'gantt', 'pie', 'journey', 'timeline',
  'mindmap', 'gitgraph', 'quadrantchart', 'requirementdiagram', 'c4context',
  'c4container', 'c4component', 'c4dynamic', 'c4deployment', 'block-beta',
  'packet-beta', 'architecture-beta', 'sankey-beta', 'xychart-beta', 'zenuml',
])

/**
 * Whether a source opened with a diagram header.
 *
 * The header is the first token of the first non-blank line, and it must stand
 * alone: `graph TD` is a header, `graph = new Graph()` is an assignment that
 * happens to start with the same word.
 *
 * @param source - candidate source.
 * @returns whether the source looks like a diagram the author meant to write.
 */
export function hasDiagramHeader(source: string): boolean {
  const firstLine = source.split('\n').find((line) => line.trim() !== '') ?? ''
  // The header must be followed by whitespace or end of line, and must not be
  // followed by an assignment: `graph TD` is a header, `graph = new Graph()`
  // is an assignment that starts with the same word.
  const match = /^\s*([A-Za-z][\w-]*)(\s|$)/.exec(firstLine)
  if (match === null) return false
  const token = match[1]
  if (token === undefined) return false
  // Everything after the token decides whether this is a header: an assignment
  // operator means the line is code that merely opens with a header word.
  const rest = firstLine.slice(match[0].length).trimStart()
  if (rest.startsWith('=') || rest.startsWith('(') || rest.startsWith('.')) return false
  return DIAGRAM_HEADERS.has(token.toLowerCase())
}