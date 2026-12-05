import { describe, expect, it } from 'vitest'
import { spansToRoot, styleToCss } from '../../packages/git-diff/src/client/hast.ts'
import { createDiffHighlighter } from '../../packages/git-diff/src/client/highlighter.ts'

describe('对比高亮适配器', () => {
  it('样式对象摊平成声明串', () => {
    expect(styleToCss({ color: 'var(--shiki-token-keyword)', 'font-style': 'italic', skip: null })).toBe(
      'color: var(--shiki-token-keyword); font-style: italic',
    )
    expect(styleToCss({ blank: '  ' })).toBe('')
  })

  it('行与行之间补换行节点，否则库只认第一行', () => {
    const root = spansToRoot([
      [{ text: 'const', style: { color: 'a' } }, { text: ' x', style: { color: 'b' } }],
      [{ text: 'y', style: { color: 'c' } }],
    ])
    expect(root.children.map(node => node.type)).toEqual(['element', 'element', 'text', 'element'])
    const newline = root.children[2]
    expect(newline !== undefined && 'value' in newline ? newline.value : '').toBe('\n')
  })

  it('没有样式的片段退化成纯文本节点', () => {
    const root = spansToRoot([[{ text: 'plain', style: {} }]])
    expect(root.children[0]?.type).toBe('text')
  })

  it('语言未就绪时拒绝高亮，库退纯文本', () => {
    const adapter = createDiffHighlighter(undefined)
    expect(adapter.getAST('const x = 1')).toBeUndefined()
    expect(adapter.hasRegisteredCurrentLang('typescript')).toBe(false)
  })

  it('有高亮器时给出 HAST，名字与类型稳定', () => {
    const adapter = createDiffHighlighter(code => code.split('\n').map(line => [{ text: line, style: { color: 'red' } }]))
    const root = adapter.getAST('a\nb')
    expect(root.children).toHaveLength(3)
    expect(adapter.name).toBe('dsh-plus-shiki')
    expect(adapter.type).toBe('style')
    expect(adapter.hasRegisteredCurrentLang('typescript')).toBe(true)
  })
})
