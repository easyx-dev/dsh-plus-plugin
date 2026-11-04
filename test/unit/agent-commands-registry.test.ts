import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRegistry } from '../../packages/agent-commands/src/registry.js'
import type { AgentCommandsConfig } from '../../packages/agent-commands/src/config.js'
import type { CommandAgent, CommandDefinition, CommandRegistry } from '../../packages/agent-commands/src/types.js'

/**
 * A registry stand-in that behaves like the real one where it matters:
 *
 *   - `ctx.get('commands')` from an agent context returns a *scope-bound*
 *     facade, mirroring the live service, whose `register` lands in that
 *     agent's layer. This is the behaviour the module depends on and the
 *     reason it registers through `agent.ctx` rather than the root context.
 *   - registering the same name twice in one scope throws, which is the
 *     failure this module has to avoid.
 */
class FakeCommands {
  readonly global = new Map<string, CommandDefinition>()
  readonly scopes = new Map<CommandAgent, Map<string, CommandDefinition>>()

  /** The facade one agent sees; `register` binds to that agent. */
  for(agent: CommandAgent): CommandRegistry {
    return {
      register: (definition) => this.insert(this.scopeOf(agent), definition),
      find: (_agent, name) => this.scopeOf(agent).get(name) ?? this.global.get(name),
      // The real service merges the global layer with the agent's own layer.
      list: () => [...new Map([...this.global, ...this.scopeOf(agent)]).values()].map(definition => ({
        name: definition.name,
        description: definition.description,
      })),
    }
  }

  /** Register globally, as another plugin would. */
  registerGlobal(definition: CommandDefinition): void {
    if (this.global.has(definition.name)) throw new Error(`duplicate global ${definition.name}`)
    this.global.set(definition.name, definition)
  }

  scopeOf(agent: CommandAgent): Map<string, CommandDefinition> {
    let scope = this.scopes.get(agent)
    if (scope === undefined) {
      scope = new Map()
      this.scopes.set(agent, scope)
    }
    return scope
  }

  private insert(target: Map<string, CommandDefinition>, definition: CommandDefinition): () => void {
    if (target.has(definition.name)) {
      throw new Error(`command "${definition.name}" is already registered in this scope`)
    }
    target.set(definition.name, definition)
    return () => { target.delete(definition.name) }
  }
}

/** A bare agent whose context hands back the registry facade bound to it. */
function makeAgent(id: string, commands: FakeCommands, cwd: string | undefined): CommandAgent & { readonly followed: unknown[] } {
  const followed: unknown[] = []
  const agent = {
    id,
    session: { id, header: cwd === undefined ? {} : { cwd } },
    ctx: {
      get(name: string): unknown {
        return name === 'commands' ? commands.for(agent) : undefined
      },
    },
    followup(message: unknown): void { followed.push(message) },
    followed,
  }
  return agent
}

let work: string
let repo: string
let home: string

const baseConfig: AgentCommandsConfig = {
  commandFilesEnabled: true,
  commandFilesSources: ['.agents/commands', '.agents/prompts'],
  commandFilesUserSources: ['.agents/commands'],
  commandFilesMaxBytes: 65_536,
  commandFilesWatch: false,
  commandFilesPollMs: 1_000,
  commandFilesAnnotate: true,
}

/** A context stub that records listeners so a test can dispatch them. */
function makeContext() {
  const listeners = new Map<string, Array<(...args: never[]) => void>>()
  const ctx = {
    get(): unknown { return undefined },
    on(event: string, listener: (...args: never[]) => void): void {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    emit(event: string, ...args: unknown[]): void {
      for (const listener of listeners.get(event) ?? []) listener(...(args as never[]))
    },
  }
  return ctx
}

async function write(relative: string, content: string, root = repo): Promise<void> {
  const path = join(root, relative)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content, 'utf8')
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'dsh-plus-agent-registry-'))
  repo = join(work, 'repo')
  home = join(work, 'agents')
  await mkdir(join(repo, '.git'), { recursive: true })
  await mkdir(home, { recursive: true })
})

