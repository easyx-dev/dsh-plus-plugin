import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readContents } from '../../packages/git-diff/src/git/contents.ts'
import { assertRepoRelative, GitRequestError } from '../../packages/git-diff/src/git/paths.ts'
import { createGitContext, type ScriptedHandler } from '../helpers/git-context.ts'
import { makeTempDir, removeDir } from '../helpers/temp.ts'

/** 每次调用都拿一个新的、未中止的 signal。 */
const signal = (): AbortSignal => new AbortController().signal

/** 只编排 diff 与 show 的读取，不碰磁盘上的 git。 */
const scripted: ScriptedHandler = (argv) => {
  if (argv[1] === 'diff') return { exitCode: 0, stdout: '@@ -1 +1 @@\n-old\n+new\n' }
  if (argv[1] === 'show') return { exitCode: 0, stdout: 'old\n' }
  return { exitCode: 0, stdout: '' }
}

describe('仓库相对路径校验', () => {
  it('拒绝用反斜杠拼出的 .. 段', () => {
    expect(() => assertRepoRelative('a\\..\\..\\etc')).toThrow(GitRequestError)
  })

  it('拒绝任何反斜杠，只接受 / 分隔', () => {
    expect(() => assertRepoRelative('dir\\file.txt')).toThrow(GitRequestError)
    expect(assertRepoRelative('dir/file.txt')).toBe('dir/file.txt')
  })
})

describe('工作树文件的读取范围', () => {
  it('不跟随符号链接读取仓库外的文件', async () => {
    const work = realpathSync(await makeTempDir('dsh-plus-git-link-'))
    try {
      const root = join(work, 'repo')
      mkdirSync(root)
      writeFileSync(join(work, 'outside.txt'), 'SECRET\n')
      symlinkSync(join(work, 'outside.txt'), join(root, 'link.txt'))
      const { ctx } = createGitContext({ handler: scripted })

      const contents = await readContents(
        ctx,
        'git',
        { root, file: 'link.txt', source: 'worktree' },
        signal(),
        10_000,
      )
      // A symlink is not a regular file, so the working-tree side is absent.
      expect(contents.new).toBeUndefined()
    } finally {
      await removeDir(work)
    }
  })

  it.skipIf(process.platform === 'win32')('不读取 FIFO 等非常规文件（不会挂起）', async () => {
    const root = realpathSync(await makeTempDir('dsh-plus-git-fifo-'))
    const fifo = join(root, 'pipe.txt')
    execFileSync('mkfifo', [fifo])
    // 旧实现会在 readFile 上一直等；这个写端负责在旧实现里把它放行，同时证明读到了内容。
    const writer = execFile('sh', ['-c', `sleep 0.3; printf hi > ${JSON.stringify(fifo)}`])
    try {
      const { ctx } = createGitContext({ handler: scripted })
      const contents = await readContents(
        ctx,
        'git',
        { root, file: 'pipe.txt', source: 'worktree' },
        signal(),
        10_000,
      )
      // A FIFO would block a plain read; lstat keeps it out entirely.
      expect(contents.new).toBeUndefined()
    } finally {
      writer.kill('SIGKILL')
      await removeDir(root)
    }
  })
})
