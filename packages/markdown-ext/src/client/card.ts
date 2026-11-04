/**
 * One diagram card: the control bar, the diagram pane, and the source view.
 *
 * The card is inserted *before* the platform's `<pre>` and the stylesheet hides
 * that `<pre>` with `.dsh-mm + pre{display:none}`. Covering rather than
 * removing is deliberate: the platform's React tree keeps its node identity
 * across the streaming-to-settled swap, so React never reconciles a subtree the
 * plugin has rewritten.
 *
 * The card owns its whole lifecycle — timers, observers of the source element,
 * the render generation that discards superseded results, and the fullscreen
 * session. Every one of those is released by {@link DiagramCard.destroy}.
 */
import {
  advertisedLanguage,
  hasDiagramHeader,
  isMermaidLanguage,
  literalFenceLanguage,
  looksLikeMermaid,
} from './detection.js'
import { enqueueRender } from './queue.js'
import { loadRuntime } from './lazy.js'
import { serializeSvg, setAccessibleTitle } from './svg.js'
import type { FullscreenViewer } from './viewer.js'

/** Copy the card needs, resolved per locale revision by its owner. */
export interface CardLabels {
  readonly badge: string
  readonly viewDiagram: string
  readonly viewCode: string
  readonly viewOptions: string
  readonly rendering: string
  readonly loading: string
  readonly renderFailed: string
  readonly tooLong: string
  readonly tooManyLines: string
  readonly rendered: string
  readonly diagramTitle: string
  readonly genericType: string
  readonly fullscreen: string
  readonly download: string
  readonly downloaded: string
  readonly viewerClose: string
  readonly viewerZoomIn: string
  readonly viewerZoomOut: string
  readonly viewerReset: string
  readonly viewerFit: string
}

/** Ceilings applied before the runtime is asked to do anything. */
export interface CardLimits {
  /** Characters before the runtime is asked to do anything. */
  readonly maxTextChars: number
  /** Lines before the runtime is asked to do anything. */
  readonly maxLines: number
  /** Wall-clock bound on one render; a hung layout would hold the queue. */
  readonly timeoutMs: number
}

/** Collaborators a card needs from the plugin body. */
export interface CardDeps {
  /** The single fullscreen viewer, or undefined while it is being torn down. */
  readonly viewer: () => FullscreenViewer | undefined
  /** Whether the palette is dark right now. */
  readonly isDark: () => boolean
  /** Current copy. */
  readonly labels: () => CardLabels
  /** Source of the size ceilings. */
  readonly limits: CardLimits
  /** Replacement used to fill `{name}` placeholders. */
  readonly format: (template: string, values: Readonly<Record<string, string | number>>) => string
}

let nextCardId = 0

/**
 * Render state of one card. `ok` is the only state that exposes diagram
 * actions; `error` falls back to the source view.
 */
type CardState = 'loading' | 'rendering' | 'ok' | 'error'

/**
 * One enhancement attached to one rendered fence.
 *
 * Instances are created by the enhancement pass and live until either the
 * source block disappears or the plugin unloads.
 */
export class DiagramCard {
  private readonly deps: CardDeps
  private readonly source: HTMLElement
  private readonly wrapper: HTMLDivElement
  private readonly buttonRow: HTMLDivElement
  private readonly btnDiagram: HTMLButtonElement
  private readonly btnCode: HTMLButtonElement
  private readonly btnFullscreen: HTMLButtonElement
  private readonly btnDownload: HTMLButtonElement
  private readonly body: HTMLDivElement
  private readonly pane: HTMLDivElement
  private readonly codePane: HTMLPreElement
  private readonly errorEl: HTMLDivElement
  private readonly statusEl: HTMLDivElement

  private state: CardState = 'loading'
  private lastParseError = ''
  /** Diagram kind reported by Mermaid; names the diagram for readers and the export. */
  private lastType = ''
  private view: 'diagram' | 'code' = 'diagram'
  private lastRendered = ''
  private generation = 0
  private stableTimer: ReturnType<typeof setTimeout> | undefined
  private renderTimer: ReturnType<typeof setTimeout> | undefined
  private queued = false

