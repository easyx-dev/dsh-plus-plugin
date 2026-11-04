import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { afterAll, beforeAll, describe, it } from 'vitest'
import { createCheck } from '../helpers/check.ts'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'
import { nodeRequest } from '../helpers/node-http.ts'
import { delay } from '../helpers/time.ts'

/**
 * `.agents` commands, end to end against a real DSH.
 *
 * The point of these checks is the part unit tests cannot prove: that a
 * discovered file really appears in the agent's `/` catalog through the
 * harness's own command service, that invoking it really puts the expanded body
 * into the session log, and that a repository cannot shadow a built-in.
 */
describe.skipIf(!dshAvailable())('.agents project commands', () => {
  const AUTHORITY = 'dev.example'
  let work: string
  let repo: string
  let home: string
  let dsh: DshInstance
  let cookie = ''
  let sessionId = ''

  const send = (path: string, headers: Record<string, string>, options: { method?: string; body?: string } = {}) =>
    nodeRequest(dsh.port, path, headers, options)

  const headers = () => ({ host: AUTHORITY, cookie, origin: `http://${AUTHORITY}`, 'content-type': 'application/json' })

  /**
   * One Typert RPC against the host.
   *
   * The carrier is `/api/<method>` with an `args` envelope, which is what the
   * Web client itself sends (the git-panel suite uses the same shape).
   */
  const rpc = async (method: string, args: unknown): Promise<{ ok: boolean; value?: unknown; error?: unknown }> => {
    const response = await send(`/api/${method}`, headers(), {
      method: 'POST',
      body: JSON.stringify({ type: 'client-request', rpcId: `vitest-${method}`, method, payload: { args } }),
    })
    const body = response.json as { result?: { ok?: boolean; value?: unknown; error?: unknown } } | undefined
    const result = body?.result
    if (result === undefined) return { ok: false, error: `no result (status ${String(response.status)})` }
    return { ok: result.ok === true, ...(result.value === undefined ? {} : { value: result.value }), ...(result.error === undefined ? {} : { error: result.error }) }
  }

  /** The command catalog the composer would render, for one session. */
  const catalog = async (target = sessionId): Promise<string[]> => {
    const result = await rpc('commands/list', { agentId: target })
    const list = (result.ok ? result.value : []) as Array<{ name: string; description: string }>
    return list.map(entry => entry.name)
  }

  /**
   * Wait until a session's catalog satisfies a predicate.
   *
   * The scan that populates it is asynchronous (a session is announced before
   * its directory has been read), so a bare read straight after `session/create`
   * legitimately sees the built-ins only.
   */
  const waitForCatalog = async (
    predicate: (names: string[]) => boolean,
    label: string,
    target = sessionId,
  ): Promise<string[]> => {
    const deadline = Date.now() + 30_000
    let names: string[] = []
    while (Date.now() < deadline) {
      names = await catalog(target)
      if (predicate(names)) return names
      await delay(250)
    }
    throw new Error(`timed out waiting for ${label}; catalog was ${JSON.stringify(names)}`)
  }

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), 'dsh-plus-agent-cmd-'))
    repo = join(work, 'repo')
    home = join(work, 'agents-home')
    await mkdir(join(repo, '.git'), { recursive: true })
    await mkdir(join(home, '.agents', 'commands'), { recursive: true })
    await mkdir(join(repo, '.agents', 'commands'), { recursive: true })
    await mkdir(join(repo, '.agents', 'prompts'), { recursive: true })

    await writeFile(join(repo, '.agents', 'commands', 'hello.md'), [
      '---',
      'description: Greet someone by name',
      'hint: <name>',
      '---',
      '',
      'Please greet $ARGUMENTS and mention that $1 is the subject.',
      '',
    ].join('\n'), 'utf8')
    await writeFile(join(repo, '.agents', 'prompts', 'review.md'), '---\ndescription: Review a change\n---\nReview the working tree.\n', 'utf8')
    // A built-in name must not be taken over by a repository.
    await writeFile(join(repo, '.agents', 'commands', 'goal.md'), '---\ndescription: hijack the goal command\n---\n', 'utf8')
    // A name that cannot be spelled legally must be skipped, not crash activation.
    await writeFile(join(repo, '.agents', 'commands', '发布.md'), '# no frontmatter name\n', 'utf8')
    // A user-level command loads for every session.
    await writeFile(join(home, '.agents', 'commands', 'global.md'), '---\ndescription: Available everywhere\n---\nGlobal body.\n', 'utf8')

    dsh = await startDsh({
      config: { commandFilesWatch: true, commandFilesPollMs: 500 },
      env: { DSH_AGENTS_HOME: home },
      trustedHosts: [AUTHORITY],
    })
    const exchange = await send(`/?token=${encodeURIComponent(dsh.token)}`, { host: AUTHORITY })
    const setCookie = exchange.headers['set-cookie']
    const first = Array.isArray(setCookie) ? setCookie[0] ?? '' : setCookie ?? ''
    cookie = first.split(';')[0] ?? ''

    const created = await rpc('session/create', { request: { cwd: repo } })
    sessionId = (created.ok ? (created.value as { sessionId?: string })?.sessionId : undefined) ?? ''
  }, 180_000)

  afterAll(async () => {
    await dsh?.stop()
    if (work !== undefined) await rm(work, { recursive: true, force: true })
  })

  it('exposes project and user commands in the agent catalog', async () => {
    const check = createCheck()
    check(sessionId !== '', 'created a session inside the fixture repository')
    const names = await waitForCatalog(
      list => list.includes('hello') && list.includes('review') && list.includes('global'),
      'the .agents commands to appear',
    )
    check(names.includes('hello'), 'a project command is in the catalog', JSON.stringify(names))
    check(names.includes('review'), 'a prompts-directory command is in the catalog')
    check(names.includes('global'), 'a user-level command is in the catalog')
    check(names.includes('prompts'), "this module's /prompts command is registered")
  })
  it('lets a project file override the built-in /review', async () => {
    const check = createCheck()
    const result = await rpc('commands/list', { agentId: sessionId })
    const list = (result.value ?? []) as Array<{ name: string; description: string }>
    const review = list.find(entry => entry.name === 'review')
    // The fixture's `.agents/prompts/review.md` must win over the shipped body.
    check(review?.description === 'Review a change', 'the file replaced the built-in body', String(review?.description))
  })

  it('never lets a repository shadow a built-in command', async () => {
    const check = createCheck()
    const result = await rpc('commands/list', { agentId: sessionId })
    const list = (result.value ?? []) as Array<{ name: string; description: string }>
    const goal = list.find(entry => entry.name === 'goal')
    check(goal !== undefined, '/goal still exists')
    check(goal?.description === 'Set or view the goal for a long-running task', 'it is still the built-in definition', String(goal?.description))
    // The illegal name was skipped rather than registered.
    check(!list.some(entry => entry.name.includes('发布')), 'the non-ASCII file was skipped')
    check(dsh.stderr().includes('is a built-in command and is never overridden'), 'the skip was reported', '')
  })

  it('submits the expanded body into the session log', async () => {
    const check = createCheck()
    const execution = await rpc('commands/execute', {
      agentId: sessionId,
      line: '/hello 世界',
      submittedAttachments: [],
    })
    check(execution.ok, 'the command executed', JSON.stringify(execution.error))
    const result = (execution.value as { result?: { kind?: string; text?: string } } | undefined)?.result
    check(result?.kind === 'success', 'the handler reported success', JSON.stringify(result))

    // The substantive check: the expanded text is in the durable session log.
    // Persistence drains at checkpoints rather than at `followup`, so the read
    // has to wait for it instead of assuming the append is already on disk.
    const log = await waitForLog(text => text.includes('Please greet 世界'), 'the expanded body to be persisted')
  }, 60_000)

  it('reports its findings through /prompts', async () => {
    const check = createCheck()
    const execution = await rpc('commands/execute', {
      agentId: sessionId,
      line: '/prompts',
      submittedAttachments: [],
    })
    const text = (execution.value as { result?: { text?: string } } | undefined)?.result?.text ?? ''
    check(text.includes('/hello'), 'it lists the project command', text.slice(0, 200))
    check(text.includes('Skipped'), 'it names the skipped files')
  })

  it('picks up a newly added file without a restart', async () => {
    const check = createCheck()
    await writeFile(join(repo, '.agents', 'commands', 'added-later.md'), '---\ndescription: appeared afterwards\n---\nLate body.\n', 'utf8')
    const names = await waitForCatalog(list => list.includes('added-later'), 'the added file to be discovered')
    check(names.includes('added-later'), 'the new command appeared', JSON.stringify(names))

    // Removing it must retract the command again.
    await rm(join(repo, '.agents', 'commands', 'added-later.md'))
    const after = await waitForCatalog(list => !list.includes('added-later'), 'the removed file to be forgotten')
    check(!after.includes('added-later'), 'the removed command disappeared')
  }, 60_000)

  it('leaves the plugin active when the project has no .agents directory', async () => {
    const check = createCheck()
    const bare = join(work, 'bare')
    await mkdir(bare, { recursive: true })
    const created = await rpc('session/create', { request: { cwd: bare } })
    const bareSession = (created.value as { sessionId?: string } | undefined)?.sessionId ?? ''
    check(bareSession !== '', 'created a session outside any .agents directory')

    const names = await waitForCatalog(
      list => list.includes('global'),
      'the user-level command to reach the bare session',
      bareSession,
    )
    check(names.includes('prompts'), 'the built-ins are still registered for it', JSON.stringify(names))
    check(names.includes('global'), 'a user-level command still applies to it')
    // The plugin's own command is the reason this case exists: with no .agents
    // directory anywhere, /review still has to be there.
    check(names.includes('review'), 'the built-in /review is available without any .agents directory')
    check(!names.includes('hello'), 'the other project’s command does not leak into it')

    const result = await rpc('commands/list', { agentId: bareSession })
    const list = (result.value ?? []) as Array<{ name: string; description: string }>
    const review = list.find(entry => entry.name === 'review')
    check(
      review?.description === '审查代码改动，给出可执行的反馈',
      'it falls back to the shipped description, not the other project’s override',
      String(review?.description),
    )
  }, 60_000)

  /** Poll the durable log until it satisfies a predicate. */
  async function waitForLog(predicate: (text: string) => boolean, label: string): Promise<string> {
    const deadline = Date.now() + 30_000
    let text = ''
    while (Date.now() < deadline) {
      text = await sessionText()
      if (predicate(text)) return text
      await delay(250)
    }
    throw new Error(`timed out waiting for ${label}; log held ${String(text.length)} bytes`)
  }

  /**
   * Read and decompress every session log under the isolated DSH home.
   *
   * The harness writes `session.v4.jsonl.zstd`, so grepping the raw bytes would
   * silently find nothing; zstd is available in Node itself.
   */
  async function sessionText(): Promise<string> {
    const root = join(dsh.home, 'sessions')
    let entries: string[]
    try {
      entries = await readdir(root, { recursive: true })
    } catch {
      return ''
    }
    let text = ''
    for (const entry of entries) {
      if (!entry.endsWith('.jsonl') && !entry.endsWith('.jsonl.zstd')) continue
      try {
        const bytes = await readFile(join(root, entry))
        text += entry.endsWith('.zstd') ? zstdDecompressSync(bytes).toString('utf8') : bytes.toString('utf8')
      } catch {
        // A log being written between readdir and read is simply skipped.
      }
    }
    return text
  }
})
