import { describe, expect, it } from 'vitest'
import { toCommandName, toDescription } from '../../packages/agent-commands/src/naming.js'

describe('toCommandName()', () => {
  it('uses the file stem when there is no override', () => {
    expect(toCommandName('deploy.md', undefined)).toEqual({ ok: true, name: 'deploy' })
    expect(toCommandName('code-review.md', undefined)).toEqual({ ok: true, name: 'code-review' })
  })

  it('normalizes case, spaces, and dots', () => {
    expect(toCommandName('Code Review.md', undefined)).toEqual({ ok: true, name: 'code-review' })
    expect(toCommandName('release.v2.md', undefined)).toEqual({ ok: true, name: 'release-v2' })
  })

  it('flattens a nested path into one name', () => {
    expect(toCommandName('release/v1.md', undefined)).toEqual({ ok: true, name: 'release-v1' })
    expect(toCommandName('sync/up/from.md', undefined)).toEqual({ ok: true, name: 'sync-up-from' })
  })

  it('prefixes a name that would not start with a letter', () => {
    expect(toCommandName('2fa-setup.md', undefined)).toEqual({ ok: true, name: 'cmd-2fa-setup' })
  })

  it('lets frontmatter override the stem', () => {
    expect(toCommandName('发布.md', 'release')).toEqual({ ok: true, name: 'release' })
    expect(toCommandName('deploy.md', 'Ship It Now')).toEqual({ ok: true, name: 'ship-it-now' })
  })

  it('refuses a non-ASCII stem with advice instead of registering an illegal name', () => {
    const outcome = toCommandName('发布.md', undefined)
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toContain('name:')
  })

  it('refuses a name that is only separators', () => {
    expect(toCommandName('---.md', undefined).ok).toBe(false)
  })

  it('refuses an overlong name', () => {
    expect(toCommandName(`${'a'.repeat(60)}.md`, undefined).ok).toBe(false)
  })

  it('accepts a name at the length boundary', () => {
    expect(toCommandName(`${'a'.repeat(48)}.md`, undefined)).toEqual({ ok: true, name: 'a'.repeat(48) })
  })

  it('always yields a name the registry accepts', () => {
    for (const candidate of ['Deploy.md', 'A_b-9.md', 'x/y/z.md', '  spaced  .md', '2.md']) {
      const outcome = toCommandName(candidate, undefined)
      if (outcome.ok) expect(outcome.name).toMatch(/^[a-z][a-z0-9_-]*$/u)
    }
  })
})

describe('toDescription()', () => {
  it('collapses whitespace and falls back when empty', () => {
    expect(toDescription('  two\n\nlines  ', 'fallback')).toBe('two lines')
    expect(toDescription('   ', 'fallback')).toBe('fallback')
  })

  it('bounds the length with an ellipsis', () => {
    const described = toDescription('x'.repeat(300), 'fallback')
    expect(described.length).toBe(140)
    expect(described.endsWith('…')).toBe(true)
  })
})
