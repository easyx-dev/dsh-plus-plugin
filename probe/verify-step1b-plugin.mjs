/**
 * Step 1b-3 verification: the plugin itself, wired to a real relay socket.
 *
 * Steps 1a/1b/1b-ws verify the forwarder, the client, and the transport as
 * separate units. This one closes the last gap: DSH boots the *plugin*, the
 * plugin dials a real relay over TCP with `relayUrl` configured, and a browser
 * request is carried all the way to the real DSH listener and back.
 *
 * That combination is what catches wiring mistakes — a bad config field, a
 * tunnel that never starts, or a port resolved from the wrong place — which unit
 * tests by construction cannot see.
 *
 * Usage: node probe/verify-step1b-plugin.mjs <dsh-port> <launch-token> <relay-port>
 *
 * The DSH instance must be started by the caller with the plugin mounted and
 * `relayUrl` pointing at ws://127.0.0.1:<relay-port>/tunnel; see
 * probe/verify-step1b-plugin.sh.
 */

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRequire = createRequire(join(here, '..', 'packages', 'dsh-remote', 'lib', 'index.js'))
const { WebSocketServer } = pluginRequire('ws')

const dshPort = Number(process.argv[2])
const token = process.argv[3]
const relayPort = Number(process.argv[4])
if (!Number.isInteger(dshPort) || token === undefined || token === '' || !Number.isInteger(relayPort)) {
  console.error('usage: node probe/verify-step1b-plugin.mjs <dsh-port> <launch-token> <relay-port>')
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

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------------------
// A minimal relay: accept the plugin's tunnel, then act as the browser.
// ---------------------------------------------------------------------------

/** Control frames the plugin sent. */
const controls = []
/** Binary data frames the plugin sent. */
const binary = []
/** Data frames that arrived as JSON text (json framing). */
const jsonData = []

const { decodeDataFrame, decodeDataFrameJson, parseControlFrame, encodeDataFrame } = await import(
  '../packages/dsh-remote/lib/protocol.js'
)

let framing = undefined
let nextId = 1
const pending = new Map()
const upgrades = new Map()

const wss = new WebSocketServer({
  port: relayPort,
  handleProtocols: (protocols) => [...protocols].find((p) => p === 'dsh-tunnel.v1') ?? false,
})

const connected = new Promise((resolve) => {
  wss.on('connection', (ws, req) => {
    console.log(
      `  relay: plugin connected (auth=${req.headers.authorization === undefined ? 'none' : 'present'}, ` +
        `device=${String(req.headers['x-dsh-device'])})`,
    )
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        binary.push(Buffer.from(data))
        const frame = decodeDataFrame(Buffer.from(data))
        if (frame !== undefined) routeData(frame)
        return
      }
      const value = JSON.parse(String(data))
      // Both parsers must be tried: under `json` framing a text frame may be
      // either kind (docs/06-隧道协议.md §7 ⚠️ 6.1).
      const asData = decodeDataFrameJson(value)
      if (asData !== undefined) {
        jsonData.push(asData)
        routeData(asData)
        return
      }
      const frame = parseControlFrame(value)
      if (frame === undefined) return
      controls.push(frame)
      if (frame.t === 'hello') {
        framing = frame.framing[0]
        ws.send(JSON.stringify({ t: 'welcome', v: 1, framing }))
      }
      if (frame.t === 'res') {
        const entry = pending.get(frame.id)
        if (entry !== undefined) {
          entry.status = frame.status
          entry.headers = frame.headers
        }
      }
      if (frame.t === 'done') {
        const entry = pending.get(frame.id)
        if (entry !== undefined) {
          pending.delete(frame.id)
          entry.resolve({ status: entry.status, headers: entry.headers, body: Buffer.concat(entry.chunks) })
        }
        const up = upgrades.get(frame.id)
        if (up !== undefined) {
          upgrades.delete(frame.id)
          up.resolve({ kind: 'done' })
        }
      }
      if (frame.t === 'upgraded' || frame.t === 'refused') {
        const up = upgrades.get(frame.id)
        if (up !== undefined) up.resolve({ kind: frame.t, status: frame.status })
      }
      if (frame.t === 'error') {
        const entry = pending.get(frame.id)
        if (entry !== undefined) {
          pending.delete(frame.id)
          entry.reject(new Error(frame.message))
        }
      }
    })
    resolve(ws)
  })
})

