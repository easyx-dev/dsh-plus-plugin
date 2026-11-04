import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { diffAddress, parseDiffAddress } from '../../packages/git-diff/src/client/diffAddress.ts'

const bundlePath = new URL('../../dsh-plus/dist/client.js', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('../../dsh-plus/package.json', import.meta.url), 'utf8')) as { name: string }
const source = readFileSync(bundlePath, 'utf8').replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
  String.fromCharCode(Number.parseInt(hex, 16)),
)

const soft = (ok: boolean, label: string, detail = '') => {
  expect.soft(ok, detail === '' ? label : label + ' — ' + detail).toBe(true)
}

interface ModuleSurface {
  apply: (ctx: unknown) => void
  inject: string[]
}

interface Registration {
  readonly id: string
  readonly factory: (require: (name: string) => unknown) => ModuleSurface
  readonly mod: ModuleSurface
  readonly saw: Set<string>
  readonly registered: string[]
}

function evaluateBundle(): Registration {
  const registered: string[] = []
  const saw = new Set<string>()
  let factory: Registration['factory'] | undefined

  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
    useEffect: () => {},
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useRef: (init: unknown) => ({ current: init }),
    Fragment: 'fragment',
  }
  const primitives = new Proxy(
    {
      IconBranchOutlineRegular: 'BranchIcon',
      IconChevronDownOutlineRegular: 'Down',
      IconChevronRightOutlineRegular: 'Right',
      IconChevronLeftOutlineRegular: 'Left',
      IconCloseOutlineRegular: 'Close',
      IconRefreshOutlineRegular: 'Refresh',
      SegmentedControl: 'Segmented',
      languageForPath: () => 'plaintext',
      useCodeHighlighter: () => undefined,
    },
    { get: (target, key) => (key in target ? target[key as keyof typeof target] : String(key)) },
  )
  const require = (name: string): unknown => {
    saw.add(name)
    if (name === 'react') return react
    if (name === 'react/jsx-runtime') return { jsx: react.createElement, jsxs: react.createElement, Fragment: 'fragment' }
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error('unexpected require: ' + name)
  }

  const window = {
    __ModuleLoader__: {
      load(entry: { id: string; factory: Registration['factory'] }) {
        expect(entry.id).toBe(manifest.name)
        factory = entry.factory
      },
    },
    addEventListener() {},
    removeEventListener() {},
  }
  // The double only has to survive activation: the bundle mounts three modules
  // now, and the Markdown enhancement builds a viewer, reads the theme attribute
  // and installs a stylesheet on the way in. Anything it actually renders is
  // covered by the browser suite, not here.
  const document = {
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => ({
      dataset: {}, style: {}, classList: { add() {}, remove() {} },
      setAttribute() {}, append() {}, appendChild() {}, addEventListener() {},
      setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false,
      remove() {},
    }),
    body: { hasAttribute: () => false, appendChild() {}, append() {} },
    documentElement: { setAttribute() {}, getAttribute: () => null },
    head: { appendChild() {} },
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
  }
  // Watchers the enhancement installs; nothing in this suite mutates the DOM.
  const MutationObserver = class {
    observe(): void {}
    disconnect(): void {}
  }

  // Evaluate the bundle exactly as the platform does.
  new Function('window', 'document', 'module', 'exports', 'require', 'MutationObserver', readFileSync(bundlePath, 'utf8'))(
    window, document, { exports: {} }, {}, require, MutationObserver,
  )
  if (factory === undefined) throw new Error('the bundle did not register a factory')
  const mod = factory(require)

  const ctx = {
    effect: (fn: () => unknown) => {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') (dispose as () => void)()
      }
    },
    locale: {
      bind: () => (key: string, params?: unknown) => key + (params === undefined ? '' : JSON.stringify(params)),
      register: (ns: string) => {
        registered.push('locale:' + ns)
      },
    },
    sidebarRightTabs: { register: (def: { kind: string; id: string }) => registered.push('tabType:' + def.kind + ':' + def.id) },
    sidebarRight: { openResource: (address: string) => registered.push('openResource:' + address) },
    slots: {
      inject: (key: string, callback: () => void) => {
        registered.push('inject:' + key)
        callback()
      },
      register: (options: { name: string; key?: string; id?: string }, component: unknown) => {
        registered.push('register:' + options.name + ':' + (options.key ?? options.id))
        void component
        return () => {}
      },
    },
  }
  mod.apply(ctx)
  return { id: manifest.name, factory, mod, saw, registered }
}

const bundle = evaluateBundle()
const has = (needle: string) => bundle.registered.includes(needle)

