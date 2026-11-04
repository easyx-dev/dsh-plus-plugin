import { describe, expect, it } from 'vitest'
import { parseFrontmatter } from '../../packages/agent-commands/src/frontmatter.js'

describe('parseFrontmatter()', () => {
  it('reads flat fields and keeps the body', () => {
    const parsed = parseFrontmatter('---\ndescription: Deploy the app\nname: release\n---\n# Steps\n\nRun it.\n')
    expect(parsed.present).toBe(true)
    expect(parsed.fields['description']).toBe('Deploy the app')
    expect(parsed.fields['name']).toBe('release')
    expect(parsed.body).toBe('# Steps\n\nRun it.\n')
  })

  it('treats a file without a fence as all body', () => {
    const parsed = parseFrontmatter('# Just instructions\n\nDo the thing.\n')
    expect(parsed.present).toBe(false)
    expect(parsed.fields).toEqual({})
    expect(parsed.body).toBe('# Just instructions\n\nDo the thing.\n')
  })

  it('treats an unclosed fence as all body', () => {
    const raw = '---\ndescription: never closed\n\nbody text\n'
    const parsed = parseFrontmatter(raw)
    expect(parsed.present).toBe(false)
    expect(parsed.body).toBe(raw)
  })

  it('strips matching quotes and trailing comments', () => {
    const parsed = parseFrontmatter('---\na: "quoted: value"\nb: plain # trailing\nc: \'single\'\n---\n')
    expect(parsed.fields['a']).toBe('quoted: value')
    expect(parsed.fields['b']).toBe('plain')
    expect(parsed.fields['c']).toBe('single')
  })

  it('keeps a `#` inside a quoted value', () => {
    expect(parseFrontmatter('---\na: "issue #42"\n---\n').fields['a']).toBe('issue #42')
  })

  it('reads block scalars', () => {
    const literal = parseFrontmatter('---\ndescription: |\n  First line\n  Second line\n---\n')
    expect(literal.fields['description']).toBe('First line\nSecond line')
    const folded = parseFrontmatter('---\ndescription: >\n  First line\n  Second line\n---\n')
    expect(folded.fields['description']).toBe('First line Second line')
  })

  it('tolerates CRLF line endings', () => {
    const parsed = parseFrontmatter('---\r\ndescription: crlf\r\n---\r\nbody\r\n')
    expect(parsed.present).toBe(true)
    expect(parsed.fields['description']).toBe('crlf')
    expect(parsed.body).toBe('body\r\n')
  })

  it('skips nested structure instead of mistaking an indented line for a key', () => {
    const parsed = parseFrontmatter('---\nouter:\n  description: nested\nreal: yes\n---\n')
    expect(parsed.fields['real']).toBe('yes')
    expect(parsed.fields['description']).toBeUndefined()
  })

  it('ignores comment lines', () => {
    const parsed = parseFrontmatter('---\n# a comment\ndescription: kept\n---\n')
    expect(parsed.fields['description']).toBe('kept')
  })

  it('strips a BOM before reading the fence', () => {
    expect(parseFrontmatter('\uFEFF---\ndescription: bom\n---\n').fields['description']).toBe('bom')
  })

  it('yields a field with an empty value', () => {
    const parsed = parseFrontmatter('---\ndescription:\n---\n')
    expect(parsed.fields['description']).toBe('')
  })
})