  /**
   * @param source - the `<code>` element inside the platform's fence.
   * @param deps - collaborators supplied by the plugin body.
   */
  constructor(source: HTMLElement, deps: CardDeps) {
    this.deps = deps
    this.source = source
    const labels = deps.labels()

    this.wrapper = document.createElement('div')
    this.wrapper.className = 'dsh-mm'
    this.wrapper.dataset.view = 'diagram'
    this.wrapper.dataset.state = 'loading'

    // There is no title bar. The platform already draws one above this card, and
    // a second header directly beneath it is noise; the controls therefore float
    // at the card's top-right corner and appear on hover or keyboard focus. The
    // diagram/code switch lives there too, so an idle card shows only the diagram.
    this.btnCode = this.makeButton('dsh-mm-btn dsh-mm-view-control', labels.viewCode, () => {
      this.setView('code')
    })
    this.btnDiagram = this.makeButton('dsh-mm-btn dsh-mm-view-control', labels.viewDiagram, () => {
      this.setView('diagram')
    })
    this.btnDiagram.setAttribute('aria-pressed', 'true')
    this.btnCode.setAttribute('aria-pressed', 'false')

    this.btnFullscreen = this.makeButton('dsh-mm-btn dsh-mm-diagram-action', labels.fullscreen, () => {
      this.openFullscreen()
    })
    this.btnDownload = this.makeButton('dsh-mm-btn dsh-mm-diagram-action', labels.download, () => {
      this.download()
    })
    this.buttonRow = document.createElement('div')
    this.buttonRow.className = 'dsh-mm-actions'
    this.buttonRow.setAttribute('role', 'group')
    this.buttonRow.setAttribute('aria-label', labels.viewOptions)
    this.buttonRow.append(this.btnCode, this.btnDiagram, this.btnFullscreen, this.btnDownload)

    this.body = document.createElement('div')
    this.body.className = 'dsh-mm-body'
    this.pane = document.createElement('div')
    this.pane.className = 'dsh-mm-pane'
    this.pane.dataset.state = 'loading'
    this.codePane = document.createElement('pre')
    this.codePane.className = 'dsh-mm-code'
    this.codePane.tabIndex = -1
    this.errorEl = document.createElement('div')
    this.errorEl.className = 'dsh-mm-error'
    this.statusEl = document.createElement('div')
    this.statusEl.className = 'dsh-mm-sr'
    this.statusEl.setAttribute('role', 'status')
    this.statusEl.setAttribute('aria-live', 'polite')
    this.statusEl.setAttribute('aria-atomic', 'true')

    this.body.append(this.pane, this.codePane, this.errorEl)
    this.wrapper.append(this.body, this.buttonRow, this.statusEl)

    // Double-click is the muscle-memory gesture for "show me this bigger", so the
    // diagram pane opens the viewer directly. The button stays for discoverability
    // and for keyboard users; a bare double-click listener would be invisible to
    // both, which is why this only `adds` a way in.
    this.pane.addEventListener('dblclick', () => {
      this.openFullscreen()
    })

    this.setStatus(labels.rendering)
    this.pane.textContent = labels.rendering
    this.codePane.textContent = source.textContent ?? ''
  }

  /** Build one card control. */
  private makeButton(className: string, text: string, action: () => void): HTMLButtonElement {
    const element = document.createElement('button')
    element.type = 'button'
    element.className = className
    element.textContent = text
    element.addEventListener('click', action)
    return element
  }

  /** The card's root, for insertion. */
  get element(): HTMLElement {
    return this.wrapper
  }

  /** The fence this card covers. */
  get sourceElement(): HTMLElement {
    return this.source
  }

  /** Whether the card is still attached to the document. */
  get isConnected(): boolean {
    return this.wrapper.isConnected && this.source.isConnected
  }

  /** Whether the card has already mounted next to its fence. */
  get isMounted(): boolean {
    return this.wrapper.isConnected
  }

