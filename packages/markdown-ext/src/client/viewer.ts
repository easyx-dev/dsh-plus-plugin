/**
 * The fullscreen diagram viewer: a zoom/pan viewport with its own toolbar.
 *
 * ## Why the content is measured, not just scaled
 *
 * Mermaid renders `width="100%"` on the root SVG and leans on `max-width` to
 * keep it inside the card. Scaling that element directly scales a layout box
 * whose width came from the card, so at 3× it is a 300px raster stretched to
 * 900px — visibly soft. The fix is to pin the content layer to the SVG's
 * `viewBox` size first and let the SVG fill it: the browser then rasterizes the
 * vector at the final size, and text stays crisp at any zoom.
 *
 * ## Interaction
 *
 * Drag pans, wheel pans, Ctrl+wheel (and trackpad pinch) zooms about the pointer,
 * `+` / `-` zoom about the centre, `Esc` closes. Wheel handling is bound as a
 * non-passive native listener: React's `onWheel` is passive, so its
 * `preventDefault` is ignored and a pinch would zoom the whole page instead.
 *
 * The structure mirrors ucode's `zoomable-preview` / `use-zoom-viewport`.
 */
import { isolateIds } from './svg.js'
import {
  applyWheel,
  clampScale,
  fitToViewport,
  panBy,
  zoomAtPoint,
  type ViewportPoint,
  type ViewportTransform,
} from './zoom.js'

/** Copy the toolbar needs, supplied by the card so it stays locale-aware. */
export interface ViewerLabels {
  readonly close: string
  readonly zoomIn: string
  readonly zoomOut: string
  readonly reset: string
  readonly fit: string
  readonly title: string
}

/** One zoom step, about 20% — the feel of a usual image viewer. */
const ZOOM_STEP_IN = 1.2
const ZOOM_STEP_OUT = 1 / ZOOM_STEP_IN

const IDENTITY: ViewportTransform = { scale: 1, translateX: 0, translateY: 0 }

/**
 * Own one fullscreen session for one card.
 *
 * Only one viewer exists at a time: opening a second diagram closes the first,
 * so the page never accumulates overlays.
 */
export class FullscreenViewer {
  private readonly root: HTMLDivElement
  private readonly bar: HTMLDivElement
  private readonly titleEl: HTMLSpanElement
  private readonly percentEl: HTMLButtonElement
  private readonly viewport: HTMLDivElement
  private readonly stage: HTMLDivElement
  private readonly btnZoomOut: HTMLButtonElement
  private readonly btnZoomIn: HTMLButtonElement
  private readonly btnFit: HTMLButtonElement
  private readonly btnClose: HTMLButtonElement

  private transform: ViewportTransform = IDENTITY
  private dragOrigin: { point: ViewportPoint; transform: ViewportTransform } | undefined
  private restoreFocus: HTMLElement | null = null
  private onClosed: (() => void) | undefined

  /**
   * @param labels - localized control copy.
   */
  constructor(labels: ViewerLabels) {
    this.root = document.createElement('div')
    this.root.className = 'dsh-mm-viewer'
    this.root.hidden = true
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-modal', 'true')

    this.bar = document.createElement('div')
    this.bar.className = 'dsh-mm-viewer-bar'
    this.titleEl = document.createElement('span')
    this.titleEl.className = 'dsh-mm-viewer-title'

    const actions = document.createElement('div')
    actions.className = 'dsh-mm-viewer-actions'
    this.btnZoomOut = this.button('−', labels.zoomOut, () => {
      this.zoomBy(ZOOM_STEP_OUT)
    })
    this.percentEl = this.button('100%', labels.reset, () => {
      this.reset()
    })
    this.btnZoomIn = this.button('+', labels.zoomIn, () => {
      this.zoomBy(ZOOM_STEP_IN)
    })
    this.btnFit = this.button('⤢', labels.fit, () => {
      this.fit()
    })
    this.btnClose = this.button('✕', labels.close, () => {
      this.close()
    })
    // The close control is labelled rather than a bare glyph: a ✕ alone is easy
    // to miss and says nothing to a screen reader.
    this.btnClose.textContent = labels.close
    this.btnClose.classList.add('dsh-mm-btn-close')
    actions.append(this.btnZoomOut, this.percentEl, this.btnZoomIn, this.btnFit, this.btnClose)
    this.bar.append(this.titleEl, actions)

    this.viewport = document.createElement('div')
    this.viewport.className = 'dsh-mm-viewer-viewport'
    this.stage = document.createElement('div')
    this.stage.className = 'dsh-mm-viewer-stage'
    this.viewport.append(this.stage)

    this.root.append(this.bar, this.viewport)

    this.viewport.addEventListener('wheel', this.onWheel, { passive: false })
    this.viewport.addEventListener('pointerdown', this.onPointerDown)
    this.viewport.addEventListener('pointermove', this.onPointerMove)
    this.viewport.addEventListener('pointerup', this.onPointerUp)
    this.viewport.addEventListener('pointercancel', this.onPointerUp)
    this.viewport.addEventListener('dblclick', this.onDoubleClick)
    window.addEventListener('resize', this.onResize)
  }

