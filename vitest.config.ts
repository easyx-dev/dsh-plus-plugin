import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * Resolve NodeNext-style `./foo.js` specifiers to the `.ts`/`.tsx` source
 * next to them. The plugin sources use `.js` specifiers (required by Node's ESM
 * resolution); Vite looks for the literal `.js` file, so tests import sources
 * through this small resolver instead of the built `dist/` output.
 */
function jsToTs() {
  return {
    name: 'dsh-plus:js-to-ts',
    enforce: 'pre' as const,
    resolveId(source: string, importer: string | undefined) {
      if (importer === undefined || !source.startsWith('.') || !source.endsWith('.js')) return null
      const base = resolve(dirname(importer), source.slice(0, -3))
      for (const ext of ['.ts', '.tsx']) {
        const candidate = base + ext
        if (existsSync(candidate)) return candidate
      }
      return null
    },
  }
}

export default defineConfig({
  plugins: [jsToTs()],
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    // Process-level suites spawn DSH/relay and own loopback ports. Running test
    // files serially keeps those resources from colliding and makes failures
    // reproducible; the unit files are cheap anyway.
    fileParallelism: false,
    reporters: ['default'],
  },
})
