import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'

const root = await mkdtemp(join(tmpdir(), 'studio-public-card-'))
after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
process.env.UIVERSE_HOME = join(root, 'studio')
process.env.CODEX_HOME = join(root, 'codex')
const { home, sha, prepare } = await import('../src/core.js')
const { getSiteComponent } = await import('../src/site-component.js')
const { parseComponent, searchComponents } = await import('../src/galaxy.js')
const url = 'https://uiverse.io/Test-Author/bright-dog-12'
const html = '<pre><code class="language-html">&lt;button&gt;Save&lt;/button&gt;</code></pre>'
const css = '<pre><code class="language-css">button{color:blue}</code></pre>'
const license =
  '<section>MIT License Copyright - 2026 Test-Author (Author) Permission is hereby granted, free of charge</section>'
const page = (blocks: string, notice = license) => '<h1>Button by Test-Author</h1>' + blocks + notice
const htmlResponse = (body: string) =>
  new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })

test('Некорректные адреса не вызывают сетевых запросов', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('unexpected network')
  })
  for (const candidate of [
    'https://localhost/artist/bright-dog-12',
    url.replace('https:', 'http:'),
    url.replace('.io/', '.io.invalid/'),
    url.replace('.io/', '.io:443/'),
    url.replace('uiverse', 'user@uiverse'),
    url.replace('Test-Author', 'design'),
    url.replace('Test-Author', '-author'),
    url.replace('Test-Author', '_author%2fother'),
    url.replace('Test-Author', '_' + 'a'.repeat(63)),
    url.replace('Test-Author', '..'),
    url.replace('Test-Author', '%2e%2e'),
    url + '?next=/other',
    url + '#test',
    url + '/other',
    url + '\\more',
    'https://uiverse.io/design/systems/nightdesk',
  ])
    await assert.rejects(getSiteComponent(candidate), { code: 'INVALID_INPUT' })
  assert.equal(requests.mock.callCount(), 0)
})

test('Видимые парные HTML/CSS и отдельный Tailwind принимаются с MIT автора, через один анонимный GET', async (t) => {
  let response = page(html + css).replace('by Test-Author', 'by <a><span>TA</span>Test-Author</a>')
  const fetch = t.mock.method(globalThis, 'fetch', async (path: string, opts: RequestInit) => {
    assert.equal(path, url)
    assert.equal(opts.redirect, 'manual')
    assert.equal(opts.credentials, 'omit')
    assert.deepEqual(opts.headers, { accept: 'text/html' })
    assert.equal(opts.referrerPolicy, 'no-referrer')
    return htmlResponse(response)
  })
  const live = await getSiteComponent(url + '/')
  assert.equal(live.source, 'uiverse_site')
  assert.equal(live.siteUrl, url)
  assert.equal(live.siteVerified, true)
  assert.equal(live.license, 'MIT')
  assert.equal(live.licenseUrl, url)
  assert.equal(live.author, 'Test-Author')
  assert.equal(live.html, '<button>Save</button>')
  assert.equal(live.css, 'button{color:blue}')
  assert.equal(live.hash, sha(JSON.stringify([live.html, live.css])))
  assert.equal(fetch.mock.callCount(), 1)
  response = page('<pre data-language="tailwind">&lt;button class="flex"&gt;Save&lt;/button&gt;</pre>')
  const tailwind = await getSiteComponent(url)
  assert.equal(tailwind.technology, 'tailwind')
  assert.equal(tailwind.css, '')
  assert.equal(fetch.mock.callCount(), 2)
})

test('Отдельные панели исходников не смешиваются с сокращённым Agent и не требуют дополнительных запросов', async (t) => {
  const prompt =
    '<section role="tabpanel" aria-label="Agent">Use with your AI agent' +
    html.replace('Save', 'Short') +
    css.replace('blue}', 'red…') +
    'Copy prompt</section>'
  const panels =
    '<button role="tab" id="html-tab">HTML</button>' +
    '<div role="tabpanel" aria-labelledby="html-tab">' +
    html +
    '</div>' +
    '<div id="styles">' +
    css +
    '</div><button aria-controls="styles">CSS</button>'
  const author = '_7754'
  const target = url.replace('Test-Author', author)
  let body = prompt + panels
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    htmlResponse(page(body).replaceAll('Test-Author', author)),
  )
  const pair = await getSiteComponent(target)
  assert.equal(pair.author, author)
  assert.equal(pair.source, 'uiverse_site')
  assert.equal(pair.html, '<button>Save</button>')
  assert.equal(pair.css, 'button{color:blue}')
  body = prompt + '<div data-tab="tailwind"><pre>&lt;input class="flex"&gt;</pre></div>'
  const tailwind = await getSiteComponent(target)
  assert.equal(tailwind.technology, 'tailwind')
  assert.equal(tailwind.html, '<input class="flex">')
  assert.equal(tailwind.css, '')
  body = 'Use with your AI agent<pre>short</pre>Copy prompt' + panels
  assert.equal((await getSiteComponent(target)).html, pair.html)
  assert.equal(fetch.mock.callCount(), 3)
})