/** Route an inbound data frame to whichever exchange owns its stream. */
function routeData(frame) {
  const entry = pending.get(frame.id)
  if (entry !== undefined) entry.chunks.push(Buffer.from(frame.payload))
  const up = upgrades.get(frame.id)
  if (up !== undefined) up.chunks.push(Buffer.from(frame.payload))
}

const ws = await connected
await settle(300)

check(framing !== undefined, 'plugin completed the handshake', String(framing))
check(
  controls.some((f) => f.t === 'hello'),
  'plugin sent a hello frame',
  controls.map((f) => f.t).join(','),
)

/** GET a path through the tunnel. */
function get(path, headers) {
  const id = nextId++
  const promise = new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, chunks: [], status: 0, headers: {} })
  })
  ws.send(JSON.stringify({ t: 'req', id, method: 'GET', path, headers }))
  ws.send(JSON.stringify({ t: 'end', id }))
  return promise
}

/** Ask for a WebSocket upgrade through the tunnel. */
function upgrade(path, headers) {
  const id = nextId++
  const promise = new Promise((resolve) => {
    upgrades.set(id, { resolve, chunks: [] })
  })
  ws.send(JSON.stringify({ t: 'upgrade', id, path, headers }))
  return { id, promise, chunks: () => upgrades.get(id)?.chunks ?? [] }
}

// ---------------------------------------------------------------------------
// 1) Unauthenticated request reaches real DSH.
// ---------------------------------------------------------------------------
const root = await get('/', { host: 'dev.example' })
check(root.status === 401, 'GET / through the plugin is 401', `got ${String(root.status)}`)

// ---------------------------------------------------------------------------
// 2) Token -> cookie exchange survives the plugin path.
// ---------------------------------------------------------------------------
const exchanged = await get(`/?token=${encodeURIComponent(token)}`, { host: 'dev.example' })
check(exchanged.status === 303, 'token exchange through the plugin is 303', `got ${String(exchanged.status)}`)
const cookie = (exchanged.headers['set-cookie'] ?? '').split('\n')[0]?.split(';')[0] ?? ''
check(cookie.startsWith('dsh-auth-'), 'cookie returned through the plugin', cookie.slice(0, 20))

// ---------------------------------------------------------------------------
// 3) Authenticated request succeeds, proving Host + cookie survived.
// ---------------------------------------------------------------------------
const authed = await get('/', { host: 'dev.example', cookie })
check(authed.status === 200, 'authenticated GET / through the plugin is 200', `got ${String(authed.status)}`)
check(authed.body.length > 0, 'response body arrived through the plugin', `${String(authed.body.length)} bytes`)

// ---------------------------------------------------------------------------
// 4) The mux upgrade is carried by the plugin, not just by the unit paths.
// ---------------------------------------------------------------------------
const mux = upgrade('/api/remote.mux', {
  host: 'dev.example',
  upgrade: 'websocket',
  connection: 'Upgrade',
  'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
  'sec-websocket-version': '13',
  origin: 'https://dev.example',
  cookie,
})
const outcome = await Promise.race([mux.promise, settle(5000).then(() => ({ kind: 'timeout' }))])
check(
  outcome.kind === 'upgraded',
  'plugin carried /api/remote.mux to 101',
  JSON.stringify(outcome),
)

wss.close()

if (failures.length === 0) {
  console.log('step1b-plugin: PASS')
  process.exit(0)
}
console.log(`step1b-plugin: ${String(failures.length)} check(s) failed`)
process.exit(1)
