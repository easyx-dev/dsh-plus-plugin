/**
 * Relay URL normalization: the settings panel's single input is used both as an
 * HTTP base (device-code binding) and as the WebSocket endpoint (dialing).
 * Typing the site root must therefore work.
 */
import { describe, expect, it } from 'vitest'
import { assertRelayUrl, relayHttpBase, relayTunnelUrl } from '../../packages/remote/src/bind.js'

describe('relayHttpBase', () => {
  it('maps ws(s) to http(s) and drops trailing slashes', () => {
    expect(relayHttpBase('wss://relay.example/tunnel')).toBe('https://relay.example/tunnel')
    expect(relayHttpBase('http://127.0.0.1:7788/')).toBe('http://127.0.0.1:7788')
  })

  it('keeps a stored tunnel endpoint path, so callers must resolve, not concatenate', () => {
    // The base deliberately keeps `/tunnel` (the settings panel stores the
    // endpoint the operator typed). Every caller therefore has to build its URL
    // with `new URL('/api/...', base)`; `base + '/api/...'` would address
    // `/tunnel/api/...` and 404. This test pins the base's behaviour so that
    // contract is not "fixed" by mangling the path here.
    const base = relayHttpBase('wss://relay.example/tunnel')
    expect(new URL('/api/tunnel/frp/config', base).href).toBe('https://relay.example/api/tunnel/frp/config')
  })
})

describe('relayTunnelUrl', () => {
  it('keeps a full tunnel endpoint unchanged', () => {
    expect(relayTunnelUrl('ws://127.0.0.1:7788/tunnel')).toBe('ws://127.0.0.1:7788/tunnel')
    expect(relayTunnelUrl('wss://relay.example/tunnel')).toBe('wss://relay.example/tunnel')
  })

  it('converts an http(s) site root into the tunnel endpoint', () => {
    expect(relayTunnelUrl('http://127.0.0.1:7788')).toBe('ws://127.0.0.1:7788/tunnel')
    expect(relayTunnelUrl('https://relay.example/')).toBe('wss://relay.example/tunnel')
  })

  it('converts scheme without inventing a path when one is already given', () => {
    expect(relayTunnelUrl('http://relay.example/tunnel')).toBe('ws://relay.example/tunnel')
  })

  it('drops a hash fragment', () => {
    expect(relayTunnelUrl('ws://relay.example/tunnel#frag')).toBe('ws://relay.example/tunnel')
  })

  it('returns an unparseable value unchanged so the dial error names it', () => {
    expect(relayTunnelUrl('relay.example.com')).toBe('relay.example.com')
  })
})

describe('assertRelayUrl', () => {
  it('accepts every scheme the tunnel can use, and trims blanks', () => {
    expect(assertRelayUrl('  https://relay.example  ')).toBe('https://relay.example')
    expect(assertRelayUrl('wss://relay.example/tunnel')).toBe('wss://relay.example/tunnel')
    // 本地开发就是把 relay 跑在 loopback 上，必须放行。
    expect(assertRelayUrl('http://127.0.0.1:7788')).toBe('http://127.0.0.1:7788')
  })

  it('rejects a value that is not an absolute URL', () => {
    expect(() => assertRelayUrl('relay.example.com')).toThrow(/not an absolute URL/u)
  })

  it('rejects schemes that cannot carry the bind flow', () => {
    // 用子串断言而不是正则：消息里本来就有括号，正则要再转义一层，容易写错。
    const refused = 'must use http(s) or ws(s)'
    expect(() => assertRelayUrl('file:///etc/passwd')).toThrow(refused)
    expect(() => assertRelayUrl('ftp://relay.example')).toThrow(refused)
  })

  it('rejects a URL that embeds credentials', () => {
    expect(() => assertRelayUrl('https://user:secret@relay.example')).toThrow(/must not embed credentials/u)
  })
})
