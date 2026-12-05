import { describe, expect, it } from 'vitest'
import { buildTree, countFiles, marksOf, STATUS_LETTER, totalsOf } from '../../packages/git-diff/src/client/tree.ts'
import type { GitFileChange } from '../../packages/git-diff/src/client/payload.ts'

/** One changed file with the given counts. */
function change(path: string, additions: number | null = 1, deletions: number | null = 0): GitFileChange {
  return { path, status: 'modified', additions, deletions }
}

describe('变更树', () => {
  it('先目录后文件，各自按名称排序', () => {
    const tree = buildTree([change('b.txt'), change('src/z.ts'), change('a.txt'), change('src/a.ts')])
    expect(tree.children.map(node => node.name)).toEqual(['src', 'a.txt', 'b.txt'])
    expect(tree.children[0]?.children.map(node => node.name)).toEqual(['a.ts', 'z.ts'])
  })

  it('不做单子目录压缩', () => {
    const tree = buildTree([change('a/b/c.ts')])
    expect(tree.children[0]?.name).toBe('a')
    expect(tree.children[0]?.children[0]?.name).toBe('b')
    expect(tree.children[0]?.children[0]?.children[0]?.name).toBe('c.ts')
  })

  it('文件节点带原始条目，纯目录不带', () => {
    const tree = buildTree([change('src/a.ts')])
    expect(tree.children[0]?.file).toBeUndefined()
    expect(tree.children[0]?.children[0]?.file?.path).toBe('src/a.ts')
  })

  it('文件节点自身算一个，目录按子树汇总', () => {
    const tree = buildTree([change('src/a.ts'), change('src/deep/b.ts'), change('root.ts')])
    const src = tree.children.find(node => node.name === 'src')
    const rootFile = tree.children.find(node => node.name === 'root.ts')
    expect(src === undefined ? -1 : countFiles(src)).toBe(2)
    expect(rootFile === undefined ? -1 : countFiles(rootFile)).toBe(1)
  })

  it('子模块路径既是指针条目又是父目录：节点两样都保留，计数把两者都算上', () => {
    const pointer: GitFileChange = { ...change('vendor/lib'), status: 'typeChanged', submodule: 'vendor/lib', gitlink: true }
    const inner: GitFileChange = { ...change('vendor/lib/src/a.ts'), submodule: 'vendor/lib' }
    const tree = buildTree([pointer, inner])
    const top = tree.children[0]
    expect(top?.name).toBe('vendor')
    const sub = top?.children[0]
    expect(sub?.name).toBe('lib')
    // The node is its own change (the pointer) *and* a directory holding one file.
    expect(sub?.file?.gitlink).toBe(true)
    expect(sub === undefined ? -1 : countFiles(sub)).toBe(2)
  })

  it('目录行的字母来自子树，去重且按固定顺序', () => {
    const modified: GitFileChange = { ...change('src/a.ts'), status: 'modified' }
    const added: GitFileChange = { ...change('src/new.ts'), status: 'added' }
    const deleted: GitFileChange = { ...change('src/gone.ts'), status: 'deleted' }
    const tree = buildTree<GitFileChange>([modified, added, deleted])
    const src = tree.children[0]
    const letters = src === undefined ? [] : marksOf(src, (file: GitFileChange) => STATUS_LETTER[file.status])
    expect(letters).toEqual(['A', 'M', 'D'])
  })

  it('子模块内的文件即使指针行缺席也仍挂在子模块节点下', () => {
    // The pointer is often clean while files inside moved: the tree still has to
    // draw the submodule as a directory, not as a plain folder.
    const inner: GitFileChange = { ...change('vendor/lib/src/a.ts'), submodule: 'vendor/lib' }
    const tree = buildTree([inner])
    const top = tree.children[0]
    const sub = top?.children[0]
    expect(sub?.name).toBe('lib')
    // `vendor/lib` is a plain folder here (its own pointer row is absent); the
    // file inside keeps its repository, which is what the row marker reads.
    expect(sub?.file).toBeUndefined()
    const leaf = sub?.children[0]?.children[0]
    expect(leaf?.file?.submodule).toBe('vendor/lib')
  })

  it('增删合计把未报告的行数当 0', () => {
    expect(totalsOf([change('a', 3, 1), change('b', null, null)])).toEqual({ additions: 3, deletions: 1 })
  })

  it('每种状态都有字母', () => {
    for (const status of ['modified', 'added', 'deleted', 'renamed', 'copied', 'typeChanged', 'conflicted'] as const) {
      expect(STATUS_LETTER[status]).toMatch(/^[A-Z]$/)
    }
  })
})
