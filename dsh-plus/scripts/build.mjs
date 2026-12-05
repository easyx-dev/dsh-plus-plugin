#!/usr/bin/env node
/**
 * Build the published `@easyx/dsh-plus` package.
 *
 * ## What it produces
 *
 *   - `dist/index.js` — the Host half, one ESM bundle. The private workspace
 *     modules `@dsh-plus/remote` and `@dsh-plus/agent-commands` are inlined, so
 *     the installed package has no internal module dependencies.
 *   - `dist/client.js` — the one browser half, wrapped in the platform's
 *     `window.__ModuleLoader__.load` protocol.
 *
 * ## Externals
 *
 * Only the package's real runtime dependencies and peers are external; Node
 * builtins are external automatically via `platform: 'node'`. Do NOT use
 * esbuild's `packages: 'external'` here: the workspace imports resolve through
 * workspace symlinks as packages, and externalizing them would publish a bundle
 * that cannot load its own modules.
 *
 * ## The client protocol
 *
 * The platform loads a plugin's client half by evaluating a script that calls
 *
 *     window.__ModuleLoader__.load({ id, factory: (require) => exports })
 *
 * where `require` resolves platform modules from a frozen table and nothing is
 * read from disk. The externals list below is that table: every one of them must
 * be requested through the injected `require`, and every other import must be
 * inlined into the bundle. `id` must be this package's name.
 */

import { build } from 'esbuild'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(await readFile(resolve(packageDir, 'package.json'), 'utf8'))
const PLUGIN_ID = manifest.name

if (typeof PLUGIN_ID !== 'string' || PLUGIN_ID === '') {
  process.stderr.write('build: package.json has no name\n')
  process.exit(1)
}

/**
 * The platform module table (`packages/client/web/src/platform.ts`), which a
 * plugin may request and must not inline. Kept verbatim; a module added there
 * appears here once a bundle needs it.
 */
const PLATFORM_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
]

/** Runtime packages the Host bundle must leave to Node's resolver. */
const HOST_EXTERNAL = [
  ...Object.keys(manifest.dependencies ?? {}),
  ...Object.keys(manifest.peerDependencies ?? {}),
]

/** Fail the build with a readable reason. */
function fail(message) {
  process.stderr.write(`build: ${message}\n`)
  process.exit(1)
}

// ---------------------------------------------------------------------------
// frpc binaries
// ---------------------------------------------------------------------------
// The Host bundle is useless without a binary: `frpc-supervisor` needs one to
// start the tunnel, and the plugin has no built-in protocol any more. So the
// build guarantees the shipped platforms are present rather than discovering the
// gap at runtime on a user's machine.
const frpcAssets = resolve(packageDir, 'assets/frpc')
const frpcPlatforms = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64']
const missing = frpcPlatforms.filter(
  (platform) => !existsSync(resolve(frpcAssets, platform, 'frpc')),
)
if (missing.length > 0) {
  process.stderr.write(
    `build: fetching frpc binaries (${missing.join(', ')} missing)\n`,
  )
  const { execFileSync } = await import('node:child_process')
  execFileSync(process.execPath, [resolve(packageDir, 'scripts/fetch-frpc.mjs')], {
    stdio: 'inherit',
  })
}

