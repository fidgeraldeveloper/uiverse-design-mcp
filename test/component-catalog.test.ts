import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const root = await mkdtemp(join(tmpdir(), 'studio-catalog-'))
after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
process.env.UIVERSE_HOME = join(root, 'studio')
process.env.CODEX_HOME = join(root, 'codex')
const { home, sha, prepare } = await import('../src/core.js')
const { invoke } = await import('../src/server.js')
const { parseComponent } = await import('../src/galaxy.js')
const { componentCoverage, searchCatalog, updateSite, clearSite } = await import('../src/component-catalog.js')
const ctx = { signal: new AbortController().signal, progress: async () => {} }
const url = 'https://uiverse.io/Test-Author/bright-dog-12'
const response = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } })
const page =
  '<h1>Button by Test-Author</h1><pre><code class="language-html">&lt;button&gt;Download timetable&lt;/button&gt;</code></pre><pre><code class="language-css">button{color:navy}</code></pre><div>MIT License Copyright - 2026 Test-Author (Author) Permission is hereby granted, free of charge</div>'

async function seed() {
  const dir = join(home, 'galaxy')
  await mkdir(dir)
  const commit = 'd'.repeat(40),
    file = commit + '.sqlite'
  const db = new DatabaseSync(join(dir, file))
  try {
    db.exec('CREATE TABLE components (id TEXT PRIMARY KEY, summary TEXT, words TEXT, raw TEXT)')
    const raw = '<div>Example</div><style>div{color:red}</style>'
    const id = 'Cards/ILKHOERI_swift-panda-38'
    const { html, css, ...data } = parseComponent(id, raw)!
    db.prepare('INSERT INTO components VALUES(?,?,?,?)').run(
      id,
      JSON.stringify({ ...data, hash: sha(raw) }),
      'example',
      raw,
    )
  } finally {
    db.close()
  }
  await writeFile(join(dir, 'active.json'), JSON.stringify({ file, commit, total: 1 }))
}

test('Метаданные, код Galaxy и проверенный код сайта учитываются раздельно', async (t) => {
  await prepare()
  await t.test('Поиск работает без сети, ссылки нельзя показать как готовые исходники', async (t) => {
    const network = t.mock.method(globalThis, 'fetch', async () => {
      throw Error('offline')
    })
    const before = await componentCoverage()
    assert.equal(before.ready, 0)
    assert.equal(before.known, 4384)
    const result = await searchCatalog({ query: 'swift-panda-38', author: 'ilkhoeri', source: 'site' })
    assert.equal(result.total, 1)
    assert.equal(result.ready, 0)
    const [item] = result.items
    assert.equal(item.codeReady, false)
    assert.equal(item.siteUrl, 'https://uiverse.io/ilkhoeri/swift-panda-38')
    assert.ok(!('preview' in item))
    await assert.rejects(invoke('get_preview', { component_id: item.id }), { code: 'SITE_CODE_REQUIRED' })
    await assert.rejects(invoke('get_component', { id: item.id }), { code: 'SITE_CODE_REQUIRED' })
    assert.equal(network.mock.callCount(), 0)
  })
  await seed()
  await t.test('Без дублей при другом регистре автора, пагинация и отдельные фильтры', async () => {
    const coverage = await componentCoverage()
    assert.equal(coverage.known, 4384)
    assert.equal(coverage.ready, 1)
    assert.equal(coverage.linksOnly, 4383)
    assert.equal(
      (await searchCatalog({ source: 'site', author: 'ilkhoeri', query: 'swift-panda-38' })).total,
      0,
    )
    const first = await searchCatalog({ limit: 1 })
    assert.equal(first.items[0].codeReady, true)
    assert.equal(first.nextOffset, 1)
    const next = await searchCatalog({ limit: 1, offset: 1 })
    assert.equal(next.items[0].codeReady, false)
    assert.equal((await searchCatalog({ source: 'ready' })).total, 1)
    assert.equal((await searchCatalog({ offset: 4383 })).nextOffset, null)
    assert.equal((await searchCatalog({ source: 'galaxy' })).total, 1)
  })
  await t.test('Проверенный исходник из ленты доступен поиску, подбору, чтению и превью', async (t) => {
    const network = t.mock.method(globalThis, 'fetch', async (path: string) =>
      response(path === url ? page : '<a href="' + url + '">Get code</a>'),
    )
    assert.equal((await updateSite(ctx, 'Buttons')).added, 1)
    assert.equal((await updateSite(ctx, 'Buttons')).added, 0)
    const before = await componentCoverage()
    const card = await invoke('get_site_component', { url })
    assert.equal(card.siteVerified, true)
    assert.equal(card.category, 'Buttons')
    const after = await componentCoverage()
    assert.equal(after.known, before.known)
    assert.equal(after.ready, before.ready + 1)
    assert.equal(after.linksOnly, before.linksOnly - 1)
    const match = await searchCatalog({ query: 'timetable' })
    assert.equal(match.items[0].id, card.id)
    assert.equal(match.items[0].codeReady, true)
    assert.ok(!('html' in match.items[0]))
    const pick = await invoke('select_components', { task: 'Кнопка скачать', access: 'components' })
    assert.ok(Array.isArray(pick.items))
    assert.equal(pick.items[0].id, card.id)
    const code = await invoke('get_component', { id: card.id })
    assert.equal(code.hash, card.hash)
    assert.ok((await invoke('get_preview', { component_id: card.id, width: 390 })).path)
    assert.equal(network.mock.callCount(), 3)
  })
  await t.test('Отказ сайта не меняет счётчики или сохранённый код', async (t) => {
    const before = await componentCoverage()
    t.mock.method(globalThis, 'fetch', async () => new Response('blocked', { status: 403 }))
    await assert.rejects(updateSite(ctx), { code: 'SITE_BLOCKED' })
    await assert.rejects(invoke('get_site_component', { url }), { code: 'SITE_BLOCKED' })
    assert.deepEqual(await componentCoverage(), before)
    await clearSite()
    assert.equal((await componentCoverage()).ready, 1)
    assert.equal((await componentCoverage()).known, 4384)
  })
})
