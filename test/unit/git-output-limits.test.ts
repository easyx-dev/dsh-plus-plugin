import { describe, expect, it } from 'vitest'
import { readContents } from '../../packages/git-diff/src/git/contents.ts'
import { readCommit, readLog } from '../../packages/git-diff/src/git/log.ts'
import { readStatus } from '../../packages/git-diff/src/git/status.ts'
import { createGitContext, type ScriptedHandler } from '../helpers/git-context.ts'

/** 每次调用都拿一个新的、未中止的 signal。 */
const signal = (): AbortSignal => new AbortController().signal

/** log/show 记录里的字段分隔符。 */
const FIELD = '\u001f'

/** 用一个命令编排器建 context。 */
function contextOf(handler: ScriptedHandler) {
  return createGitContext({ handler }).ctx
}

describe('git 输出上限与失败分类', () => {
  it('status 输出被截断时不解析残记录', async () => {
    const ctx = contextOf((argv) => {
      if (argv[1] === 'status') {
        // 尾部从一条记录的中间开始；旧实现会把它解析成路径 "e.txt"。
        return { exitCode: 0, stdout: 'file.txt\0M  real.txt\0', truncated: true }
      }
      return { exitCode: 0, stdout: '' }
    })

    await expect(readStatus(ctx, 'git', '/repo', signal(), 10_000)).rejects.toThrow(
      /truncat|output limit/i,
    )
  })

  it('numstat 失败时不再静默把行数变成 null', async () => {
    const ctx = contextOf((argv) => {
      if (argv[1] === 'status') return { exitCode: 0, stdout: 'M  real.txt\0' }
      if (argv[1] === 'diff' && argv.includes('--numstat') && !argv.includes('--cached')) {
        return { exitCode: 128, stderr: 'fatal: bad revision' }
      }
      return { exitCode: 0, stdout: '' }
    })

    await expect(readStatus(ctx, 'git', '/repo', signal(), 10_000)).rejects.toThrow(/numstat/i)
  })

  it('numstat 输出被截断时不再静默把行数变成 null', async () => {
    const ctx = contextOf((argv) => {
      if (argv[1] === 'status') return { exitCode: 0, stdout: 'M  real.txt\0' }
      if (argv[1] === 'diff' && argv.includes('--numstat') && !argv.includes('--cached')) {
        return { exitCode: 0, stdout: '1\t0\treal.txt\0', truncated: true }
      }
      return { exitCode: 0, stdout: '' }
    })

    await expect(readStatus(ctx, 'git', '/repo', signal(), 10_000)).rejects.toThrow(/numstat/i)
  })

  it('log 输出被截断时不返回少一页的历史', async () => {
    const ctx = contextOf((argv) => {
      if (argv[1] === 'log') {
        const record = ['abc', 'abc', 'subject', 'author', '2024-01-01T00:00:00+00:00', 'HEAD -> main'].join(FIELD)
        return { exitCode: 0, stdout: `${record}\0`, truncated: true }
      }
      return { exitCode: 0, stdout: '' }
    })

    await expect(readLog(ctx, 'git', '/repo', 10, 0, signal(), 10_000)).rejects.toThrow(
      /truncat|output limit/i,
    )
  })

  it('show 文件表被截断时不返回残缺文件表', async () => {
    const ctx = contextOf((argv) => {
      if (argv[1] === 'show' && argv.includes('--no-patch')) {
        const record = ['abc', 'abc', 'subject', 'author', '2024-01-01T00:00:00+00:00', 'HEAD -> main', '', 'parent1']
        return { exitCode: 0, stdout: `${record.join(FIELD)}\0` }
      }
      if (argv[1] === 'show') return { exitCode: 0, stdout: 'M\0real.txt\0', truncated: true }
      return { exitCode: 0, stdout: '' }
    })

    await expect(readCommit(ctx, 'git', '/repo', 'HEAD', signal(), 10_000)).rejects.toThrow(
      /truncat|output limit/i,
    )
  })

  it('读取单侧对象失败时抛错，不伪装成该侧不存在', async () => {
    const ctx = contextOf((argv) => {
      if (argv[1] === 'show') return { exitCode: 128, stderr: 'fatal: unable to read tree deadbeef' }
      return { exitCode: 0, stdout: '' }
    })

    await expect(
      readContents(
        ctx,
        'git',
        { root: '/repo', file: 'f.txt', source: 'staged' },
        signal(),
        10_000,
      ),
    ).rejects.toThrow(/git show failed/i)
  })

  // A gitlink names a commit in another repository, and `HEAD:<path>` in a
  // repository with no commit yet names nothing at all. Both are "this side has
  // no blob", worded as a name-resolution failure — not a corrupt object.
  it.each([
    ['gitlink', 'fatal: bad object HEAD:sub'],
    ['unborn HEAD', "fatal: invalid object name 'HEAD'."],
    ['unborn HEAD (older)', 'fatal: Not a valid object name :f.txt'],
  ])('“%s”这样的命名失败也按该侧不存在处理', async (_label, stderr) => {
    const ctx = contextOf((argv) => {
      if (argv[1] === 'show') return { exitCode: 128, stderr }
      return { exitCode: 0, stdout: '' }
    })

    const contents = await readContents(
      ctx,
      'git',
      { root: '/repo', file: 'f.txt', source: 'staged' },
      signal(),
      10_000,
    )
    expect(contents.old).toBeUndefined()
    expect(contents.new).toBeUndefined()
  })

  it('明确的“对象不存在”仍按该侧不存在处理', async () => {
    const ctx = contextOf((argv) => {
      if (argv[1] === 'show') {
        return { exitCode: 128, stderr: "fatal: path 'f.txt' does not exist in 'HEAD'" }
      }
      return { exitCode: 0, stdout: '' }
    })

    const contents = await readContents(
      ctx,
      'git',
      { root: '/repo', file: 'f.txt', source: 'staged' },
      signal(),
      10_000,
    )
    expect(contents.old).toBeUndefined()
    expect(contents.new).toBeUndefined()
  })
})
