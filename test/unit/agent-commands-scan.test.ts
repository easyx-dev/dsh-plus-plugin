import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveAgentsHome, resolveProjectRoot, scanCommandFiles, scanSignature } from '../../packages/agent-commands/src/scan.js'

let work: string
let repo: string
let home: string

const MAX_BYTES = 65_536

async function write(relative: string, content: string, root = repo): Promise<string> {
  const path = join(root, relative)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content, 'utf8')
  return path
}

function scan(overrides: { projectCwd?: string; projectSources?: string[]; userSources?: string[] } = {}) {
  return scanCommandFiles({
    projectCwd: overrides.projectCwd ?? repo,
    projectSources: overrides.projectSources ?? ['.agents/commands', '.agents/prompts'],
    agentsHome: home,
    userSources: overrides.userSources ?? ['.agents/commands', '.agents/prompts'],
    maxBytes: MAX_BYTES,
  })
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'dsh-plus-agent-commands-'))
  repo = join(work, 'repo')
  home = join(work, 'home', '.agents')
  await mkdir(repo, { recursive: true })
  await mkdir(home, { recursive: true })
  // Resolving a project root relies on `.git`; a directory is enough.
  await mkdir(join(repo, '.git'), { recursive: true })
})

afterEach(async () => {
  await rm(work, { recursive: true, force: true })
})

describe('resolveProjectRoot()', () => {
  it('finds the nearest ancestor holding .git', async () => {
    const deep = join(repo, 'packages', 'app', 'src')
    await mkdir(deep, { recursive: true })
    expect(await resolveProjectRoot(deep)).toBe(repo)
  })

  it('falls back to the working directory when no ancestor is a repository', async () => {
    const loose = join(work, 'loose')
    await mkdir(loose, { recursive: true })
    expect(await resolveProjectRoot(loose)).toBe(loose)
  })
})

describe('resolveAgentsHome()', () => {
  it('prefers the configured home', () => {
    expect(resolveAgentsHome('/srv/agents')).toBe('/srv/agents')
  })

  it('defaults to ~/.agents', () => {
    expect(resolveAgentsHome(undefined).endsWith('.agents')).toBe(true)
  })
})

describe('scanCommandFiles()', () => {
  it('discovers commands and prompts with their frontmatter', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: Ship a release\n---\nbody\n')
    await write('.agents/prompts/review.md', '# Review\n\nlook closely\n')
    const result = await scan()
    expect(result.commands.map(command => command.name)).toEqual(['deploy', 'review'])
    const deploy = result.commands.find(command => command.name === 'deploy')
    expect(deploy?.description).toBe('Ship a release')
    expect(deploy?.hint).toBe('[<arguments>]')
    expect(deploy?.origin.startsWith('project · ')).toBe(true)
  })

  it('falls back to a generated description and the file hint', async () => {
    await write('.agents/commands/ship.md', '---\nhint: <version>\n---\n')
    const command = (await scan()).commands.find(entry => entry.name === 'ship')
    expect(command?.hint).toBe('<version>')
    expect(command?.description.endsWith('ship.md')).toBe(true)
  })

  it('lets user-level commands load for every session', async () => {
    await write('.agents/commands/global.md', '---\ndescription: everywhere\n---\n', home)
    const result = await scan({ projectCwd: join(work, 'unrelated') })
    expect(result.commands.map(command => command.name)).toEqual(['global'])
    expect(result.commands[0]?.origin.startsWith('user · ')).toBe(true)
  })

  it('lets a project command shadow a user-level command of the same name', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: project wins\n---\n')
    await write('.agents/commands/deploy.md', '---\ndescription: user loses\n---\n', home)
    const result = await scan()
    expect(result.commands).toHaveLength(1)
    expect(result.commands[0]?.description).toBe('project wins')
    expect(result.skipped.some(entry => entry.reason.includes('already taken'))).toBe(true)
  })

  it('lets the earlier source win within one root', async () => {
    await write('.agents/commands/x.md', '---\ndescription: from commands\n---\n')
    await write('.agents/prompts/x.md', '---\ndescription: from prompts\n---\n')
    const result = await scan()
    expect(result.commands).toHaveLength(1)
    expect(result.commands[0]?.description).toBe('from commands')
  })

  it('skips files over the byte bound and non-text files', async () => {
    await write('.agents/commands/big.md', 'x'.repeat(MAX_BYTES + 1))
    await write('.agents/commands/binary.md', 'a\u0000b')
    await write('.agents/commands/fine.md', 'ok\n')
    const result = await scan()
    expect(result.commands.map(command => command.name)).toEqual(['fine'])
    expect(result.skipped.map(entry => entry.reason)).toEqual(
      expect.arrayContaining([expect.stringContaining('larger than'), 'not a UTF-8 text file']),
    )
  })

  it('walks nested directories and flattens their names', async () => {
    await write('.agents/commands/release/v1.md', '---\ndescription: v1\n---\n')
    expect((await scan()).commands.map(command => command.name)).toEqual(['release-v1'])
  })

  it('ignores hidden and build directories', async () => {
    await write('.agents/commands/.hidden/skip.md', '---\n---\n')
    await write('.agents/commands/node_modules/skip.md', '---\n---\n')
    await write('.agents/commands/keep.md', '---\n---\n')
    const result = await scan()
    expect(result.commands.map(command => command.name)).toEqual(['keep'])
  })

  it('reports an absent directory as absent rather than failing', async () => {
    const result = await scan({ projectCwd: join(work, 'no-such-dir') })
    expect(result.commands).toEqual([])
    // Neither the project nor the user root carries a source directory here.
    expect(result.directories).toEqual([])
  })

  it('lists only the source directories that exist', async () => {
    await mkdir(join(repo, '.agents', 'commands'), { recursive: true })
    const result = await scan()
    expect(result.directories).toEqual([join(repo, '.agents', 'commands')])
  })

  it('is deterministic across runs', async () => {
    for (const name of ['c', 'a', 'b']) await write(`.agents/commands/${name}.md`, '---\n---\n')
    const first = await scan()
    const second = await scan()
    expect(first.commands.map(command => command.name)).toEqual(['a', 'b', 'c'])
    expect(scanSignature(first)).toBe(scanSignature(second))
  })

  it('changes its signature when a description changes', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: one\n---\n')
    const before = scanSignature(await scan())
    await write('.agents/commands/deploy.md', '---\ndescription: two\n---\n')
    expect(scanSignature(await scan())).not.toBe(before)
  })

  it('keeps its signature when only a body changes', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: same\n---\nbody one\n')
    const before = scanSignature(await scan())
    await write('.agents/commands/deploy.md', '---\ndescription: same\n---\nbody two\n')
    expect(scanSignature(await scan())).toBe(before)
  })

  it('refuses a source that escapes its root', async () => {
    await mkdir(join(home, '.agents', 'commands'), { recursive: true })
    await mkdir(join(work, 'outside'), { recursive: true })
    await write('outside/leak.md', '---\ndescription: escaped\n---\n', work)
    const result = await scan({ projectSources: ['../outside'] })
    expect(result.commands).toEqual([])
    expect(result.directories).toEqual([join(home, '.agents', 'commands')])
  })
})
