import { realpathSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GIT_SHOW_PATH, GIT_STATUS_PATH, registerGitRoutes } from '../../packages/git-diff/src/git-routes.ts'
import { createGitContext } from '../helpers/git-context.ts'
import { makeTempDir, removeDir } from '../helpers/temp.ts'

describe('Git 路由的错误映射', () => {
  let repo: string

  beforeAll(async () => {
    repo = realpathSync(await makeTempDir('dsh-plus-git-route-'))
  })

  afterAll(async () => {
    if (repo !== undefined) await removeDir(repo)
  })

  it('超时映射为 504，且响应体不回显 argv', async () => {
    const { ctx, routes } = createGitContext({
      cwd: repo,
      // 仓库解析照常成功；之后任何命令都不结算，由 runGit 自己的超时终止。
      handler: (argv) =>
        argv[1] === 'rev-parse' && argv[2] === '--show-toplevel'
          ? { exitCode: 0, stdout: `${repo}\n` }
          : undefined,
    })
    registerGitRoutes(ctx, { timeoutMs: 60, autoRefreshMs: 0, report: () => {} })

    const handler = routes.get(GIT_STATUS_PATH)
    expect(handler).toBeDefined()
    const response = await handler?.(
      new Request(`http://host${GIT_STATUS_PATH}?sessionId=probe`),
    )
    expect(response?.status).toBe(504)
    const body = (await response?.json()) as { error?: { code?: string; message?: string } }
    expect(body.error?.code).toBe('git/timeout')
    expect(body.error?.message).toMatch(/^git (?:status|diff) timed out$/)
    const text = JSON.stringify(body)
    expect(text).not.toContain('--porcelain')
    expect(text).not.toContain('--untracked-files')
    expect(text).not.toContain(repo)
  })

  it('普通的无效请求仍是 400 git/invalid-request', async () => {
    const { ctx, routes } = createGitContext({ cwd: repo })
    registerGitRoutes(ctx, { timeoutMs: 10_000, autoRefreshMs: 0, report: () => {} })

    const handler = routes.get(GIT_SHOW_PATH)
    expect(handler).toBeDefined()
    const response = await handler?.(
      new Request(`http://host${GIT_SHOW_PATH}?sessionId=probe&commit=--help`),
    )
    expect(response?.status).toBe(400)
    const body = (await response?.json()) as { error?: { code?: string } }
    expect(body.error?.code).toBe('git/invalid-request')
  })
})
