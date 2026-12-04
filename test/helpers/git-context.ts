/**
 * 测试用的最小 plugin context。
 *
 * 只实现 git-diff 用到的三个能力：`ctx.subprocess`、`ctx.get('sessions')` 与
 * `ctx.connection.fetch.register`。subprocess 有两种模式：
 *
 *   - 不传 `handler`：真的 spawn git，环境按 `@deepseek-ai/dsh-subprocess`
 *     的 scrub 规则合并，用来验证 git 自身的环境与配置行为；
 *   - 传 `handler`：返回预先编排好的结果（返回 `undefined` 表示命令一直不结束），
 *     用来构造超时、超限输出等生产环境里难以稳定复现的输入。
 */

import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'

/** 一条编排好的命令结果。 */
export interface ScriptedResult {
  exitCode: number | null
  stdout?: string
  stderr?: string
  /** stdout 超过上限、丢了头部（只保留尾部）。 */
  truncated?: boolean
}

/**
 * 按 argv 给出一条命令结果。
 *
 * @returns 要结算的结果；`undefined` 表示命令一直不结束（由超时终止）。
 */
export type ScriptedHandler = (argv: readonly string[], cwd: string) => ScriptedResult | undefined

/** 一次读取收集输出。 */
interface ReadResult {
  text: string
  nextOffset: number
  lossy: boolean
}

/** subprocess 句柄里本模块用到的部分。 */
interface FakeHandle {
  readonly collected: {
    readonly stdout: { readFrom(offset: number): ReadResult }
    readonly stderr: { readFrom(offset: number): ReadResult }
  }
  readonly done: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>
  terminate(): void
  waitForExit(): Promise<boolean>
}

/** spawn 请求里本模块用到的部分。 */
interface LooseSpawnSpec {
  readonly argv: readonly string[]
  readonly cwd: string
  readonly stdio: {
    readonly stdout: { readonly maxBytes: number } | string
    readonly stderr: { readonly maxBytes: number } | string
  }
  readonly signal?: AbortSignal | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}

/** 一条注册到 fake connection 上的路由。 */
type RouteHandler = (request: Request) => Promise<Response>

/** 一个 fake context，以及它注册过的路由。 */
export interface FakeGitContext {
  readonly ctx: Context
  readonly routes: ReadonlyMap<string, RouteHandler>
}

/** 合并 ambient 环境与显式 overlay；`undefined` 是删除键的墓碑。 */
function childEnv(overlay: NodeJS.ProcessEnv | undefined): Record<string, string> {
  const env = scrubbedParentEnv()
  for (const [key, value] of Object.entries(overlay ?? {})) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return env
}

/** 一个收集流的字节上限。 */
function collectCap(mode: { readonly maxBytes: number } | string): number {
  return typeof mode === 'string' ? 8 * 1024 * 1024 : mode.maxBytes
}

/** 收集一个流；超过上限时只保留尾部，和真实 provider 的 tail 语义一致。 */
function collectorOf(maxBytes: number): { push(chunk: Buffer): void; read(): ReadResult } {
  const chunks: Buffer[] = []
  return {
    push(chunk) {
      chunks.push(chunk)
    },
    read() {
      const all = Buffer.concat(chunks)
      const lossy = all.length > maxBytes
      const kept = lossy ? all.subarray(all.length - maxBytes) : all
      return { text: kept.toString('utf8'), nextOffset: all.length, lossy }
    },
  }
}

/** 真的运行 git 的句柄。 */
function spawnReal(spec: LooseSpawnSpec): FakeHandle {
  const child = spawn(spec.argv[0] ?? 'git', spec.argv.slice(1), {
    cwd: spec.cwd,
    env: childEnv(spec.env),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const out = collectorOf(collectCap(spec.stdio.stdout))
  const err = collectorOf(collectCap(spec.stdio.stderr))
  child.stdout?.on('data', (chunk: Buffer) => out.push(chunk))
  child.stderr?.on('data', (chunk: Buffer) => err.push(chunk))
  const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('close', (exitCode, signal) => resolve({ exitCode, signal }))
    child.once('error', () => resolve({ exitCode: null, signal: null }))
  })
  const terminate = (): void => {
    child.kill('SIGKILL')
  }
  spec.signal?.addEventListener('abort', terminate, { once: true })
  return {
    collected: {
      stdout: { readFrom: () => out.read() },
      stderr: { readFrom: () => err.read() },
    },
    done,
    terminate,
    waitForExit: async () => true,
  }
}

/** 返回编排结果的句柄；`undefined` 结果会一直挂到 signal 中止。 */
function spawnScripted(spec: LooseSpawnSpec, handler: ScriptedHandler): FakeHandle {
  const result = handler(spec.argv, spec.cwd)
  const text = result?.stdout ?? ''
  const stderr = result?.stderr ?? ''
  const lossy = result?.truncated ?? false
  let settled = false
  let resolveDone: (value: { exitCode: number | null; signal: NodeJS.Signals | null }) => void = () => {}
  const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    resolveDone = resolve
  })
  const settle = (value: { exitCode: number | null; signal: NodeJS.Signals | null }): void => {
    if (settled) return
    settled = true
    resolveDone(value)
  }
  if (result !== undefined) {
    settle({ exitCode: result.exitCode, signal: null })
  } else if (spec.signal?.aborted === true) {
    settle({ exitCode: null, signal: null })
  } else {
    spec.signal?.addEventListener('abort', () => settle({ exitCode: null, signal: null }), { once: true })
  }
  const reader = (value: string) => ({
    readFrom: (_offset: number): ReadResult => ({ text: value, nextOffset: Buffer.byteLength(value), lossy }),
  })
  return {
    collected: { stdout: reader(text), stderr: reader(stderr) },
    done,
    terminate: () => {},
    waitForExit: async () => true,
  }
}

/**
 * 建一个 fake context。
 *
 * @param options - Session 的 cwd，以及可选的命令编排器。
 * @returns fake context 与它注册过的路由。
 */
export function createGitContext(
  options: { readonly cwd?: string; readonly handler?: ScriptedHandler } = {},
): FakeGitContext {
  const routes = new Map<string, RouteHandler>()
  const sessions = {
    get: (_id: string) =>
      options.cwd === undefined ? undefined : { header: { cwd: options.cwd } },
  }
  const subprocess = {
    resolveExecutable: async (): Promise<string> => 'git',
    spawn: (spec: LooseSpawnSpec): FakeHandle =>
      options.handler === undefined ? spawnReal(spec) : spawnScripted(spec, options.handler),
  }
  const ctx = {
    subprocess,
    get: (name: string) => (name === 'sessions' ? sessions : undefined),
    effect: (fn: () => unknown) => {
      fn()
      return () => {}
    },
    connection: {
      fetch: {
        register: (definition: { path: string; fetch: RouteHandler }) => {
          routes.set(definition.path, definition.fetch)
          return () => {
            routes.delete(definition.path)
          }
        },
      },
    },
  } as unknown as Context
  return { ctx, routes }
}
