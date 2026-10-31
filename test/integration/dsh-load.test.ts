import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'
import { nodeRequest } from '../helpers/node-http.ts'

describe.skipIf(!dshAvailable())('DSH plugin load (step 0)', () => {
  let dsh: DshInstance
  beforeAll(async () => {
    dsh = await startDsh({
      config: { diagnosticProbeRoute: true },
      trustedHosts: ['dev.example'],
    })
  }, 90_000)
  afterAll(async () => {
    await dsh?.stop()
  })

  it('activates and reports the bound port and upstream target', () => {
    const stderr = dsh.stderr()
    expect(stderr).toContain('[dsh-plus] loaded:')
    expect(stderr).toMatch(/port=\d+/)
    expect(stderr).toContain('[dsh-plus/remote] upstream target is http://127.0.0.1:')
  })

  it('reaches the opt-in diagnostic route with the public Host intact', async () => {
    const response = await nodeRequest(dsh.port, '/dsh-plus-probe', {
      host: 'dev.example',
      origin: 'https://dev.example',
    })
    expect(response.status).toBe(200)
    expect(response.text).toContain('host=dev.example')

    const stderr = dsh.stderr()
    expect(stderr).toContain('[dsh-plus/remote] probe GET host=dev.example')
  })

  it('keeps the browser-trust fence in force', async () => {
    const untrusted = await nodeRequest(dsh.port, '/api', { host: 'evil.example', origin: 'https://evil.example' })
    expect(untrusted.status).toBe(403)

    const trusted = await nodeRequest(dsh.port, '/api', { host: 'dev.example' })
    expect(trusted.status).toBe(401)
  })
})
