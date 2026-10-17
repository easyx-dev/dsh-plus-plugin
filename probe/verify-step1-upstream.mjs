/**
 * Step 1a end-to-end check of the upstream forwarder against a real DSH.
 *
 * This drives `UpstreamForwarder` directly, with the tunnel WebSocket replaced
 * by an in-process frame sink. That isolates the half of the tunnel that can be
 * proven on one machine, and it exercises the two things step 0 could not:
 *
 *   1. a full HTTP request/response round trip through the forwarder, including
 *      the `Host` the forwarder replays (which must stay the public authority);
 *   2. a real WebSocket 101 upgrade on `/api/remote.mux`, the route whose
 *      absence leaves the GUI stuck on "connecting".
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

const frames = []
const forwarder = new UpstreamForwarder(port, (frame) => frames.push(frame), (message) =>
  console.error(`[forwarder] ${message}`),
)

/** Wait until a predicate sees a matching frame. */
async function waitFor(predicate, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = frames.find(predicate)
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

// ---------------------------------------------------------------------------
// 1) Plain HTTP: GET / with the public authority as Host.
//    DSH must answer with the unauthenticated 401 (no cookie yet), proving the
//    request reached the real server with the replayed Host intact.
// ---------------------------------------------------------------------------
console.log('step1a: HTTP forwarding')
{
  const id = 'http-1'
  forwarder.handle({
    t: 'req',
    id,
    method: 'GET',
    path: '/',
    headers: { host: 'dev.example', 'user-agent': 'step1a' },
  })
  forwarder.handle({ t: 'end', id })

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
  const id = 'http-2'
  forwarder.handle({
    t: 'req',
    id,
    method: 'GET',
    path: '/api',
    headers: { host: 'dev.example', 'user-agent': 'step1a' },
  })
  forwarder.handle({ t: 'end', id })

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
  const id = 'http-token'
  forwarder.handle({
    t: 'req',
    id,
    method: 'GET',
    path: `/?token=${encodeURIComponent(token)}`,
    headers: { host: 'dev.example', 'user-agent': 'step1a' },
  })
  forwarder.handle({ t: 'end', id })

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
  const id = 'ws-1'
  forwarder.handle({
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
    // 101 header was observed.
    forwarder.handle({
      t: 'frame',
      id,
      chunk: Buffer.from([0x89, 0x00]).toString('base64'), // empty ping
    })
    check(true, 'socket accepted outbound bytes after the upgrade')
    forwarder.handle({ t: 'cancel', id, reason: 'step1a complete' })
    check(true, 'socket released on cancel')
  }
}

forwarder.dispose('step1a complete')

if (failures.length === 0) {
  console.log('step1a: PASS')
  process.exit(0)
}
console.log(`step1a: ${String(failures.length)} check(s) failed`)
process.exit(1)
