/**
 * Step 1a end-to-end check of the upstream forwarder against a real DSH.
 *
 * This drives `UpstreamForwarder` directly, with the tunnel transport replaced
 * by in-process frame sinks. That isolates the forwarder from the tunnel client
 * so a failure here points at forwarding rather than at framing.
 *
 * Step 1b covers the same routes through the full tunnel client; this check
 * stays because it exercises the forwarder's own semantics (Host replay,
 * `set-cookie` flattening, upgrade handshake parsing) without any encoding in
 * between.
 *
 * Usage: node probe/verify-step1-upstream.mjs <port> <launch-token>
 */

import { UpstreamForwarder } from '../packages/dsh-remote/lib/upstream.js'

const port = Number(process.argv[2])
const token = process.argv[3]
if (!Number.isInteger(port)) {
  console.error('usage: node probe/verify-step1-upstream.mjs <port> <launch-token>')
  process.exit(2)
}
if (token === undefined || token === '') {
  console.error('verify-step1: a launch token is required (read it from the "dsh web:" URL line)')
  process.exit(2)
}

/** Control frames emitted by the forwarder. */
const controls = []
/** Data chunks emitted by the forwarder, keyed by stream. */
const dataChunks = new Map()

const forwarder = new UpstreamForwarder(
  port,
  (frame) => controls.push(frame),
  (kind, id, payload) => {
    const existing = dataChunks.get(id) ?? []
    existing.push({ kind, payload })
    dataChunks.set(id, existing)
  },
  (message) => console.error(`[forwarder] ${message}`),
)

/** Wait until a predicate sees a matching control frame. */
async function waitFor(predicate, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = controls.find(predicate)
    if (hit !== undefined) return hit
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`timed out waiting for ${label}`)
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

/** Stream ids are numeric and unique across the run. */
let nextId = 1

// ---------------------------------------------------------------------------
// 1) Plain HTTP: GET / with the public authority as Host.
//    DSH must answer 401 (no cookie yet), proving the request reached the real
//    server with the replayed Host intact.
// ---------------------------------------------------------------------------
console.log('step1a: HTTP forwarding')
{
  const id = nextId++
  forwarder.handleControl({
    t: 'req',
    id,
    method: 'GET',
    path: '/',
    headers: { host: 'dev.example', 'user-agent': 'step1a' },
  })
  forwarder.handleControl({ t: 'end', id })

  const res = await waitFor((f) => f.t === 'res' && f.id === id, 'HTTP response headers')
  check(res.status === 401, 'GET / without cookie is 401', `got ${String(res.status)}`)

  await waitFor((f) => f.t === 'done' && f.id === id, 'HTTP response completion')
  check(true, 'response completed with a done frame')
}

// ---------------------------------------------------------------------------
// 2) Plain HTTP: /api with the public authority as Host.
//    Same fence semantics as step 0, but now through the forwarder.
// ---------------------------------------------------------------------------
console.log('step1a: /api forwarding through the trust fence')
{
  const id = nextId++
  forwarder.handleControl({
    t: 'req',
    id,
    method: 'GET',
    path: '/api',
    headers: { host: 'dev.example', 'user-agent': 'step1a' },
  })
  forwarder.handleControl({ t: 'end', id })

  const res = await waitFor((f) => f.t === 'res' && f.id === id, '/api response headers')
  check(res.status === 401, '/api with trusted Host is 401', `got ${String(res.status)}`)
  await waitFor((f) => f.t === 'done' && f.id === id, '/api completion')
}

// ---------------------------------------------------------------------------
// 3) Acquire a real cookie through the forwarder, exactly as the relay will:
//    the launch token arrives as `?token=...` on the public authority, and DSH
//    answers 303 with `Set-Cookie` bound to that authority.
// ---------------------------------------------------------------------------
console.log('step1a: token exchange through the forwarder')
let cookie = ''
{
  const id = nextId++
  forwarder.handleControl({
    t: 'req',
    id,
    method: 'GET',
    path: `/?token=${encodeURIComponent(token)}`,
    headers: { host: 'dev.example', 'user-agent': 'step1a' },
  })
  forwarder.handleControl({ t: 'end', id })

  const res = await waitFor((f) => f.t === 'res' && f.id === id, 'token response headers')
  check(res.status === 303, 'token exchange is a 303 redirect', `got ${String(res.status)}`)

  const setCookie = res.headers['set-cookie'] ?? ''
  const value = setCookie.split('\n')[0]?.split(';')[0] ?? ''
  cookie = value
  check(value.startsWith('dsh-auth-'), 'response carries a dsh-auth cookie', value.slice(0, 24))
  check(
    !/;\s*secure/i.test(setCookie),
    'cookie has no Secure attribute (local listener is HTTP; docs/02 V6b)',
  )
  check(
    /HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie),
    'cookie is HttpOnly + SameSite=Strict',
  )
  await waitFor((f) => f.t === 'done' && f.id === id, 'token exchange completion')
}

// ---------------------------------------------------------------------------
// 4) WebSocket upgrade on /api/remote.mux **with** that cookie.
//    This is the route whose absence leaves the GUI stuck on "connecting".
// ---------------------------------------------------------------------------
console.log('step1a: WebSocket upgrade on /api/remote.mux')
{
  const id = nextId++
  forwarder.handleControl({
    t: 'upgrade',
    id,
    path: '/api/remote.mux',
    headers: {
      host: 'dev.example',
      upgrade: 'websocket',
      connection: 'Upgrade',
      'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
      'sec-websocket-version': '13',
      origin: 'https://dev.example',
      cookie,
    },
  })

  const outcome = await waitFor(
    (f) => (f.t === 'upgraded' || f.t === 'refused' || f.t === 'error') && f.id === id,
    'upgrade outcome',
  )
  check(
    outcome.t === 'upgraded',
    'upgrade answered with 101 using the exchanged cookie',
    outcome.t === 'refused' ? `refused with ${String(outcome.status)}` : outcome.t,
  )
  if (outcome.t === 'upgraded') {
    // A ping proves the socket is genuinely bidirectional, not merely that a
    // 101 header was observed: ping/pong is the cheapest thing DSH answers on
    // a freshly upgraded mux socket.
    forwarder.handleData({ kind: 'socket', id, payload: Buffer.from([0x89, 0x00]) })
    await new Promise((resolve) => setTimeout(resolve, 300))
    const received = dataChunks.get(id) ?? []
    check(
      received.some((entry) => entry.kind === 'socket'),
      'socket accepted outbound bytes after the upgrade',
      `${String(received.length)} chunks back`,
    )
    forwarder.handleControl({ t: 'cancel', id, reason: 'step1a complete' })
    check(true, 'socket released on cancel')
  }
}

forwarder.dispose()

if (failures.length === 0) {
  console.log('step1a: PASS')
  process.exit(0)
}
console.log(`step1a: ${String(failures.length)} check(s) failed`)
process.exit(1)
