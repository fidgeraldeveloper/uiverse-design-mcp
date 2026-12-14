import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { chromium } from 'playwright'
import { gallery } from '../src/design-snapshot.js'
import { loadGallery, openDesign, readGallery } from '../src/design-ui.js'

async function fixture(t: TestContext, html: string) {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const visits: string[] = []
  await context.route('**/*', (route) => {
    if (!route.request().isNavigationRequest()) return route.abort()
    const url = route.request().url()
    visits.push(url)
    if (url !== gallery && url !== gallery + 'systems/different-slug') return route.abort()
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: url === gallery ? html : '<h1>Sample</h1>',
    })
  })
  return { page: await context.newPage(), visits }
}

function card(id: string, badge: string, name = 'Sample', links = '') {
  return (
    '<article><img alt="' +
    name +
    ' cover screenshot" src="https://storage.uiverse.io/design-systems/' +
    id +
    '/images/revision/cover.png"><div><h2>' +
    name +
    '</h2>' +
    badge +
    '</div>' +
    '<p>A premium workspace with free-form controls. <span>Free</span></p>' +
    '<span>5 files</span>' +
    links +
    '</article>'
  )
}

test('Для тарифа нужны видимые метки или цена в самой карточке', async (t) => {
  const examples = [
    ['basic', '<span> Free </span>', 'free'],
    ['paid', '<span>Premium</span>', 'premium'],
    ['hydrated', '<span><span>$12.99</span></span>', 'premium'],
    ['integer', '<span>$9</span>', 'premium'],
    ['zero', '<span>$0.00</span>', 'unknown'],
    ['trial', '<span>Free trial</span>', 'unknown'],
    ['title', '', 'unknown'],
    ['text', '', 'unknown'],
    ['hidden', '<span hidden>Free</span>', 'unknown'],
    ['opacity', '<div><span style="opacity:0">Free</span></div>', 'unknown'],
    ['control', '<button><span>Free</span></button>', 'unknown'],
    ['conflict', '<span>Free</span><span>Premium</span>', 'unknown'],
    ['sale', '<span>Free</span><span>$1.00</span>', 'unknown'],
    ['unclear', '<span>Free</span><span>€4 per month</span>', 'unknown'],
    ['repeat', '<span>Free</span>', 'unknown'],
  ]
  const { page } = await fixture(
    t,
    examples.map(([id, badge]) => card(id, badge, id === 'title' ? 'Free' : 'Sample')).join('') +
      card('repeat', '<span>Premium</span>'),
  )
  await page.goto(gallery)
  const { items } = await readGallery(page)
  assert.deepEqual(
    items.map((item) => [item.id, item.tier]),
    examples.map(([id, , tier]) => [id, tier]),
  )
})

test('Галерея догружает карточки и выбирает View по обложке и имени, включая одинаковые названия', async (t) => {
  const second = card(
    'actual-id',
    '<span>$9.99</span>',
    'Sample',
    '<a href="/design/systems/other">More</a><a aria-label="View Sample" href="/design/systems/different-slug"></a>',
  )
  const { page, visits } = await fixture(
    t,
    '<div>1 of 2 Results</div><div style="height:1500px"></div>' +
      card(
        'other',
        '<span>Free</span>',
        'Sample',
        '<a aria-label="View Sample" href="/design/systems/other"></a>',
      ) +
      '<template id="next">' +
      second +
      '</template><script>window.addEventListener("scroll",()=>document.body.append(document.querySelector("#next").content),{once:true})</script>',
  )
  const signal = new AbortController().signal
  const data = await loadGallery(page, signal)
  assert.equal(data.reportedTotal, 2)
  assert.equal(data.items.length, 2)
  const selected = data.items.find((d) => d.id === 'actual-id')!
  assert.equal(selected.source, gallery + 'systems/different-slug')
  assert.equal(await openDesign(page, { ...selected, source: gallery }, signal), selected.source)
  assert.deepEqual(visits, [gallery, gallery, selected.source])
})

test('Переход по чужой, неоднозначной или платёжной ссылке исключён', async (t) => {
  const { page, visits } = await fixture(
    t,
    '3 Results' +
      card(
        'external',
        '',
        'Sample',
        '<a aria-label="View Sample" href="https://uiverse.io.example.invalid/design/systems/other"></a>',
      ) +
      card(
        'ambiguous',
        '',
        'Sample',
        '<a aria-label="View Sample" href="/design/systems/different-slug"></a><a aria-label="View Sample" href="/design/systems/other"></a>',
      ) +
      card('purchase', '', 'Sample', '<a href="/design/systems/other">Buy now</a>'),
  )
  const signal = new AbortController().signal
  const { items } = await loadGallery(page, signal)
  assert.equal(items.length, 3)
  for (const item of items) {
    assert.equal(item.source, gallery)
    await assert.rejects(openDesign(page, item, signal), { code: 'ADAPTER_CHANGED' })
  }
  assert.deepEqual(visits, Array(4).fill(gallery))
})
