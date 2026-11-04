import { describe, expect, it } from 'vitest'
import {
  advertisedLanguage,
  hasDiagramHeader,
  isMermaidLanguage,
  literalFenceLanguage,
  looksLikeMermaid,
} from '../../packages/markdown-ext/src/client/detection.ts'

/**
 * The prefilter exists to keep ordinary code away from the runtime. These cases
 * are the ones a keyword-based scan gets wrong, so they are pinned here.
 */
describe('looksLikeMermaid', () => {
  it('accepts multi-line diagram sources', () => {
    expect(looksLikeMermaid('graph TD\n  A-->B')).toBe(true)
    expect(looksLikeMermaid('sequenceDiagram\n  A->>B: hi')).toBe(true)
  })

  it('rejects a single line, however diagram-like', () => {
    expect(looksLikeMermaid('graph TD')).toBe(false)
    expect(looksLikeMermaid('graph')).toBe(false)
    expect(looksLikeMermaid('timeline')).toBe(false)
  })

  it('rejects empty or blank sources', () => {
    expect(looksLikeMermaid('')).toBe(false)
    expect(looksLikeMermaid('   \n  \n ')).toBe(false)
  })

  it('rejects sources that open with a declaration keyword', () => {
    for (const source of [
      'const a = 1\nconst b = 2',
      'function draw() {\n  return 1\n}',
      'class Box {\n  x = 1\n}',
      'def draw():\n  return 1',
      'import os\nimport sys',
      '#include <stdio.h>\nint main() {}',
    ]) {
      expect(looksLikeMermaid(source), source).toBe(false)
    }
  })

  it('keeps ordinary code that a keyword scan would hijack', () => {
    // These must reach stage two so Mermaid's parser can reject them; the
    // prefilter is not allowed to decide they are diagrams.
    expect(looksLikeMermaid('graph = new Graph()\nconsole.log(graph)')).toBe(true)
    expect(looksLikeMermaid('pie = 3.14\nprint(pie)')).toBe(true)
  })

  it('ignores blank lines when counting lines', () => {
    expect(looksLikeMermaid('graph TD\n\n')).toBe(false)
    expect(looksLikeMermaid('graph TD\n  A-->B\n\n')).toBe(true)
  })
})

describe('advertisedLanguage', () => {
  it('treats the platform generic labels as "no language"', () => {
    expect(advertisedLanguage('Code')).toBeUndefined()
    expect(advertisedLanguage('代码')).toBeUndefined()
    expect(advertisedLanguage('CODE')).toBeUndefined()
  })

  it('reads a real language', () => {
    expect(advertisedLanguage('js')).toBe('js')
    expect(advertisedLanguage(' mermaid ')).toBe('mermaid')
    expect(advertisedLanguage('python')).toBe('python')
  })

  it('treats a missing or empty banner as generic', () => {
    expect(advertisedLanguage(null)).toBeUndefined()
    expect(advertisedLanguage('  ')).toBeUndefined()
  })
})

describe('isMermaidLanguage', () => {
  it('accepts the known Mermaid fence names, case-insensitively', () => {
    expect(isMermaidLanguage('mermaid')).toBe(true)
    expect(isMermaidLanguage('Mermaid')).toBe(true)
    expect(isMermaidLanguage('mermaidjs')).toBe(true)
    expect(isMermaidLanguage('mmd')).toBe(true)
  })

  it('rejects other languages and absence', () => {
    expect(isMermaidLanguage('js')).toBe(false)
    expect(isMermaidLanguage('python')).toBe(false)
    expect(isMermaidLanguage(undefined)).toBe(false)
  })
})

describe('literalFenceLanguage', () => {
  it('recovers the language when a fence line survived in the content', () => {
    expect(literalFenceLanguage('\u0060\u0060\u0060mermaid\ngraph TD')).toBe('mermaid')
    expect(literalFenceLanguage('  \u0060\u0060\u0060 MMD \ngraph TD')).toBe('mmd')
  })

  it('returns undefined without a fence line', () => {
    expect(literalFenceLanguage('graph TD\n  A-->B')).toBeUndefined()
  })
})
describe('hasDiagramHeader', () => {
  it('recognises a diagram header', () => {
    expect(hasDiagramHeader('graph TD\n  A-->B')).toBe(true)
    expect(hasDiagramHeader('sequenceDiagram\n  A->>B: hi')).toBe(true)
    expect(hasDiagramHeader('  flowchart LR\n  A-->B')).toBe(true)
    expect(hasDiagramHeader('timeline')).toBe(true)
  })

  it('rejects assignments that merely start with a header word', () => {
    expect(hasDiagramHeader('graph = new Graph()\nconsole.log(graph)')).toBe(false)
    expect(hasDiagramHeader('pie = 3.14\nprint(pie)')).toBe(false)
    expect(hasDiagramHeader('block = 5')).toBe(false)
    expect(hasDiagramHeader('timeline = []')).toBe(false)
    expect(hasDiagramHeader('graph.foo()')).toBe(false)
  })

  it('rejects sources without a diagram header', () => {
    expect(hasDiagramHeader('const a = 1\nconsole.log(a)')).toBe(false)
    expect(hasDiagramHeader('SELECT * FROM users')).toBe(false)
  })
})
