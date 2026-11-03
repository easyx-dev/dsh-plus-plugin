/**
 * frpc supervisor: write the generated config, run frpc, and keep it alive.
 *
 * ## Why a child process instead of a library
 *
 * The whole point of moving the data plane to frp is to stop maintaining a
 * tunnel protocol implementation. Embedding frp as a library would put us back
 * on that path; a supervised binary keeps the boundary where it belongs.
 *
 * ## What this module must guarantee
 *
 *   - The config file is written **atomically** (temp + rename): frpc reads it at
 *     startup, and a half-written file makes it exit with a parse error.
 *   - The config holds the device key, so both the file (0600) and its directory
 *     (0700) are owner-only.
 *   - A relay outage must not become a permanent outage: the generated config
 *     sets loginFailExit = false, so frpc keeps retrying on its own and this
 *     supervisor never has to restart it for that reason.
 *   - Crash loops are surfaced, not hidden: frpc is restarted with backoff, and
 *     the last stderr lines are kept for the settings panel.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** How frpc looks from the supervisor's point of view. */
export type FrpcState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'running'; readonly pid: number | undefined }
  | {
      readonly phase: 'restarting'
      readonly attempt: number
      readonly retryInMs: number
    }
  | { readonly phase: 'stopped'; readonly reason: string }

/** Restart backoff tuning. */
export interface FrpcBackoff {
  readonly initialMs: number
  readonly maxMs: number
}

/** Default backoff: quick first retry, then settle at 30s. */
export const DEFAULT_FRPC_BACKOFF: FrpcBackoff = {
  initialMs: 1_000,
  maxMs: 30_000,
}

/** Options for one supervisor. */
export interface FrpcOptions {
  /** Absolute path to the frpc binary. */
  readonly binary: string
  /** Directory holding `frpc.toml`; created 0700 when missing. */
  readonly dir: string
  /** Config text to write before starting. */
  readonly configText: string
  /** Diagnostics sink. */
  readonly report: (message: string) => void
  /** State sink, for the settings panel. */
  readonly onState?: (state: FrpcState) => void
  /** Backoff override (tests). */
  readonly backoff?: FrpcBackoff
}
/**
 * The bundled asset directory name for the running platform.
 *
 * Mirrors the layout `scripts/fetch-frpc.mjs` produces (`<os>-<arch>`), so the
 * shipped binary is found without any configuration on the platforms we bundle.
 *
 * @param platform - `process.platform`.
 * @param arch - `process.arch`.
 * @returns directory name, or `undefined` when this platform is not bundled.
 */
export function frpcAssetPlatform(
  platform: string,
  arch: string,
): string | undefined {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64'
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64'
  if (platform === 'linux' && arch === 'x64') return 'linux-x64'
  if (platform === 'linux' && arch === 'arm64') return 'linux-arm64'
  return undefined
}

/**
 * Find the frpc binary.
 *
 * Order matters and is deliberate:
 *
 *   1. an explicit `frpcPath` — wins outright, because an operator who names a
 *      binary means it (pre-installed, pinned version, air-gapped host)
 *   2. the bundled per-platform asset
 *   3. `PATH` — a system-wide install, which covers platforms we do not bundle
 *
 * Returning `undefined` is a real failure now that frp is the only data plane:
 * the caller reports it rather than silently degrading. The platform list is
 * small on purpose (see `fetch-frpc.mjs`), so a missing binary on an unbundled
 * platform is expected and the message says what to do.
 *
 * @param explicit - the configured `frpcPath`, possibly empty.
 * @param assetDir - root directory holding per-platform subdirectories.
 * @returns absolute path when one exists, else `undefined`.
 */
export function resolveFrpcBinary(
  explicit: string,
  assetDir?: string,
): string | undefined {
  if (explicit !== '') return existsSync(explicit) ? explicit : undefined
  if (assetDir !== undefined) {
    const platform = frpcAssetPlatform(process.platform, process.arch)
    if (platform !== undefined) {
      const candidate = join(assetDir, platform, 'frpc')
      if (existsSync(candidate)) return candidate
    }
  }
  return whichSync('frpc')
}

/**
 * Minimal `which` for one command name.
 *
 * Avoids a dependency for a three-line job; the plugin's runtime dependency
 * budget is deliberately tiny.
 *
 * @param name - command name.
 * @returns absolute path, or `undefined` when not found.
 */
