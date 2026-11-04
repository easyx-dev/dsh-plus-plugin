/**
 * Viewport transform math for the fullscreen viewer.
 *
 * Pure calculation, no DOM: the viewer measures, these functions decide. The
 * transform semantics match CSS `translate(...) scale(...)` — content
 * coordinates are scaled first, then translated.
 *
 * Mirrors ucode's `zoom-viewport.ts`, which solves the same problem for its
 * image and diagram preview.
 */

/** A point in viewport coordinates. */
export interface ViewportPoint {
  readonly x: number
  readonly y: number
}

/** Scale plus translation, in viewport pixels. */
export interface ViewportTransform {
  readonly scale: number
  readonly translateX: number
  readonly translateY: number
}

/** Interactive zoom range: below this is unreadable, above it is just mosaic. */
const MIN_SCALE = 0.1
const MAX_SCALE = 16

/** Breathing room left around fitted content. */
const FIT_PADDING = 32

/** Wheel zoom sensitivity, shared by trackpad pinch and Ctrl+wheel. */
const WHEEL_ZOOM_RATE = 0.0025

/** A transform's scale: anything not finite and positive is treated as 1. */
function validScale(scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

/**
 * Clamp an interactive zoom step.
 *
 * `current` widens the bounds to include the present scale: fitting a small
 * diagram can legitimately land outside the interactive range, and snapping it
 * back would turn one wheel notch into a jump.
 *
 * @param scale - the requested scale.
 * @param current - the scale in effect, when one exists.
 * @returns the clamped scale.
 */
export function clampScale(scale: number, current?: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1
  if (current === undefined) return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
  const anchor = validScale(current)
  return Math.min(Math.max(anchor, MAX_SCALE), Math.max(Math.min(anchor, MIN_SCALE), scale))
}

/**
 * Zoom while keeping the content under `point` stationary.
 *
 * @param transform - the current transform.
 * @param point - the viewport point to hold fixed.
 * @param nextScale - the requested scale.
 * @returns the next transform.
 */
export function zoomAtPoint(
  transform: ViewportTransform,
  point: ViewportPoint,
  nextScale: number,
): ViewportTransform {
  const current = validScale(transform.scale)
  const scale = clampScale(nextScale, current)
  const contentX = (point.x - transform.translateX) / current
  const contentY = (point.y - transform.translateY) / current
  return {
    scale,
    translateX: point.x - contentX * scale,
    translateY: point.y - contentY * scale,
  }
}

/**
 * Translate by a viewport-space delta.
 *
 * @param transform - the current transform.
 * @param delta - the movement to apply.
 * @returns the next transform.
 */
export function panBy(transform: ViewportTransform, delta: ViewportPoint): ViewportTransform {
  return {
    scale: transform.scale,
    translateX: transform.translateX + delta.x,
    translateY: transform.translateY + delta.y,
  }
}

/**
 * Scale content down until it fits the viewport, centred.
 *
 * The result is deliberately not clamped to the interactive range: "fit" means
 * the whole diagram is visible, and clamping would leave part of it outside.
 *
 * @param input - measured content and viewport sizes.
 * @returns the fitted transform.
 */
export function fitToViewport(input: {
  readonly contentWidth: number
  readonly contentHeight: number
  readonly contentX?: number
  readonly contentY?: number
  readonly viewportWidth: number
  readonly viewportHeight: number
}): ViewportTransform {
  const { contentWidth, contentHeight, viewportWidth, viewportHeight } = input
  const contentX = input.contentX ?? 0
  const contentY = input.contentY ?? 0
  if (contentWidth <= 0 || contentHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { scale: 1, translateX: 0, translateY: 0 }
  }
  const availableWidth = Math.max(1, viewportWidth - FIT_PADDING * 2)
  const availableHeight = Math.max(1, viewportHeight - FIT_PADDING * 2)
  const scale = Math.min(availableWidth / contentWidth, availableHeight / contentHeight)
  return {
    scale,
    translateX: (viewportWidth - contentWidth * scale) / 2 - contentX * scale,
    translateY: (viewportHeight - contentHeight * scale) / 2 - contentY * scale,
  }
}

/**
 * Translate a wheel event into a transform.
 *
 * Ctrl (which is also what a trackpad pinch reports) zooms; a bare wheel pans,
 * with the delta negated so scrolling right reveals content to the left.
 *
 * @param input - the event's deltas, pointer position, current transform, and mode.
 * @returns the next transform.
 */
export function applyWheel(input: {
  readonly deltaX: number
  readonly deltaY: number
  readonly point: ViewportPoint
  readonly transform: ViewportTransform
  readonly zoom: boolean
}): ViewportTransform {
  return input.zoom
    ? zoomAtPoint(input.transform, input.point, input.transform.scale * Math.exp(-input.deltaY * WHEEL_ZOOM_RATE))
    : panBy(input.transform, { x: -input.deltaX, y: -input.deltaY })
}
