/*
 * The browser half of the markdown-ext module: Mermaid fenced blocks rendered
 * as diagrams in the conversation area.
 *
 * This is a module entry, not a DSH client export. The published package's one
 * `./client` is `dsh-plus/src/client/index.tsx`, which calls this module's
 * `applyMarkdownExtClient` while esbuild bundles everything into one artifact.
 *
 * ## Why DOM enhancement
 *
 * The platform renders every fence through its own `CodeBlock` and offers no
 * fence hook: the information string never reaches the DOM, the primitives
 * module table is frozen, and there is no markdown- or fence-level slot
 * (measured on 0.2.1-rc.5). Observing rendered fences and covering them is the
 * only mechanism available, so a card is inserted before the platform's `<pre>`
 * and the stylesheet hides that `<pre>` — the platform's React tree is never
 * mutated, which is what keeps the fence's node identity stable across the
 * streaming-to-settled swap.
 *
 * ## What this body owns
 *
 * Discovery (a MutationObserver over the document body), the settle debounce,
 * theme and locale reactions, and teardown. Per-card state lives in
 * `DiagramCard`.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { cardFor, createCard, forgetCard } from './card.js'
import type { CardDeps, CardLabels, CardLimits } from './card.js'
import { en, MARKDOWN_NS, zh } from './locales.js'
import { installStyles } from './styles.js'
import { FullscreenViewer } from './viewer.js'

/** Quiet period before a fence is considered settled and worth mounting. */
const MOUNT_STABLE_MS = 300

/**
 * Quiet period after a source change before re-rendering. Longer than the
 * mount delay on purpose: a fence that pauses mid-stream (between tool calls,
 * on a slow model) would otherwise render a half-finished diagram.
 */
const RERENDER_DEBOUNCE_MS = 800

/**
 * Ceilings applied before the runtime is asked to do anything.
 *
 * Mermaid's own `maxTextSize` / `maxEdges` live in `theme.ts`, next to the rest
 * of its configuration; these two are the earlier, cheaper rejection.
 */
const LIMITS: CardLimits = {
  maxTextChars: 50_000,
  maxLines: 2_000,
  timeoutMs: 10_000,
}

/** The card's copy for one locale revision. */
function readLabels(t: TranslateNS<typeof MARKDOWN_NS>): CardLabels {
  return {
    badge: t('card.badge'),
    viewDiagram: t('card.viewDiagram'),
    viewCode: t('card.viewCode'),
    viewOptions: t('card.viewOptions'),
    rendering: t('card.rendering'),
    loading: t('card.loading'),
    renderFailed: t('card.renderFailed'),
    tooLong: t('card.tooLong'),
    tooManyLines: t('card.tooManyLines'),
    rendered: t('card.rendered'),
    diagramTitle: t('card.diagramTitle'),
    genericType: t('card.genericType'),
    fullscreen: t('card.fullscreen'),
    download: t('card.download'),
    downloaded: t('card.downloaded'),
    viewerClose: t('viewer.close'),
    viewerZoomIn: t('viewer.zoomIn'),
    viewerZoomOut: t('viewer.zoomOut'),
    viewerReset: t('viewer.reset'),
    viewerFit: t('viewer.fit'),
  }
}

/**
 * Fill `{name}` placeholders in a template.
 *
 * @param template - copy containing `{name}` placeholders.
 * @param values - replacement values.
 * @returns the interpolated copy.
 */
function format(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replaceAll(/\{(\w+)\}/g, (match, key: string) => {
    const value = values[key]
    return value === undefined ? match : String(value)
  })
}

/**
 * Whether an element is a fence this plugin may claim.
 *
 * Only fences live inside the platform's code card, and only its content
 * container counts: an inline `code` inside a paragraph has no card ancestor
 * and is left alone.
 *
 * @param candidate - candidate element.
 * @returns whether it is a fenced code block's `<code>`.
 */
function isFence(candidate: Element | null): candidate is HTMLElement {
  if (candidate === null || candidate.tagName !== 'CODE') return false
  return candidate.closest('.md-code-block') !== null && candidate.closest('[data-code-block-content]') !== null
}

/**
 * Mount the conversation-area Markdown enhancement.
 *
 * @param ctx - client root context carrying the locale and effect services.
 */
