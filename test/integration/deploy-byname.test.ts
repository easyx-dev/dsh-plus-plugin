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

  it('loads by package name from the profile and starts the frp data plane', async () => {
    // What "loaded and wired" looks like since the data plane became frp: the
    // plugin fetches the frpc config with the device key, listens with the
    // credential proxy, and leaves a running frpc behind. `tunnel open` was the
    // hand-written protocol's line and no longer exists; `credential=present`
    // went with it.
    //
    // This suite deliberately does not bring up frps: it asserts the plugin's
    // own half (config fetched, proxy listening, frpc spawned), not that a
    // packet crossed a tunnel. `frpc-supervisor-live.test.ts` covers real
    // frpc↔frps traffic.
    await waitFor(() => dsh.stderr().includes('frpc running'), {
      label: 'frpc running',
      timeoutMs: 70_000,
      intervalMs: 200,
    })
    const stderr = dsh.stderr()
    expect(stderr).toContain('credential proxy listening on 127.0.0.1:')
    expect(stderr).toContain('frpc started (pid ')
    expect(stderr).not.toMatch(/failed to import|ERR_MODULE_NOT_FOUND/)
    expect(stderr).not.toMatch(/no frpc binary found|relay did not return an frp config/)
    await delay(50)
  })
})