// ---------------------------------------------------------------------------
// Host half
// ---------------------------------------------------------------------------
const host = await build({
  entryPoints: [resolve(packageDir, 'src/index.ts')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  external: HOST_EXTERNAL,
  charset: 'utf8',
  legalComments: 'none',
  logLevel: 'silent',
})

const hostChunk = host.outputFiles?.[0]
if (hostChunk === undefined) fail('esbuild produced no Host output')

// A workspace import surviving into the artifact means the module was not
// inlined; publishing that bundle would fail at load time on a machine that only
// installed @easyx/dsh-plus.
for (const forbidden of ["from '@dsh-plus/", 'from "@dsh-plus/']) {
  if (hostChunk.text.includes(forbidden)) {
    fail(`the Host bundle still imports a workspace module (${forbidden}); check esbuild externals`)
  }
}

await mkdir(resolve(packageDir, 'dist'), { recursive: true })
const hostOutput = resolve(packageDir, 'dist/index.js')
await writeFile(hostOutput, hostChunk.text, 'utf8')

// ---------------------------------------------------------------------------
// Browser half
// ---------------------------------------------------------------------------
const client = await build({
  entryPoints: [resolve(packageDir, 'src/client/index.tsx')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: PLATFORM_MODULES,
  // Keep non-ASCII copy as UTF-8 instead of \uXXXX escapes: the bundle is read
  // (and asserted on) as text, and escaped copy is unreadable when debugging.
  charset: 'utf8',
  // A browser bundle must never see a Node-only branch as live.
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'none',
  logLevel: 'silent',
})

const clientChunk = client.outputFiles?.[0]
if (clientChunk === undefined) fail('esbuild produced no browser output')

const clientBody = clientChunk.text
for (const forbidden of ['require("node:', "require('node:", 'import.meta']) {
  if (clientBody.includes(forbidden)) {
    fail(`the browser bundle references a Node-only construct (${forbidden})`)
  }
}

// The loader hands the factory a `require` bound to the platform table and
// takes whatever the factory returns as the module's exports. `module.exports`
// is the CommonJS shape esbuild emitted, so it is passed through unchanged.
const wrapper = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(PLUGIN_ID)},
  factory(require) {
    var module = { exports: {} };
    var exports = module.exports;
    (function (module, exports, require) {
${clientBody}
    })(module, exports, require);
    return module.exports;
  },
});
`

const clientOutput = resolve(packageDir, 'dist/client.js')
await writeFile(clientOutput, wrapper, 'utf8')
const clientSize = (await readFile(clientOutput)).byteLength
if (clientSize === 0) fail('client.js is empty')

// ---------------------------------------------------------------------------
// Browser chunks
// ---------------------------------------------------------------------------
// Two dependencies are large enough that paying for them at startup would be
// wrong: the Mermaid runtime (three megabytes) and the diff component with its
// parser (about a megabyte). Both ship as package-local chunks, fetched by
// `require.async` the first time a conversation needs a diagram or a comparison
// is opened (see packages/markdown-ext/src/client/lazy.ts and
// packages/git-diff/src/client/diff-runtime.ts).
//
// A chunk carries the same `__ModuleLoader__` envelope plus one field: `chunk`
// names the file, which is what makes the loader register it under
// `<plugin-id>/<file-name>` instead of replacing the plugin's own factory.
//
// Each entry is (file name, entry point, extra esbuild options, the name of the
// constant the startup bundle uses). The links are asserted after the build:
// the constant's value, the `require.async` call that consumes it, and the
// chunk's own declaration all have to agree, because a rename on either side
// would only surface as a runtime failure in a browser.

/** The chunk the Mermaid enhancement fetches. */
const MERMAID_CHUNK = 'client.mermaid.js'
/** The chunk the Git workbench fetches when a comparison opens. */
const DIFF_CHUNK = 'client.diff.js'

/**
 * Build one package-local chunk and write it next to the startup bundle.
 *
 * @param options - the chunk's file name, entry, and build settings.
 * @returns the written file's size in bytes.
 */
async function buildChunk({ name, entry, options = {}, constant }) {
  const result = await build({
    entryPoints: [resolve(packageDir, entry)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    // A chunk is loaded by the same loader as the startup bundle, so it must
    // request the platform's shared modules through the injected require
    // instead of inlining a second copy of React or the UI primitives.
    external: PLATFORM_MODULES,
    charset: 'utf8',
    define: { 'process.env.NODE_ENV': '"production"' },
    legalComments: 'none',
    logLevel: 'silent',
    minify: true,
    ...options,
  })
  const chunk = result.outputFiles?.[0]
  if (chunk === undefined) fail('esbuild produced no output for ' + name)

  const body = chunk.text
  for (const forbidden of ['require("node:', "require('node:", 'import.meta']) {
    if (body.includes(forbidden)) {
      fail(name + ' references a Node-only construct (' + forbidden + ')')
    }
  }
  // A chunk must be self-contained: the loader cannot resolve a relative
  // `client*.js` dependency from inside one.
  if (/require\(\s*["']\.\/client[\w.-]*\.js["']\s*\)/.test(body)) {
    fail(name + ' requires another package-local chunk')
  }
  // The chunk is fetched by a constant the startup bundle names; both sides must
  // have been built against the same file name.
  if (!clientBody.includes(constant + ' = "./' + name + '"')) {
    fail('client.js does not name ' + name + ' as constant ' + constant)
  }
  if (!clientBody.includes('require.async(' + constant + ')')) {
    fail('client.js does not request ' + name + ' through require.async(' + constant + ')')
  }

  const wrapper = 'window.__ModuleLoader__.load({\n' +
    '  id: ' + JSON.stringify(PLUGIN_ID) + ',\n' +
    '  chunk: ' + JSON.stringify(name) + ',\n' +
    '  factory(require) {\n' +
    '    var module = { exports: {} };\n' +
    '    var exports = module.exports;\n' +
    '    (function (module, exports, require) {\n' +
    body + '\n' +
    '    })(module, exports, require);\n' +
    '    return module.exports;\n' +
    '  },\n' +
    '});\n'
  if (!wrapper.includes('chunk: ' + JSON.stringify(name))) {
    fail(name + ' does not declare its own chunk name')
  }
  const output = resolve(packageDir, 'dist', name)
  await writeFile(output, wrapper, 'utf8')
  const size = (await readFile(output)).byteLength
  process.stdout.write('build: wrote dist/' + name + ' (' + String(size) + ' bytes)\n')
  return size
}

const mermaidSize = await buildChunk({
  name: MERMAID_CHUNK,
  entry: 'src/client/runtime-entry.ts',
  constant: 'RUNTIME_CHUNK',
})

// The diff component ships its stylesheet next to its code; the browser has no
// CSS loader, so the sheet is inlined as text and injected into a <style> tag
// by the chunk itself (see packages/git-diff/src/client/diff-theme.ts).
const diffSize = await buildChunk({
  name: DIFF_CHUNK,
  entry: 'src/client/diff-entry.tsx',
  constant: 'DIFF_CHUNK',
  options: {
    jsx: 'automatic',
    loader: { '.css': 'text' },
  },
})

// ---------------------------------------------------------------------------
// Manifest prerequisites
// ---------------------------------------------------------------------------
const patch = await readFile(resolve(packageDir, 'cordis.patch.yml'), 'utf8')
if (!patch.split('\n').some((line) => line.trim() === '[]')) {
  fail('cordis.patch.yml must declare an empty row list ([]); comments alone are a boot error')
}

process.stdout.write(
  `build: wrote dist/index.js (${String((await readFile(hostOutput)).byteLength)} bytes) ` +
    `and dist/client.js (${String(clientSize)} bytes, ${String(PLATFORM_MODULES.length)} externals, id=${PLUGIN_ID}); ` +
    `chunks ${String(mermaidSize)} + ${String(diffSize)} bytes\n`,
)
