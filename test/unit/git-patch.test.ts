import { describe, expect, it } from 'vitest'
import { hunkHeader, hunkPatchText } from '../../packages/git-diff/src/client/patch.ts'
import type { GitDiffHunk } from '../../packages/git-diff/src/client/payload.ts'

/** A hunk carrying its own `@@` coordinates. */
function hunk(oldStart: number, oldLines: number, newStart: number, newLines: number, lines: string[]): GitDiffHunk {
  return { oldStart, oldLines, newStart, newLines, lines }
}

describe('hunk → patch 文本', () => {
  it('头部按 git 的写法重建', () => {
    expect(hunkHeader(hunk(1, 2, 1, 3, []))).toBe('@@ -1,2 +1,3 @@')
  })

  it('拼出 ---/+++ 与全部 hunk，行标记原样保留', () => {
    const patch = hunkPatchText('src/a.ts', [
      hunk(1, 2, 1, 2, [' one', '-two', '+TWO']),
      hunk(10, 1, 10, 1, ['-old', '+new']),
    ])
    expect(patch.split('\n')).toEqual([
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,2 @@',
      ' one',
      '-two',
      '+TWO',
      '@@ -10,1 +10,1 @@',
      '-old',
      '+new',
    ])
  })

  it('没有 hunk 时给空串，不画空文件头', () => {
    expect(hunkPatchText('a.ts', [])).toBe('')
  })
})
