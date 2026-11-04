import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { freePort } from './net.ts'
import { startProcess, runProcess, type RunningProcess } from './process.ts'
import { makeTempDir, removeDir } from './temp.ts'
import { delay } from './time.ts'

const pluginRepo = fileURLToPath(new URL('../..', import.meta.url))
const relayRepo = join(pluginRepo, '..', 'dsh-plus-relay')
const relayApp = join(relayRepo, 'app')
const relayEntry = join(relayApp, '.output/server/index.mjs')

/** The relay application directory, for fixture scripts that need tsx. */
export const relayAppPath = relayApp

/** Whether the sibling relay repository has a production build. */
export function relayAvailable(): boolean {
  return existsSync(relayEntry)
}

/** Shape of the fixture data `scripts/e2e-seed.ts` writes. */
export interface RelaySeed {
  readonly deviceKey: string
  readonly deviceId: string
  readonly adminCookie: string
  readonly [key: string]: unknown
}

/** A running relay backed by a throwaway SQLite file. */
export interface RelayInstance {
  readonly url: string
  readonly host: string
  readonly port: number
  readonly work: string
  readonly dbPath: string
  /** Environment shared by the relay process and its fixture scripts. */
  readonly env: Record<string, string | undefined>
  readonly seed?: RelaySeed
  stop(): Promise<void>
}

/**
 * FRP settings the relay refuses to run without.
 *
 * `readFrpEnv()` answers 503 to `/api/tunnel/frp/config` when either is
 * missing, and `/api/frp/hooks/<secret>` rejects every hook call when the
 * shared secret is empty — so a relay started without these looks healthy on
 * `/health` while no device can ever come online. They are part of the
 * fixture's minimum viable environment, not an optional extra.
 */
const FRP_FIXTURE_ENV: Record<string, string> = {
  // The frpc template is minted for this host; nothing dials it in these suites.
  RELAY_PUBLIC_HOST: 'relay.test',
  FRP_AUTH_TOKEN: 'test-auth-token',
  FRP_HOOK_SECRET: 'test-hook-secret',
}

/** Build the environment a relay process and its fixture scripts share. */
export function createRelayEnv(
  work: string,
  options: { port?: number; extra?: Record<string, string> } = {},
): Record<string, string | undefined> {
  return {
    ...process.env,
    ...FRP_FIXTURE_ENV,
    ...(options.port === undefined ? {} : { PORT: String(options.port) }),
    LOG_LEVEL: 'warn',
    COOKIE_SECURE: 'false',
    DATABASE_URL: join(work, 'relay.db'),
    JWT_SECRET: 'a'.repeat(40),
    ...(options.extra ?? {}),
  }
}

/** Run one of the relay repository's tsx fixture scripts. */
export function runRelayScript(
  env: Record<string, string | undefined>,
  script: string,
  args: readonly string[] = [],
): Promise<{ stdout: string; stderr: string }> {
  return runProcess('npx', ['tsx', script, ...args], { cwd: relayApp, env: env as NodeJS.ProcessEnv })
}

/**
 * Start the sibling relay against a temporary SQLite database.
 *
 * The relay is a separate repository; tests that need it are skipped when its
 * production build is absent rather than failing the whole suite.
 */
export async function startRelay(
  options: { seed?: boolean; migrate?: boolean; env?: Record<string, string> } = {},
): Promise<RelayInstance> {
  const work = await makeTempDir('dsh-plus-relay-')
  const port = await freePort()
  const env = createRelayEnv(work, { port, ...(options.env === undefined ? {} : { extra: options.env }) })
  const dbPath = join(work, 'relay.db')

  if (options.migrate === true) {
    await runRelayScript(env, 'src/db/migrate-cli.ts')
  }

  const running: RunningProcess = await startProcess('node', ['.output/server/index.mjs'], {
    cwd: relayApp,
    env: env as NodeJS.ProcessEnv,
  })
  const url = 'http://127.0.0.1:' + String(port)
  const deadline = Date.now() + 40_000
  let healthy = false
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url + '/health')
      if (response.ok) {
        healthy = true
        break
      }
    } catch {
      // Not listening yet.
    }
    if (running.exited) break
    await delay(200)
  }
  if (!healthy) {
    await running.stop()
    await removeDir(work)
    throw new Error('relay did not become healthy\n' + running.stderr())
  }

  let seed: RelaySeed | undefined
  if (options.seed === true) {
    const seedPath = join(work, 'seed.json')
    await runRelayScript(env, 'scripts/e2e-seed.ts', [seedPath])
    seed = JSON.parse(readFileSync(seedPath, 'utf8')) as RelaySeed
  }

  return {
    url,
    host: '127.0.0.1:' + String(port),
    port,
    work,
    dbPath,
    env,
    ...(seed === undefined ? {} : { seed }),
    async stop() {
      await running.stop()
      await removeDir(work)
    },
  }
}
