import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runProcess } from '../helpers/process.ts'
import { makeTempDir, removeDir } from '../helpers/temp.ts'

const pkgDir = fileURLToPath(new URL('../../dsh-plus', import.meta.url))
// Kept in sorted order: the assertion compares against a sorted `tar tzf`.
// The tarball carries **no native executable**: an npm package containing four
// multi-megabyte binaries was read by npm's publish-time scanner as malware and
// got the publishing account suspended. `frpc` is fetched at run time instead
// (packages/remote/src/frpc-download.ts), so this list is deliberately short —
// a new entry here should be a deliberate decision, not a build side effect.
const expectedFiles = [
  'package/README.md',
  'package/cordis.patch.yml',
  'package/dist/client.diff.js',
  'package/dist/client.js',
  'package/dist/client.mermaid.js',
  'package/dist/index.js',
  'package/package.json',
]

describe('packed npm package', () => {
  let work: string
  let tarball: string
  let extract: string
  let app: string

  beforeAll(async () => {
    expect(existsSync(join(pkgDir, 'dist/index.js'))).toBe(true)
    expect(existsSync(join(pkgDir, 'dist/client.js'))).toBe(true)

    work = await makeTempDir('dsh-plus-pack-')
    const packed = await runProcess('npm', [
      'pack', '--silent', '--cache', join(work, 'npm-cache'), '--pack-destination', work,
    ], { cwd: pkgDir })
    tarball = join(work, packed.stdout.trim().split('\n').pop() ?? '')
    expect(existsSync(tarball)).toBe(true)

    extract = join(work, 'extract')
    mkdirSync(extract, { recursive: true })
    await runProcess('tar', ['xzf', tarball, '-C', extract])

    app = join(work, 'app')
    mkdirSync(app, { recursive: true })
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'package-verify', private: true, type: 'module' }))
  }, 180_000)

  afterAll(async () => {
    if (work !== undefined) await removeDir(work)
  })

  it('ships exactly the publishable files', async () => {
    const listed = await runProcess('tar', ['tzf', tarball])
    expect(listed.stdout.trim().split('\n').sort()).toEqual(expectedFiles)
    expect(existsSync(join(extract, 'package/src'))).toBe(false)
    expect(existsSync(join(extract, 'package/packages'))).toBe(false)
    // Nothing executable ships: this is the property the registry's scanner
    // objected to, and the reason the account was suspended.
    expect(existsSync(join(extract, 'package/assets'))).toBe(false)
  })

  it('declares a complete plugin manifest', () => {
    const manifest = JSON.parse(readFileSync(join(extract, 'package/package.json'), 'utf8')) as Record<string, unknown> & {
      main?: string
      exports?: Record<string, string>
      dsh?: { bundle?: { patch?: string }; client?: { platform?: string } }
      files?: string[]
      engines?: { dsh?: string }
      repository?: { type?: string; url?: string; directory?: string }
    }
    expect(manifest.name).toBe('@easyx/dsh-plus')
    expect(manifest.main).toBe('dist/index.js')
    // Provenance refuses to publish when this is missing or names another repo:
    // npm compares it against the GitHub repository the workflow ran in.
    expect(manifest.repository?.url).toContain('github.com/easyx-dev/dsh-plus-plugin')
    expect(manifest.exports?.['./client']).toBe('./dist/client.js')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.dsh?.client?.platform).toBe('web')
    expect(manifest.files).toContain('dist/index.js')
    expect(manifest.files).toContain('dist/client.js')
    expect(typeof manifest.engines?.dsh).toBe('string')
  })

  it('publishes a self-contained Host bundle and a loadable client bundle', () => {
    const host = readFileSync(join(extract, 'package/dist/index.js'), 'utf8')
    expect(host).not.toMatch(/from ['"]@dsh-plus\//)
    expect(host).toContain('apply')

    const client = readFileSync(join(extract, 'package/dist/client.js'), 'utf8')
    expect(client).toContain('__ModuleLoader__.load')
    expect(client).toContain('id: "@easyx/dsh-plus"')
    expect(client).toContain('dshRemote')
    // The Git workbench's tree, reads and chunk loader live in the startup
    // bundle; the comparison component itself is a separate chunk.
    expect(client).toContain('dshGit')
    expect(client).toContain('DIFF_CHUNK = "./client.diff.js"')
    expect(client).toContain('require.async(DIFF_CHUNK)')
    expect(client).not.toContain('require("node:')
  })

  it('installs and exports the documented contract', async () => {
    await runProcess('npm', [
      'install', '--silent', '--no-audit', '--no-fund', '--cache', join(work, 'npm-cache'), tarball,
    ], { cwd: app })

    const entry = join(app, 'node_modules/@easyx/dsh-plus/dist/index.js')
    expect(existsSync(entry)).toBe(true)
    const mod = (await import(pathToFileURL(entry).href)) as {
      name: string
      inject: string[]
      apply: unknown
      Config: new (input: Record<string, unknown>) => Record<string, unknown>
    }
    expect(mod.name).toBe('dsh-plus')
    expect(Array.isArray(mod.inject)).toBe(true)
    expect(typeof mod.apply).toBe('function')
    expect(typeof mod.Config).toBe('function')

    // The sample value follows the current contract: `relayUrl` is the relay's
    // site root now that the dedicated `/tunnel` endpoint is gone.
    const cfg = new mod.Config({ relayUrl: 'https://relay.example', commandFilesMaxBytes: 4096 })
    expect(cfg.relayUrl).toBe('https://relay.example')
    expect(cfg.commandFilesMaxBytes).toBe(4096)
    // Assert fields that exist: `framing` and `dataPlane` went away with the
    // hand-written frame protocol (docs/08-frp-数据面方案.md), and the Git
    // panel's `gitEnabled`/`gitTimeoutMs` with the module itself.
    expect(cfg.frpcPath).toBe('')
    expect(cfg.commandFilesEnabled).toBe(true)
    expect('enrollCode' in cfg).toBe(false)
    expect(cfg.gitEnabled).toBe(true)
    expect(cfg.gitTimeoutMs).toBe(10_000)
    expect(cfg.gitAutoRefreshMs).toBe(5_000)
    expect('designEnabled' in cfg).toBe(false)
  }, 180_000)
})