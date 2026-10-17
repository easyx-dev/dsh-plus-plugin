/**
 * Step 1b-2 verification: the real WebSocket transport, end to end, over TCP.
 *
 * The step-1b check swaps the socket for an in-process mock, so it cannot catch
 * anything about the *handshake*: credential carriage, subprotocol negotiation,
 * or binary frame handling. This script covers exactly that gap by running a
 * relay-shaped WebSocket server on a loopback port and driving the production
 * `dialTunnel` against it.
 *
 * The server side uses the `ws` package that ships inside the DSH runtime; the
 * plugin side uses only Node's global `WebSocket`. That asymmetry is the point:
 * it proves the zero-dependency claim holds against a real server.
 *
 * Usage: node probe/verify-step1b-ws.mjs
 */

import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { TunnelClient } from '../packages/dsh-remote/lib/tunnel.js'
import {
  decodeDataFrame,
  decodeDataFrameJson,
  deviceKeyFromSubprotocols,
  encodeDataFrame,
  parseControlFrame,
} from '../packages/dsh-remote/lib/protocol.js'
import { dialTunnel } from '../packages/dsh-remote/lib/websocket.js'

// `ws` is a dev-only dependency of the plugin package and a runtime dependency
// of the relay. The probe lives at the repo root, so it resolves `ws` from the
// plugin's own node_modules rather than relying on a hoisted root install.
const here = dirname(fileURLToPath(import.meta.url))
const pluginRequire = createRequire(join(here, '..', 'packages', 'dsh-remote', 'package.json'))
const { WebSocketServer } = pluginRequire('ws')

const failures = []
const check = (ok, label, detail = '') => {
  if (ok) {
    console.log(`  ok   ${label}`)
  } else {
    console.log(`  FAIL ${label}${detail === '' ? '' : ` — ${detail}`}`)
    failures.push(label)
  }
}

const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Start a relay-shaped WebSocket server.
 *
 * Records the handshake and exposes the live socket so a test can push frames
 * toward the client, exactly as the real relay does.
 *
 * @param options.allowedFraming - the framing the server answers `hello` with.
 * @param options.answerHello - whether to answer `hello` automatically.
 */
function startRelay({ allowedFraming = 'hybrid', answerHello = true } = {}) {
  return new Promise((resolve) => {
    const server = {
      authorization: undefined,
      headers: {},
      subprotocols: [],
      selectedProtocol: undefined,
      /** Control frames received from the client. */
      controls: [],
      /** Binary frames received from the client. */
      binary: [],
      /** Data frames that arrived as JSON text (json framing). */
      jsonData: [],
      /** The live server-side socket, once connected. */
      ws: undefined,
      /** Resolves on the first connection. */
      connected: undefined,
    }
    let markConnected
    server.connected = new Promise((done) => {
      markConnected = done
    })

    const wss = new WebSocketServer({
      port: 0,
      handleProtocols: (protocols) => {
        server.subprotocols = [...protocols]
        // Select the version token, never the credential token.
        const chosen = [...protocols].find((p) => p === 'dsh-tunnel.v1')
        server.selectedProtocol = chosen ?? false
        return chosen ?? false
      },
    })

    wss.on('connection', (ws, req) => {
      server.ws = ws
      server.authorization = req.headers.authorization
      server.headers = req.headers
      markConnected()

      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          server.binary.push(Buffer.from(data))
          return
        }
        const value = JSON.parse(String(data))
        // Under `json` framing a text frame may be either a control frame or a
        // data frame; the `t` tag is the only discriminator. The two tag sets are
        // disjoint, so order does not matter, but both must be attempted.
        const asData = decodeDataFrameJson(value)
        if (asData !== undefined) {
          server.controls.push({ t: asData.kind, id: asData.id, chunk: '' })
          server.jsonData.push(asData)
          return
        }
        const frame = parseControlFrame(value)
        if (frame !== undefined) server.controls.push(frame)
        if (answerHello && frame?.t === 'hello') {
          ws.send(JSON.stringify({ t: 'welcome', v: 1, framing: allowedFraming }))
        }
      })
    })

    wss.on('listening', () => {
      const port = wss.address().port
      server.url = `ws://127.0.0.1:${String(port)}/tunnel`
      server.close = () => new Promise((done) => wss.close(done))
      resolve(server)
    })
  })
}

