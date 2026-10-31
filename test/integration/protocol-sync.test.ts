import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** Flatten source to tokens so formatting differences do not hide drift. */
function normalize(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\r/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\s+/g, '')
    .replace(/;/g, '')
    .replace(/,([)\]}])/g, '$1')
    .replace(/["']([^"']*)["']/g, '$1')
    .replace(/\[\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\]/g, '.$1')
}

const plugin = new URL('../../packages/remote/src/protocol.ts', import.meta.url)
const relay = new URL('../../../dsh-plus-relay/app/src/tunnel/protocol.ts', import.meta.url)

describe('cross-repo wire protocol', () => {
  it.skipIf(!existsSync(relay))('keeps the plugin and relay protocol implementations in sync', () => {
    expect(normalize(plugin.pathname)).toBe(normalize(relay.pathname))
  })
})
