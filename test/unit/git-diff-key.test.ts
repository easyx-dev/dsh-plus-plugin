import { describe, expect, it } from 'vitest'
import { diffKey } from '../../packages/git-diff/src/client/diffAddress.ts'

describe('对比的身份键', () => {
  it('同一对比给出同一键', () => {
    expect(diffKey({ file: 'a.ts', source: 'worktree' })).toBe(diffKey({ file: 'a.ts', source: 'worktree' }))
  })

  it('换文件、换侧、换提交都换键', () => {
    const base = { file: 'a.ts', source: 'worktree' as const }
    expect(diffKey(base)).not.toBe(diffKey({ file: 'b.ts', source: 'worktree' }))
    expect(diffKey(base)).not.toBe(diffKey({ file: 'a.ts', source: 'staged' }))
    expect(diffKey({ file: 'a.ts', source: 'commit', commit: 'x' }))
      .not.toBe(diffKey({ file: 'a.ts', source: 'commit', commit: 'y' }))
  })

  it('键里带上整份身份，路径与提交不会互相串位', () => {
    // A submodule file is spelled from this repository's root, so the path alone
    // already carries which repository the comparison runs in.
    const key = diffKey({ file: 'vendor/lib/src/a:b.ts', source: 'commit', commit: 'c:1' })
    expect(key).toContain('vendor/lib/src/a:b.ts')
    expect(key).toContain('c:1')
  })
})
