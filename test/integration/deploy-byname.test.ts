import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDshHome, dshAvailable, startDsh, type DshInstance } from '../helpers/dsh.ts'
import { packPlugin } from '../helpers/pack.ts'
import { runProcess } from '../helpers/process.ts'
import { relayAvailable, startRelay, type RelayInstance } from '../helpers/relay.ts'
import { makeTempDir, removeDir } from '../helpers/temp.ts'
import { delay, waitFor } from '../helpers/time.ts'

describe.skipIf(!relayAvailable() || !dshAvailable())('deployment by package name', () => {
  let work: string
  let home: string
  let relay: RelayInstance
  let dsh: DshInstance
  let tarball: string

  beforeAll(async () => {
    work = await makeTempDir('dsh-plus-byname-')
    relay = await startRelay({ seed: true })
    tarball = await packPlugin(work)

    home = await createDshHome()
    const profile = join(home, 'profiles/web')
    expect(existsSync(join(profile, 'package.json'))).toBe(true)
    await runProcess('pnpm', ['add', 'file:' + tarball], { cwd: profile })

    const installed = join(profile, 'node_modules/@easyx/dsh-plus')
    expect(existsSync(join(installed, 'dist/index.js'))).toBe(true)
    expect(existsSync(join(installed, 'dist/client.js'))).toBe(true)
    const host = readFileSync(join(installed, 'dist/index.js'), 'utf8')
    expect(host).not.toMatch(/from ['"]@dsh-plus\//)

    const overlay = [
      '- insert:',
      '    - id: dsh-plus',
      "      name: '@easyx/dsh-plus'",
      '      config:',
      "        relayUrl: 'ws://" + relay.host + "/tunnel'",
      "        deviceKey: '" + relay.seed?.deviceKey + "'",
      "        deviceName: 'vitest-byname'",
      '- id: connection',
      '  config:',
      "    trustedHosts: ['" + relay.host + "']",
      '',
    ].join('\n')
    dsh = await startDsh({ home, overlay })
  }, 180_000)

  afterAll(async () => {
    await dsh?.stop()
    await relay?.stop()
    if (home !== undefined) await removeDir(home)
    if (work !== undefined) await removeDir(work)
  })

  it('loads by package name from the profile and reaches the tunnel', async () => {
    await waitFor(() => dsh.stderr().includes('tunnel open'), {
      label: 'tunnel open',
      timeoutMs: 70_000,
      intervalMs: 200,
    })
    expect(dsh.stderr()).toContain('credential=present')
    expect(dsh.stderr()).not.toMatch(/failed to import|ERR_MODULE_NOT_FOUND/)
    await delay(50)
  })
})
