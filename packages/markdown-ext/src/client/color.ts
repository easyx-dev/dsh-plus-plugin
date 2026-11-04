/**
 * Colour sampling for the diagram theme.
 *
 * Mermaid's colour engine parses only a narrow set of notations (hex, rgb(a),
 * hsl(a), colour keywords). DSH's tokens are `--dsw-*` custom properties whose
 * values are ordinary colours today, but a token could later hold `color-mix()`
 * or another expression Mermaid would reject and silently fall back from — which
 * would leave a diagram painted in Mermaid's own palette inside a card that
 * follows the app's. Evaluating through the browser and sampling the result
 * removes that guesswork: whatever CSS can compute, this returns as `rgb()`.
 *
 * Borrowed from ucode's `utils/color.ts`, which solves the same problem for the
 * same reason.
 */

/** One sampled colour: channels 0–255, alpha 0–1. */
interface RgbaColor {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

/** Alpha decimals; enough for the 12% / 50% steps tokens use. */
const ALPHA_PRECISION = 3

/**
 * Format a sampled colour, omitting alpha when the colour is opaque.
 *
 * @param color - sampled channels.
 * @returns `rgb(r, g, b)` or `rgba(r, g, b, a)`.
 */
function formatRgba({ r, g, b, a }: RgbaColor): string {
  return a >= 1
    ? `rgb(${String(r)}, ${String(g)}, ${String(b)})`
    : `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(Number(a.toFixed(ALPHA_PRECISION)))})`
}

let sampler: CanvasRenderingContext2D | null | undefined

/** The shared 1×1 sampling canvas; null without a DOM. */
function getSampler(): CanvasRenderingContext2D | null {
  if (sampler !== undefined) return sampler
  sampler = null
  if (typeof document === 'undefined') return sampler
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (context !== null) {
    // Overwrite the pixel outright: compositing a translucent colour onto the
    // canvas would blend with the previous sample and report the wrong alpha.
    context.globalCompositeOperation = 'copy'
    sampler = context
  }
  return sampler
}

/**
 * Resolve any CSS colour to `rgb()` / `rgba()`.
 *
 * @param value - a CSS colour, possibly `var()`-free but computed.
 * @returns the concrete colour, or null when the browser cannot paint it.
 */
export function cssColorToRgb(value: string): string | null {
  const context = getSampler()
  const raw = value.trim()
  if (context === null || raw === '') return null
  // An unsupported colour leaves the canvas holding the previous pixel, so the
  // sample would be silently wrong; reject it before painting.
  if (typeof CSS !== 'undefined' && !CSS.supports('color', raw)) return null
  try {
    context.fillStyle = raw
    context.fillRect(0, 0, 1, 1)
    const [r = 0, g = 0, b = 0, a = 255] = context.getImageData(0, 0, 1, 1).data
    return formatRgba({ r, g, b, a: a / 255 })
  } catch {
    return null
  }
}
