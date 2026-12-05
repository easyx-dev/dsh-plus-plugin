import { describe, expect, it } from 'vitest'
import { DEFAULT_DIFF_MODE, DEFAULT_DIFF_WRAP, diffModeOf, diffWrapOf } from '../../packages/git-diff/src/client/preferences.ts'

describe('对比展示偏好', () => {
  it('默认并排、不换行', () => {
    expect(DEFAULT_DIFF_MODE).toBe('split')
    expect(DEFAULT_DIFF_WRAP).toBe(false)
  })

  it('只认两个已知模式，其余回落默认', () => {
    expect(diffModeOf('unified')).toBe('unified')
    expect(diffModeOf('split')).toBe('split')
    expect(diffModeOf('garbage')).toBe(DEFAULT_DIFF_MODE)
    expect(diffModeOf(null)).toBe(DEFAULT_DIFF_MODE)
  })

  it('换行只认字面量 true', () => {
    expect(diffWrapOf('true')).toBe(true)
    expect(diffWrapOf('false')).toBe(false)
    expect(diffWrapOf(null)).toBe(DEFAULT_DIFF_WRAP)
  })
})
