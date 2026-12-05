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
 * at "the plugin's browser half is loaded, its footer icon rendered beside the
 * account row, and its dialog opens"; the binding flow itself needs a relay
 * account and is covered by the route-level integration tests instead.
 */
test('loads and executes the plugin browser bundle', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto(base + '/?token=' + encodeURIComponent(state.token))
  await expect(page).toHaveTitle(/DeepSeek Harness/)

  // A fresh DSH_HOME opens the first-run preview notice and then the account
  // "Get started" dialog; both modal masks would swallow the click on the
  // footer entry. Neither is this plugin's UI. They mount one after another,
  // so dismiss until no dialog is left.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await page.getByRole('dialog').count() === 0) break
    const close = page.getByRole('dialog').getByRole('button', { name: 'Close' }).first()
    if (await close.count() > 0 && await close.isVisible()) {
      await close.click()
    } else {
      const proceed = page.getByRole('button', { name: 'Continue' }).first()
      if (await proceed.count() === 0 || !(await proceed.isVisible())) break
      await proceed.click()
    }
    await page.waitForTimeout(300)
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const entry = await page.evaluate(() => {
    const boot = (globalThis as unknown as { __DSH_BOOT__?: { entries?: { id: string; url: string; rev?: string; inject?: string[] }[] } }).__DSH_BOOT__
    return boot?.entries?.find((item) => item.id === '@easyx/dsh-plus') ?? null
  })
  expect(entry, 'the boot graph should contain @easyx/dsh-plus').not.toBeNull()
  expect(entry?.url).toContain('@easyx/dsh-plus')
  // The footer seat is declared by ui-sidebar: without this edge the bundle
  // would materialize first and its slot injection would wait forever.
  expect(entry?.inject ?? []).toContain('@deepseek-ai/dsh-client-ui-sidebar')

  const served = await page.request.get(base + '/' + String(entry?.url))
  expect(served.status()).toBe(200)
  const bundle = await served.text()
  expect(bundle).toContain('__ModuleLoader__.load')
  expect(bundle).toContain('dshRemote')
  // The entry moved from a settings section to the sidebar foot.
  expect(bundle).toContain('sidebar.footer.action')
  // The Git workbench lives in the startup bundle; its comparison component
  // travels as a package-local chunk, which the platform serves next to it.
  expect(bundle).toContain('dshGit')
  expect(bundle).toContain('DIFF_CHUNK = "./client.diff.js"')
  // Chunks are revisioned by the boot graph entry; an empty rev is accepted by
  // the platform's matcher, so the path alone proves the file is served.
  const rev = entry?.rev ?? ''
  const chunk = await page.request.get(
    base + '/plugins/@easyx/dsh-plus/client.diff.js' + (rev === '' ? '' : '?rev=' + encodeURIComponent(rev)),
  )
  expect(chunk.status(), 'the diff chunk should be served by the platform').toBe(200)
  const chunkText = await chunk.text()
  expect(chunkText).toContain('__ModuleLoader__.load')
  expect(chunkText).toContain('chunk: "client.diff.js"')
  expect(chunkText).toContain('diff-tailwindcss-wrapper')

  const panel = await page.request.get(base + '/dsh-plus/state')
  expect(panel.status()).toBe(200)
  expect(await panel.json()).toHaveProperty('tunnel')

  // The launcher is one icon beside the account row, not a labelled row of its
  // own: same horizontal band, to the right of the account trigger.
  const trigger = page.locator('[data-dsh-relay-trigger]')
  await expect(trigger).toHaveCount(1)
  const account = page.locator('[data-slot="settings.launcher"] button').first()
  const triggerBox = await trigger.boundingBox()
  const accountBox = await account.boundingBox()
  expect(triggerBox, 'the relay entry should be laid out').not.toBeNull()
  expect(accountBox, 'the account row should be laid out').not.toBeNull()
  expect(Math.round(triggerBox?.y ?? 0), 'the entry shares the account row').toBeGreaterThanOrEqual(Math.round((accountBox?.y ?? 0) - 8))
  expect(Math.round(triggerBox?.y ?? 0), 'the entry shares the account row').toBeLessThanOrEqual(Math.round((accountBox?.y ?? 0) + 8))
  expect(triggerBox?.x ?? 0, 'the entry sits to the right of the account').toBeGreaterThan((accountBox?.x ?? 0) + (accountBox?.width ?? 0) / 2)
  // Icon-only: no visible text inside the button (its name rides aria-label).
  await expect(trigger).toHaveText('')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Relay')
  // The dialog is body-portaled, so an outside-pointer dismissal keyed on the
  // trigger wrapper would close it on the first click inside. Typing must stay
  // inside the open dialog.
  const field = dialog.getByRole('textbox')
  await field.click()
  await field.fill('https://relay.example.com')
  await expect(dialog).toBeVisible()
  await expect(field).toHaveValue('https://relay.example.com')
  // Escape closes the dialog and returns focus to the trigger.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')

  expect(errors, 'the page should load the plugin bundle without a page error').toEqual([])
})
