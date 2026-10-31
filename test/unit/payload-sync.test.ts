import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** Extract the fenced payload block shared by the Host and browser halves. */
function block(path: URL): string {
  const source = readFileSync(path, 'utf8')
  const begin = source.indexOf('// @dsh-git-payload-begin')
  const end = source.indexOf('// @dsh-git-payload-end')
  if (begin < 0 || end < 0) throw new Error(path.pathname + ': the payload markers are missing')
  return source
    .slice(begin + '// @dsh-git-payload-begin'.length, end)
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/\/\/.*$/gmu, '')
    .replace(/\s+/gu, '')
}

describe('Git payload types', () => {
  it('keeps the Host and browser copies identical', () => {
    const host = block(new URL('../../packages/git-diff/src/git/types.ts', import.meta.url))
    const client = block(new URL('../../packages/git-diff/src/client/payload.ts', import.meta.url))
    expect(host).toBe(client)
  })
})