  /** Whether the card reached a terminal render state. */
  get isSettled(): boolean {
    return this.state !== 'loading' && this.state !== 'rendering'
  }

  /**
   * Start watching for the source to settle, then mount.
   *
   * A fence that is still streaming keeps changing; mounting on a fixed delay
   * rather than immediately keeps a half-written diagram from flashing.
   *
   * @param stableMs - how long the source must hold still before mounting.
   */
  scheduleMount(stableMs: number): void {
    this.stableTimer = setTimeout(() => {
      this.stableTimer = undefined
      if (!this.source.isConnected) return
      const pre = this.source.closest('pre')
      if (pre?.parentNode == null) return
      pre.parentNode.insertBefore(this.wrapper, pre)
      this.scheduleRender(0)
    }, stableMs)
  }

  /**
   * Re-render because the palette changed.
   *
   * Mermaid bakes the theme into the generated SVG, so a light/dark switch has
   * to rebuild it. The source is unchanged, which would normally short-circuit
   * the render, so the memo is cleared first.
   *
   * @param delayMs - quiet period that must elapse first.
   */
  scheduleThemeRender(delayMs: number): void {
    this.lastRendered = ''
    this.scheduleRender(delayMs)
  }

  /**
   * Debounce a render after the source changed.
   *
   * @param delayMs - quiet period that must elapse first.
   */
  scheduleRender(delayMs: number): void {
    if (this.renderTimer !== undefined) clearTimeout(this.renderTimer)
    this.renderTimer = undefined
    if ((this.source.textContent ?? '').trim() === '') {
      // A cleared fence means the stream retracted it; drop the diagram rather
      // than leaving a stale one covering empty source.
      this.clearDiagram()
      return
    }
    this.renderTimer = setTimeout(() => {
      this.renderTimer = undefined
      this.enqueueRender()
    }, delayMs)
  }

  private enqueueRender(): void {
    if (this.queued) return
    this.queued = true
    enqueueRender(async () => {
      this.queued = false
      if (!this.isConnected) return
      await this.render()
    })
  }

  /** Announce a status change to the live region. */
  private setStatus(text: string): void {
    this.statusEl.textContent = text
  }

  private setView(view: 'diagram' | 'code'): void {
    this.view = view
    this.wrapper.dataset.view = view
    this.btnDiagram.setAttribute('aria-pressed', String(view === 'diagram'))
    this.btnCode.setAttribute('aria-pressed', String(view === 'code'))
  }

  private setState(state: CardState): void {
    this.state = state
    this.wrapper.dataset.state = state
  }

  /**
   * Apply a failure, falling back to the source view.
   *
   * The source always stays available: a model that writes invalid Mermaid must
   * not cost the reader the code, so the diagram pane shows the reason and the
   * code view becomes the default.
   */
  private fail(message: string, announce: string): void {
    this.setViewControlsAvailable(false)
    this.pane.dataset.state = 'error'
    this.pane.textContent = message
    this.errorEl.textContent = message
    this.setState('error')
    this.setView('code')
    this.setStatus(announce)
    const viewer = this.deps.viewer()
    if (viewer?.isOpen() === true) {
      viewer.close()
      this.codePane.focus({ preventScroll: true })
    }
  }

  private setViewControlsAvailable(available: boolean): void {
    this.btnDiagram.hidden = !available
    this.btnCode.hidden = !available
  }

  /** Remove the diagram when the source no longer holds one. */
  private clearDiagram(): void {
    this.generation += 1
    this.lastRendered = ''
    this.pane.replaceChildren()
    this.pane.dataset.state = 'loading'
    this.codePane.textContent = ''
  }

  private openFullscreen(): void {
    const viewer = this.deps.viewer()
    if (viewer === undefined || this.state !== 'ok') return
    const svg = this.pane.querySelector('svg')
    if (svg === null) return
    viewer.open(svg, this.title(), this.btnFullscreen, () => {})
  }

  private title(): string {
    const labels = this.deps.labels()
    const type = this.lastType === '' ? labels.genericType : this.lastType
    return this.deps.format(labels.diagramTitle, { type })
  }

