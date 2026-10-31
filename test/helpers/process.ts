import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { delay } from './time.js'

export interface RunningProcess {
  readonly child: ChildProcess
  readonly stdout: () => string
  readonly stderr: () => string
  readonly exited: boolean
  stop(): Promise<void>
}

/**
 * Spawn a child process and capture its output as text.
 *
 * `rejectOnError` turns a spawn failure (for example ENOENT for a missing
 * binary) into an immediate rejection instead of an opaque timeout later.
 */
export function startProcess(
  command: string,
  args: readonly string[],
  options: SpawnOptions & { rejectOnError?: boolean } = {},
): Promise<RunningProcess> {
  const { rejectOnError = true, ...spawnOptions } = options
  return new Promise((resolve, reject) => {
    let out = ''
    let err = ''
    let exited = false
    const child = spawn(command, [...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      ...spawnOptions,
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8')
    })
    child.once('error', (error) => {
      if (rejectOnError) reject(error)
    })
    child.once('exit', () => {
      exited = true
    })

    const running: RunningProcess = {
      child,
      stdout: () => out,
      stderr: () => err,
      get exited() {
        return exited
      },
      async stop() {
        if (!exited) {
          child.kill('SIGTERM')
          for (let i = 0; i < 50 && !exited; i += 1) await delay(100)
          if (!exited) child.kill('SIGKILL')
        }
        if (!exited) {
          await new Promise<void>((done) => child.once('exit', () => done()))
        }
      },
    }
    resolve(running)
  })
}

/** Run a process to completion and return its output; fail on a non-zero exit. */
export async function runProcess(
  command: string,
  args: readonly string[],
  options: SpawnOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  const running = await startProcess(command, args, options)
  await new Promise<void>((resolve, reject) => {
    if (running.exited) {
      resolve()
      return
    }
    running.child.once('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(' ')} exited with ${String(code)}\n${running.stderr()}`))
    })
  })
  return { stdout: running.stdout(), stderr: running.stderr() }
}
