/**
 * frpc supervisor tests: config permissions, atomic writes, and restart policy.
 *
 * The file-permission assertions are the point: the generated config carries the
 * device key in clear text, so a world-readable file would leak this machine's
 * access to the relay's operator.
 */

import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  frpcAssetPlatform,
  resolveFrpcBinary,
  writeFrpcConfig,
} from '../../packages/remote/src/frpc-supervisor.ts'

const dirs: string[] = []

/** Create a temp directory tracked for cleanup. */
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'frpc-sup-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('writeFrpcConfig', () => {
  it('writes frpc.toml with owner-only permissions', async () => {
    const dir = await tempDir()
    const path = await writeFrpcConfig(dir, 'serverAddr = "relay.example.com"\n')
    expect(path).toBe(join(dir, 'frpc.toml'))
    const info = await stat(path)
    // 0o600: the file holds the device key.
    expect(info.mode & 0o777).toBe(0o600)
    expect(await readFile(path, 'utf8')).toContain('relay.example.com')
  })

  it('creates the directory owner-only', async () => {
    const base = await tempDir()
    const dir = join(base, 'frp')
    await writeFrpcConfig(dir, 'x = 1\n')
    const info = await stat(dir)
    expect(info.mode & 0o777).toBe(0o700)
  })

  it('replaces an existing config atomically', async () => {
    const dir = await tempDir()
    await writeFrpcConfig(dir, 'first = 1\n')
    await writeFrpcConfig(dir, 'second = 2\n')
    const text = await readFile(join(dir, 'frpc.toml'), 'utf8')
    expect(text).toContain('second = 2')
    expect(text).not.toContain('first = 1')
  })
})

describe('frpcAssetPlatform', () => {
  it('maps the platforms the package bundles', () => {
    expect(frpcAssetPlatform('darwin', 'arm64')).toBe('darwin-arm64')
    expect(frpcAssetPlatform('darwin', 'x64')).toBe('darwin-x64')
    expect(frpcAssetPlatform('linux', 'x64')).toBe('linux-x64')
    expect(frpcAssetPlatform('linux', 'arm64')).toBe('linux-arm64')
  })

  it('returns undefined for platforms the package does not bundle', () => {
    // Not an error: the resolver then falls back to PATH, and the caller
    // reports a missing binary with actionable advice.
    expect(frpcAssetPlatform('win32', 'x64')).toBeUndefined()
    expect(frpcAssetPlatform('linux', 'riscv64')).toBeUndefined()
  })
})

describe('resolveFrpcBinary', () => {
  it('returns undefined for an explicit path that does not exist', () => {
    expect(resolveFrpcBinary('/nonexistent/frpc')).toBeUndefined()
  })

  it('finds the bundled binary under its platform directory', async () => {
    const dir = await tempDir()
    const platform = frpcAssetPlatform(process.platform, process.arch)
    if (platform === undefined) return // platform not bundled; covered above
    const { mkdir, writeFile, chmod } = await import('node:fs/promises')
    const assetDir = join(dir, platform)
    await mkdir(assetDir, { recursive: true })
    const binary = join(assetDir, 'frpc')
    await writeFile(binary, '', { mode: 0o755 })
    await chmod(binary, 0o755)
    expect(resolveFrpcBinary('', dir)).toBe(binary)
  })

  it('returns the explicit path when it exists', async () => {
    const dir = await tempDir()
    const path = join(dir, 'frpc')
    await writeFrpcConfig(dir, 'x = 1\n')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path, '', { mode: 0o755 })
    expect(resolveFrpcBinary(path)).toBe(path)
  })
})