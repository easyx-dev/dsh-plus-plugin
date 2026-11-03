/**
 * Credential proxy listener, end to end against a fake DSH.
 *
 * These assertions are the whole reason the credential lives on the target
 * machine: a request arriving from frpc must reach DSH **with** the session
 * cookie and the browser-facing Host, and the browser must never receive a
 * Set-Cookie carrying that credential.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { listenLocalDshProxy } from '../../packages/remote/src/local-dsh-proxy.ts'

/** What the fake DSH observed on the last request. */
interface Seen {
  host: string | undefined
  cookie: string | undefined
  path: string | undefined
}

/**
 * A fake DSH that mints a session on `?token=` and requires it afterwards.
 *
 * Mirrors the real contract: the cookie name hashes the authority, and the
 * cookie is only issued by the token first-visit path.
 */
async function startFakeDsh(): Promise<{
  port: number
  seen: Seen[]
  close: () => Promise<void>
}> {
  const seen: Seen[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host
    const cookie = req.headers.cookie
    seen.push({ host, cookie, path: req.url })

    if ((req.url ?? '').includes('token=good-token')) {
      res.writeHead(303, { location: '/', 'set-cookie': 'dsh-auth-test=sess; Path=/; HttpOnly' })
      res.end()
      return
    }
    const authed = (cookie ?? '').split(';').some((c) => c.trim() === 'dsh-auth-test=sess')
    res.writeHead(authed ? 200 : 401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ authed }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return {
    port,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

describe('listenLocalDshProxy', () => {
  it('injects the session cookie and presents the browser authority', async () => {
    const dsh = await startFakeDsh()
    cleanups.push(dsh.close)

    const handle = await listenLocalDshProxy({
      port: dsh.port,
      listenPort: 0,
      authority: 'relay.example.com',
      launchToken: () => 'good-token',
      report: () => undefined,
    })
    cleanups.push(handle.close)

    const response = await fetch(`http://127.0.0.1:${String(handle.port)}/api/x`)
    expect(response.status).toBe(200)

    // DSH saw the browser authority, not the loopback address frpc dialed.
    const last = dsh.seen.at(-1)
    expect(last?.host).toBe('relay.example.com')
    expect(last?.cookie).toBe('dsh-auth-test=sess')
  })

  it('never lets the DSH credential reach the caller', async () => {
    const dsh = await startFakeDsh()
    cleanups.push(dsh.close)

    const handle = await listenLocalDshProxy({
      port: dsh.port,
      listenPort: 0,
      authority: 'relay.example.com',
      launchToken: () => 'good-token',
      report: () => undefined,
    })
    cleanups.push(handle.close)

    const response = await fetch(`http://127.0.0.1:${String(handle.port)}/api/x`)
    expect(response.headers.getSetCookie().some((c) => c.startsWith('dsh-auth-'))).toBe(false)
  })

  it('drops a cookie the caller tries to smuggle in', async () => {
    const dsh = await startFakeDsh()
    cleanups.push(dsh.close)

    const handle = await listenLocalDshProxy({
      port: dsh.port,
      listenPort: 0,
      authority: 'relay.example.com',
      launchToken: () => 'good-token',
      report: () => undefined,
    })
    cleanups.push(handle.close)

    await fetch(`http://127.0.0.1:${String(handle.port)}/api/x`, {
      headers: { cookie: 'attacker=1' },
    })
    // The only cookie DSH sees is the one this machine minted.
    expect(dsh.seen.at(-1)?.cookie).toBe('dsh-auth-test=sess')
  })
})
