import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

function run(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'ignore' })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(command + ' exited ' + String(code)))))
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
    '      config:',
    '        gitEnabled: true',
    '',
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

  const fixture = join(home, 'repo')
  mkdirSync(fixture, { recursive: true })
  await run('git', ['init', '--quiet', '--initial-branch=main', '.'], fixture)
  await run('git', ['config', 'user.email', 'e2e@example.com'], fixture)
  await run('git', ['config', 'user.name', 'e2e'], fixture)
  writeFileSync(join(fixture, 'README.md'), 'one\n')
  await run('git', ['add', '-A'], fixture)
  await run('git', ['commit', '--quiet', '-m', 'init'], fixture)
  writeFileSync(join(fixture, 'README.md'), 'one\ntwo\n')

  const base = 'http://127.0.0.1:' + String(port)
  const exchange = await fetch(base + '/?token=' + encodeURIComponent(token), { redirect: 'manual' })
  const cookie = (exchange.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  const created = await fetch(base + '/api/session/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: 'e2e-setup',
      method: 'session/create',
      payload: { args: { request: { cwd: fixture } } },
    }),
  })
  const createdBody = (await created.json()) as { result?: { value?: { sessionId?: string } } }
  const sessionId = createdBody.result?.value?.sessionId ?? ''

  writeFileSync(join(repoRoot, 'test/e2e/.state.json'), JSON.stringify({ port, token, home, fixture, sessionId }, null, 2))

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