function whichSync(name: string): string | undefined {
  const raw = process.env.PATH ?? ''
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
  for (const dir of raw.split(process.platform === 'win32' ? ';' : ':')) {
    if (dir === '') continue
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * Write the config atomically with owner-only permissions.
 *
 * A temp file plus `rename` is the only way to guarantee frpc never observes a
 * partially written TOML: it reads the file once at startup and treats a parse
 * error as fatal.
 *
 * @param dir - target directory (created 0700).
 * @param text - config contents.
 * @returns path of the written config.
 */
export async function writeFrpcConfig(dir: string, text: string): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const target = join(dir, 'frpc.toml')
  const temp = join(dirname(target), `.frpc.toml.${String(process.pid)}.tmp`)
  await writeFile(temp, text, { mode: 0o600 })
  await chmod(temp, 0o600)
  await rename(temp, target)
  return target
}
/** Lines of frpc stderr kept for the settings panel. */
const STDERR_TAIL_LINES = 20

/**
 * Runs one frpc process and restarts it with backoff when it exits.
 *
 * One instance owns one tunnel: this machine's DSH listener. It is deliberately
 * unaware of the relay's policy — it only knows how to keep a binary running and
 * how to report what the binary said.
 */
export class FrpcSupervisor {
  private child: ChildProcess | undefined
  private state: FrpcState = { phase: 'idle' }
  private attempt = 0
  private disposed = false
  private timer: NodeJS.Timeout | undefined
  private readonly stderrTail: string[] = []
  private readonly backoff: FrpcBackoff

  /**
   * @param options - binary, config text, and sinks.
   */
  /** Mutable: `reconfigure` replaces the config text. */
  private options: FrpcOptions

  constructor(options: FrpcOptions) {
    this.options = options
    this.backoff = options.backoff ?? DEFAULT_FRPC_BACKOFF
  }

  /** Current state, for the settings panel. */
  getState(): FrpcState {
    return this.state
  }

  /** Last lines frpc wrote to stderr, newest last. */
  getStderrTail(): readonly string[] {
    return this.stderrTail
  }

  /** Write the config and start supervising. Idempotent while running. */
  async start(): Promise<void> {
    if (this.disposed) throw new Error('frpc: start() after dispose()')
    if (this.child !== undefined) return
    await writeFrpcConfig(this.options.dir, this.options.configText)
    this.spawnOnce()
  }

  /**
   * Replace the config and restart once.
   *
   * Used when the operator re-binds this machine: the relay hands back a new
   * device key, and frpc must be restarted to pick it up (`reload` cannot change
   * `metadatas`, which is where the identity lives).
   *
   * @param configText - the new config.
   */
  async reconfigure(configText: string): Promise<void> {
    if (this.disposed) return
    this.options = { ...this.options, configText }
    await writeFrpcConfig(this.options.dir, configText)
    this.stopChild('reconfigured')
    this.attempt = 0
    this.spawnOnce()
  }

  /** Stop supervising and kill the child. */
  dispose(): void {
    this.disposed = true
    this.clearTimer()
    this.stopChild('disposed')
    this.publish({ phase: 'stopped', reason: 'disposed' })
  }
  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** Spawn frpc once and wire its lifecycle. */
  private spawnOnce(): void {
    const configPath = join(this.options.dir, 'frpc.toml')
    const child = spawn(this.options.binary, ['-c', configPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.child = child
    this.publish({ phase: 'running', pid: child.pid })
    this.options.report(`frpc started (pid ${String(child.pid ?? '?')})`)

    child.stdout?.on('data', (chunk: Buffer) => {
      this.record(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      this.record(chunk)
    })

    child.on('error', (error) => {
      this.options.report(`frpc failed to start: ${error.message}`)
      this.child = undefined
      this.scheduleRestart()
    })

    child.on('exit', (code, signal) => {
      this.child = undefined
      if (this.disposed) return
      this.options.report(`frpc exited (code=${String(code ?? '?')} signal=${String(signal ?? '?')})`)
      this.scheduleRestart()
    })
  }

  /** Keep the last stderr lines, ignoring partial-line noise. */
  private record(chunk: Buffer): void {
    for (const line of chunk.toString('utf8').split(/\r?\n/u)) {
      const text = line.trim()
      if (text === '') continue
      this.stderrTail.push(text)
    }
    while (this.stderrTail.length > STDERR_TAIL_LINES) this.stderrTail.shift()
  }

  /** Stop the child without triggering a restart. */
  private stopChild(reason: string): void {
    const child = this.child
    this.child = undefined
    if (child === undefined) return
    child.kill('SIGTERM')
    this.options.report(`frpc stopped (${reason})`)
  }

  /** Schedule a restart with exponential backoff. */
  private scheduleRestart(): void {
    if (this.disposed || this.timer !== undefined) return
    this.attempt += 1
    const exponential = Math.min(
      this.backoff.maxMs,
      this.backoff.initialMs * 2 ** Math.max(0, this.attempt - 1),
    )
    this.publish({ phase: 'restarting', attempt: this.attempt, retryInMs: exponential })
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.disposed) this.spawnOnce()
    }, exponential)
    this.timer.unref?.()
  }

  /** Clear a pending restart. */
  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  /**
   * Publish a state change.
   *
   * @param state - the new state.
   */
  private publish(state: FrpcState): void {
    this.state = state
    this.options.onState?.(state)
  }
}