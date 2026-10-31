import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startProcess, type RunningProcess } from './process.js'
import { makeTempDir, removeDir } from './temp.js'
import { delay, waitFor } from './time.js'

/** A running, isolated DSH instance used by the integration suites. */
export interface DshInstance {
  readonly port: number
  readonly token: string
  readonly home: string
  readonly overlay: string
  readonly stdout: () => string
  readonly stderr: () => string
  stop(): Promise<void>
}

export interface DshOptions {
  /** Mount the plugin; false starts DSH alone (used by relay-side probes). */
  readonly plugin?: boolean
  /** Plugin config keys, serialized as YAML scalars. */
  readonly config?: Readonly<Record<string, string | number | boolean>>
  /** Authorities appended to `connection.config.trustedHosts`. */
  readonly trustedHosts?: readonly string[]
  /** Extra environment for the DSH process. */
  readonly env?: Readonly<Record<string, string>>
  /** Extra command-line arguments. */
  readonly args?: readonly string[]
  /** Profile name; defaults to `web`. */
  readonly profile?: string
  /** Use an existing DSH_HOME (for example one with an installed package). */
  readonly home?: string
  /** Replace the generated overlay with an explicit YAML document. */
  readonly overlay?: string
  /** Remove the DSH_HOME on stop; defaults to true only for a generated home. */
  readonly removeHomeOnStop?: boolean
}

/**
 * Whether this machine (or CI image) has a `dsh` CLI available.
 *
 * Process-level suites call this so a checkout without DSH reports skips rather
 * than a confusing spawn failure.
 */
export function dshAvailable(): boolean {
  return spawnSync('dsh', ['--version'], { stdio: 'ignore' }).status === 0
}

/** The built plugin entry; integration tests require `npm run build` first. */
const pluginEntry = fileURLToPath(new URL('../../dsh-plus/dist/index.js', import.meta.url))

function yamlScalar(value: string | number | boolean): string {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  return "'" + value.replaceAll("'", "''") + "'"
}

function buildOverlay(options: DshOptions): string {
  const lines: string[] = []
  if (options.plugin !== false) {
    if (!existsSync(pluginEntry)) {
      throw new Error('plugin entry is missing: run `npm run build` before the integration suite')
    }
    lines.push('- insert:', '    - id: dsh-plus', "      name: '" + pluginEntry + "'")
    const config = options.config ?? {}
    const keys = Object.keys(config)
    if (keys.length > 0) {
      lines.push('      config:')
      for (const key of keys) {
        const value = config[key]
        if (value !== undefined) lines.push('        ' + key + ': ' + yamlScalar(value))
      }
    }
  }
  if (options.trustedHosts !== undefined && options.trustedHosts.length > 0) {
    lines.push('- id: connection', '  config:', '    trustedHosts: [' + options.trustedHosts.map((host) => "'" + host + "'").join(', ') + ']')
  }
  if (lines.length === 0) return '[]\n'
  return lines.join('\n') + '\n'
}

/** Wait for the launcher's URL line and extract the bound port and launch token. */
function parseReady(output: string): { port: number; token: string } | undefined {
  if (!output.includes('dsh web:')) return undefined
  const port = /127\.0\.0\.1:(\d+)/.exec(output)?.[1]
  const token = /token=([A-Za-z0-9_-]+)/.exec(output)?.[1]
  if (port === undefined || token === undefined) return undefined
  return { port: Number(port), token }
}

/**
 * Start an isolated DSH with an optional plugin mount.
 *
 * The DSH_HOME is a fresh temporary directory, so these tests never touch the
 * operator's `~/.dsh`.
 */
export async function startDsh(options: DshOptions = {}): Promise<DshInstance> {
  const createdHome = options.home === undefined
  const home = options.home ?? (await makeTempDir('dsh-plus-dsh-'))
  const overlay = join(home, 'overlay.yml')
  const overlayYaml = options.overlay ?? buildOverlay(options)
  await writeFile(overlay, overlayYaml, 'utf8')

  const args = [
    '--profile',
    options.profile ?? 'web',
    '--patch',
    overlay,
    '--no-open',
    '--port',
    '0',
    ...(options.args ?? []),
  ]
  const running: RunningProcess = await startProcess('dsh', args, {
    env: { ...process.env, DSH_HOME: home, ...(options.env ?? {}) },
  })

  const deadline = Date.now() + 60_000
  let ready: { port: number; token: string } | undefined
  while (Date.now() < deadline) {
    ready = parseReady(running.stdout())
    if (ready !== undefined) break
    if (running.exited) {
      throw new Error('DSH exited before it was ready\n' + running.stderr())
    }
    await delay(100)
  }
  if (ready === undefined) {
    await running.stop()
    if (createdHome) await removeDir(home)
    throw new Error('timed out waiting for the DSH URL line\n' + running.stderr())
  }

  return {
    port: ready.port,
    token: ready.token,
    home,
    overlay: overlayYaml,
    stdout: running.stdout,
    stderr: running.stderr,
    async stop() {
      await running.stop()
      if (createdHome && options.removeHomeOnStop !== false) await removeDir(home)
    },
  }
}

/**
 * Let DSH create a fresh profile directory, then stop it.
 *
 * Deployment tests need a real `profiles/web` to install the packed package
 * into; DSH owns that layout, so creating it through DSH avoids hard-coding it.
 */
export async function createDshHome(): Promise<string> {
  const home = await makeTempDir('dsh-plus-home-')
  const running = await startProcess('dsh', ['--profile', 'web', '--no-open', '--port', '0'], {
    env: { ...process.env, DSH_HOME: home },
  })
  try {
    await waitFor(() => existsSync(join(home, 'profiles/web/package.json')), {
      label: 'profile directory',
      timeoutMs: 60_000,
      intervalMs: 200,
    })
  } finally {
    await running.stop()
  }
  return home
}
