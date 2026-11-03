#!/usr/bin/env node
/**
 * Fetch the `frpc` binaries that ship with the published plugin.
 *
 * ## Why fetch instead of commit
 *
 * The binaries are ~15 MB each and change on every frp release. Committing them
 * would bloat the repository and make the version impossible to audit from git;
 * fetching them at pack time keeps the source honest and pins the version in one
 * place (`FRP_VERSION`).
 *
 * ## What gets fetched
 *
 * Only the platforms a DSH machine realistically runs on. A machine on any other
 * platform is not broken: the plugin falls back to `PATH`, and the operator can
 * point `frpcPath` at a binary they installed. Bundling all 17 release targets
 * would add ~100 MB for platforms nobody runs DSH on.
 *
 * The checksums are verified against the release's own checksums file, so a
 * corrupted or substituted download fails the build rather than shipping.
 */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The frp release to ship. Bump deliberately: frpc and frps must match. */
const FRP_VERSION = '0.71.1'

/**
 * Platforms to bundle, keyed by the frp release asset suffix.
 *
 * `amd64` and `arm64` on macOS and Linux cover DSH's real install base; Windows
 * users are handled by the `PATH` fallback plus `frpcPath`.
 */
const TARGETS = [
  { asset: 'darwin_arm64', dir: 'darwin-arm64' },
  { asset: 'darwin_amd64', dir: 'darwin-x64' },
  { asset: 'linux_amd64', dir: 'linux-x64' },
  { asset: 'linux_arm64', dir: 'linux-arm64' },
]

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const assetsDir = join(packageDir, 'assets', 'frpc')

/** Fail the build with a readable reason. */
function fail(message) {
  process.stderr.write(`fetch-frpc: ${message}\n`)
  process.exit(1)
}

/**
 * Parse a release checksums file into a name → sha256 map.
 *
 * @param text - contents of the `frp_sha256_checksums.txt` asset.
 * @returns map from asset file name to lowercase hex digest.
 */
function parseChecksums(text) {
  const map = new Map()
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+(\S+)$/u.exec(line.trim())
    if (match === null) continue
    map.set(match[2], match[1])
  }
  return map
}
/**
 * Download one release asset.
 *
 * @param url - absolute URL.
 * @returns response body as bytes.
 */
async function download(url) {
  const response = await fetch(url)
  if (!response.ok) fail(`download failed (${String(response.status)}): ${url}`)
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Extract `frpc` from a `.tar.gz` without a shell dependency.
 *
 * Uses `tar` from PATH: the plugin build already requires Node 24 on a POSIX
 * shell, and re-implementing gunzip+tar in JS for four targets is not worth the
 * code. The extraction is confined to a temp directory and only the single
 * binary is copied out.
 *
 * @param archive - path to the downloaded `.tar.gz`.
 * @param workDir - scratch directory owned by this script.
 * @param assetDir - directory name inside the archive.
 * @returns absolute path to the extracted `frpc`.
 */
async function extractFrpc(archive, workDir, assetDir) {
  const { execFile } = await import('node:child_process')
  await new Promise((resolvePromise, rejectPromise) => {
    execFile('tar', ['-xzf', archive, '-C', workDir], (error) => {
      if (error !== null) rejectPromise(error)
      else resolvePromise()
    })
  })
  return join(workDir, assetDir, 'frpc')
}

async function main() {
  const base = `https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}`
  process.stderr.write(`fetch-frpc: frp v${FRP_VERSION}\n`)

  const checksumText = new TextDecoder().decode(
    await download(`${base}/frp_sha256_checksums.txt`),
  )
  const checksums = parseChecksums(checksumText)
  if (checksums.size === 0) fail('checksums file was empty or unparsable')

  await mkdir(assetsDir, { recursive: true })
  const workDir = join(packageDir, '.frpc-work')
  await rm(workDir, { recursive: true, force: true })
  await mkdir(workDir, { recursive: true })

  try {
    for (const target of TARGETS) {
      const name = `frp_${FRP_VERSION}_${target.asset}.tar.gz`
      const expected = checksums.get(name)
      if (expected === undefined) fail(`no checksum for ${name}`)

      const archive = join(workDir, name)
      const bytes = await download(`${base}/${name}`)
      const actual = createHash('sha256').update(bytes).digest('hex')
      if (actual !== expected) {
        fail(`checksum mismatch for ${name}: expected ${expected}, got ${actual}`)
      }
      await writeFile(archive, bytes)

      const extracted = await extractFrpc(archive, workDir, `frp_${FRP_VERSION}_${target.asset}`)
      const outDir = join(assetsDir, target.dir)
      await mkdir(outDir, { recursive: true })
      const outFile = join(outDir, 'frpc')
      await writeFile(outFile, await readFile(extracted))
      await chmod(outFile, 0o755)
      process.stderr.write(`fetch-frpc: ${target.dir} ok\n`)
    }
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }

  process.stderr.write(`fetch-frpc: ${String(TARGETS.length)} targets ready\n`)
}

await main()
