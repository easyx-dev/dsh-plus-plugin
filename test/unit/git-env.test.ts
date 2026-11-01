import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileDiff } from '../../packages/git-diff/src/git/diff.ts'
import { resetRepositoryCache, resolveRepository } from '../../packages/git-diff/src/git/repo.ts'
import { createGitContext } from '../helpers/git-context.ts'
import { makeTempDir, removeDir } from '../helpers/temp.ts'

/** 每次调用都拿一个新的、未中止的 signal。 */
const signal = (): AbortSignal => new AbortController().signal

/** 同步跑一条 git 命令，失败时把输出带进错误里。 */
function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, stdio: 'pipe' }).toString()
}

/** 写一个会留下哨兵文件的外部 diff 脚本。 */
function externalDiffScript(directory: string, name: string, sentinel: string): string {
  const file = join(directory, name)
  writeFileSync(file, `#!/bin/sh
echo ran > ${JSON.stringify(sentinel)}\nexit 0\n`)
  chmodSync(file, 0o755)
  return file
}

describe('git 子进程环境', () => {
  let work: string
  let repo: string
  let other: string
  const { ctx } = createGitContext()

  beforeAll(async () => {
    work = realpathSync(await makeTempDir('dsh-plus-git-env-'))
    repo = join(work, 'repo')
    other = join(work, 'other')
    for (const directory of [repo, other]) {
      mkdirSync(directory)
      git(directory, ['init', '--quiet', '--initial-branch=main', '.'])
      git(directory, ['config', 'user.email', 'probe@example.com'])
      git(directory, ['config', 'user.name', 'probe'])
      git(directory, ['config', 'commit.gpgsign', 'false'])
      writeFileSync(join(directory, 'tracked.txt'), 'one\ntwo\nthree\n')
      git(directory, ['add', '-A'])
      git(directory, ['commit', '--quiet', '-m', 'base'])
    }
    mkdirSync(join(repo, 'nested'))
  })

  afterAll(async () => {
    if (work !== undefined) await removeDir(work)
  })

  it('不执行仓库 .git/config 里配置的 diff.external', async () => {
    const sentinel = join(work, 'repo-config-sentinel')
    const script = externalDiffScript(work, 'repo-config-diff.sh', sentinel)
    git(repo, ['config', 'diff.external', script])
    writeFileSync(join(repo, 'tracked.txt'), 'one\ntwo\nthree\nworking\n')
    try {
      const diff = await readFileDiff(
        ctx,
        'git',
        { root: repo, file: 'tracked.txt', source: 'worktree' },
        false,
        signal(),
        10_000,
      )
      expect(existsSync(sentinel), '仓库配置里的外部 diff 脚本不应被执行').toBe(false)
      expect(diff.hunks.length).toBeGreaterThan(0)
    } finally {
      git(repo, ['config', '--unset', 'diff.external'])
    }
  })

  it('不执行环境变量 GIT_EXTERNAL_DIFF 指定的程序', async () => {
    const sentinel = join(work, 'ambient-sentinel')
    const script = externalDiffScript(work, 'ambient-diff.sh', sentinel)
    process.env.GIT_EXTERNAL_DIFF = script
    writeFileSync(join(repo, 'tracked.txt'), 'one\ntwo\nthree\nambient\n')
    try {
      const diff = await readFileDiff(
        ctx,
        'git',
        { root: repo, file: 'tracked.txt', source: 'worktree' },
        false,
        signal(),
        10_000,
      )
      expect(existsSync(sentinel), '环境里的外部 diff 脚本不应被执行').toBe(false)
      expect(diff.hunks.length).toBeGreaterThan(0)
    } finally {
      delete process.env.GIT_EXTERNAL_DIFF
    }
  })

  it('不读取 ambient GIT_CONFIG_GLOBAL 指向的配置', async () => {
    const sentinel = join(work, 'global-sentinel')
    const script = externalDiffScript(work, 'global-diff.sh', sentinel)
    const config = join(work, 'global.gitconfig')
    writeFileSync(config, `[diff]\n\texternal = ${script}\n`)
    process.env.GIT_CONFIG_GLOBAL = config
    writeFileSync(join(repo, 'tracked.txt'), 'one\ntwo\nthree\nglobal\n')
    try {
      const diff = await readFileDiff(
        ctx,
        'git',
        { root: repo, file: 'tracked.txt', source: 'worktree' },
        false,
        signal(),
        10_000,
      )
      expect(existsSync(sentinel), '全局配置里的外部 diff 脚本不应被执行').toBe(false)
      expect(diff.hunks.length).toBeGreaterThan(0)
    } finally {
      delete process.env.GIT_CONFIG_GLOBAL
    }
  })

  it('ambient GIT_DIR 不改变仓库根目录的解析结果', async () => {
    process.env.GIT_DIR = join(other, '.git')
    resetRepositoryCache()
    try {
      const found = await resolveRepository(ctx, join(repo, 'nested'), signal())
      expect(found).toEqual({ root: repo })
    } finally {
      delete process.env.GIT_DIR
      resetRepositoryCache()
    }
  })
})
