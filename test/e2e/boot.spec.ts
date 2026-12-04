import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

const state = JSON.parse(readFileSync(new URL('./.state.json', import.meta.url), 'utf8')) as {
  port: number
  token: string
}
const base = 'http://127.0.0.1:' + String(state.port)

/**
 * Real-browser smoke: the platform boot graph must contain this plugin, the
 * browser bundle must be served and execute without a page error, and the
 * unfenced settings route must answer.
 *
 * The DSH GUI sits behind an API-key gate in a fresh home, so this suite stops
 * at "the plugin's browser half is loaded and healthy"; interacting with the
 * settings panel needs a configured model account and is covered by the
 * route-level integration tests instead.
 */
test('loads and executes the plugin browser bundle', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto(base + '/?token=' + encodeURIComponent(state.token))
  await expect(page).toHaveTitle(/DeepSeek Harness/)

  const entry = await page.evaluate(() => {
    const boot = (globalThis as unknown as { __DSH_BOOT__?: { entries?: { id: string; url: string }[] } }).__DSH_BOOT__
    return boot?.entries?.find((item) => item.id === '@easyx/dsh-plus') ?? null
  })
  expect(entry, 'the boot graph should contain @easyx/dsh-plus').not.toBeNull()
  expect(entry?.url).toContain('@easyx/dsh-plus')

  const served = await page.request.get(base + '/' + String(entry?.url))
  expect(served.status()).toBe(200)
  const bundle = await served.text()
  expect(bundle).toContain('__ModuleLoader__.load')
  expect(bundle).toContain('dshRemote')
  // The Git panel was deleted with packages/git-diff (docs/04 §8): its copy
  // must not come back through the bundle. Same guard as bundle.test.ts.
  expect(bundle).not.toContain('dshGit')

  const panel = await page.request.get(base + '/dsh-plus/state')
  expect(panel.status()).toBe(200)
  expect(await panel.json()).toHaveProperty('tunnel')

  expect(errors, 'the page should load the plugin bundle without a page error').toEqual([])
})
