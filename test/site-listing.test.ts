import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchListing } from '../src/site-listing.js'

const response = (html: string) =>
  new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
const signal = new AbortController().signal
const card = '<a href="/Test_A/bright-fox-6"><span>Get</span> code</a>'

test('Один анонимный GET, только ссылки на карточки, уникальные по имени и автору', async (t) => {
  const html = [
    card,
    '<a href="/test_a/bright-fox-6">Link to post</a>',
    '<a href="https://uiverse.io/_7754/bright-fox-6" aria-label="Link to post"><svg></svg></a>',
    '<a href="/Test_A/bright-fox-60/" aria-label="Get code"></a>',
    '<a href="/Test_A/bright-fox-61">Not a post</a>',
    '<script><a href="/Test_A/bright-fox-62">Get code</a></script>',
    '<template><a href="/Test_A/bright-fox-63">Get code</a></template>',
    ...[
      '/login/bright-fox-2',
      '/DESIGN/bright-fox-2',
      '/api/bright-fox-2',
      '/admin/bright-fox-2',
      'https://uiverse.io.invalid/Test_A/bright-fox-3',
      '//uiverse.io/Test_A/bright-fox-4',
      'https://other@uiverse.io/Test_A/bright-fox-5',
      'https://uiverse.io:443/Test_A/bright-fox-7',
      '/%2e%2e/bright-fox-8',
      '/Test_A/bright-fox-9?key=secret',
      '/Test_A/bright-fox-10#fragment',
      '/user/Test_A/bright-fox-11',
      '/Test_A/bright-fox-12/more',
      '/Test_A/bad-slug',
    ].map((path) => '<a href="' + path + '">Link to post</a>'),
  ].join('')
  const requests = t.mock.method(globalThis, 'fetch', async (path: string, opts: RequestInit) => {
    assert.equal(path, 'https://uiverse.io/elements?orderBy=recent')
    assert.equal(opts.redirect, 'manual')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.referrerPolicy, 'no-referrer')
    assert.deepEqual(opts.headers, { accept: 'text/html' })
    assert.ok(opts.signal)
    return response(html)
  })
  assert.deepEqual(await fetchListing(undefined, signal), [
    { author: 'Test_A', name: 'bright-fox-6', category: 'Unknown' },
    { author: '_7754', name: 'bright-fox-6', category: 'Unknown' },
    { author: 'Test_A', name: 'bright-fox-60', category: 'Unknown' },
  ])
  assert.equal(requests.mock.callCount(), 1)
})

test('У каждой категории фиксированный маршрут, произвольные значения отклоняются до сети', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', async () => response(card))
  for (const category of ['Notifications', 'Unknown', '../../admin', 'toString', '', 'buttons?orderBy=other']) {
    await assert.rejects(fetchListing(category, signal), { code: 'INVALID_INPUT' })
  }
  assert.equal(requests.mock.callCount(), 0)
  const routes = {
    Buttons: 'buttons',
    Cards: 'cards',
    Inputs: 'inputs',
    loaders: 'loaders',
    'Toggle-switches': 'switches',
    'Radio-buttons': 'radio-buttons',
    Patterns: 'patterns',
    Checkboxes: 'checkboxes',
    Forms: 'forms',
    Tooltips: 'tooltips',
  }
  for (const [category, path] of Object.entries(routes)) {
    assert.deepEqual(await fetchListing(category, signal), [
      { author: 'Test_A', name: 'bright-fox-6', category },
    ])
    assert.equal(requests.mock.calls.at(-1)?.arguments[0], 'https://uiverse.io/' + path + '?orderBy=recent')
  }
})

test('Ограничения, редиректы и непригодная страница завершают запрос без повторных попыток', async (t) => {
  const cases: [Response, string][] = [
    [new Response(card, { status: 403 }), 'SITE_BLOCKED'],
    [new Response(card, { status: 429 }), 'RATE_LIMITED'],
    [response('<title>Just a moment...</title>' + card), 'SITE_BLOCKED'],
    [new Response(card, { headers: { 'cf-mitigated': 'challenge' } }), 'SITE_BLOCKED'],
    [Response.redirect('https://example.invalid/'), 'SITE_LISTING_UNAVAILABLE'],
    [new Response(card), 'SITE_LISTING_UNAVAILABLE'],
    [response('No posts'), 'SITE_LISTING_UNAVAILABLE'],
    [response(card + 'x'.repeat(2 * 1024 * 1024)), 'SITE_LISTING_UNAVAILABLE'],
  ]
  let current: Response
  const requests = t.mock.method(globalThis, 'fetch', async () => current)
  for (const [page, error] of cases) {
    current = page
    await assert.rejects(fetchListing('Cards', signal), { code: error })
  }
  assert.equal(requests.mock.callCount(), cases.length)
})

test('Отмена не инициирует запрос и прерывает начатую операцию', async (t) => {
  const controller = new AbortController()
  const requests = t.mock.method(globalThis, 'fetch', async (_url: string, opts: RequestInit) => {
    controller.abort()
    opts.signal!.throwIfAborted()
    return response(card)
  })
  await assert.rejects(fetchListing(undefined, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(requests.mock.callCount(), 0)
  await assert.rejects(fetchListing(undefined, controller.signal), { name: 'AbortError' })
  assert.equal(requests.mock.callCount(), 1)
})
