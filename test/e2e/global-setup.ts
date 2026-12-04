import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const pluginEntry = join(repoRoot, 'dsh-plus/dist/index.js')

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const tick = () => {
      if (predicate()) return resolve()
      if (Date.now() > deadline) return reject(new Error('timeout'))
      setTimeout(tick, 100)
    }
    tick()
  })
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const home = mkdtempSync(join(tmpdir(), 'dsh-plus-e2e-'))
  const port = await freePort()
  const overlay = join(home, 'overlay.yml')
  writeFileSync(overlay, [
    '- insert:',
    '    - id: dsh-plus',
    "      name: '" + pluginEntry + "'",
  ].join('\n'))

  let out = ''
  let err = ''
  const child: ChildProcess = spawn('dsh', ['--profile', 'web', '--patch', overlay, '--no-open', '--port', String(port)], {
    env: { ...process.env, DSH_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString() })
  child.stderr?.on('data', (chunk: Buffer) => { err += chunk.toString() })
  try {
    await waitFor(() => out.includes('dsh web:'), 60_000)
  } catch {
    child.kill('SIGTERM')
    rmSync(home, { recursive: true, force: true })
    throw new Error('DSH did not start\n' + err)
  }
  const token = /token=([A-Za-z0-9_-]+)/.exec(out)?.[1] ?? ''

  // Only the port and the launch token are consumed (boot.spec.ts). The suite
  // used to seed a git repository and a session here for the removed Git panel;
  // both are gone with packages/git-diff (docs/04 §8), so neither is created.
  writeFileSync(join(repoRoot, 'test/e2e/.state.json'), JSON.stringify({ port, token }, null, 2))

  return async () => {
    child.kill('SIGTERM')
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
      setTimeout(resolve, 3_000)
    })
    rmSync(home, { recursive: true, force: true })
    rmSync(join(repoRoot, 'test/e2e/.state.json'), { force: true })
  }
}
