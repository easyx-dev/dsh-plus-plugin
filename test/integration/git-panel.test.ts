import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, it } from 'vitest'
import { createCheck } from '../helpers/check.ts'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'
import { nodeRequest } from '../helpers/node-http.ts'
import { runProcess } from '../helpers/process.ts'
import { makeTempDir, removeDir } from '../helpers/temp.ts'

const AUTHORITY = 'dev.example'

describe.skipIf(!dshAvailable())('Git panel routes', () => {
  let work: string
  let fixture: string
  let dsh: DshInstance
  let cookie = ''
  let sessionId = ''

  const send = (path: string, headers: Record<string, string>, options: { method?: string; body?: string } = {}) =>
    nodeRequest(dsh.port, path, headers, options)

  const panelHeaders = () => ({ host: AUTHORITY, cookie, origin: 'http://' + AUTHORITY })

  const q = (params: Record<string, string>) => '?' + new URLSearchParams({ sessionId, ...params }).toString()
  const git = (path: string, params: Record<string, string> = {}) => send('/api/git.' + path + q(params), panelHeaders())

  beforeAll(async () => {
    work = realpathSync(await makeTempDir('dsh-plus-git-'))
    fixture = join(work, 'repo')
    const inner = join(work, 'inner')
    const gitAt = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })

    await runProcess('mkdir', ['-p', fixture])
    gitAt(fixture, ['init', '--quiet', '--initial-branch=main', '.'])
    gitAt(fixture, ['config', 'user.email', 'probe@example.com'])
    gitAt(fixture, ['config', 'user.name', 'probe'])
    gitAt(fixture, ['config', 'commit.gpgsign', 'false'])
    writeFileSync(join(fixture, 'tracked.txt'), 'one\ntwo\nthree\n')
    writeFileSync(join(fixture, 'renamed-before.txt'), 'rename me\n')
    writeFileSync(join(fixture, 'first.txt'), 'first\n')
    writeFileSync(join(fixture, 'staged.txt'), 'staged base\n')
    gitAt(fixture, ['add', '-A'])
    gitAt(fixture, ['commit', '--quiet', '-m', 'first commit'])

    writeFileSync(join(fixture, 'first.txt'), 'first\nsecond\n')
    gitAt(fixture, ['commit', '--quiet', '-am', 'second commit'])

    await runProcess('mkdir', ['-p', inner])
    gitAt(inner, ['init', '--quiet', '--initial-branch=main', '.'])
    gitAt(inner, ['config', 'user.email', 'probe@example.com'])
    gitAt(inner, ['config', 'user.name', 'probe'])
    gitAt(inner, ['config', 'commit.gpgsign', 'false'])
    writeFileSync(join(inner, 'inner.txt'), 'inner one\n')
    gitAt(inner, ['add', '-A'])
    gitAt(inner, ['commit', '--quiet', '-m', 'inner first'])

    gitAt(fixture, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '--quiet', inner, 'sub'])
    gitAt(fixture, ['add', '.gitmodules', 'sub'])
    gitAt(fixture, ['commit', '--quiet', '-m', 'add submodule'])
    // The submodule is its own repository, so it needs its own identity: this
    // suite must not depend on a developer machine's global git config, and a
    // CI runner has none (git aborts with "Author identity unknown").
    gitAt(join(fixture, 'sub'), ['config', 'user.email', 'probe@example.com'])
    gitAt(join(fixture, 'sub'), ['config', 'user.name', 'probe'])
    gitAt(join(fixture, 'sub'), ['config', 'commit.gpgsign', 'false'])
    writeFileSync(join(fixture, 'sub/inner.txt'), 'inner one\ninner two\n')
    gitAt(join(fixture, 'sub'), ['commit', '--quiet', '-am', 'inner second'])
    // One uncommitted edit *inside* the submodule: its pointer is clean, so the
    // only thing this repository can say about the submodule is the changes
    // folded in from inside it.
    writeFileSync(join(fixture, 'sub/inner.txt'), 'inner one\ninner edited\n')

    writeFileSync(join(fixture, 'staged.txt'), 'staged base\nstaged edit\n')
    gitAt(fixture, ['add', 'staged.txt'])
    gitAt(fixture, ['mv', 'renamed-before.txt', 'renamed-after.txt'])

    writeFileSync(join(fixture, 'tracked.txt'), 'one\ntwo\nthree\nworking edit\n')
    writeFileSync(join(fixture, 'blob.bin'), Buffer.from([0, 1, 2, 3]))
    writeFileSync(join(fixture, 'brand new.txt'), 'brand new\n')
    writeFileSync(join(fixture, '中文.txt'), '你好\n')

    dsh = await startDsh({ config: { gitEnabled: true }, trustedHosts: [AUTHORITY] })
    const exchange = await send('/?token=' + encodeURIComponent(dsh.token), { host: AUTHORITY })
    const setCookie = exchange.headers['set-cookie']
    const firstCookie = Array.isArray(setCookie) ? setCookie[0] ?? '' : setCookie ?? ''
    cookie = firstCookie.split(';')[0] ?? ''

    const created = await send('/api/session/create', { ...panelHeaders(), 'content-type': 'application/json' }, {
      method: 'POST',
      body: JSON.stringify({
        type: 'client-request',
        rpcId: 'vitest-git-create',
        method: 'session/create',
        payload: { args: { request: { cwd: fixture } } },
      }),
    })
    const result = (created.json as { result?: { ok?: boolean; value?: { sessionId?: string } } } | undefined)?.result
    sessionId = result?.ok === true ? result.value?.sessionId ?? '' : ''
  }, 120_000)

  afterAll(async () => {
    await dsh?.stop()
    if (work !== undefined) await removeDir(work)
  })

  it('fences the settings routes as tightly as the /api routes', async () => {
    const check = createCheck()
    const anonymous = await send('/api/git.status?sessionId=whatever', { host: AUTHORITY })
    check(anonymous.status === 401, 'no cookie is 401', String(anonymous.status))
    const untrusted = await send('/api/git.status?sessionId=whatever', { cookie, host: 'evil.example' })
    check(untrusted.status === 403, 'an untrusted Host is 403', String(untrusted.status))

    // 设置路由走 ctx.webServer，不在 /api 载体上，所以必须自己复刻同一道闸门：
    // 没有浏览器会话是 401，Host 不可信是 403，否则一条跨站请求就能把隧道
    // 指向攻击者的 relay（DNS rebinding 即可做到）。
    const settingsAnonymous = await send('/dsh-plus/state', { host: AUTHORITY })
    check(
      settingsAnonymous.status === 401,
      'the settings route without a cookie is 401',
      String(settingsAnonymous.status),
    )
    const settingsUntrusted = await send('/dsh-plus/state', { cookie, host: 'evil.example' })
    check(
      settingsUntrusted.status === 403,
      'the settings route under an untrusted Host is 403',
      String(settingsUntrusted.status),
    )
    const settingsOwn = await send('/dsh-plus/state', { host: AUTHORITY, cookie })
    check(
      settingsOwn.status === 200,
      "the operator's own session still reads the settings state",
      String(settingsOwn.status),
    )

    const writeAnonymous = await send('/dsh-plus/unbind', { host: AUTHORITY }, { method: 'POST' })
    check(
      writeAnonymous.status === 401,
      'a settings write without a cookie is 401',
      String(writeAnonymous.status),
    )

    check(sessionId !== '', 'created a Session inside the fixture repository')
  })

  it('reports the working tree, counts and submodules', async () => {
    const check = createCheck()
    const { status, json } = await git('status')
    const value = json as any
    check(status === 200 && value?.isRepo === true, 'status reports a repository')
    check(value?.root === fixture, 'status reports the fixture root', String(value?.root))

    const staged = value?.staged ?? []
    const unstaged = value?.unstaged ?? []
    const untracked = value?.untracked ?? []
    check(staged.some((e: any) => e.path === 'staged.txt' && e.status === 'modified'), 'the staged edit is in the staged group')
    check(unstaged.some((e: any) => e.path === 'tracked.txt' && e.status === 'modified'), 'the working edit is in the unstaged group')
    check(untracked.some((e: any) => e.path === 'brand new.txt' && e.status === 'added'), 'an untracked path with a space is one record')
    check(untracked.some((e: any) => e.path === '中文.txt'), 'an untracked non-ASCII path survives')

    const renamed = staged.find((e: any) => e.path === 'renamed-after.txt')
    check(renamed !== undefined && renamed.status === 'renamed' && renamed.oldPath === 'renamed-before.txt', 'a rename carries its original path')
    check(renamed?.additions === null && renamed?.deletions === null, 'a rename reports no line counts')

    const tracked = unstaged.find((e: any) => e.path === 'tracked.txt')
    check(typeof tracked?.additions === 'number' && typeof tracked?.deletions === 'number', 'a text edit carries line counts')
    const numstat = execFileSync('git', ['diff', '--numstat', '--no-renames', '--', 'tracked.txt'], { cwd: fixture }).toString().trim().split('\t')
    check(Number(numstat[0]) === tracked?.additions && Number(numstat[1]) === tracked?.deletions, 'the counts match git numstat')
    check(typeof value?.branch === 'string' && value.branch !== '', 'the branch is reported', String(value?.branch))
    check(value?.truncated === false, 'a small change set is not truncated')

    const sub = (value?.submodules ?? []).find((entry: any) => entry.path === 'sub')
    check(sub !== undefined && sub.name === 'sub', 'the submodule is listed as its own node')
    check(sub?.commitChanged === true, 'a submodule whose checked-out commit moved says so')
    check(sub?.dirty === true, 'a submodule with uncommitted work inside says so')
    check(sub?.uninitialized === false, 'an initialized submodule is not called uninitialized')
    check(typeof sub?.head === 'string' && sub.head !== '', 'the submodule reports the commit it has checked out')
    const recorded = execFileSync('git', ['rev-parse', ':sub'], { cwd: fixture }).toString().trim()
    check(sub?.head !== recorded, 'the checked-out commit differs from the one the parent records')

    // A submodule's contents are folded into this repository's change set — the
    // tree draws one tree, not a stub row plus a detached list — so its pointer
    // row and the file it holds are entries here, marked with the submodule they
    // came from. The pointer is the change a parent commit records; the file
    // inside is compared inside the submodule.
    const all = [...staged, ...unstaged, ...untracked, ...(value?.conflicted ?? [])]
    const pointer = all.find((entry: any) => entry.path === 'sub')
    check(pointer !== undefined && pointer.gitlink === true, 'the submodule pointer is a change of its own')
    check(pointer?.submodule === 'sub', 'the pointer row says which submodule it belongs to')
    // The pointer row is a comparison of *this* repository's gitlink: it must
    // read from here, not from inside the submodule (where the path does not
    // name a blob at all).
    const pointerDiff = (await git('diff', { file: 'sub', source: 'worktree' })).json as any
    check(pointerDiff?.path === 'sub', 'the pointer row compares in the parent repository', String(pointerDiff?.path))
    check((pointerDiff?.hunks ?? []).flatMap((hunk: any) => hunk.lines).some((line: string) => line.includes('Subproject commit')), 'the pointer comparison shows the gitlink move')
    const pointerSides = (await git('contents', { file: 'sub', source: 'worktree' })).json as any
    check(pointerSides?.old === undefined || typeof pointerSides.old.text === 'string', 'the pointer row has readable sides')

    const inner = all.find((entry: any) => entry.path === 'sub/inner.txt')
    check(inner !== undefined, "a submodule's own change is listed under the submodule's path")
    check(inner?.submodule === 'sub' && inner?.gitlink === undefined, 'only the pointer row is a gitlink')
    check(
      all.some((entry: any) => entry.path === 'sub/inner.txt' && entry.status === 'modified'),
      "the submodule's inner edit is reported as an ordinary modification",
    )
  })

  it('returns comparisons for the worktree, the index and commits', async () => {
    const check = createCheck()
    const diff = (await git('diff', { file: 'tracked.txt', source: 'worktree' })).json as any
    check(diff?.path === 'tracked.txt' && diff?.binary === false, 'the working-tree comparison parsed')
    const lines = (diff?.hunks ?? []).flatMap((hunk: any) => hunk.lines)
    check(lines.length > 0 && lines.every((line: string) => /^[+ -]/.test(line)), 'every hunk line keeps its marker')

    // The whole-file sides are their own read: the diff component parses the
    // patch against them to print the unchanged regions the hunks leave out.
    const contents = (await git('contents', { file: 'tracked.txt', source: 'worktree' })).json as any
    check(contents?.path === 'tracked.txt', 'the contents route names the file')
    check(typeof contents?.old?.text === 'string' && contents.old.binary === false, 'the old side is whole text')
    check(contents?.old?.text === execFileSync('git', ['show', ':tracked.txt'], { cwd: fixture }).toString(), 'the old side is the staged blob')
    check(typeof contents?.new?.text === 'string', 'the new side is whole text')
    check(contents?.new?.text === readFileSync(join(fixture, 'tracked.txt'), 'utf8'), 'the new side is the file on disk')
    check(contents?.old?.truncated === false && contents?.new?.truncated === false, 'a small file is not cut')

    // The unchanged-region text must line up with the hunk numbering: hunk
    // line numbers index into these sides.
    const oldLines = String(contents?.old?.text ?? '').split('\n')
    check(lines.some((line: string) => line.startsWith('+')), 'the working-tree comparison has an addition')
    check(oldLines.length > 0, 'the old side has lines to index into')
    const gitDiff = execFileSync('git', ['diff', '-U3', '--', 'tracked.txt'], { cwd: fixture }).toString()
    const gitAdds = gitDiff.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++')).length
    check(gitAdds === diff?.additions, 'the additions match git diff')

    const staged = (await git('diff', { file: 'staged.txt', source: 'staged' })).json as any
    check(staged?.path === 'staged.txt' && (staged?.hunks ?? []).length > 0, 'the staged comparison parsed')
    const worktreeSide = (await git('diff', { file: 'staged.txt', source: 'worktree' })).json as any
    check(staged?.additions !== worktreeSide?.additions, 'the two sides of one file are different comparisons')

    const untracked = (await git('diff', { file: 'brand new.txt', source: 'worktree' })).json as any
    check(untracked?.status === 'added' && (untracked?.hunks ?? []).length > 0, 'an untracked file compares against the null path')
    const untrackedContents = (await git('contents', { file: 'brand new.txt', source: 'worktree' })).json as any
    check(untrackedContents?.old === undefined, 'an addition has no old side')
    check(typeof untrackedContents?.new?.text === 'string' && untrackedContents.new.binary === false, 'an addition still has its text')

    const binary = (await git('diff', { file: 'blob.bin', source: 'worktree' })).json as any
    check(binary?.binary === true, 'a binary file is refused, not expanded')
    check((binary?.hunks ?? []).length === 0, 'a binary comparison carries no hunks')
  })

  it('reads a submodule as its own repository', async () => {
    const check = createCheck()
    const status = await git('status', { submodule: 'sub' })
    const value = status.json as any
    check(status.status === 200 && value?.isRepo === true, 'a submodule reads as a repository')
    check(value?.submodulePath === 'sub', 'the answer says which submodule it came from')
    check(value?.root !== fixture, 'the submodule root is not the parent root')
    const shown = (await git('show', { commit: 'HEAD', submodule: 'sub' })).json as any
    check((shown?.files ?? []).some((file: any) => file.path === 'inner.txt'), "a submodule commit lists the submodule's own path")
    const log = (await git('log', { limit: '10', submodule: 'sub' })).json as any
    check((log?.commits ?? []).length >= 2, 'a submodule has its own history')
    const diff = (await git('diff', { file: 'inner.txt', source: 'commit', commit: 'HEAD', submodule: 'sub' })).json as any
    check((diff?.hunks ?? []).length > 0, "a submodule file's commit comparison parses")
    const sides = (await git('contents', { file: 'inner.txt', source: 'commit', commit: 'HEAD', submodule: 'sub' })).json as any
    check(sides?.old !== undefined && sides?.new !== undefined, 'both sides of the submodule file travel')

    // A folded entry is addressed by its parent-relative path: the Host derives
    // the submodule from the status entry and runs git inside it, so the caller
    // never has to know (or be trusted with) the split.
    const folded = (await git('diff', { file: 'sub/inner.txt', source: 'worktree' })).json as any
    check(folded?.path === 'inner.txt', 'a folded submodule path compares inside the submodule', String(folded?.path))
    check((folded?.hunks ?? []).length > 0, "the folded comparison reads the submodule's own working tree")
  })

  it('pages history and expands a commit', async () => {
    const check = createCheck()
    const page = (await git('log', { limit: '1' })).json as any
    const commits = page?.commits ?? []
    check(commits.length === 1 && typeof commits[0]?.hash === 'string', 'a bounded page returns one commit')
    check(page?.hasMore === true, 'more history is reported for a bounded page')
    check((commits[0]?.refs ?? []).some((ref: string) => ref.includes('main') || ref.includes('master')), 'branch decorations travel with the commit')

    const full = (await git('log', { limit: '50' })).json as any
    check((full?.commits ?? []).length >= 2 && full?.hasMore === false, 'a full page reports no more')
    const target = commits[0]
    const shown = target === undefined ? undefined : ((await git('show', { commit: target.hash })).json as any)
    check(target !== undefined && shown?.commit?.hash === target.hash, 'show returns the named commit')
    check((shown?.files ?? []).some((file: any) => file.path === 'sub'), 'a commit that added a submodule lists the gitlink path')

    // A gitlink in a commit has no blob on either side: `HEAD:sub` names a
    // commit in another repository, which git refuses as "bad object". That is
    // an absent side, not a failure — a commit card is drawn for every changed
    // file, so a 500 here would replace the whole detail view with an error.
    const gitlinkCommit = target === undefined ? undefined : await git('contents', { file: 'sub', source: 'commit', commit: target.hash })
    check(gitlinkCommit !== undefined && gitlinkCommit.status === 200, 'a gitlink commit has readable sides', gitlinkCommit?.text?.slice(0, 200))
    const gitlinkSides = gitlinkCommit?.json as any
    check(gitlinkSides?.new === undefined, 'a gitlink names no blob on the new side', JSON.stringify(gitlinkSides).slice(0, 200))
    const earlier = full?.commits?.find((entry: any) => entry.hash !== target?.hash)
    const earlierShow = earlier === undefined ? undefined : ((await git('show', { commit: earlier.hash })).json as any)
    check((earlierShow?.files ?? []).some((file: any) => file.path === 'first.txt'), 'show lists the changed paths of a text commit')
    const commitDiff = earlier === undefined ? undefined : ((await git('diff', { file: 'first.txt', source: 'commit', commit: earlier.hash })).json as any)
    check((commitDiff?.hunks ?? []).length > 0, 'a commit comparison parses')
  })

  it('fences revisions, paths and Session ids', async () => {
    const check = createCheck()
    check((await git('show', { commit: '--help' })).status === 400, 'a revision starting with - is refused')
    check((await git('show', { commit: 'HEAD~1..HEAD' })).status === 400, 'a revision range is refused')
    check((await git('diff', { file: '../../etc/passwd', source: 'worktree' })).status === 400, 'a climbing path is refused')
    check((await git('diff', { file: '/etc/passwd', source: 'worktree' })).status === 400, 'an absolute path is refused')
    check((await git('diff', { file: 'first.txt', source: 'worktree' })).status === 400, 'a path this session did not change is refused')
    check((await send('/api/git.status?sessionId=no-such-session', panelHeaders())).status === 404, 'an unknown Session is 404')
    check((await send('/api/git.status' + q({ submodule: 'docs' }), panelHeaders())).status === 404, 'a directory that is not a submodule is refused')
    check((await send('/api/git.status' + q({ submodule: '../etc' }), panelHeaders())).status === 400, 'a climbing submodule path is refused')
  })

  it('serves the browser bundle named by the boot payload', async () => {
    const check = createCheck()
    const page = await send('/', panelHeaders())
    const boot = /"url":"([^"]*dsh-plus[^"]*)"/u.exec(page.text)?.[1]
    check(boot !== undefined, 'the boot payload names a bundle for this plugin', page.text.slice(0, 200))
    const url = (boot ?? '/plugins/??@easyx/dsh-plus/dist/client.js').replaceAll('&amp;', '&')
    const listing = await send('/' + url.replace(/^\//, ''), panelHeaders())
    check(listing.status === 200, 'the client bundle is served', String(listing.status))
    check(listing.text.includes('__ModuleLoader__.load'), 'the bundle carries the loading protocol')
    check(listing.text.includes('@easyx/dsh-plus'), 'the bundle is stamped with the plugin id')
    check(listing.text.includes('dshGit'), 'the bundle registers the Git panel')
    check(listing.text.includes('dshRemote'), 'the bundle still carries the relay settings section')
    check(!listing.text.includes('require("node:'), 'the bundle reaches for no Node module')
  })
})
