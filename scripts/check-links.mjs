// Verify public links offline and one-time login links with a disposable listener.
// No authentication or online navigation takes place.
import { createLaunch } from '../dist/launch.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { chromium, firefox, webkit } from 'playwright'
const engines = { chromium, firefox, webkit }
const names = process.argv.slice(2)
if (!names.length) names.push('chromium')
for (const name of names) assert.ok(Object.hasOwn(engines, name))
const root = await mkdtemp(join(tmpdir(), 'studio-links-'))
process.env.UIVERSE_HOME = join(root, 'data')
process.env.CODEX_HOME = join(root, 'codex')
try {
  const { connect } = await import('../dist/doctor.js')
  const { snapshot, gallery } = await import('../dist/design-snapshot.js')
  const { client } = await connect()
  try {
    const links = []
    for (const id of [null, ...snapshot.items.map((card) => card.id)]) {
      const result = await client.callTool({
        name: 'auth_begin',
        arguments: id ? { id, mode: 'link' } : { mode: 'link' },
      })
      const target = id ? gallery + 'systems/' + id + '?auth=1&next=/systems/' + id : gallery
      assert.equal(result.structuredContent?.login_url, target)
      const block = result.content.find(
        (part) => part.type === 'text' && part.text.startsWith('[Войти в Uiverse Design]('),
      )
      const url = /^\[Войти в Uiverse Design\]\(([^)]+)\)/.exec(block?.text)?.[1]
      assert.equal(url, target)
      links.push(url)
    }
    for (const name of names) {
      const browser = await engines[name].launch({ headless: true })
      try {
        const context = await browser.newContext({ serviceWorkers: 'block', offline: true })
        const requests = []
        await context.route('**/*', async (route) => {
          requests.push(route.request().url())
          await route.abort()
        })
        const page = await context.newPage()
        await page.setContent(
          '<!DOCTYPE html><meta charset="utf-8">' +
            links
              .map((url) => '<p><a href="' + url.replaceAll('&', '&amp;') + '">Войти в Uiverse Design</a></p>')
              .join(''),
        )
        // Capture the engine's parsed destination at the actual click. No site is loaded.
        await page.evaluate(() => {
          document.addEventListener('click', (event) => {
            event.preventDefault()
            if (event.isTrusted && event.target instanceof HTMLAnchorElement)
              event.target.dataset.clicked = event.target.href
          })
        })
        const anchors = page.getByRole('link', { name: 'Войти в Uiverse Design' })
        assert.equal(await anchors.count(), links.length)
        for (let i = 0; i < links.length; i++) {
          await anchors.nth(i).click({ timeout: 5000 })
          assert.equal(await anchors.nth(i).getAttribute('data-clicked'), links[i])
        }
        assert.deepEqual(requests, [])
        await context.close()
        const launch = await createLaunch({ signal: new AbortController().signal, timeoutMs: 10000 })
        try {
          const local = await browser.newPage()
          await local.setContent('<a href="' + launch.login_url + '">Войти в Uiverse Design</a>')
          const response = local.waitForResponse((r) => r.url() === launch.login_url, { timeout: 5000 })
          await local.getByRole('link').click()
          assert.equal((await response).status(), 200)
          await launch.started
          const text = await local.locator('body').innerText()
          assert.match(text, /^Запуск принят/)
          assert.equal((await local.reload())?.status(), 200)
          assert.equal(await local.locator('body').innerText(), text)
          assert.equal(await local.evaluate(() => document.contentType), 'text/plain')
        } finally {
          launch.close()
        }
        console.log(
          JSON.stringify({
            engine: name,
            version: browser.version(),
            publicLinks: links.length,
            codexLinkStatus: 200,
            reloadConfirmed: true,
            studioPage: false,
          }),
        )
      } finally {
        await browser.close()
      }
    }
  } finally {
    await client.close()
  }
} finally {
  await rm(root, { force: true, recursive: true, maxRetries: 4 })
}
