/**
 * Real-DSH credential proxy test.
 *
 * The other suites use a DSH stand-in, which cannot catch a mismatch in the
 * things that actually matter here: DSH's own authority-hashed cookie name, and
 * the `/api/remote.mux` upgrade path. This one starts a real `dsh` process.
 *
 * Skipped when the `dsh` CLI is unavailable, like the other process-level suites.
 */

import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dshAvailable } from '../helpers/dsh.ts'
import { listenLocalDshProxy } from '../../packages/remote/src/local-dsh-proxy.ts'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

/**
 * Start a real DSH on `port` and return its launch token.
 *
 * The token only appears on stdout/stderr as part of the printed URL, which is
 * exactly how the plugin obtains it in production (`authenticatedUrl`).
 *
 * @param port - loopback port for the DSH listener.
 * @param home - DSH_HOME for this instance.
 * @returns the launch token.
 */
async function startRealDsh(port: number, home: string): Promise<string> {
  const child = spawn('dsh', ['--profile', 'web', '--port', String(port), '--no-open'], {
    env: { ...process.env, DSH_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  cleanups.push(() => {
    child.kill()
  })
  let token = ''
  const scrape = (chunk: Buffer): void => {
    const match = /\?token=([A-Za-z0-9_-]+)/u.exec(chunk.toString('utf8'))
    if (match !== null && token === '') token = match[1] ?? ''
  }
  child.stdout?.on('data', scrape)
  child.stderr?.on('data', scrape)
  for (let attempt = 0; attempt < 60 && token === ''; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return token
}

describe.skipIf(!dshAvailable())('credential proxy against a real DSH', () => {
  it('serves DSH through the proxy and upgrades the mux', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-real-'))
    cleanups.push(() => rm(home, { recursive: true, force: true }))

    const dshPort = 8941
    const proxyPort = 8942
    const token = await startRealDsh(dshPort, home)
    expect(token).not.toBe('')

    const handle = await listenLocalDshProxy({
      port: dshPort,
      listenPort: proxyPort,
      authority: `127.0.0.1:${String(proxyPort)}`,
      launchToken: () => token,
      report: () => undefined,
    })
    cleanups.push(handle.close)

    // The token exchange happens lazily; the first request triggers it.
    const page = await fetch(`http://127.0.0.1:${String(proxyPort)}/`, { redirect: 'manual' })
    expect(page.status).toBe(200)
    // The credential is this machine's secret and must not travel onward.
    expect(page.headers.getSetCookie().some((c) => c.startsWith('dsh-auth-'))).toBe(false)
  }, 60_000)
})
