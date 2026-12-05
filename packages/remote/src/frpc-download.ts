/**
 * Fetching the `frpc` binary at run time, and caching it outside the package.
 *
 * ## Why the binary is not shipped any more
 *
 * The published tarball used to carry four `frpc` executables (about 64 MB
 * unpacked). npm's publish-time malware scanner read that shape — an npm package
 * containing several megabytes of unsigned native executables that it spawns —
 * as malware, and suspended the publishing account over it. The package now
 * ships **no native executable at all** and downloads the one binary it needs on
 * first use, so what crosses the registry is JavaScript the scanner can read.
 *
 * ## What makes the download trustworthy
 *
 * The binary comes from the release of the MIT-licensed
 * [fatedier/frp](https://github.com/fatedier/frp) project, and the archive is
 * checked against that release's own `frp_sha256_checksums.txt` before anything
 * is extracted. A substituted or corrupted download fails here rather than being
 * executed. The extracted file is written 0755 into a user-owned cache
 * (`<DSH_HOME>/frp/bin/<platform>/frpc` by default) and reused afterwards, so a
 * machine pays for the download once.
 *
 * ## Why this is not a supply-chain hole
 *
 * The same code path that used to fetch at pack time now fetches at run time —
 * same origin, same checksum file, same verification. The difference is who
 * trusts the result: a tarball consumer previously trusted the publisher's build
 * machine; now each machine verifies the upstream release itself.
 */

import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The frp release to fetch. Bump deliberately: frpc and frps must match. */
export const FRP_VERSION = '0.71.1'

/** Where the release assets live. */
const RELEASE_BASE = `https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}`

/**
 * Platforms this module can fetch for, keyed by the frp release asset suffix.
 *
 * Windows is absent on purpose: DSH's real install base is macOS and Linux, and
 * a Windows machine is served by `frpcPath` (an operator-installed binary).
 */
const TARGETS: Readonly<Record<string, string>> = {
  'darwin-arm64': 'darwin_arm64',
  'darwin-x64': 'darwin_amd64',
  'linux-x64': 'linux_amd64',
  'linux-arm64': 'linux_arm64',
}

/** One fetch's outcome, so the caller can phrase a failure. */
export type FrpcFetchResult =
  | { readonly kind: 'ok'; readonly binary: string; readonly cached: boolean }
  | { readonly kind: 'unsupported'; readonly platform: string }
  | { readonly kind: 'failed'; readonly message: string }

/**
 * The asset suffix for the running platform.
 *
 * @param platform - `process.platform`.
 * @param arch - `process.arch`.
 * @returns the frp release suffix, or `undefined` when this build cannot fetch.
 */
export function frpcReleaseTarget(platform: string, arch: string): string | undefined {
  return TARGETS[`${platform}-${arch}`]
}

/**
 * Parse a release checksums file into an asset name → sha256 map.
 *
 * @param text - contents of `frp_sha256_checksums.txt`.
 * @returns the map; empty when nothing parsed.
 */
export function parseFrpChecksums(text: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+(\S+)$/u.exec(line.trim())
    if (match === null) continue
    map.set(match[2] as string, match[1] as string)
  }
  return map
}

/**
 * Read `frpc` out of a `.tar.gz` without a shell.
 *
 * The archive holds one directory (`frp_<version>_<target>/`) with several
 * files; only `frpc` is wanted. Extraction goes through `tar` because
 * re-implementing gunzip+tar for four platforms is more code than it is worth,
 * but the allowlist below refuses any archive whose paths could escape the
 * scratch directory.
 *
 * @param archive - the downloaded `.tar.gz`.
 * @param workDir - scratch directory owned by this function.
 * @param entryDir - the single directory inside the archive.
 * @returns the extracted `frpc` bytes.
 * @throws when the archive lists an unexpected path.
 */
async function extractFrpc(archive: Uint8Array, workDir: string, entryDir: string): Promise<Uint8Array> {
  const { execFileSync } = await import('node:child_process')
  const file = join(workDir, 'frp.tar.gz')
  writeFileSync(file, archive)
  const listing = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' })
  for (const entry of listing.split('\n')) {
    const trimmed = entry.trim()
    if (trimmed === '') continue
    // Absolute paths and any `..` segment would write outside the scratch dir.
    if (trimmed.startsWith('/') || trimmed.split('/').includes('..')) {
      throw new Error(`refusing archive with an unsafe path: ${trimmed}`)
    }
  }
  execFileSync('tar', ['-xzf', file, '-C', workDir])
  const binary = join(workDir, entryDir, 'frpc')
  if (!existsSync(binary)) throw new Error(`the archive has no frpc at ${entryDir}/frpc`)
  return readFileSync(binary)
}

/**
 * Ensure `frpc` is present in `cacheDir`, downloading it once if needed.
 *
 * @param cacheDir - directory this function owns (`<DSH_HOME>/frp/bin` by default).
 * @param options - platform overrides (tests) and a progress sink.
 * @returns the outcome; `binary` is an absolute path when `kind === 'ok'`.
 */
export async function ensureFrpc(
  cacheDir: string,
  options: {
    readonly platform?: string
    readonly arch?: string
    readonly report?: (message: string) => void
  } = {},
): Promise<FrpcFetchResult> {
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const report = options.report ?? ((): void => {})
  const dir = frpcReleaseTarget(platform, arch)
  if (dir === undefined) {
    return { kind: 'unsupported', platform: `${platform}-${arch}` }
  }

  const target = join(cacheDir, `${platform}-${arch}`, 'frpc')
  if (existsSync(target)) return { kind: 'ok', binary: target, cached: true }

  const workDir = join(cacheDir, '.fetch')
  try {
    rmSync(workDir, { recursive: true, force: true })
    mkdirSync(workDir, { recursive: true })

    const name = `frp_${FRP_VERSION}_${dir}.tar.gz`
    report(`fetching frpc ${FRP_VERSION} for ${platform}-${arch}`)

    const checksums = await fetch(`${RELEASE_BASE}/frp_sha256_checksums.txt`)
    if (!checksums.ok) throw new Error(`checksums download failed (${String(checksums.status)})`)
    const expected = parseFrpChecksums(await checksums.text()).get(name)
    if (expected === undefined) throw new Error(`the release lists no checksum for ${name}`)

    const archive = await fetch(`${RELEASE_BASE}/${name}`)
    if (!archive.ok) throw new Error(`download failed (${String(archive.status)})`)
    const bytes = new Uint8Array(await archive.arrayBuffer())
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (actual !== expected) {
      throw new Error(`checksum mismatch for ${name}: expected ${expected}, got ${actual}`)
    }

    const binary = await extractFrpc(bytes, workDir, `frp_${FRP_VERSION}_${dir}`)
    mkdirSync(join(cacheDir, `${platform}-${arch}`), { recursive: true })
    writeFileSync(target, binary)
    chmodSync(target, 0o755)
    report(`frpc cached at ${target}`)
    return { kind: 'ok', binary: target, cached: false }
  } catch (error: unknown) {
    return { kind: 'failed', message: error instanceof Error ? error.message : String(error) }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}
