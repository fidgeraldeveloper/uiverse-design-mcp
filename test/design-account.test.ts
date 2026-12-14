import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { chromium } from 'playwright'
import { gallery, snapshot } from '../src/design-snapshot.js'
import { findAccess, inspectIdentity } from '../src/design-ui.js'

const card = snapshot.items.find((item) => item.id === 'nightdesk')!
const external = '<a href="https://uiverse.io.example.invalid/design/fixture-only">Download ZIP</a>'

// Use a disposable context. Only the test documents below can answer requests.
async function fixture(t: TestContext) {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const docs = new Map<string, string>()
  const visits: string[] = []
  await context.route('**/*', (route) => {
    const url = route.request().url()
    if (route.request().isNavigationRequest()) visits.push(url)
    const body = docs.get(url)
    if (!body) return route.abort()
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(3000)
  return { page, docs, visits }
}

test('Меню без адреса почты подтверждает пользователя только через однозначное поле Username', async (t) => {
  const { page, docs, visits } = await fixture(t)
  const account = gallery + 'account'
  const menu = (url = account, logout = true) => `
    <header>
      <button aria-haspopup="menu" aria-expanded="false"
        onclick="this.setAttribute('aria-expanded','true');document.querySelector('[role=menu]').hidden=false">
        Profile
      </button>
    </header>
    <div role="menu" hidden>
      <a role="menuitem" href="/design/library">Your library</a>
      <a role="menuitem" href="${url}">Account</a>
      ${logout ? '<div role="menuitem">Log out</div>' : ''}
    </div>`
  const profile = (...names: string[]) =>
    '<main><h1>Account</h1>' +
    names.map((name) => '<div><div>Username</div><div>' + name + '</div></div>').join('') +
    '</main>'
  async function inspect(html: string, ...names: string[]) {
    docs.set(gallery, html)
    docs.set(account, profile(...names))
    visits.length = 0
    await page.goto(gallery)
    return inspectIdentity(page, true)
  }
  const first = await inspect(menu(), '@fixture-user')
  assert.equal(first.state, 'authenticated')
  assert.deepEqual(visits, [gallery, account])
  const second = await inspect(menu(), 'another-user')
  assert.equal(second.state, 'authenticated')
  assert.notEqual(first.identity, second.identity)
  const ambiguous = await inspect(menu(), 'first-user', 'second-user')
  assert.notEqual(ambiguous.state, 'authenticated')
  for (const html of [
    menu('https://uiverse.io.example.invalid/design/account'),
    menu(account + '?next=/other'),
    menu(account, false),
  ]) {
    assert.notEqual((await inspect(html, 'fixture-user')).state, 'authenticated')
    assert.deepEqual(visits, [gallery])
  }
})

test('Среди двух кнопок загрузки распознаётся только явная ZIP-ссылка выбранной системы', async (t) => {
  const { page, docs, visits } = await fixture(t)
  const zip = '<a href="/design/fixture-only">Download ZIP</a>'
  const title = '<h2>Nightdesk</h2>'
  const action = '<section><button>Download</button></section>'
  docs.set(card.source, '<main><h1>Nightdesk</h1></main>')
  await page.goto(card.source)
  async function find(section: string) {
    await page.setContent('<main><h1>Nightdesk</h1><section>' + section + '</section>' + action + '</main>')
    return findAccess(page, card, card.source)
  }
  const link = await find(title + zip)
  assert.ok(link)
  assert.equal(await link.innerText(), 'Download ZIP')
  for (const markup of [
    title + zip + zip,
    title + external,
    '<h2>Cirrus</h2>' + zip,
    '<h2 hidden>Nightdesk</h2>' + zip,
    title + '<h2>Cirrus</h2>' + zip,
  ])
    assert.ok((await find(markup)) === undefined, markup)
  assert.deepEqual(visits, [card.source])
})

test('Одиночная ссылка Download ZIP на чужой домен не подтверждает доступ к комплекту', async (t) => {
  const { page, docs, visits } = await fixture(t)
  docs.set(card.source, '<main><section><h1>Nightdesk</h1>' + external + '</section></main>')
  await page.goto(card.source)
  assert.ok((await findAccess(page, card, card.source)) === undefined)
  assert.deepEqual(visits, [card.source])
})
