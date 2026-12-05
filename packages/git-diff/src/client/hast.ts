/**
 * Turning per-line highlight runs into the HAST root the diff component parses.
 *
 * Kept pure and free of imports so it can be unit-tested without a DOM or the
 * platform's shiki singleton: this is the one piece of the adapter whose logic
 * is worth pinning, and the adapter around it is a thin contract.
 *
 * ## Why the line breaks matter
 *
 * The library's `processAST` advances its line counter only when it meets a
 * text node containing `\n`; runs are grouped into lines by that counter. The
 * runs of two different source lines therefore have to be separated by exactly
 * one such node, or every token would pile onto line 1.
 */

/** The smallest shape a highlighted run needs: its text and an inline style. */
export interface HighlightRun {
  readonly text: string
  readonly style: Readonly<Record<string, unknown>>
}

/** One HAST text node. */
export interface HastText {
  type: 'text'
  value: string
}

/** One HAST element: a `span` carrying the run's style as a declaration string. */
export interface HastElement {
  type: 'element'
  tagName: 'span'
  properties: { style: string }
  children: Array<{ type: 'text'; value: string }>
}

/** A HAST root whose children are the source's runs in order. */
export interface SyntaxRoot {
  type: 'root'
  children: Array<HastText | HastElement>
}

/**
 * Render one run's style object as a CSS declaration string.
 *
 * The library reads a node's style through `properties.style` and only
 * understands a declaration string, so the platform's style object is flattened
 * here. Non-string values and blank declarations are dropped.
 *
 * @param style - the run's style object.
 * @returns `property: value` pairs joined by `; `, with no trailing one.
 */
export function styleToCss(style: Readonly<Record<string, unknown>>): string {
  const declarations: string[] = []
  for (const [property, value] of Object.entries(style)) {
    if (typeof value !== 'string' && typeof value !== 'number') continue
    const text = String(value).trim()
    if (text === '') continue
    declarations.push(property.trim() + ': ' + text)
  }
  return declarations.join('; ')
}

/**
 * Turn per-line runs into a HAST root.
 *
 * @param lines - one entry per source line, each holding that line's runs.
 * @returns a root whose children are the runs in source order.
 */
export function spansToRoot(lines: readonly (readonly HighlightRun[])[]): SyntaxRoot {
  const children: Array<HastText | HastElement> = []
  lines.forEach((spans, index) => {
    if (index > 0) children.push({ type: 'text', value: '\n' })
    for (const span of spans) {
      if (span.text === '') continue
      const style = styleToCss(span.style)
      if (style === '') {
        children.push({ type: 'text', value: span.text })
        continue
      }
      children.push({
        type: 'element',
        tagName: 'span',
        properties: { style },
        children: [{ type: 'text', value: span.text }],
      })
    }
  })
  return { type: 'root', children }
}