  private download(): void {
    const svg = this.pane.querySelector('svg')
    if (svg === null) return
    const blob = new Blob([serializeSvg(svg)], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    const type = (this.lastType === '' ? 'diagram' : this.lastType).replaceAll(/[^\w.-]+/g, '-')
    anchor.href = url
    anchor.download = `mermaid-${type}.svg`
    anchor.hidden = true
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => {
      URL.revokeObjectURL(url)
    }, 0)
    this.setStatus(this.deps.labels().downloaded)
  }

  /**
   * Decide whether this fence is a diagram and render it.
   *
   * The decision runs in two stages (see `detection.ts`), and the accurate
   * stage needs the runtime, so the source is re-read after loading: a stream
   * may have advanced while the chunk was in flight.
   */
  private async render(): Promise<void> {
    const labels = this.deps.labels()
    const raw = this.source.textContent ?? ''
    const source = raw.trim()
    if (source === '') {
      this.clearDiagram()
      return
    }

    const bannerText = this.source.closest('.md-code-block')?.querySelector('[data-code-block-banner] span')?.textContent ?? null
    const advertised = advertisedLanguage(bannerText)
    const literal = literalFenceLanguage(raw)

    if (!isMermaidLanguage(advertised) && !isMermaidLanguage(literal)) {
      // A banner naming a real grammar (js, python, …) is the author asking for
      // that language: never claim it, whatever the source looks like.
      if (advertised !== undefined) {
        this.destroy()
        return
      }
      if (!looksLikeMermaid(source)) {
        this.destroy()
        return
      }
    }

    // Ceilings are checked before the runtime loads: rejecting a huge block
    // must not first pay for a 3 MB download.
    const lineCount = source.split('\n').length
    if (source.length > this.deps.limits.maxTextChars) {
      this.fail(
        this.deps.format(labels.tooLong, { actual: source.length, limit: this.deps.limits.maxTextChars }),
        this.deps.format(labels.tooLong, { actual: source.length, limit: this.deps.limits.maxTextChars }),
      )
      return
    }
    if (lineCount > this.deps.limits.maxLines) {
      this.fail(
        this.deps.format(labels.tooManyLines, { actual: lineCount, limit: this.deps.limits.maxLines }),
        this.deps.format(labels.tooManyLines, { actual: lineCount, limit: this.deps.limits.maxLines }),
      )
      return
    }

    if (source === this.lastRendered && this.state === 'ok') return

    const generation = (this.generation += 1)
    this.setState('rendering')
    this.pane.dataset.state = 'loading'
    this.pane.textContent = labels.loading
    this.setViewControlsAvailable(true)
    this.setStatus(labels.rendering)
    this.codePane.textContent = raw

    try {
      const runtime = await loadRuntime()
      if (generation !== this.generation || !this.isConnected) return

      // Only now is the accurate stage affordable.
      const isDiagram = await runtime.parse(source, (reason) => {
        this.lastParseError = reason
      })
      if (generation !== this.generation || !this.isConnected) return
      if ((this.source.textContent ?? '').trim() !== source) return
      if (!isDiagram) {
        // Mermaid rejects both "not a diagram at all" and "a broken diagram".
        // A source that opened with a diagram header is the second case: the
        // reader gets the reason and the source stays in the code view. Any
        // other source is left exactly as the platform rendered it.
        if (hasDiagramHeader(source)) {
          const message = this.deps.format(labels.renderFailed, { detail: this.lastParseError })
          this.fail(message, message)
          return
        }
        this.destroy()
        return
      }

      this.pane.dataset.state = 'loading'
      this.pane.textContent = labels.rendering
      const result = await withTimeout(
        runtime.render(source, { dark: this.deps.isDark(), host: this.source }),
        this.deps.limits.timeoutMs,
      )
      if (generation !== this.generation || !this.isConnected) return
      if ((this.source.textContent ?? '').trim() !== source) return

      this.pane.innerHTML = result.svg
      const svg = this.pane.querySelector('svg')
      this.lastType = diagramKind(svg)
      setAccessibleTitle(svg, this.title())
      if (svg !== null && result.bindFunctions !== undefined) {
        try {
          result.bindFunctions(svg)
        } catch {
          // Binding is decoration; a failure must not cost the diagram.
        }
      }
      this.lastRendered = source
      this.pane.dataset.state = 'ok'
      this.setState('ok')
      this.setViewControlsAvailable(true)
      this.setStatus(labels.rendered)
      this.applyView()
      const viewer = this.deps.viewer()
      if (viewer?.isOpen() === true && svg !== null) viewer.update(svg, this.title())
    } catch (error) {
      if (generation !== this.generation || !this.isConnected) return
      if ((this.source.textContent ?? '').trim() !== source) return
      const detail = error instanceof Error ? error.message : String(error)
      this.fail(this.deps.format(labels.renderFailed, { detail }), this.deps.format(labels.renderFailed, { detail }))
    }
  }

