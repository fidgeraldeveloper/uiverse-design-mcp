import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'

const root = await mkdtemp(join(tmpdir(), 'studio-select-'))
after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
process.env.UIVERSE_HOME = join(root, 'studio')
process.env.CODEX_HOME = join(root, 'codex')
const { home, prepare, sha } = await import('../src/core.js')
const { parseComponent } = await import('../src/galaxy.js')
const { invoke } = await import('../src/server.js')
const select = (args: Record<string, unknown>) => invoke('select_components', args)

const light = 'Inputs/artist_blue-cat-1'
const dark = 'Inputs/artist_red-cat-2'
const tailwind = 'Inputs/artist_gold-cat-3'
const cart = 'Buttons/artist_small-dog-4'
const download = 'Buttons/artist_green-dog-5'
const search = '<input type="search" aria-label="Search" placeholder="Search">'
const commit = 'c'.repeat(40)

async function seedGalaxy() {
  const dir = join(home, 'galaxy')
  await mkdir(dir)
  const file = commit + '.sqlite'
  const db = new DatabaseSync(join(dir, file))
  try {
    db.exec('CREATE TABLE components (id TEXT PRIMARY KEY, summary TEXT, words TEXT, raw TEXT)')
    const insert = db.prepare('INSERT INTO components VALUES(?,?,?,?)')
    function add(id: string, tags: string, markup: string, styles = '') {
      const raw =
        '<!-- From Uiverse.io by artist Tags: ' +
        tags +
        ' -->\n' +
        markup +
        (styles ? '<style>' + styles + '</style>' : '')
      const { html, css, ...info } = parseComponent(id, raw)!
      const words = html
        .replace(/<[^>]*>/g, ' ')
        .trim()
        .toLowerCase()
      insert.run(id, JSON.stringify({ ...info, hash: sha(raw) }), words, raw)
    }
    add(light, 'input, search, light', search, 'input { background:white; color:black }')
    add(dark, 'input, search, dark', search, 'input { background:black; color:white }')
    add(tailwind, 'input, search, tailwind', search.replace('<input', '<input class="rounded bg-white"'))
    add(cart, 'button, cart', '<button type="button">Add to cart</button>', 'button { color:blue }')
    add(download, 'button, download', '<button type="button">Download</button>', 'button { color:red }')
    add(
      'Buttons/artist_pale-dog-6',
      'button, download',
      '<button onclick="doSomething()">Download</button>',
      'button { color:red }',
    )
    add(
      'Buttons/artist_blue-dog-7',
      'button, download',
      '<button>Download</button>',
      'button { background:url(https://example.invalid/icon) }',
    )
  } finally {
    db.close()
  }
  await writeFile(join(dir, 'active.json'), JSON.stringify({ file, commit, total: 7 }))
}