/** Start a throwaway HTTP listener that echoes the Host it saw. */
async function startFakeUpstream() {
  const srv = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end(`upstream saw host=${String(req.headers.host)} path=${String(req.url)}`)
  })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  return { port: srv.address().port, close: () => new Promise((r) => srv.close(r)) }
}

// ---------------------------------------------------------------------------
// 1) Credential in the Authorization header (the primary path).
// ---------------------------------------------------------------------------
console.log('step1b-ws: credential in the Authorization header')
{
  const relay = await startRelay()
  const socket = await dialTunnel({
    url: relay.url,
    framings: ['hybrid'],
    deviceKey: 'device-key-aaa.bbb.ccc',
    device: 'workstation',
  })
  await settle()

  check(
    relay.authorization === 'Bearer device-key-aaa.bbb.ccc',
    'server received the credential in Authorization',
    JSON.stringify(relay.authorization),
  )
  check(
    relay.subprotocols.includes('dsh-tunnel.v1'),
    'version subprotocol was offered',
    JSON.stringify(relay.subprotocols),
  )
  check(
    relay.headers['x-dsh-device'] === 'workstation',
    'device name reached the server headers',
    JSON.stringify(relay.headers['x-dsh-device']),
  )
  check(
    relay.headers['x-dsh-framing'] === 'hybrid',
    'framing advertisement reached the server headers',
    JSON.stringify(relay.headers['x-dsh-framing']),
  )
  check(
    relay.subprotocols.length === 1,
    'header carriage offers no credential subprotocol',
    JSON.stringify(relay.subprotocols),
  )

  socket.close(1000, 'done')
  await relay.close()
}

// ---------------------------------------------------------------------------
// 2) Credential in a subprotocol token (the standards-only fallback).
// ---------------------------------------------------------------------------
console.log('step1b-ws: credential in a subprotocol token (fallback)')
{
  const relay = await startRelay()
  const secret = 'fallback-key/with+chars='
  const socket = await dialTunnel({
    url: relay.url,
    framings: ['hybrid'],
    deviceKey: secret,
    carrier: 'subprotocol',
  })
  await settle()

  check(
    relay.authorization === undefined,
    'no Authorization header when carrying by subprotocol',
    JSON.stringify(relay.authorization),
  )
  check(
    deviceKeyFromSubprotocols(relay.subprotocols) === secret,
    'credential round-tripped through the subprotocol',
    String(deviceKeyFromSubprotocols(relay.subprotocols)),
  )
  check(
    relay.subprotocols.every((t) => /^[A-Za-z0-9._~-]+$/.test(t)),
    'every subprotocol token is a legal RFC 7230 token',
    JSON.stringify(relay.subprotocols),
  )
  check(
    relay.selectedProtocol === 'dsh-tunnel.v1',
    'server selects the version token, not the credential token',
    JSON.stringify(relay.selectedProtocol),
  )

  socket.close(1000, 'done')
  await relay.close()
}