  /** Re-apply the current view, after a state change may have changed it. */
  private applyView(): void {
    this.wrapper.dataset.view = this.view
  }

  /** Refresh copy after a locale change. */
  refreshLabels(): void {
    const labels = this.deps.labels()
    this.btnCode.textContent = labels.viewCode
    this.btnDiagram.textContent = labels.viewDiagram
    this.btnFullscreen.textContent = labels.fullscreen
    this.btnDownload.textContent = labels.download
    this.buttonRow.setAttribute('aria-label', labels.viewOptions)
    const svg = this.pane.querySelector('svg')
    if (svg !== null) setAccessibleTitle(svg, this.title())
    if (this.state === 'error') {
      this.pane.textContent = this.pane.textContent ?? ''
    }
  }

  /** Release every timer and detach the card. */
  destroy(): void {
    if (this.stableTimer !== undefined) clearTimeout(this.stableTimer)
    if (this.renderTimer !== undefined) clearTimeout(this.renderTimer)
    this.stableTimer = undefined
    this.renderTimer = undefined
    this.generation += 1
    const viewer = this.deps.viewer()
    if (viewer?.isOpen() === true) viewer.close()
    this.wrapper.remove()
  }
}

/** One card keyed by the fence it covers. */
const cards = new WeakMap<HTMLElement, DiagramCard>()

/**
 * Look up the card covering a fence.
 *
 * @param source - the fence's `<code>` element.
 * @returns the card, when one exists.
 */
export function cardFor(source: HTMLElement): DiagramCard | undefined {
  return cards.get(source)
}

/**
 * Create and register a card for a fence.
 *
 * @param source - the fence's `<code>` element.
 * @param deps - collaborators supplied by the plugin body.
 * @returns the created card.
 */
export function createCard(source: HTMLElement, deps: CardDeps): DiagramCard {
  const card = new DiagramCard(source, deps)
  cards.set(source, card)
  return card
}

/**
 * Drop the card covering a fence.
 *
 * @param source - the fence's `<code>` element.
 */
export function forgetCard(source: HTMLElement): void {
  cards.delete(source)
}

/**
 * Read the diagram kind Mermaid stamps onto the rendered root.
 *
 * Mermaid marks the root SVG with a class naming the diagram type; that is the
 * most reliable label available (the source's first word is the author's, not
 * the parser's). A missing class falls back to the generic name.
 *
 * @param svg - the rendered root, or null.
 * @returns the diagram kind, or an empty string when it cannot be read.
 */
function diagramKind(svg: SVGElement | null): string {
  if (svg === null) return ''
  for (const name of Array.from(svg.classList)) {
    if (name.endsWith('Diagram') || name === 'flowchart' || name === 'graph') return name
  }
  const viewBox = svg.getAttribute('viewBox')
  return viewBox === null ? '' : ''
}

/**
 * Race a promise against a deadline.
 *
 * Mermaid can stall on adversarial input; a hung render would hold the serial
 * queue forever, so every render is bounded.
 */
async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) return await work
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('render timed out'))
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}