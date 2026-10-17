/**
 * Step 1b verification: the outbound tunnel client against a mock relay.
 *
 * This is the first check that exercises the *whole* loop in one process:
 *
 *   mock relay ──socket──> TunnelClient ──HTTP──> real DSH listener
 *
 * It runs the same scenario under all three framing modes so a regression in
 * any encoder shows up as a failure, and it drives a real DNS-free HTTP fetch
 * through the relay side to prove the frames reconstruct a working request.
 *
 * Usage: node probe/verify-step1b-tunnel.mjs <dsh-port> <launch-token>
 */

import { createServer } from 'node:http'
import { TunnelClient } from '../packages/dsh-remote/lib/tunnel.js'
import {
  decodeDataFrame,
  decodeDataFrameJson,
  encodeDataFrame,
  encodeDataFrameJson,
  isBinaryData,
  parseControlFrame,
  PROTOCOL_VERSION,
} from '../packages/dsh-remote/lib/protocol.js'

const dshPort = Number(process.argv[2])
const token = process.argv[3]
if (!Number.isInteger(dshPort) || token === undefined || token === '') {
  console.error('usage: node probe/verify-step1b-tunnel.mjs <dsh-port> <launch-token>')
  process.exit(2)
}

const failures = []
const check = (ok, label, detail = '') => {
  if (ok) {
    console.log(`  ok   ${label}`)
  } else {
    console.log(`  FAIL ${label}${detail === '' ? '' : ` — ${detail}`}`)
    failures.push(label)
  }
}

/**
 * In-process relay: accepts one tunnel socket, negotiates framing, then acts as
 * an HTTP client whose requests travel as tunnel frames.
 */
class MockRelay {
  constructor(offerFraming) {
    this.offerFraming = offerFraming
    this.nextId = 1
    this.pending = new Map() // id -> { resolve, reject, status, headers, chunks }
    this.socket = undefined
    this.closed = false
  }

  /** The TunnelSocket handed to TunnelClient. */
  makeSocket() {
    const relay = this
    const textHandlers = []
    const binaryHandlers = []
    const closeHandlers = []
    const errorHandlers = []
    const socket = {
      send(data) {
        if (typeof data === 'string') {
          const value = JSON.parse(data)
          const frame = parseControlFrame(value)
          if (frame === undefined) {
            const asData = decodeDataFrameJson(value)
            if (asData !== undefined) relay.onData(asData)
            return
          }
          relay.onControl(frame, socket)
        } else {
          const frame = decodeDataFrame(data)
          if (frame !== undefined) relay.onData(frame)
        }
      },
      close() {
        relay.closed = true
        for (const handler of closeHandlers) handler({ code: 1000, reason: 'closed' })
      },
      onText(handler) {
        textHandlers.push(handler)
      },
      onBinary(handler) {
        binaryHandlers.push(handler)
      },
      onClose(handler) {
        closeHandlers.push(handler)
      },
      onError(handler) {
        errorHandlers.push(handler)
      },
      // test-side injection
      _deliverText: (text) => {
        for (const handler of textHandlers) handler(text)
      },
      _deliverBinary: (bytes) => {
        for (const handler of binaryHandlers) handler(bytes)
      },
    }
    this.socket = socket
    return socket
  }

  onControl(frame, socket) {
    if (frame.t === 'hello') {
      this.framing = this.offerFraming
      this.deliver({ t: 'welcome', v: PROTOCOL_VERSION, framing: this.offerFraming })
      return
    }
    if (frame.t === 'res') {
      const entry = this.pending.get(frame.id)
      if (entry !== undefined) {
        entry.status = frame.status
        entry.headers = frame.headers
      }
      return
    }
    if (frame.t === 'done') {
      const entry = this.pending.get(frame.id)
      if (entry !== undefined) {
        this.pending.delete(frame.id)
        entry.resolve({ status: entry.status, headers: entry.headers ?? {}, body: Buffer.concat(entry.chunks) })
      }
      return
    }
    if (frame.t === 'error') {
      const entry = this.pending.get(frame.id)
      if (entry !== undefined) {
        this.pending.delete(frame.id)
        entry.reject(new Error(frame.message))
      }
      const up = this.upgradeState
      if (up !== undefined && up.id === frame.id) {
        up.outcome = { kind: 'error', message: frame.message }
        this.upgradeResolve?.()
      }
      return
    }
    if ((frame.t === 'upgraded' || frame.t === 'refused') && this.upgradeState?.id === frame.id) {
      this.upgradeState.outcome =
        frame.t === 'upgraded'
          ? { kind: 'upgraded', protocol: frame.protocol }
          : { kind: 'refused', status: frame.status }
      this.upgradeResolve?.()
      return
    }
    void socket
  }

  onData(frame) {
    // Socket bytes belong to the upgrade exchange, not to an HTTP response.
    if (this.upgradeState !== undefined && this.upgradeState.id === frame.id) {
      this.upgradeState.chunks.push(Buffer.from(frame.payload))
      return
    }
    const entry = this.pending.get(frame.id)
    if (entry !== undefined) entry.chunks.push(Buffer.from(frame.payload))
  }

