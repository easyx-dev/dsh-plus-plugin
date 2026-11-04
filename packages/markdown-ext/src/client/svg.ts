/**
 * SVG helpers: accessibility naming, serialization, and id isolation.
 *
 * Mermaid emits an SVG whose internal `id`s and `<style>` rules are global to
 * the document. Two copies of one diagram — the card and the fullscreen clone —
 * would collide, so the clone's ids and every reference to them are rewritten.
 */

/** Rewrite one id and every reference to it inside a cloned subtree. */
function rewriteId(root: Element, from: string, to: string): void {
  if (root.id === from) root.id = to
  for (const attribute of ['href', 'xlink:href', 'fill', 'stroke', 'marker-start', 'marker-end']) {
    const value = root.getAttribute(attribute)
    if (value === `url(#${from})`) root.setAttribute(attribute, `url(#${to})`)
    else if (value === `#${from}`) root.setAttribute(attribute, `#${to}`)
  }
}

/**
 * Give every id in a subtree a unique prefix and update the references to it.
 *
 * The traversal is two passes on purpose: all ids are renamed before any style
 * text is rewritten, so a rule can refer to an element renamed later.
 *
 * @param svg - the subtree to isolate, mutated in place.
 * @param prefix - unique prefix for this copy.
 */
export function isolateIds(svg: SVGSVGElement, prefix: string): void {
  const renames = new Map<string, string>()
  for (const element of Array.from(svg.querySelectorAll('[id]'))) {
    const from = element.id
    if (from === '') continue
    const to = `${prefix}-${from}`
    renames.set(from, to)
    element.id = to
  }
  if (renames.size === 0) return

  for (const element of Array.from(svg.querySelectorAll('*'))) {
    for (const attribute of ['href', 'xlink:href', 'fill', 'stroke', 'marker-start', 'marker-end']) {
      const value = element.getAttribute(attribute)
      if (value === null) continue
      const match = /^url\(#(.+)\)$/.exec(value)
      const bare = match?.[1] ?? (value.startsWith('#') ? value.slice(1) : undefined)
      if (bare !== undefined) {
        const renamed = renames.get(bare)
        if (renamed !== undefined) {
          element.setAttribute(attribute, match !== null ? `url(#${renamed})` : `#${renamed}`)
        }
      }
    }
  }

  // Embedded stylesheets carry the id references that survive the attribute
  // pass; without this the cloned diagram loses its colours.
  for (const style of Array.from(svg.querySelectorAll('style'))) {
    let text = style.textContent ?? ''
    for (const [from, to] of renames) text = text.split(`#${from}`).join(`#${to}`)
    style.textContent = text
  }
}

/**
 * Ensure a generated SVG carries an accessible name.
 *
 * Mermaid labels the diagram with a `<title>` built from the source, which is
 * not a useful name for a screen reader. Callers replace it with localized copy.
 *
 * @param svg - generated diagram root, or null.
 * @param title - accessible name to apply.
 */
export function setAccessibleTitle(svg: Element | null, title: string): void {
  if (svg === null) return
  svg.setAttribute('role', 'img')
  const existing = svg.querySelector(':scope > title')
  if (existing !== null) {
    existing.textContent = title
    return
  }
  const created = document.createElementNS('http://www.w3.org/2000/svg', 'title')
  created.textContent = title
  svg.insertBefore(created, svg.firstChild)
}

/**
 * Serialize a diagram for download.
 *
 * @param svg - the diagram root.
 * @returns standalone SVG markup with its namespace declared.
 */
export function serializeSvg(svg: Element): string {
  const clone = svg.cloneNode(true) as Element
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink')
  return new XMLSerializer().serializeToString(clone)
}
