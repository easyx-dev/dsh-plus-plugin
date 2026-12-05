import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const bundlePath = new URL('../../dsh-plus/dist/client.js', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('../../dsh-plus/package.json', import.meta.url), 'utf8')) as { name: string }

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

/**
 * Evaluate the browser bundle exactly as the platform does.
 *
 * The double only has to survive activation. The bundle now mounts two modules
 * (Relay settings + the Markdown enhancement), and the enhancement builds a
 * viewer, reads the theme attribute and installs a stylesheet on the way in.
 * Anything those two actually render is covered by the Markdown integration
 * suite, not here.
 */
function evaluateBundle(): Registration {
  const registered: string[] = []
  const saw = new Set<string>()
  let factory: Registration['factory'] | undefined

  // The launcher is real React; the primitive components resolve to their own
  // names so activation can build elements without rendering them.
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
    useEffect: () => {},
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useRef: (init: unknown) => ({ current: init }),
    Fragment: 'fragment',
  }
  const primitives = new Proxy({}, { get: (_target, key) => String(key) })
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
    // The Git workbench registers two tab types and opens comparisons through
    // the navigation service; the stub records both so the seats are visible.
    sidebarRightTabs: {
      register: (definition: { kind: string; id: string }) => {
        registered.push('tabType:' + definition.kind + ':' + definition.id)
        return () => {}
      },
    },
    sidebarRight: {
      openResource: (address: string) => { registered.push('openResource:' + address) },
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

  it('registers the modules and their seats', () => {
    expect(has('locale:dshRemote')).toBe(true)
    expect(has('locale:dshMarkdownExt')).toBe(true)
    // The relay entry moved out of Settings into the sidebar foot: it must wait
    // for ui-sidebar to declare the seat, then register the launcher there.
    expect(has('inject:sidebar.footer.action')).toBe(true)
    expect(has('register:sidebar.footer.action:dsh-plus-relay')).toBe(true)
    expect(has('register:settings.section:dsh-plus-relay')).toBe(false)
    // The Git workbench: one dictionary, one page type (its comparison is a pane
    // inside the page, not a tab of its own), and the two keyed seats.
    expect(has('locale:dshGit')).toBe(true)
    expect(has('tabType:git:dsh-plus/git-diff')).toBe(true)
    expect(has('register:sidebar.right.pane.tab:dsh-plus/git-diff')).toBe(true)
    expect(has('register:sidebar.right.pane.tab.title:dsh-plus/git-diff')).toBe(true)
    // No second tab type: a comparison is the detail of a selected row.
    for (const needle of bundle.registered) {
      soft(!needle.includes('git-diff/diff'), 'the comparison is not a separate tab type', needle)
    }
    expect(bundle.mod.inject).toContain('slots')
    expect(bundle.mod.inject).toContain('locale')
    expect(bundle.mod.inject).toContain('sidebarRightTabs')
    expect(bundle.mod.inject).toContain('sidebarRight')
  })

  it('keeps the comparison component in its own chunk', () => {
    // The diff component is a megabyte; it must not be in the startup bundle.
    // The loader's two links are what tie the bundle to the chunk file.
    const source = readFileSync(bundlePath, 'utf8')
    expect(source).toContain('DIFF_CHUNK = "./client.diff.js"')
    expect(source).toContain('require.async(DIFF_CHUNK)')
    expect(source).toContain('RUNTIME_CHUNK = "./client.mermaid.js"')
    expect(source).toContain('require.async(RUNTIME_CHUNK)')
    soft(!source.includes('diff-tailwindcss-wrapper'), 'the diff sheet is not in the startup bundle')
    soft(!source.includes('@git-diff-view'), 'the diff component is not inlined into the startup bundle')
    soft(!source.includes('@open-pencil'), 'bundle carries no OpenPencil code')
    soft(source.includes('dpg-root'), 'bundle carries the Git panel chrome')
    // ui-sidebar is a package-row edge in dsh.client.inject, not a service the
    // bundle injects: naming it here would make the shell wait for a service.
    expect(bundle.mod.inject).not.toContain('sidebar')
  })
})