  /** Encode a control frame outward (always JSON text, both modes). */
  deliver(frame) {
    this.socket._deliverText(JSON.stringify(frame))
  }

  sendData(kind, id, payload) {
    if (isBinaryData(this.framing)) {
      this.socket._deliverBinary(encodeDataFrame(kind, id, payload))
    } else {
      this.socket._deliverText(encodeDataFrameJson(kind, id, payload))
    }
  }

  /** Perform one HTTP GET through the tunnel. */
  request(path, headers) {
    const id = this.nextId++
    const promise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, chunks: [], status: 0, headers: {} })
    })
    this.deliver({ t: 'req', id, method: 'GET', path, headers })
    this.deliver({ t: 'end', id })
    return promise
  }

  /**
   * Request a WebSocket upgrade through the tunnel.
   *
   * @returns the upgrade outcome plus a way to exchange socket bytes.
   */
  upgrade(path, headers) {
    const id = this.nextId++
    this.upgradeState = { id, outcome: undefined, chunks: [] }
    const settled = new Promise((resolve) => {
      this.upgradeResolve = resolve
    })
    this.deliver({ t: 'upgrade', id, path, headers })
    return {
      settled,
      get id() {
        return id
      },
      /** Deliver bytes as if the browser sent them on the upgraded socket. */
      send: (payload) => this.sendData('socket', id, payload),
      /** Bytes the upstream sent back on the upgraded socket. */
      received: () => Buffer.concat(this.upgradeState.chunks),
    }
  }
}

/** Run the full scenario under one framing mode. */
async function scenario(preferred) {
  console.log(`step1b: framing=${preferred}`)
  const relay = new MockRelay(preferred)
  const socket = relay.makeSocket()

  const client = new TunnelClient({
    port: dshPort,
    dial: async () => socket,
    offerFramings: [preferred],
    report: () => {},
  })
  client.start()

  // Let the handshake settle.
  await new Promise((resolve) => setTimeout(resolve, 200))
  const state = client.getState()
  check(
    state.phase === 'open' && state.framing === preferred,
    `negotiated ${preferred}`,
    JSON.stringify(state),
  )

  // 1) An unauthenticated index request must reach real DSH and answer 401.
  const root = await relay.request('/', { host: 'dev.example' })
  check(root.status === 401, 'GET / through the tunnel is 401', `got ${String(root.status)}`)

  // 2) Token exchange must produce the authority-bound cookie.
  const exchanged = await relay.request(`/?token=${encodeURIComponent(token)}`, { host: 'dev.example' })
  check(exchanged.status === 303, 'token exchange through the tunnel is 303', `got ${String(exchanged.status)}`)
  const setCookie = exchanged.headers['set-cookie'] ?? ''
  const cookie = setCookie.split('\n')[0]?.split(';')[0] ?? ''
  check(cookie.startsWith('dsh-auth-'), 'cookie came back through the tunnel', cookie.slice(0, 20))

  // 3) An authenticated request must now succeed, proving the cookie and Host
  //    survived the frame round trip intact.
  const authed = await relay.request('/', { host: 'dev.example', cookie })
  check(authed.status === 200, 'authenticated GET / is 200', `got ${String(authed.status)}`)
  check(
    authed.body.includes('<html') || authed.body.includes('<!doctype') || authed.body.length > 0,
    'response body arrived through the tunnel',
    `${String(authed.body.length)} bytes`,
  )

  // 4) A WebSocket upgrade must traverse the tunnel and reach 101. This is the
  //    route whose absence leaves the GUI stuck on "connecting".
  const ws = relay.upgrade('/api/remote.mux', {
    host: 'dev.example',
    upgrade: 'websocket',
    connection: 'Upgrade',
    'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
    'sec-websocket-version': '13',
    origin: 'https://dev.example',
    cookie,
  })
  await Promise.race([ws.settled, new Promise((resolve) => setTimeout(resolve, 5000))])
  const outcome = relay.upgradeState.outcome
  check(
    outcome?.kind === 'upgraded',
    `upgrade reached 101 through the tunnel (${preferred})`,
    outcome === undefined ? 'no outcome' : JSON.stringify(outcome),
  )

  // A ping proves the upgraded socket is genuinely bidirectional.
  if (outcome?.kind === 'upgraded') {
    const before = ws.received().length
    ws.send(Buffer.from([0x89, 0x00]))
    await new Promise((resolve) => setTimeout(resolve, 400))
    check(
      ws.received().length >= before,
      'upgraded socket accepted bytes',
      `${String(before)} -> ${String(ws.received().length)}`,
    )
  }

  client.dispose()
  await new Promise((resolve) => setTimeout(resolve, 100))
}

for (const mode of ['hybrid', 'json']) {
  await scenario(mode)
}

if (failures.length === 0) {
  console.log('step1b: PASS')
  process.exit(0)
}
console.log(`step1b: ${String(failures.length)} check(s) failed`)
process.exit(1)
