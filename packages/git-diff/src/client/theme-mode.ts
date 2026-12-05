/**
 * Which palette the page is in, observed rather than guessed.
 *
 * DSH switches palettes by putting `data-ds-dark-theme` on `<body>`; the diff
 * component needs the answer as a `'light' | 'dark'` string because its theme is
 * a prop, not a CSS cascade. The Markdown enhancement reads the same attribute
 * for Mermaid, so both surfaces flip at the same instant.
 */

/** The library's theme prop. */
export type ThemeMode = 'light' | 'dark'

/** The attribute DSH flips for the dark palette. */
export const DARK_THEME_ATTRIBUTE = 'data-ds-dark-theme'

/**
 * Read the palette currently in force.
 *
 * @returns the theme the component should draw with.
 */
export function currentTheme(): ThemeMode {
  if (typeof document === 'undefined') return 'light'
  return document.body.hasAttribute(DARK_THEME_ATTRIBUTE) ? 'dark' : 'light'
}

/**
 * Call `listener` whenever the palette flips.
 *
 * @param listener - receives the new palette.
 * @returns disposer that stops observing.
 */
export function observeTheme(listener: (theme: ThemeMode) => void): () => void {
  if (typeof MutationObserver === 'undefined') return () => {}
  const observer = new MutationObserver((mutations) => {
    if (!mutations.some(mutation => mutation.attributeName === DARK_THEME_ATTRIBUTE)) return
    listener(currentTheme())
  })
  observer.observe(document.body, { attributes: true, attributeFilter: [DARK_THEME_ATTRIBUTE] })
  return () => { observer.disconnect() }
}

/**
 * The code font size the component should draw at.
 *
 * The library takes a number, so the computed size is read from the document and
 * rounded down; `13` is the platform's secondary content size and the fallback.
 *
 * @returns the pixel size to pass as `diffViewFontSize`.
 */
export function codeFontSize(): number {
  if (typeof document === 'undefined') return 13
  const raw = getComputedStyle(document.body).getPropertyValue('--dsh-content-font-size-secondary').trim()
  const value = Number.parseFloat(raw)
  if (!Number.isFinite(value) || value <= 0) return 13
  // The code block is one step smaller than body copy, as in the conversation.
  return Math.max(11, Math.round(value * (6 / 7)))
}