test('Подбор использует только Galaxy и запрашивает доступ лишь для нового проекта', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('unexpected network')
  })
  await prepare()
  // An unavailable Design catalog must not interfere with a component-only request.
  await writeFile(join(home, 'design.json'), 'invalid')
  const task = 'Магазин с поиском и кнопкой в корзину'
  const project = { task, scope: 'project', access: 'components', technology: 'css', theme: 'dark' }
  await t.test('До синхронизации различает вопрос о доступе и отсутствие индекса', async () => {
    const result = await select({ task, scope: 'project' })
    assert.equal(result.status, 'needs_access_choice')
    assert.match(String(result.question), /Uiverse Design/i)
    assert.ok(Array.isArray(result.options))
    assert.deepEqual(
      result.options.map((o) => o.access),
      ['components', 'design'],
    )
    assert.equal((await select(project)).status, 'catalog_not_ready')
    assert.equal((await select({ task: 'поиск' })).status, 'catalog_not_ready')
  })
  await seedGalaxy()
  await t.test('Бесплатный магазин получает сами элементы с источниками, без систем', async () => {
    const result = await select(project)
    assert.equal(result.status, 'selected')
    assert.ok(Array.isArray(result.items))
    assert.ok(result.items.some((i) => i.id === dark))
    assert.ok(result.items.some((i) => i.id === cart))
    assert.equal(result.items.filter((i) => i.category === 'Inputs').length, 1)
    for (const key of ['systems', 'login_url', 'question', 'job_id']) assert.ok(!(key in result))
    for (const item of result.items) {
      assert.equal(item.license, 'MIT')
      assert.equal(item.author, 'artist')
      assert.equal(item.technology, 'css')
      assert.equal(
        item.sourceUrl,
        'https://github.com/uiverse-io/galaxy/blob/' + commit + '/' + item.id + '.html',
      )
      assert.ok(item.siteUrl.startsWith('https://uiverse.io/artist/'))
      assert.ok(item.reasons.length)
      assert.equal(item.preview.component_id, item.id)
      const source = await invoke('get_component', { id: item.id })
      assert.equal(source.sourceUrl, item.sourceUrl)
      assert.ok(source.html && source.css)
    }
  })
  await t.test('В одной категории сохраняет обе разные задачи', async () => {
    const result = await select({ task: 'Shop', components: ['Download button', 'Add to cart button'] })
    assert.ok(Array.isArray(result.items))
    assert.deepEqual(result.items.map((i) => i.id).sort(), [cart, download].sort())
    assert.deepEqual(result.missing, [])
  })
  await t.test('Одиночное поле для магазина и отказ от входа не добавляют других ролей', async () => {
    const result = await select({ task: 'Добавь поле поиска в каталог товаров без входа', theme: 'light' })
    assert.ok(Array.isArray(result.items))
    assert.deepEqual(
      result.items.map((i) => i.id),
      [light],
    )
    assert.deepEqual(result.missing, [])
    const login = await select({ task: 'Кнопка входа' })
    assert.deepEqual(login.missing, ['Войти'])
    const museum = await select({ task: 'Сайт музея', scope: 'project', access: 'components' })
    assert.deepEqual(museum.items, [])
    assert.ok(Array.isArray(museum.missing) && museum.missing.length)
  })
  await t.test(
    'Даже при доступе к Design выбирает элементы по назначению магазина без обращения к системам',
    async () => {
      const result = await select({ ...project, task: 'Online shop', access: 'design' })
      assert.equal(result.status, 'selected')
      assert.equal(result.source, 'galaxy')
      assert.ok(Array.isArray(result.items))
      assert.deepEqual(result.items.map((i) => i.id).sort(), [cart, dark].sort())
      assert.ok(Array.isArray(result.missing) && result.missing.length)
      for (const key of ['systems', 'login_url', 'question', 'job_id']) assert.ok(!(key in result))
    },
  )
  await t.test('Отбрасывает встроенный обработчик и внешний CSS-ресурс при подборе', async () => {
    const result = await select({ task: 'Кнопка скачать', exclude: [download] })
    assert.deepEqual(result.items, [])
    assert.ok(Array.isArray(result.missing) && result.missing.length)
  })
  await t.test(
    'Учитывает тему, стек и исключённые варианты, пропуск не заполняет чужим элементом',
    async () => {
      const args = { task: 'Search input', theme: 'light', technology: 'css' }
      for (const [options, expected] of [
        [args, light],
        [{ ...args, theme: 'dark' }, dark],
        [{ ...args, technology: 'tailwind' }, tailwind],
        [{ ...args, exclude: [light] }, dark],
      ] as const) {
        const result = await select(options)
        assert.ok(Array.isArray(result.items))
        assert.deepEqual(
          result.items.map((i) => i.id),
          [expected],
        )
      }
      const missing = await select({ ...args, exclude: [light, dark] })
      assert.deepEqual(missing.items, [])
      assert.ok(Array.isArray(missing.missing) && missing.missing.length)
    },
  )
  assert.equal(requests.mock.callCount(), 0)
  assert.deepEqual(await readdir(join(home, 'jobs')), [])
  assert.deepEqual(
    (await readdir(home)).filter((name) => /^(?:profile|auth)/.test(name)),
    [],
  )
})

test('Схема не принимает пустую задачу, неизвестный режим или произвольные пути', async () => {
  for (const args of [
    { task: ' ' },
    { task: 'Поиск', access: 'paid' },
    { task: 'Search', exclude: ['../bad/path'] },
  ])
    await assert.rejects(select(args), { code: 'INVALID_INPUT' })
})
