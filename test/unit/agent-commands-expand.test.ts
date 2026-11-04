import { describe, expect, it } from 'vitest'
import { expandBody } from '../../packages/agent-commands/src/expand.js'

describe('expandBody()', () => {
  it('substitutes $ARGUMENTS with the trimmed input', () => {
    expect(expandBody('Review: $ARGUMENTS now.', '  the parser  ').text).toBe('Review: the parser now.')
  })

  it('substitutes positional arguments and blanks missing ones', () => {
    expect(expandBody('$1 -> $2 ($3)', 'a b').text).toBe('a -> b ()')
  })

  it('leaves the whole input for $ARGUMENTS when it contains spaces', () => {
    expect(expandBody('[$ARGUMENTS]', 'one two three').text).toBe('[one two three]')
  })

  it('renders an escaped dollar literally and consumes no placeholder', () => {
    const expanded = expandBody('costs $$5', '')
    expect(expanded.text).toBe('costs $5')
    expect(expanded.usedPlaceholder).toBe(false)
  })

  it('keeps a lone escaped dollar next to a real placeholder', () => {
    expect(expandBody('$$5 for $ARGUMENTS', 'x').text).toBe('$5 for x')
  })

  it('appends the input as a paragraph when the body names no placeholder', () => {
    expect(expandBody('Follow the checklist.', 'for the api package').text)
      .toBe('Follow the checklist.\n\nfor the api package')
  })

  it('does not append anything for empty input', () => {
    expect(expandBody('Follow the checklist.\n', '').text).toBe('Follow the checklist.')
    expect(expandBody('Follow $ARGUMENTS.', '').text).toBe('Follow .')
  })

  it('does not treat a longer word as a positional placeholder', () => {
    // `$1x` is not the placeholder `$1`; only `$1`–`$9` are consumed.
    expect(expandBody('$1x', 'arg').text).toBe('argx')
  })

  it('reports whether a placeholder consumed the input', () => {
    expect(expandBody('$ARGUMENTS', 'a').usedPlaceholder).toBe(true)
    expect(expandBody('$2', 'a b').usedPlaceholder).toBe(true)
    expect(expandBody('plain', 'a').usedPlaceholder).toBe(false)
  })

  it('is stable when applied twice to the same body', () => {
    const body = 'Run $ARGUMENTS then $1'
    expect(expandBody(body, 'a b').text).toBe(expandBody(body, 'a b').text)
  })
})
