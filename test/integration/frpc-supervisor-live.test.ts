/**
 * frpc supervisor live test: start a real frpc against a real frps and assert
 * that the proxy actually serves traffic.
 *
 * Unit tests cover config writing and binary resolution; this one exists because
 * the failure that matters most — "frpc starts but the proxy never comes up" —
 * is invisible to every in-process assertion.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FrpcSupervisor } from '../../packages/remote/src/frpc-supervisor.ts'

/** Locate a local frp build produced by the sandbox probe, if present. */
function localFrpDir(): string | undefined {
  const base = '/tmp/frptest'
  if (!existsSync(base)) return undefined
  const { readdirSync } = require('node:fs') as typeof import('node:fs')
  const hit = readdirSync(base).find((name) => name.startsWith('frp_') && name.includes('darwin'))
  return hit === undefined ? undefined : join(base, hit)
}

const frpDir = localFrpDir()
const canRun = frpDir !== undefined && existsSync(join(frpDir, 'frpc'))

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

describe.skipIf(!canRun)('FrpcSupervisor (live)', () => {
  it('starts frpc and the proxy serves traffic', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'frpc-live-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    // Upstream: a trivial HTTP server standing in for DSH.
    const upstream = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, host: req.headers.host }))
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => upstream.close(() => resolve())))
    const upstreamPort = (upstream.address() as { port: number }).port

    // frps needs a real file: feeding it through stdin is unreliable because it
    // re-reads the path at startup and /dev/stdin is not seekable.
    const frpsConfig = join(dir, 'frps.toml')
    await writeFile(
      frpsConfig,
      [
        'bindAddr = "127.0.0.1"',
        'bindPort = 7100',
        'proxyBindAddr = "127.0.0.1"',
        'vhostHTTPPort = 7101',
        'auth.method = "token"',
        'auth.token = "live-token"',
        'allowPorts = []',
      ].join('\n'),
    )
    const frps = spawn(join(frpDir ?? '', 'frps'), ['-c', frpsConfig], { stdio: 'ignore' })
    cleanups.push(() => {
      frps.kill()
    })
    await new Promise((resolve) => setTimeout(resolve, 1_500))

    const configText = [
      'serverAddr = "127.0.0.1"',
      'serverPort = 7100',
      'auth.token = "live-token"',
      'loginFailExit = false',
      '[[proxies]]',
      'name = "live"',
      'type = "http"',
      'localIP = "127.0.0.1"',
      `localPort = ${String(upstreamPort)}`,
      'customDomains = ["live.relay-internal"]',
    ].join('\n')

    const supervisor = new FrpcSupervisor({
      binary: join(frpDir ?? '', 'frpc'),
      dir,
      configText,
      report: () => undefined,
    })
    cleanups.push(() => supervisor.dispose())
    await supervisor.start()

    // The probe must use node:http, not fetch: undici ignores a custom `Host`
    // header and recomputes it from the URL, so frps would never route to the
    // proxy. That is the same trap the relay adapter hit — here it would make
    // the test fail for a reason that has nothing to do with the supervisor.
    const probe = (): Promise<number> =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          { host: '127.0.0.1', port: 7101, path: '/probe', headers: { host: 'live.relay-internal' } },
          (res) => {
            res.resume()
            resolve(res.statusCode ?? 0)
          },
        )
        req.on('error', reject)
        req.end()
      })

    // frpc needs a moment to register the proxy with frps.
    let served = false
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      try {
        if ((await probe()) === 200) {
          served = true
          break
        }
      } catch {
        // frps not listening yet.
      }
    }
    expect(served).toBe(true)
    expect(supervisor.getState().phase).toBe('running')
  }, 30_000)
})
