/**
 * Expanding a command body into the text a model receives.
 *
 * The vocabulary is deliberately tiny and literal — there is no expression
 * language and nothing is executed. Two spellings cover what these files
 * actually need: whole-input substitution (`$ARGUMENTS`) and positional
 * substitution (`$1`…`$9`).
 */

/** Positional placeholders. */
const POSITIONAL = /\$([1-9])/gu

/** Whole-input placeholder. */
const ARGUMENTS = /\$ARGUMENTS\b/gu

/** Placeholder detection, non-global so the calls carry no `lastIndex` state. */
const HAS_PLACEHOLDER = /\$(?:ARGUMENTS\b|[1-9])/u

/** Result of expanding one invocation. */
export interface ExpandedBody {
  /** Text to hand to the model. */
  readonly text: string
  /** Whether any placeholder consumed the input, so the caller can decide about appending. */
  readonly usedPlaceholder: boolean
}

/**
 * Expand a command body for one invocation.
 *
 * Rules, in order:
 *   - `$ARGUMENTS` becomes the trimmed input;
 *   - `$1`…`$9` become whitespace-separated positional arguments, missing ones
 *     becoming empty strings (`$1x` is the first argument followed by a literal
 *     `x`);
 *   - `$$` becomes a literal `$`, so an author can write about money, and it
 *     does not count as a placeholder;
 *   - a body that names no placeholder and a non-empty input gets the input
 *     appended as its own paragraph, which is what a file written as pure
 *     instructions expects;
 *   - trailing whitespace is dropped from the result, because a message ending
 *     in blank lines reads as an unfinished instruction.
 *
 * @param body - the command file's body, frontmatter already removed.
 * @param rawInput - text typed after the command name, verbatim.
 * @returns the expanded text and whether a placeholder consumed the input.
 */
export function expandBody(body: string, rawInput: string): ExpandedBody {
  const input = rawInput.trim()
  const positionals = input === '' ? [] : input.split(/\s+/u)

  // `$$` is escaped first: a single pass over the placeholder patterns would
  // otherwise read the second `$` of an escaped pair as the start of a match.
  const SENTINEL = '\u0000DSH_DOLLAR\u0000'
  const escaped = body.replace(/\$\$/gu, SENTINEL)
  // Detection runs on the escaped text, so `$$5` is not mistaken for `$5`.
  const usedPlaceholder = HAS_PLACEHOLDER.test(escaped)
  const replaced = escaped
    .replace(ARGUMENTS, () => input)
    .replace(POSITIONAL, (_match, index: string) => positionals[Number(index) - 1] ?? '')
    .replaceAll(SENTINEL, '$')

  const text = usedPlaceholder || input === '' ? replaced : `${replaced}\n\n${input}`
  return { text: text.replace(/\s+$/u, ''), usedPlaceholder }
}
