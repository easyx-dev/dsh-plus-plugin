/**
 * The diff component's syntax adapter, backed by DSH's own highlighter.
 *
 * ucode does the same thing one level down: `@git-diff-view/react` accepts a
 * `registerHighlighter` object and ucode plugs its shiki engine in where the
 * library would use its bundled lowlight. Here the engine is the platform's
 * shared shiki singleton (`useCodeHighlighter` from ui-primitives), so a diff
 * token is coloured by exactly the same grammar and the same `--shiki-*` CSS
 * variables as a code block in the conversation — one palette, not two.
 *
 * ## The contract the library expects
 *
 * `getAST(raw, fileName, lang, theme)` must be **synchronous** and return a HAST
 * root; `processAST` turns that root into one entry per source line. The
 * highlighter's grammars load lazily, so the first call for a language may
 * return `undefined` — the library then draws plain monospace text, and because
 * `useCodeHighlighter` changes identity once the grammar registers, the file is
 * re-highlighted without any extra plumbing here.
 */

import { processAST } from '@git-diff-view/core'
import { spansToRoot } from './hast.js'
import type { HighlightRun, SyntaxRoot } from './hast.js'
import type { CodeHighlighter } from '@deepseek-ai/dsh-client-ui-primitives'

/** How many lines of one side may be syntax-highlighted. */
export const HIGHLIGHT_MAX_LINES = 3_000

/** The name the library compares to decide whether a re-highlight is needed. */
export const HIGHLIGHTER_NAME = 'dsh-plus-shiki'

/**
 * The library's highlighter type: the colours travel as inline styles, which is
 * what lets the `--shiki-*` variables carry light and dark without a second
 * class table.
 */
export const HIGHLIGHTER_TYPE = 'style'

/** The shape the library's `registerHighlighter` prop accepts. */
export interface DiffHighlighterAdapter {
  name: string
  type: string
  maxLineToIgnoreSyntax: number
  setMaxLineToIgnoreSyntax(value: number): void
  ignoreSyntaxHighlightList: (string | RegExp)[]
  setIgnoreSyntaxHighlightList(value: (string | RegExp)[]): void
  // The library's own signature declares a non-optional root, so this member is
  // typed as such; the adapter returns `undefined` when the grammar has not
  // loaded, which the library treats as "draw plain text".
  getAST(raw: string, fileName?: string, lang?: string, theme?: 'light' | 'dark'): SyntaxRoot
  processAST: typeof processAST
  hasRegisteredCurrentLang(lang: string): boolean
}

/**
 * Build the adapter around one language's highlighter.
 *
 * @param highlight - the platform highlighter bound to this file's language, or
 *   `undefined` when the language is unknown (the adapter then always declines
 *   and the library draws plain text).
 * @param maxLines - how many lines this side may span before highlighting stops.
 * @returns the adapter to pass as `registerHighlighter`.
 */
export function createDiffHighlighter(
  highlight: CodeHighlighter | undefined,
  maxLines: number = HIGHLIGHT_MAX_LINES,
): DiffHighlighterAdapter {
  let limit = maxLines
  const ignored: (string | RegExp)[] = []
  return {
    name: HIGHLIGHTER_NAME,
    type: HIGHLIGHTER_TYPE,
    get maxLineToIgnoreSyntax() {
      return limit
    },
    setMaxLineToIgnoreSyntax(value: number) {
      limit = value
    },
    get ignoreSyntaxHighlightList() {
      return ignored
    },
    setIgnoreSyntaxHighlightList(value: (string | RegExp)[]) {
      ignored.length = 0
      ignored.push(...value)
    },
    getAST(raw: string, _fileName?: string, _lang?: string): SyntaxRoot {
      // The declared type is a root, but the library tolerates `undefined`
      // (it falls back to plain text); the cast keeps the declared contract
      // without pretending a grammar loaded.
      if (highlight === undefined) return undefined as unknown as SyntaxRoot
      const lines = highlight(raw)
      if (lines === undefined) return undefined as unknown as SyntaxRoot
      // The platform's span carries a React style object; the HAST writer only
      // needs the declaration string, so the shape is widened here.
      return spansToRoot(lines as unknown as readonly (readonly HighlightRun[])[]) as unknown as SyntaxRoot
    },
    processAST,
    hasRegisteredCurrentLang: () => highlight !== undefined,
  }
}
