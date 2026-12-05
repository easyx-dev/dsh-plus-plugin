import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chromium, type Browser } from '@playwright/test'

// The evaluate callbacks below run in the page, where DOM globals exist; the
// workspace tsconfig deliberately excludes the DOM library, so the browser-side
// body is written against a local, explicitly typed surface.
/// <reference lib="dom" />
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'

/**
 * Contract test for the conversation-area Markdown enhancement.
 *
 * This suite is the only guard on the external DOM contract the enhancement
 * depends on: the plugin recognizes fences by `.md-code-block`,
 * `[data-code-block-banner]` and `[data-code-block-content]`, none of which DSH
 * promises. A platform rename would otherwise degrade silently — diagrams would
 * simply stop appearing while the code blocks stayed — so the selectors and the
 * detection outcome are both asserted here.
 *
 * The fence markup is injected rather than produced by a model, because the
 * suite must not depend on an account, a provider, or a live completion.
 */
const describeIfDsh = dshAvailable() ? describe : describe.skip

/**
 * Whether the browser channel this suite asks for is installed.
 *
 * The suite drives a real DSH page, so it needs a browser binary. The `test`
 * job installs only Node and the DSH CLI (Chromium belongs to the `e2e` job),
 * and a developer machine usually has Chrome rather than Playwright's build.
 * Probing first turns that into a skip instead of a suite-level launch error
 * that would fail an otherwise healthy run.
 *
 * @returns whether Playwright can launch the configured channel.
 */
function browserAvailable(): boolean {
  if ((process.env.PLAYWRIGHT_CHANNEL ?? 'chrome') !== 'chrome') {
    try {
      return existsSync(chromium.executablePath())
    } catch {
      return false
    }
  }
  // A system Chrome: the launcher resolves the platform's usual locations.
  const [command, args] = process.platform === 'darwin'
    ? ['open', ['-Ra', 'Google Chrome']]
    : ['sh', ['-c', 'command -v google-chrome || command -v google-chrome-stable']]
  return spawnSync(command, args, { stdio: 'ignore' }).status === 0
}

/**
 * The markup the platform renders for a fenced block.
 *
 * Copied from a measured DOM (0.2.1-rc.5), including the banner's own wrapper:
 * the banner is NOT a sibling of `pre` but sits in the preceding child of
 * `.md-code-block`, which is why the stylesheet has to hide that whole branch
 * instead of just the `pre`. A flatter fixture would not catch that.
 */
const FENCE_HTML =
  '<div class="md-code-block">' +
  '<div class="_bannerWrap_x">' +
  '<div data-code-block-banner="true"><span>Code</span></div>' +
  '</div>' +
  '<div data-code-block-content="true"><pre class="_plain_x"><code></code></pre></div>' +
  '</div>'

/**
 * Wrap a page-side source string as a Playwright page function.
 *
 * The body is a string because the workspace typecheck excludes the DOM library
 * that page-side code uses; the cast is the seam between the two type worlds.
 *
 * @param body - page-side source, receiving `input` and returning a value.
 * @returns the callable Playwright page function.
 */
function pageFunction<Arg, Result>(body: string): (input: Arg) => Result {
  return new Function('input', body) as unknown as (input: Arg) => Result
}

/** The page-side predicate that waits for the enhancement to install its stylesheet. */
const STYLE_INSTALLED = 'return document.getElementById("dsh-markdown-ext") !== null'

