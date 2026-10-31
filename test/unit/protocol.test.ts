import { describe, expect, it } from 'vitest'
import {
  AUTH_SUBPROTOCOL_PREFIX,
  DATA_KIND,
  PROTOCOL_VERSION,
  SUPPORTED_FRAMINGS,
  TUNNEL_SUBPROTOCOL,
  decodeDataFrame,
  decodeDataFrameJson,
  deviceKeyFromSubprotocols,
  encodeDataFrame,
  encodeDataFrameJson,
  isBinaryData,
  negotiateFraming,
  parseControlFrame,
  tunnelSubprotocols,
} from '../../packages/remote/src/protocol.ts'

describe('data frames (binary)', () => {
  it('round-trips the kind, stream id and payload', () => {
    const payload = new Uint8Array([0, 1, 2, 255])
    const frame = decodeDataFrame(encodeDataFrame('socket', 42, payload))
    expect(frame?.kind).toBe('socket')
    expect(frame?.id).toBe(42)
    expect([...(frame?.payload ?? [])]).toEqual([0, 1, 2, 255])
  })

  it('lays out [kind:uint8][id:uint32be]', () => {
    const bytes = encodeDataFrame('data', 0x01020304, new Uint8Array())
    expect(bytes.byteLength).toBe(5)
    expect(bytes[0]).toBe(DATA_KIND.data)
    expect(new DataView(bytes.buffer).getUint32(1, false)).toBe(0x01020304)
  })

  it('rejects a short or unknown-kind header', () => {
    expect(decodeDataFrame(new Uint8Array([0x02, 0, 0]))).toBeUndefined()
    expect(decodeDataFrame(new Uint8Array([0x7f, 0, 0, 0, 1]))).toBeUndefined()
  })
})

describe('data frames (json framing)', () => {
  it('round-trips through a base64 chunk', () => {
    const payload = new Uint8Array([1, 2, 3])
    const wire = encodeDataFrameJson('body', 7, payload)
    const frame = decodeDataFrameJson(JSON.parse(wire))
    expect(frame?.kind).toBe('body')
    expect(frame?.id).toBe(7)
    expect([...(frame?.payload ?? [])]).toEqual([1, 2, 3])
  })

  it('accepts only the three data tags', () => {
    expect(decodeDataFrameJson({ t: 'req', id: 1, chunk: '' })).toBeUndefined()
    expect(decodeDataFrameJson({ t: 'data', id: '1', chunk: '' })).toBeUndefined()
    expect(decodeDataFrameJson({ t: 'data', id: 1 })).toBeUndefined()
    expect(decodeDataFrameJson(null)).toBeUndefined()
  })

  it('only hybrid uses binary data frames', () => {
    expect(isBinaryData('hybrid')).toBe(true)
    expect(isBinaryData('json')).toBe(false)
  })
})

describe('control frames', () => {
  it('validates req and preserves headers', () => {
    const frame = parseControlFrame({
      t: 'req',
      id: 1,
      method: 'GET',
      path: '/x',
      headers: { host: 'dev.example', ignored: 3 },
    })
    expect(frame).toEqual({ t: 'req', id: 1, method: 'GET', path: '/x', headers: { host: 'dev.example' } })
  })

  it('requires a positive integer stream id', () => {
    expect(parseControlFrame({ t: 'end', id: 0 })).toBeUndefined()
    expect(parseControlFrame({ t: 'end', id: 1.5 })).toBeUndefined()
    expect(parseControlFrame({ t: 'end', id: 3 })).toEqual({ t: 'end', id: 3 })
  })

  it('validates res/refused status and headers', () => {
    expect(parseControlFrame({ t: 'res', id: 1, status: 200, headers: {} })).toEqual({
      t: 'res', id: 1, status: 200, headers: {},
    })
    expect(parseControlFrame({ t: 'refused', id: 1, status: 404, headers: {} })).toEqual({
      t: 'refused', id: 1, status: 404, headers: {},
    })
    expect(parseControlFrame({ t: 'res', id: 1, status: 200 })).toBeUndefined()
  })

  it('validates hello and keeps only known framings', () => {
    const frame = parseControlFrame({
      t: 'hello', v: PROTOCOL_VERSION, framing: ['json', 'unknown', 'hybrid'], device: 'x', token: 't',
    })
    expect(frame).toEqual({ t: 'hello', v: 1, framing: ['json', 'hybrid'], device: 'x', token: 't' })
    expect(parseControlFrame({ t: 'hello', v: 1, framing: ['nope'] })).toBeUndefined()
  })

  it('validates welcome and denied', () => {
    expect(parseControlFrame({ t: 'welcome', v: 1, framing: 'hybrid' })).toEqual({
      t: 'welcome', v: 1, framing: 'hybrid',
    })
    expect(parseControlFrame({ t: 'welcome', v: 1, framing: 'nope' })).toBeUndefined()
    expect(parseControlFrame({ t: 'denied', reason: 'revoked' })).toEqual({ t: 'denied', reason: 'revoked' })
  })

  it('ignores unknown tags and non-objects', () => {
    expect(parseControlFrame({ t: 'nope' })).toBeUndefined()
    expect(parseControlFrame('req')).toBeUndefined()
    expect(parseControlFrame(null)).toBeUndefined()
  })
})

describe('framing negotiation', () => {
  it('picks the first shared preferred mode', () => {
    expect(negotiateFraming(['hybrid', 'json'])).toBe('hybrid')
    expect(negotiateFraming(['json', 'hybrid'])).toBe('json')
    expect(negotiateFraming(['json'], ['hybrid'])).toBeUndefined()
    expect(SUPPORTED_FRAMINGS).toEqual(['hybrid', 'json'])
  })
})

describe('credential carriage', () => {
  it('offers only the version token without a key', () => {
    expect(tunnelSubprotocols()).toEqual([TUNNEL_SUBPROTOCOL])
  })

  it('round-trips a key through a legal RFC 7230 token', () => {
    const key = 'device-key/+ =ü'
    const protocols = tunnelSubprotocols(key)
    expect(protocols[0]).toBe(TUNNEL_SUBPROTOCOL)
    expect(protocols[1]?.startsWith(AUTH_SUBPROTOCOL_PREFIX)).toBe(true)
    expect(protocols.every((token) => /^[A-Za-z0-9._~-]+$/.test(token))).toBe(true)
    expect(deviceKeyFromSubprotocols(protocols)).toBe(key)
  })

  it('ignores malformed credential tokens', () => {
    expect(deviceKeyFromSubprotocols([])).toBeUndefined()
    expect(deviceKeyFromSubprotocols(['auth.'])).toBeUndefined()
    expect(deviceKeyFromSubprotocols(['dsh-tunnel.v1'])).toBeUndefined()
  })
})