  /** Build one toolbar control. */
  private button(text: string, label: string, action: () => void): HTMLButtonElement {
    const element = document.createElement('button')
    element.type = 'button'
    element.className = 'dsh-mm-btn'
    element.textContent = text
    element.setAttribute('aria-label', label)
    element.title = label
    element.addEventListener('click', action)
    return element
  }

  private readonly onResize = (): void => {
    if (!this.root.hidden) this.applyTransform()
  }

  private readonly onDoubleClick = (): void => {
    this.reset()
  }

  /**
   * Wheel: Ctrl (or a trackpad pinch, which reports as Ctrl) zooms about the
   * pointer; a bare wheel pans.
   */
  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault()
    const rect = this.viewport.getBoundingClientRect()
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top }
    this.setTransform(
      applyWheel({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        point,
        transform: this.transform,
        zoom: event.ctrlKey || event.metaKey,
      }),
    )
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return
    this.dragOrigin = {
      point: { x: event.clientX, y: event.clientY },
      transform: this.transform,
    }
    this.viewport.dataset.dragging = 'true'
    this.viewport.setPointerCapture(event.pointerId)
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const origin = this.dragOrigin
    if (origin === undefined) return
    this.setTransform(
      panBy(origin.transform, {
        x: event.clientX - origin.point.x,
        y: event.clientY - origin.point.y,
      }),
    )
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (this.dragOrigin === undefined) return
    this.dragOrigin = undefined
    delete this.viewport.dataset.dragging
    if (this.viewport.hasPointerCapture(event.pointerId)) {
      this.viewport.releasePointerCapture(event.pointerId)
    }
  }

  private setTransform(transform: ViewportTransform): void {
    this.transform = transform
    this.applyTransform()
  }

  private applyTransform(): void {
    const { scale, translateX, translateY } = this.transform
    this.stage.style.transform = `translate(${String(translateX)}px, ${String(translateY)}px) scale(${String(scale)})`
    this.percentEl.textContent = `${String(Math.round(scale * 100))}%`
  }

  /** Zoom about the viewport centre, which is what the toolbar buttons mean. */
  private zoomBy(factor: number): void {
    const rect = this.viewport.getBoundingClientRect()
    this.setTransform(
      zoomAtPoint(this.transform, { x: rect.width / 2, y: rect.height / 2 }, this.transform.scale * factor),
    )
  }

  /**
   * Measure the content layer in its own coordinates.
   *
   * The SVG is pinned to its `viewBox` so the layer has a real intrinsic size;
   * without this the layer would report whatever width the previous layout gave
   * it and every later calculation would compound the error.
   */
  private measure(): { width: number; height: number; x: number; y: number } | undefined {
    const svg = this.stage.querySelector('svg')
    if (svg === null) return undefined
    const box = svg.viewBox.baseVal
    const width = box.width > 0 ? box.width : svg.clientWidth
    const height = box.height > 0 ? box.height : svg.clientHeight
    if (width <= 0 || height <= 0) return undefined
    this.stage.style.width = `${String(width)}px`
    this.stage.style.height = `${String(height)}px`
    svg.style.width = '100%'
    svg.style.height = '100%'
    svg.style.maxWidth = 'none'
    return { width, height, x: box.x, y: box.y }
  }

  /** Reset to 1:1, centred — "show me the real size". */
  reset(): void {
    const measured = this.measure()
    if (measured === undefined) {
      this.setTransform(IDENTITY)
      return
    }
    const rect = this.viewport.getBoundingClientRect()
    this.setTransform({
      scale: 1,
      translateX: (rect.width - measured.width) / 2 - measured.x,
      translateY: (rect.height - measured.height) / 2 - measured.y,
    })
  }

  /** Scale to fit the whole diagram in view, centred. */
  fit(): void {
    const measured = this.measure()
    if (measured === undefined) {
      this.setTransform(IDENTITY)
      return
    }
    const rect = this.viewport.getBoundingClientRect()
    this.setTransform(
      fitToViewport({
        contentWidth: measured.width,
        contentHeight: measured.height,
        contentX: measured.x,
        contentY: measured.y,
        viewportWidth: rect.width,
        viewportHeight: rect.height,
      }),
    )
  }

  /**
   * Show a diagram.
   *
   * @param svg - the card's diagram root; cloned, never moved.
   * @param title - accessible name and toolbar title.
   * @param opener - element to refocus when the viewer closes.
   * @param onClose - invoked when the viewer is dismissed.
   */
  open(svg: Element, title: string, opener: HTMLElement, onClose: () => void): void {
    if (!this.root.isConnected) document.body.appendChild(this.root)
    this.stage.replaceChildren()
    const clone = svg.cloneNode(true) as SVGSVGElement
    isolateIds(clone, 'dsh-mm-fs')
    this.stage.appendChild(clone)
    this.titleEl.textContent = title
    this.restoreFocus = opener
    this.onClosed = onClose
    this.root.hidden = false
    // Focus the close control: it is the one action a keyboard user needs first,
    // and it puts the dialog's controls in the tab order.
    this.btnClose.focus({ preventScroll: true })
    // Fit after a frame: the element has no size until the browser lays it out,
    // and measuring now would fit against zero.
    requestAnimationFrame(() => {
      this.fit()
    })
  }

  /**
   * Refresh an open viewer from a rerendered diagram, keeping the current view.
   *
   * @param svg - the new diagram root.
   * @param title - new accessible name.
   */
  update(svg: Element, title: string): void {
    if (this.root.hidden) return
    const kept = this.transform
    this.stage.replaceChildren()
    const clone = svg.cloneNode(true) as SVGSVGElement
    isolateIds(clone, 'dsh-mm-fs')
    this.stage.appendChild(clone)
    this.titleEl.textContent = title
    this.setTransform(kept)
  }

  /** Whether the viewer is showing anything. */
  isOpen(): boolean {
    return !this.root.hidden
  }

  /** Dismiss the viewer and restore focus to whatever opened it. */
  close(): void {
    if (this.root.hidden) return
    this.root.hidden = true
    this.dragOrigin = undefined
    delete this.viewport.dataset.dragging
    this.stage.replaceChildren()
    const target = this.restoreFocus
    this.restoreFocus = null
    const notify = this.onClosed
    this.onClosed = undefined
    notify?.()
    target?.focus({ preventScroll: true })
  }

  /** Apply new localized copy after a language change. */
  setLabels(labels: ViewerLabels): void {
    this.btnZoomOut.setAttribute('aria-label', labels.zoomOut)
    this.btnZoomOut.title = labels.zoomOut
    this.btnZoomIn.setAttribute('aria-label', labels.zoomIn)
    this.btnZoomIn.title = labels.zoomIn
    this.percentEl.setAttribute('aria-label', labels.reset)
    this.percentEl.title = labels.reset
    this.btnFit.setAttribute('aria-label', labels.fit)
    this.btnFit.title = labels.fit
    this.btnClose.setAttribute('aria-label', labels.close)
    this.btnClose.title = labels.close
    this.btnClose.textContent = labels.close
  }

  /** Detach every listener and remove the overlay. */
  destroy(): void {
    this.viewport.removeEventListener('wheel', this.onWheel)
    this.viewport.removeEventListener('pointerdown', this.onPointerDown)
    this.viewport.removeEventListener('pointermove', this.onPointerMove)
    this.viewport.removeEventListener('pointerup', this.onPointerUp)
    this.viewport.removeEventListener('pointercancel', this.onPointerUp)
    this.viewport.removeEventListener('dblclick', this.onDoubleClick)
    window.removeEventListener('resize', this.onResize)
    this.root.remove()
  }
}

/**
 * Clamp helper re-exported for the card's zoom presets.
 *
 * @param scale - requested scale.
 * @returns the scale inside the interactive range.
 */
export function clampViewerScale(scale: number): number {
  return clampScale(scale)
}