describe('browser bundle', () => {
  it('loads through the module-loader protocol and exports the plugin surface', () => {
    expect(bundle.id).toBe(manifest.name)
    expect(typeof bundle.mod.apply).toBe('function')
    expect(Array.isArray(bundle.mod.inject)).toBe(true)
  })

  it('registers both modules and their tab seats', () => {
    expect(has('locale:dshGit')).toBe(true)
    expect(has('locale:dshRemote')).toBe(true)
    expect(has('tabType:git:dsh-plus/git-diff')).toBe(true)
    expect(has('register:sidebar.right.pane.tab:dsh-plus/git-diff')).toBe(true)
    expect(has('register:sidebar.right.pane.tab.title:dsh-plus/git-diff')).toBe(true)
    expect(has('tabType:git-diff:dsh-plus/git-diff/diff')).toBe(true)
    expect(has('register:sidebar.right.pane.tab:dsh-plus/git-diff/diff')).toBe(true)
    expect(has('register:settings.section:dsh-plus-relay')).toBe(true)
    expect(bundle.saw.has('@deepseek-ai/dsh-client-ui-primitives')).toBe(true)

    expect(bundle.mod.inject).toContain('sidebarRightTabs')
    expect(bundle.mod.inject).toContain('sidebarRight')
  })

  it('round-trips comparison addresses', () => {
    const target = { file: 'docs/中文 名.md', source: 'worktree' as const, scope: 'vendor/lib' }
    const address = diffAddress('session-1', target)
    expect(address.startsWith('dsh-resource://git-diff/session/session-1/')).toBe(true)
    const parsed = parseDiffAddress(address)
    expect(parsed?.file).toBe(target.file)
    expect(parsed?.scope).toBe(target.scope)
    expect(parsed?.source).toBe(target.source)
    expect(address.includes('中文')).toBe(false)

    const commitAddress = diffAddress('session-1', { file: 'a.ts', source: 'commit', commit: 'abc123' })
    expect(parseDiffAddress(commitAddress)?.commit).toBe('abc123')
    expect(parseDiffAddress('dsh-resource://git-diff/session/only-two')).toBeUndefined()
  })

  it('carries the comparison and panel chrome contract', () => {
    const needles: [string, string][] = [
      ['dpg-diffLine', 'unified row grid'],
      ['dpg-diffSideLine', 'side-by-side row grid'],
      ['dpg-diffSplitLine', 'wrapped side-by-side row grid'],
      ['dpg-diffColumns', 'two-column layout'],
      ['3.5em', '3.5em number gutter'],
      ['22px', '22px row height'],
      ['--dsw-alias-file-diff-added-bg', 'added-line colour token'],
      ['--dsw-alias-file-diff-deleted-marker', 'deleted-line marker token'],
      ['data-review-view', 'view choice'],
      ['data-diff-tool', 'layout tool buttons'],
      ['splitAria', 'split toggle copy'],
      ['wrapAria', 'wrap toggle copy'],
      ['代码改动', 'tab name'],
      ['dpg-pill', 'split-button pill'],
      ['dpg-submoduleBody', 'submodule disclosure'],
      ['data-git-view', 'changes/history segments'],
      ['dpg-groupLabel', 'group header'],
      ['dpg-groupMeta', 'group totals'],
      ['dpg-commitOpen', 'commit disclosure'],
      ['dpg-diffHeader', 'comparison header strip'],
      ['dpg-diffCounts', 'comparison counts'],
      ['.dpg-diffTool svg', 'comparison tool glyphs'],
    ]
    for (const [needle, label] of needles) soft(source.includes(needle), label)
    soft(!source.includes('dpg-back'), 'no back-to-parent control')
    soft(!source.includes('dpg-historyBar'), 'no list-to-detail swap in history')
    soft(!source.includes('history.back'), 'no back control in history')
    const rootAt = source.indexOf('.dpg-diffRoot')
    expect(rootAt).toBeGreaterThanOrEqual(0)
    expect(source.slice(rootAt, source.indexOf('}', rootAt))).toContain('height: 100%')
  })

  it('draws file groups before the submodule group', () => {
    const view = readFileSync(new URL('../../packages/git-diff/src/client/ChangesView.tsx', import.meta.url), 'utf8')
    const groupsAt = view.indexOf('trees.map')
    const submodulesAt = view.indexOf('data-git-group="submodules"')
    expect(groupsAt).toBeGreaterThanOrEqual(0)
    expect(submodulesAt).toBeGreaterThanOrEqual(0)
    expect(groupsAt).toBeLessThan(submodulesAt)
  })
})
