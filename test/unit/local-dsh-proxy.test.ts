/**
 * Local DSH proxy tests: credential caching, the Host trap, and 401 handling.
 *
 * These guard the property that makes the target-side holder worthwhile: the
 * relay never sees a DSH credential, and the exchange binds to the authority the
 * browser actually uses.
 */

import { describe, expect, it } from 'vitest'
import {
  cookieFromHeaders,
  LocalDshProxy,
} from '../../packages/remote/src/local-dsh-proxy.ts'

/**
 * A fake `http.request` that records calls and replies with one response.
 *
 * Mirrors the real contract the proxy relies on: the response arrives through
 * `req.on('response', ...)`, not as a callback argument. Getting that wrong in
 * the stub would make every exchange look like a missing cookie.
 */
function fakeRequest(reply: {
  status?: number
  headers?: Record<string, string | string[]>
  body?: string
}) {
  const calls: { path: string; headers: Record<string, string> }[] = []
  const fn = ((options: { path: string; headers: Record<string, string> }) => {
    calls.push({ path: options.path, headers: options.headers })
    const handlers: Record<string, (arg?: unknown) => void> = {}
    const req = {
      on: (event: string, handler: (arg?: unknown) => void) => {
        handlers[event] = handler
        return req
      },
      write: () => undefined,
      end: () => {
        const res = {
          statusCode: reply.status ?? 303,
          headers: reply.headers ?? {},
          on: (event: string, handler: (arg?: unknown) => void) => {
            if (event === 'data') handler(Buffer.from(reply.body ?? ''))
            if (event === 'end') handler()
            return undefined
          },
        }
        handlers.response?.(res)
      },
    }
    return req
  }) as never
  return { fn, calls }
}
describe('cookieFromHeaders', () => {
  it('picks the dsh-auth cookie out of a list', () => {
    expect(cookieFromHeaders({ 'set-cookie': ['other=1; Path=/', 'dsh-auth-a=b; Path=/'] })).toBe(
      'dsh-auth-a=b',
    )
  })

  it('accepts a single string header', () => {
    expect(cookieFromHeaders({ 'set-cookie': 'dsh-auth-a=b; Path=/' })).toBe('dsh-auth-a=b')
  })

  it('returns undefined when there is no dsh-auth cookie', () => {
    expect(cookieFromHeaders({})).toBeUndefined()
    expect(cookieFromHeaders({ 'set-cookie': 'other=1' })).toBeUndefined()
  })
})

describe('LocalDshProxy', () => {
  it('returns undefined when no launch token is available', async () => {
    const { fn, calls } = fakeRequest({})
    const proxy = new LocalDshProxy({
      port: 3001,
      authority: 'relay.example.com',
      launchToken: () => '',
      report: () => undefined,
      request: fn,
    })
    expect(await proxy.cookie()).toBeUndefined()
    expect(calls).toHaveLength(0)
  })

  it('exchanges the token with the browser authority as Host', async () => {
    const { fn, calls } = fakeRequest({
      status: 303,
      headers: { 'set-cookie': 'dsh-auth-xyz=sess; Path=/; HttpOnly' },
    })
    const proxy = new LocalDshProxy({
      port: 3001,
      authority: 'relay.example.com',
      launchToken: () => 'tok-1',
      report: () => undefined,
      request: fn,
    })
    expect(await proxy.cookie()).toBe('dsh-auth-xyz=sess')
    expect(calls).toHaveLength(1)
    // The Host trap: the exchange must carry the authority, not 127.0.0.1.
    expect(calls[0]?.headers.host).toBe('relay.example.com')
    expect(calls[0]?.path).toContain('token=tok-1')
  })

  it('caches the cookie for the same token', async () => {
    const { fn, calls } = fakeRequest({
      headers: { 'set-cookie': 'dsh-auth-xyz=sess; Path=/' },
    })
    const proxy = new LocalDshProxy({
      port: 3001,
      authority: 'relay.example.com',
      launchToken: () => 'tok-1',
      report: () => undefined,
      request: fn,
    })
    await proxy.cookie()
    await proxy.cookie()
    expect(calls).toHaveLength(1)
  })
  it('re-exchanges when the token changes', async () => {
    let token = 'tok-1'
    const { fn, calls } = fakeRequest({
      headers: { 'set-cookie': 'dsh-auth-xyz=sess; Path=/' },
    })
    const proxy = new LocalDshProxy({
      port: 3001,
      authority: 'relay.example.com',
      launchToken: () => token,
      report: () => undefined,
      request: fn,
    })
    await proxy.cookie()
    token = 'tok-2'
    await proxy.cookie()
    expect(calls).toHaveLength(2)
    expect(calls[1]?.path).toContain('token=tok-2')
  })

  it('deduplicates concurrent exchanges', async () => {
    const { fn, calls } = fakeRequest({
      headers: { 'set-cookie': 'dsh-auth-xyz=sess; Path=/' },
    })
    const proxy = new LocalDshProxy({
      port: 3001,
      authority: 'relay.example.com',
      launchToken: () => 'tok-1',
      report: () => undefined,
      request: fn,
    })
    const [a, b] = await Promise.all([proxy.cookie(), proxy.cookie()])
    expect(a).toBe(b)
    expect(calls).toHaveLength(1)
  })

  it('renew is suppressed inside the cooldown window', async () => {
    const { fn } = fakeRequest({ headers: { 'set-cookie': 'dsh-auth-xyz=sess; Path=/' } })
    // Start well past the initial lastRenewAt (0) so the first renew is not
    // mistaken for a cooldown hit — that is the intended "first 401 recovers" path.
    let clock = 60_000
    const proxy = new LocalDshProxy({
      port: 3001,
      authority: 'relay.example.com',
      launchToken: () => 'tok-1',
      report: () => undefined,
      request: fn,
      now: () => clock,
    })
    expect(await proxy.renew()).toBe('dsh-auth-xyz=sess')
    clock += 1_000
    expect(await proxy.renew()).toBeUndefined()
    clock += 10_000
    expect(await proxy.renew()).toBe('dsh-auth-xyz=sess')
  })

  it('reports when the exchange carries no dsh-auth cookie', async () => {
    const messages: string[] = []
    const { fn } = fakeRequest({ headers: {} })
    const proxy = new LocalDshProxy({
      port: 3001,
      authority: 'relay.example.com',
      launchToken: () => 'tok-1',
      report: (m) => messages.push(m),
      request: fn,
    })
    expect(await proxy.cookie()).toBeUndefined()
    expect(messages.some((m) => m.includes('no dsh-auth cookie'))).toBe(true)
  })
})