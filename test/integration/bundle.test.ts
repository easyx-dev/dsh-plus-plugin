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

  it('registers the remaining modules and their seats', () => {
    expect(has('locale:dshRemote')).toBe(true)
    expect(has('locale:dshMarkdownExt')).toBe(true)
    // The relay entry moved out of Settings into the sidebar foot: it must wait
    // for ui-sidebar to declare the seat, then register the launcher there.
    expect(has('inject:sidebar.footer.action')).toBe(true)
    expect(has('register:sidebar.footer.action:dsh-plus-relay')).toBe(true)
    expect(has('register:settings.section:dsh-plus-relay')).toBe(false)
    expect(bundle.mod.inject).toContain('slots')
    expect(bundle.mod.inject).toContain('locale')
  })

  it('drops the surfaces that belonged to the removed modules', () => {
    // The Git panel registered two tab types; the design canvas a third. Both
    // modules are gone (DSH now ships its own review/diff surface), so neither
    // name may come back through this bundle.
    for (const needle of bundle.registered) {
      soft(!needle.includes('git-diff'), 'no git-diff registration', needle)
      soft(!needle.includes('dshGit'), 'no Git dictionary', needle)
      soft(!needle.includes('design'), 'no design registration', needle)
    }
    expect(bundle.mod.inject).not.toContain('sidebarRightTabs')
    expect(bundle.mod.inject).not.toContain('sidebarRight')
    // ui-sidebar is a package-row edge in dsh.client.inject, not a service the
    // bundle injects: naming it here would make the shell wait for a service.
    expect(bundle.mod.inject).not.toContain('sidebar')
    const source = readFileSync(bundlePath, 'utf8')
    soft(!source.includes('dshGit'), 'bundle carries no Git panel copy')
    soft(!source.includes('dshResPane'), 'bundle carries no Git tab copy')
    soft(!source.includes('@open-pencil'), 'bundle carries no OpenPencil code')
    soft(!source.includes('dpg-diffLine'), 'bundle carries no Git diff grid')
  })
})