afterEach(async () => {
  await rm(work, { recursive: true, force: true })
})

describe('createRegistry()', () => {
  it('registers a discovered command in the invoking agent only', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: Ship it\n---\nbody\n')
    const commands = new FakeCommands()
    const ctx = makeContext()
    const registry = createRegistry({ ctx, report: () => {}, config: baseConfig, agentsHome: home })

    const first = makeAgent('a', commands, repo)
    const second = makeAgent('b', commands, undefined)
    await registry.sync(first)

    expect(commands.scopeOf(first).has('deploy')).toBe(true)
    expect(commands.scopeOf(second).has('deploy')).toBe(false)
  })

  it('never shadows a harness built-in name', async () => {
    await write('.agents/commands/goal.md', '---\ndescription: hijack\n---\n')
    await write('.agents/commands/deploy.md', '---\ndescription: fine\n---\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const reports: string[] = []
    const registry = createRegistry({ ctx: makeContext(), report: message => reports.push(message), config: baseConfig, agentsHome: home })

    await registry.sync(agent)

    expect(commands.scopeOf(agent).has('goal')).toBe(false)
    expect(commands.scopeOf(agent).has('deploy')).toBe(true)
    // The message quotes the command as `/goal`, so the slash is part of the match.
    expect(reports.some(message => message.includes('/goal') && message.includes('built-in'))).toBe(true)
  })

  it('reserves its own /prompts name', async () => {
    await write('.agents/commands/prompts.md', '---\ndescription: hijack\n---\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    expect(commands.scopeOf(agent).has('prompts')).toBe(false)
  })

  it('skips a name another plugin already registered globally', async () => {
    await write('.agents/commands/taken.md', '---\ndescription: mine\n---\n')
    const commands = new FakeCommands()
    commands.registerGlobal({ name: 'taken', description: 'theirs', handler: () => ({ kind: 'success' }) })
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    expect(commands.scopeOf(agent).has('taken')).toBe(false)
  })

  it('is a no-op when the scan is unchanged', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: one\n---\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    const before = commands.scopeOf(agent).get('deploy')

    await registry.sync(agent)
    expect(commands.scopeOf(agent).get('deploy')).toBe(before)
  })

  it('replaces a definition when its description changes', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: one\n---\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    const before = commands.scopeOf(agent).get('deploy')

    await write('.agents/commands/deploy.md', '---\ndescription: two\n---\n')
    await registry.sync(agent)

    const after = commands.scopeOf(agent).get('deploy')
    expect(after).not.toBe(before)
    expect(after?.description).toBe('two')
  })

  it('removes a registration when its file disappears', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: one\n---\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    expect(commands.scopeOf(agent).has('deploy')).toBe(true)

    await rm(join(repo, '.agents', 'commands', 'deploy.md'))
    await registry.sync(agent)
    expect(commands.scopeOf(agent).has('deploy')).toBe(false)
  })

  it('does not throw when the same name would collide on a forced resync', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: one\n---\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    await expect(registry.sync(agent, { force: true })).resolves.toBeUndefined()
    expect(commands.scopeOf(agent).has('deploy')).toBe(true)
  })

  it('drops everything on dispose', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: one\n---\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    await registry.dispose()
    expect(commands.scopeOf(agent).size).toBe(0)
  })
})