// ---------------------------------------------------------------------------
// 3) Full TunnelClient over real TCP, driving an HTTP request end to end.
// ---------------------------------------------------------------------------
console.log('step1b-ws: TunnelClient over real TCP drives a request')
{
  const relay = await startRelay({ allowedFraming: 'hybrid' })
  const upstream = await startFakeUpstream()

  const client = new TunnelClient({
    port: upstream.port,
    dial: () => dialTunnel({ url: relay.url, framings: ['hybrid'], deviceKey: 'k' }),
    offerFramings: ['hybrid'],
    report: () => {},
  })
  client.start()
  await relay.connected

  const deadline = Date.now() + 3000
  while (Date.now() < deadline && client.getState().phase !== 'open') await settle(25)
  const state = client.getState()
  check(state.phase === 'open', 'client negotiated over real TCP', JSON.stringify(state))

  // Push a request from the relay side and collect the response frames.
  relay.controls.length = 0
  relay.binary.length = 0
  relay.ws.send(
    JSON.stringify({
      t: 'req',
      id: 7,
      method: 'GET',
      path: '/hello',
      headers: { host: 'dev.example' },
    }),
  )
  relay.ws.send(JSON.stringify({ t: 'end', id: 7 }))
  await settle(400)

  const res = relay.controls.find((f) => f.t === 'res' && f.id === 7)
  check(res !== undefined, 'response frame came back from the fake upstream')
  check(res?.status === 200, 'response status is 200', String(res?.status))

  const done = relay.controls.find((f) => f.t === 'done' && f.id === 7)
  check(done !== undefined, 'response completed with done')

  const bodyFrame = relay.binary.find((b) => decodeDataFrame(b)?.id === 7)
  const body = bodyFrame === undefined ? '' : Buffer.from(decodeDataFrame(bodyFrame).payload).toString()
  check(
    body.includes('host=dev.example'),
    'the replayed Host reached the upstream unchanged (docs/02 V5)',
    body,
  )

  client.dispose()
  await settle(100)
  await relay.close()
  await upstream.close()
}

// ---------------------------------------------------------------------------
// 4) Binary payloads survive the transport byte-for-byte.
// ---------------------------------------------------------------------------
console.log('step1b-ws: binary data frames survive the transport')
{
  const relay = await startRelay({ allowedFraming: 'hybrid' })
  const socket = await dialTunnel({ url: relay.url, framings: ['hybrid'], deviceKey: 'k' })
  await relay.connected
  await settle()

  // A high-entropy payload catches any accidental text coercion or re-encoding.
  const payload = Buffer.from(Array.from({ length: 256 }, (_, i) => i))
  socket.send(encodeDataFrame('data', 42, payload))
  await settle(250)

  check(relay.binary.length === 1, 'relay received exactly one binary frame', String(relay.binary.length))
  const received = relay.binary[0]
  if (received !== undefined) {
    check(received.subarray(5).equals(payload), 'payload survived byte-for-byte')
    check(
      received.readUInt8(0) === 2 && received.readUInt32BE(1) === 42,
      'binary header decoded as kind=data id=42',
      `${String(received.readUInt8(0))}/${String(received.readUInt32BE(1))}`,
    )
  }

  socket.close(1000, 'done')
  await relay.close()
}

// ---------------------------------------------------------------------------
// 5) Under `json` framing, data frames arrive as readable JSON text instead.
// ---------------------------------------------------------------------------
console.log('step1b-ws: json framing keeps data frames readable')
{
  const relay = await startRelay({ allowedFraming: 'json' })
  const upstream = await startFakeUpstream()
  const client = new TunnelClient({
    port: upstream.port,
    dial: () => dialTunnel({ url: relay.url, framings: ['json'], deviceKey: 'k' }),
    offerFramings: ['json'],
    report: () => {},
  })
  client.start()
  await relay.connected
  const deadline = Date.now() + 3000
  while (Date.now() < deadline && client.getState().phase !== 'open') await settle(25)

  relay.controls.length = 0
  relay.binary.length = 0
  relay.ws.send(JSON.stringify({ t: 'req', id: 9, method: 'GET', path: '/', headers: { host: 'dev.example' } }))
  relay.ws.send(JSON.stringify({ t: 'end', id: 9 }))
  await settle(400)

  check(relay.binary.length === 0, 'no binary frames under json framing', String(relay.binary.length))
  const asJson = relay.jsonData.find((f) => f.id === 9)
  check(asJson !== undefined, 'data frame arrived as a JSON text frame', relay.controls.map((f) => f.t).join(','))
  check(
    asJson !== undefined && Buffer.from(asJson.payload).toString().includes('host=dev.example'),
    'json-framed body still carries the upstream response',
    asJson === undefined ? 'no frame' : Buffer.from(asJson.payload).toString().slice(0, 60),
  )

  client.dispose()
  await settle(100)
  await relay.close()
  await upstream.close()
}

if (failures.length === 0) {
  console.log('step1b-ws: PASS')
  process.exit(0)
}
console.log(`step1b-ws: ${String(failures.length)} check(s) failed`)
process.exit(1)
