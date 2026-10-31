import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createRelayEnv, relayAvailable, runRelayScript } from '../helpers/relay.ts'
import { makeTempDir, removeDir } from '../helpers/temp.ts'

describe.skipIf(!relayAvailable())('relay device-admin semantics (step 2b)', () => {
  it('disconnects, disables and revokes a device through the real admin actions', async () => {
    const work = await makeTempDir('dsh-plus-admin-')
    try {
      const env = createRelayEnv(work)
      await runRelayScript(env, 'src/db/migrate-cli.ts')
      const seedPath = join(work, 'device.json')
      await runRelayScript(env, 'scripts/e2e-device-seed.ts', [seedPath])
      const seed = JSON.parse(readFileSync(seedPath, 'utf8')) as { id: string; key: string }
      expect(seed.id).toBeTruthy()
      expect(seed.key).toBeTruthy()

      const result = await runRelayScript(
        { ...env, E2E_DEVICE_ID: seed.id, E2E_DEVICE_KEY: seed.key },
        'scripts/e2e-admin-check.ts',
      )
      expect(result.stdout).toContain('PASS')
    } finally {
      await removeDir(work)
    }
  }, 120_000)
})