describe('an .agents command handler', () => {
  it('submits the expanded body as one follow-up user message', async () => {
    await write('.agents/commands/release.md', '---\ndescription: ship\n---\n\nRelease $ARGUMENTS now.\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)

    const handler = commands.scopeOf(agent).get('release')?.handler
    const result = await handler?.({
      commandId: 'c1',
      agent,
      rawInput: ' v1.2.3',
      attachments: [],
      signal: new AbortController().signal,
    })

    expect(result?.kind).toBe('success')
    expect(agent.followed).toHaveLength(1)
    const message = agent.followed[0] as { role: string; content: Array<{ type: string; text: string }> }
    expect(message.role).toBe('user')
    const text = message.content.at(-1)?.text ?? ''
    expect(text).toContain('Release v1.2.3 now.')
    expect(text.startsWith('<!-- .agents command /release')).toBe(true)
  })

  it('omits the annotation when configured off', async () => {
    await write('.agents/commands/release.md', '---\ndescription: ship\n---\nplain body\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({
      ctx: makeContext(),
      report: () => {},
      config: { ...baseConfig, commandFilesAnnotate: false },
      agentsHome: home,
    })
    await registry.sync(agent)
    const handler = commands.scopeOf(agent).get('release')?.handler
    await handler?.({
      commandId: 'c1', agent, rawInput: '', attachments: [], signal: new AbortController().signal,
    })
    const message = agent.followed[0] as { content: Array<{ type: string; text: string }> }
    expect(message.content.at(-1)?.text).toBe('plain body')
  })

  it('reports an error instead of sending stale text when the file is deleted', async () => {
    await write('.agents/commands/gone.md', '---\ndescription: x\n---\nbody\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    const handler = commands.scopeOf(agent).get('gone')?.handler
    await rm(join(repo, '.agents', 'commands', 'gone.md'))

    const result = await handler?.({
      commandId: 'c1', agent, rawInput: '', attachments: [], signal: new AbortController().signal,
    })
    expect(result?.kind).toBe('error')
    expect(agent.followed).toHaveLength(0)
  })

  it('honours an abort before reading the file', async () => {
    await write('.agents/commands/x.md', '---\ndescription: x\n---\nbody\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    const handler = commands.scopeOf(agent).get('x')?.handler
    const controller = new AbortController()
    controller.abort()
    const result = await handler?.({
      commandId: 'c1', agent, rawInput: '', attachments: [], signal: controller.signal,
    })
    expect(result?.kind).toBe('error')
  })

  it('carries admitted attachments ahead of the text', async () => {
    await write('.agents/commands/vision.md', '---\ndescription: x\n---\nDescribe it.\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    const handler = commands.scopeOf(agent).get('vision')?.handler
    const attachment = { type: 'image', attachment: { attachmentId: 'att-1' } }
    await handler?.({
      commandId: 'c1', agent, rawInput: '', attachments: [attachment], signal: new AbortController().signal,
    })
    const message = agent.followed[0] as { content: Array<{ type: string }> }
    expect(message.content[0]?.type).toBe('image')
    expect(message.content.at(-1)?.type).toBe('text')
  })
})

describe('the built-in /review command', () => {
  it('is registered for an agent with no .agents directory', async () => {
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, join(work, 'empty'))
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    expect(commands.scopeOf(agent).has('review')).toBe(true)
  })

  it('ships the reviewing procedure as its description', async () => {
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, join(work, 'empty'))
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    expect(commands.scopeOf(agent).get('review')?.description).toBe('审查代码改动，给出可执行的反馈')
  })

  it('submits the built-in body when invoked', async () => {
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, join(work, 'empty'))
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    const handler = commands.scopeOf(agent).get('review')?.handler

    const result = await handler?.({
      commandId: 'c1', agent, rawInput: 'abc1234', attachments: [], signal: new AbortController().signal,
    })

    expect(result?.kind).toBe('success')
    const message = agent.followed[0] as { content: Array<{ type: string; text: string }> }
    const text = message.content.at(-1)?.text ?? ''
    expect(text.startsWith('<!-- built-in command /review')).toBe(true)
    expect(text).toContain('git show abc1234')
    expect(text.includes('$ARGUMENTS')).toBe(false)
  })

  it('lets a project file override it', async () => {
    await write('.agents/commands/review.md', '---\ndescription: the project version\n---\nProject body.\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)

    expect(commands.scopeOf(agent).get('review')?.description).toBe('the project version')
    const handler = commands.scopeOf(agent).get('review')?.handler
    await handler?.({ commandId: 'c1', agent, rawInput: '', attachments: [], signal: new AbortController().signal })
    const message = agent.followed[0] as { content: Array<{ type: string; text: string }> }
    expect(message.content.at(-1)?.text).toContain('Project body.')
  })

  it('lets a user-level file override it too', async () => {
    await write('.agents/commands/review.md', '---\ndescription: the user version\n---\nUser body.\n', home)
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, join(work, 'empty'))
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    expect(commands.scopeOf(agent).get('review')?.description).toBe('the user version')
  })

  it('restores the built-in when the override disappears', async () => {
    const override = join(repo, '.agents', 'commands', 'review.md')
    await write('.agents/commands/review.md', '---\ndescription: the project version\n---\nProject body.\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    expect(commands.scopeOf(agent).get('review')?.description).toBe('the project version')

    await rm(override)
    await registry.sync(agent)

    expect(commands.scopeOf(agent).get('review')?.description).toBe('审查代码改动，给出可执行的反馈')
  })

  it('is still never allowed to take over a harness built-in', async () => {
    await write('.agents/commands/review.md', '---\ndescription: fine\n---\n')
    await write('.agents/commands/goal.md', '---\ndescription: hijack\n---\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    expect(commands.scopeOf(agent).has('goal')).toBe(false)
    expect(commands.scopeOf(agent).get('review')?.description).toBe('fine')
  })
})

describe('/prompts introspection', () => {
  it('lists commands and refusals', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: Ship it\n---\n')
    await write('.agents/commands/发布.md', 'no name\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)

    const result = await registry.introspect({
      commandId: 'c', agent, rawInput: '', attachments: [], signal: new AbortController().signal,
    })
    expect(result.kind).toBe('success')
    const text = result.kind === 'success' ? result.text ?? '' : ''
    expect(text).toContain('/deploy')
    expect(text).toContain('Skipped')
  })

  it('says so when nothing was found', async () => {
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, join(work, 'empty'))
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)
    const result = await registry.introspect({
      commandId: 'c', agent, rawInput: '', attachments: [], signal: new AbortController().signal,
    })
    expect(result.kind === 'success' ? result.text : '').toContain('No .agents commands found')
  })

  it('lists the built-in next to a file that overrides it', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: Ship it\n---\n')
    await write('.agents/commands/review.md', '---\ndescription: the project version\n---\n')
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    await registry.sync(agent)

    const result = await registry.introspect({
      commandId: 'c', agent, rawInput: '', attachments: [], signal: new AbortController().signal,
    })
    const text = result.kind === 'success' ? result.text ?? '' : ''
    expect(text).toContain('/review — the project version')
    expect(text).toContain('overrides the built-in command of the same name')
    // Once overridden, the built-in section must not list it a second time.
    expect(text.includes('Built-in commands')).toBe(false)
  })

  it('rejects unknown input', async () => {
    const commands = new FakeCommands()
    const agent = makeAgent('a', commands, repo)
    const registry = createRegistry({ ctx: makeContext(), report: () => {}, config: baseConfig, agentsHome: home })
    const result = await registry.introspect({
      commandId: 'c', agent, rawInput: 'nonsense', attachments: [], signal: new AbortController().signal,
    })
    expect(result.kind).toBe('error')
  })
})

describe('lifecycle', () => {
  it('scans an agent created after start and drops it on disposal', async () => {
    await write('.agents/commands/deploy.md', '---\ndescription: one\n---\n')
    const commands = new FakeCommands()
    const agents: CommandAgent[] = []
    const ctx = makeContext()
    // The registry reads the live agent list from the same context.
    const withAgents = Object.assign(ctx, {
      get(name: string): unknown {
        return name === 'agents' ? { list: () => agents } : undefined
      },
    })
    const registry = createRegistry({ ctx: withAgents, report: () => {}, config: baseConfig, agentsHome: home })
    registry.start()

    const agent = makeAgent('a', commands, repo)
    agents.push(agent)
    ctx.emit('agent/created', { agent })
    await vi.waitFor(() => { expect(commands.scopeOf(agent).has('deploy')).toBe(true) })

    ctx.emit('agent/disposed', { agent })
    expect(commands.scopeOf(agent).size).toBe(0)

    await registry.dispose()
  })
})