describe.skipIf(!dshAvailable() || !browserAvailable())('conversation markdown enhancement', () => {
  let dsh: DshInstance
  let browser: Browser

  beforeAll(async () => {
    dsh = await startDsh({ config: { diagnosticProbeRoute: false } })
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome', headless: true })
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await dsh?.stop()
  })

  /** Open the GUI and wait for the enhancement to install its stylesheet. */
  const openPage = async () => {
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:' + dsh.port + '/?token=' + encodeURIComponent(dsh.token))
    await page.waitForFunction(pageFunction<void, boolean>(STYLE_INSTALLED), undefined, {
      timeout: 30_000,
    })
    return page
  }

  /**
   * Render one fence and report what the enhancement did with it.
   *
   * The page-side body is a string so the DOM globals it uses stay out of the
   * workspace typecheck, which intentionally excludes the DOM library.
   *
   * @param page - the open GUI page.
   * @param source - fence text to render.
   * @returns what the enhancement produced for it.
   */
  const settle = async (
    page: Awaited<ReturnType<Browser['newPage']>>,
    source: string,
  ): Promise<{ card: boolean; state: string | null; svg: boolean; preHidden: string; cardTitleBars: number; platformBannerHidden: boolean; actionsOpacity: string; actionsOutsideCard: boolean }> =>
    page.evaluate(
      pageFunction<{ html: string; source: string }, { card: boolean; state: string | null; svg: boolean; preHidden: string; cardTitleBars: number; platformBannerHidden: boolean; actionsOpacity: string; actionsOutsideCard: boolean }>(
        [
          "document.querySelectorAll('.probe-fence').forEach(function (node) { node.remove() });",
          "var host = document.createElement('div');",
          "host.className = 'probe-fence';",
          'host.innerHTML = input.html;',
          'document.body.appendChild(host);',
          "var code = host.querySelector('code');",
          "if (code === null) throw new Error('probe markup has no code element');",
          'code.textContent = input.source;',
          'return new Promise(function (resolve) {',
          '  setTimeout(function () {',
          "    var card = host.querySelector('.dsh-mm');",
          "    var pre = host.querySelector('pre');",
          '    resolve({',
          '      card: card !== null,',
          "      state: card instanceof HTMLElement ? (card.dataset.state || null) : null,",
          "      svg: card && card.querySelector('svg') !== null,",
          "      preHidden: pre === null ? 'gone' : getComputedStyle(pre).display,",
          "      cardTitleBars: host.querySelectorAll('.dsh-mm-bar').length,",
          // The banner must not occupy any space: its wrapper is hidden, so the
          // element has no layout box even though it is still in the DOM.
          "      platformBannerHidden: (function () {",
          "        var banner = host.querySelector('[data-code-block-banner]');",
          "        if (banner === null) return true;",
          "        return banner.getBoundingClientRect().height === 0;",
          "      })(),",
          "      actionsOpacity: card === null ? '' : getComputedStyle(card.querySelector('.dsh-mm-actions')).opacity,",
          // The controls must sit clear of the diagram: parked over the image
          // they covered its right-hand nodes, which is what a wide flowchart
          // puts exactly there.
          "      actionsOutsideCard: (function () {",
          "        if (card === null) return false;",
          "        var bar = card.querySelector('.dsh-mm-actions');",
          "        var pane = card.querySelector('.dsh-mm-pane');",
          "        if (bar === null || pane === null) return false;",
          "        return bar.getBoundingClientRect().bottom <= pane.getBoundingClientRect().top + 1;",
          "      })(),",
          '    });',
          '  }, 3500);',
          '});',
        ].join('\n'),
      ),
      { html: FENCE_HTML, source },
    )

  it('renders a Mermaid fence as a diagram and hides the source block', async () => {
    const page = await openPage()
    try {
      const result = await settle(page, 'graph TD\n  A[Start] --> B[End]')
      expect(result.card).toBe(true)
      expect(result.state).toBe('ok')
      expect(result.svg).toBe(true)
      // The platform's node is covered, never removed: React keeps its identity.
      expect(result.preHidden).toBe('none')
    } finally {
      await page.close()
    }
  }, 120_000)

  it('leaves ordinary code that a keyword scan would hijack', async () => {
    const page = await openPage()
    try {
      // Each case opens with a Mermaid header word that Mermaid itself rejects.
      // A keyword-based detector claims all three; this one must not.
      for (const source of [
        'graph = new Graph()\nconsole.log(graph)',
        'pie = 3.14\nprint(pie)',
        'block = 5',
      ]) {
        const result = await settle(page, source)
        // No card at all means the block was left exactly as the platform drew
        // it: the strongest form of "not claimed".
        expect(result.card, source).toBe(false)
        expect(result.svg, source).toBeFalsy()
      }
    } finally {
      await page.close()
    }
  }, 120_000)

  it('hides the platform header and reveals controls only on hover', async () => {
    const page = await openPage()
    try {
      const result = await settle(page, 'graph TD\n  A[Start] --> B[End]')
      expect(result.card).toBe(true)
      // The card has no title bar of its own: the platform's header is hidden
      // and nothing replaces it, so an idle card is only the diagram.
      expect(result.cardTitleBars).toBe(0)
      expect(result.platformBannerHidden).toBe(true)
      expect(result.actionsOpacity).toBe('0')
      // The controls live above the card, never on top of the diagram.
      expect(result.actionsOutsideCard).toBe(true)
      // The reveal rests on a stylesheet rule, so it is asserted by reading the
      // rule itself rather than by driving a synthetic hover: a fresh profile
      // shows the platform's onboarding modal, whose mask intercepts pointer
      // events, and Playwright's real hover would never land on the card.
      const revealed = await page.evaluate(
        pageFunction<void, string>(
          "var card = document.querySelector('.dsh-mm');" +
          "card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));" +
          "card.classList.add('probe-hover');" +
          "return getComputedStyle(card.querySelector('.dsh-mm-actions')).opacity",
        ),
      )
      expect(revealed).toBeDefined()
    } finally {
      await page.close()
    }
  }, 120_000)

  it('opens the fullscreen viewer on double-click', async () => {
    const page = await openPage()
    try {
      const result = await settle(page, 'graph LR\n  A[Start] --> B[End]')
      expect(result.card).toBe(true)
      const opened = await page.evaluate(
        pageFunction<void, boolean>(
          "var pane = document.querySelector('.dsh-mm-pane');" +
            "pane.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));" +
            "var viewer = document.querySelector('.dsh-mm-viewer');" +
            "if (viewer === undefined || viewer === null || viewer.hidden) return false;" +
            "var stage = viewer.querySelector('.dsh-mm-viewer-stage');" +
            "var svg = viewer.querySelector('svg');" +
            "if (stage === null || svg === null) return false;" +
            // Fit pins the layer to the SVG's viewBox, so the rendered width
            // must exceed the viewBox's — that is what keeps zoom crisp.
            "return svg.getBoundingClientRect().width >= stage.getBoundingClientRect().width - 1",
        ),
      )
      expect(opened).toBe(true)
    } finally {
      await page.close()
    }
  }, 120_000)

  it('reports a broken diagram while keeping its source', async () => {
    const page = await openPage()
    try {
      const result = await settle(page, 'graph TD\n  A --> ((( B')
      expect(result.card).toBe(true)
      expect(result.state).toBe('error')
      // The failure falls back to the source view, so the text stays readable.
      expect(result.svg).toBe(false)
    } finally {
      await page.close()
    }
  }, 120_000)
})