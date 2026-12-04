import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'

/**
 * The relay entry lives in the sidebar foot now, not in Settings. This suite
 * boots a real DSH with the plugin mounted and reads the composed browser boot
 * graph: the client row has to declare the ui-sidebar edge, or the shell would
 * materialize the bundle before the footer seat exists and the slot
 * registration would throw at activation.
 *
 * The launch token is exchanged exactly like a first browser visit: `GET /` with
 * `?token=…` answers 303 and sets the session cookie, and the following `GET /`
 * carries the index HTML with the boot graph inline.
 */
describe.skipIf(!dshAvailable())('browser boot graph', () => {
  let dsh: DshInstance
  beforeAll(async () => {
    dsh = await startDsh()
  }, 90_000)
  afterAll(async () => {
    await dsh?.stop()
  })

  interface BootEntry {
    readonly id: string
    readonly inject?: readonly string[]
  }
  interface Boot {
    readonly entries?: readonly BootEntry[]
  }

  /** Read the index HTML with a session cookie, then parse its inline boot graph. */
  async function readBoot(): Promise<Boot> {
    const base = 'http://127.0.0.1:' + String(dsh.port)
    const exchange = await fetch(base + '/?token=' + encodeURIComponent(dsh.token), { redirect: 'manual' })
    expect(exchange.status).toBe(303)
    const cookie = (exchange.headers.getSetCookie?.() ?? [])
      .map((value) => value.split(';', 1)[0] ?? '')
      .filter((value) => value !== '')
      .join('; ')
    expect(cookie, 'the launch-token exchange should mint a session cookie').not.toBe('')

    const index = await fetch(base + '/', { headers: { cookie } })
    expect(index.status).toBe(200)
    const html = await index.text()
    const marker = 'globalThis["__DSH_BOOT__"] = '
    const start = html.indexOf(marker)
    expect(start, 'the index page should inline the boot graph').toBeGreaterThan(-1)
    const end = html.indexOf('</script>', start)
    expect(end).toBeGreaterThan(start)
    return JSON.parse(html.slice(start + marker.length, end)) as Boot
  }

  it('declares the ui-sidebar edge so the footer seat exists before activation', async () => {
    const boot = await readBoot()
    const entry = boot.entries?.find(row => row.id === '@easyx/dsh-plus')
    expect(entry, 'the boot graph should contain @easyx/dsh-plus').toBeDefined()
    expect(entry?.inject ?? []).toContain('@deepseek-ai/dsh-client-ui-sidebar')
    expect(entry?.inject ?? []).toContain('@deepseek-ai/dsh-client-ui-slots')
  })
})