export function applyMarkdownExtClient(ctx: ClientContext): void {
  const t = ctx.locale.bind(MARKDOWN_NS)
  ctx.effect(() => ctx.locale.register(MARKDOWN_NS, { zh, en }), 'dsh-plus/markdown-ext: dictionaries')
  ctx.effect(() => installStyles(), 'dsh-plus/markdown-ext: stylesheet')

  ctx.effect(() => {
    if (typeof document === 'undefined' || document.body === null) return () => {}

    let labels = readLabels(t)
    const viewer = new FullscreenViewer({
      close: labels.viewerClose,
      zoomIn: labels.viewerZoomIn,
      zoomOut: labels.viewerZoomOut,
      reset: labels.viewerReset,
      fit: labels.viewerFit,
      title: labels.badge,
    })

    const deps: CardDeps = {
      viewer: () => viewer,
      isDark: () => document.body.hasAttribute('data-ds-dark-theme'),
      labels: () => labels,
      limits: LIMITS,
      format,
    }

    /** Fences currently enhanced, so teardown can dismantle them. */
    const enhanced = new Set<HTMLElement>()

    /** Attach a card to one fence. */
    const enhance = (fence: HTMLElement): void => {
      if (enhanced.has(fence) || cardFor(fence) !== undefined) return
      if ((fence.textContent ?? '').trim() === '') return
      enhanced.add(fence)
      createCard(fence, deps).scheduleMount(MOUNT_STABLE_MS)
    }

    /** Detach a card and forget its fence. */
    const retire = (fence: HTMLElement): void => {
      cardFor(fence)?.destroy()
      forgetCard(fence)
      enhanced.delete(fence)
    }

    /**
     * Walk one mutation batch.
     *
     * Added nodes cover the initial render and each streamed block; character
     * data covers a fence whose text grows inside an element that already
     * exists. Both paths converge on the same two sets.
     */
    const handleMutations = (mutations: readonly MutationRecord[]): void => {
      const toEnhance = new Set<HTMLElement>()
      const toRerender = new Set<HTMLElement>()

      for (const mutation of mutations) {
        if (mutation.type === 'childList') {
          for (const node of Array.from(mutation.addedNodes)) {
            if (!(node instanceof Element)) continue
            if (isFence(node)) toEnhance.add(node)
            for (const nested of Array.from(node.querySelectorAll('code'))) {
              if (isFence(nested)) toEnhance.add(nested)
            }
          }
        }
        const target = mutation.type === 'characterData' ? mutation.target.parentElement : mutation.target
        if (!(target instanceof Element)) continue
        const fence = isFence(target) ? target : target.closest('code')
        if (!isFence(fence)) continue
        if (cardFor(fence) !== undefined) toRerender.add(fence)
        else toEnhance.add(fence)
      }

      for (const fence of toEnhance) enhance(fence)
      for (const fence of toRerender) cardFor(fence)?.scheduleRender(RERENDER_DEBOUNCE_MS)
      collectGarbage()
    }

    /**
     * Reconcile the enhanced set against the document.
     *
     * Two distinct losses are handled: a fence that left the document loses its
     * card, and a card the platform removed while its fence survived is
     * re-armed — which is what recovers a diagram after a host rerender.
     */
    const collectGarbage = (): void => {
      for (const fence of [...enhanced]) {
        const card = cardFor(fence)
        if (card === undefined) {
          enhanced.delete(fence)
          continue
        }
        if (!fence.isConnected) {
          retire(fence)
          continue
        }
        if (!card.isMounted && card.isSettled) {
          retire(fence)
          enhance(fence)
        }
      }
    }

    const observer = new MutationObserver(handleMutations)
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })

    // Mermaid bakes the palette into the SVG, so a theme change needs a
    // re-render rather than a CSS swap.
    const themeObserver = new MutationObserver((mutations) => {
      if (!mutations.some((mutation) => mutation.attributeName === 'data-ds-dark-theme')) return
      for (const fence of enhanced) {
        cardFor(fence)?.scheduleThemeRender(0)
      }
    })
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })

    const refreshLocale = (): void => {
      labels = readLabels(t)
      for (const fence of enhanced) cardFor(fence)?.refreshLabels()
    }
    const localeObserver = new MutationObserver((mutations) => {
      if (mutations.some((mutation) => mutation.attributeName === 'lang')) refreshLocale()
    })
    localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })

    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && viewer.isOpen()) {
        event.stopPropagation()
        viewer.close()
      }
    }
    document.addEventListener('keydown', onKeydown)

    for (const fence of Array.from(document.querySelectorAll('code'))) {
      if (isFence(fence)) enhance(fence)
    }

    return () => {
      observer.disconnect()
      themeObserver.disconnect()
      localeObserver.disconnect()
      document.removeEventListener('keydown', onKeydown)
      for (const fence of [...enhanced]) retire(fence)
      viewer.destroy()
    }
  }, 'dsh-plus/markdown-ext: enhancement')
}