test('При неоднозначных панелях, неполных исходниках или проверке доступа нет догрузки и исполнения скриптов', async (t) => {
  const prompt = '<section data-tab="agent">Use with your AI agent' + html + css + 'Copy prompt</section>'
  const markup = '<section data-tab="html">' + html + '</section>'
  const styles = '<section data-tab="css">' + css + '</section>'
  let current: Response
  const fetch = t.mock.method(globalThis, 'fetch', async () => current)
  const rejected = [
    prompt,
    prompt + html + css,
    prompt + markup,
    prompt + markup + styles.replace('blue}', 'blue'),
    prompt + markup + styles.replace('data-tab="css"', 'data-tab="html"'),
    prompt + markup + styles.replace('<section', '<section hidden'),
    prompt + '<section data-tab="agent">' + markup + styles + '</section>',
    prompt + markup + '<section role="tabpanel" aria-label="html">' + styles + '</section>',
    prompt + '<script src="/assets/app.js"></script><button>HTML</button><button>CSS</button>',
  ]
  for (const body of rejected) {
    current = htmlResponse(page(body))
    await assert.rejects(getSiteComponent(url), { code: 'SITE_CODE_UNAVAILABLE' })
  }
  current = htmlResponse('<title>Just a moment...</title>' + page(html + css))
  await assert.rejects(getSiteComponent(url), { code: 'SITE_BLOCKED' })
  current = htmlResponse(page(html + css))
  current.headers.set('cf-mitigated', 'challenge')
  await assert.rejects(getSiteComponent(url), { code: 'SITE_BLOCKED' })
  current = new Response('wait', { status: 429 })
  await assert.rejects(getSiteComponent(url), { code: 'RATE_LIMITED' })
  assert.equal(fetch.mock.callCount(), rejected.length + 3)
})

test('Обрезанные примеры, скрытый код, лишние блоки, чужая лицензия и перенаправления отклоняются', async (t) => {
  let current: Response
  const fetch = t.mock.method(globalThis, 'fetch', async () => current)
  const pages = [
    page(html + css, ''),
    page(html + css, license.replace('Test-Author', 'Other')),
    page(html + css).replace('Button by Test-Author', 'Button by Other'),
    page('Use with your AI agent' + html + css + 'Copy prompt'),
    page(html + css + css),
    page(html),
    page(html + css.replace('blue}', 'blue')),
    page(html.replace('&lt;/button&gt;', '') + css),
    page(html + '<script>' + css + '</script>'),
    page(html + '<div hidden>' + css + '</div>'),
    page(html + '<div class="hidden">' + css + '</div>'),
    page(html + '<div aria-hidden="true">' + css + '</div>'),
    page(html + css.replace('blue', 'blue<span hidden>;</span>')),
    page(html + css.replace('blue}', 'blue}…')),
  ]
  for (const body of pages) {
    current = htmlResponse(body)
    await assert.rejects(getSiteComponent(url), { code: 'SITE_CODE_UNAVAILABLE' })
  }
  current = new Response(page(html + css), {
    status: 302,
    headers: { location: 'https://example.invalid/', 'content-type': 'text/html' },
  })
  await assert.rejects(getSiteComponent(url), { code: 'SITE_CODE_UNAVAILABLE' })
  current = htmlResponse(' '.repeat(2 * 1024 * 1024) + page(html + css))
  await assert.rejects(getSiteComponent(url), { code: 'SITE_CODE_UNAVAILABLE' })
  assert.equal(fetch.mock.callCount(), pages.length + 2)
})

test('При отказе сайта возвращается только точное совпадение Galaxy с источником и причиной', async (t) => {
  await prepare()
  const dir = join(home, 'galaxy')
  await mkdir(dir)
  const commit = 'a'.repeat(40)
  const file = commit + '.sqlite'
  const db = new DatabaseSync(join(dir, file))
  try {
    db.exec('CREATE TABLE components (id TEXT PRIMARY KEY, summary TEXT, words TEXT, raw TEXT)')
    for (const id of [
      'Buttons/test_user_red-cat-1',
      'Buttons/test_user_red-cat-12',
      'Cards/test_user_red-cat-12',
    ]) {
      const raw = '<button>Local</button><style>button {color:red}</style>'
      const { html, css, ...info } = parseComponent(id, raw)!
      const data = { ...info, hash: sha(raw) }
      db.prepare('INSERT INTO components VALUES(?,?,?,?)').run(id, JSON.stringify(data), '', raw)
    }
  } finally {
    db.close()
  }
  await writeFile(join(dir, 'active.json'), JSON.stringify({ file, commit }))
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('blocked', { status: 403 }))
  const entry = 'https://uiverse.io/test_user/red-cat-1'
  const result = await getSiteComponent(entry)
  assert.equal(result.source, 'galaxy')
  assert.equal(result.id, 'Buttons/test_user_red-cat-1')
  assert.equal(result.siteVerified, false)
  assert.equal(result.fallbackReason, 'SITE_BLOCKED')
  assert.equal(result.commit, commit)
  assert.equal(result.siteUrl, entry)
  assert.equal(result.siteUrl, (await searchComponents({ author: 'test_user' })).items[0].siteUrl)
  assert.equal(result.html, '<button>Local</button>')
  assert.ok(result.sourceUrl.endsWith('/' + result.id + '.html'))
  assert.ok(!('raw' in result))
  await assert.rejects(getSiteComponent(entry + '2'), { code: 'SITE_BLOCKED' })
  await assert.rejects(getSiteComponent(entry + '9'), { code: 'SITE_BLOCKED' })
  assert.equal(fetch.mock.callCount(), 3)
})
