import assert from 'node:assert/strict'
import { request, type IncomingHttpHeaders } from 'node:http'
import { test, type TestContext } from 'node:test'
import { chromium } from 'playwright'
import { createLaunch, isLaunchURL } from '../src/launch.js'

async function fixture(t: TestContext, timeoutMs = 10_000) {
  const controller = new AbortController()
  const launch = await createLaunch({
    signal: controller.signal,
    timeoutMs,
  })
  t.after(() => launch.close())
  let state = 'pending'
  void launch.started.then(
    () => {
      state = 'started'
    },
    () => {
      state = 'rejected'
    },
  )
  const url = new URL(launch.login_url)
  assert.equal(url.protocol, 'http:')
  assert.equal(url.hostname, '127.0.0.1')
  assert.ok(url.port)
  assert.equal(isLaunchURL(launch.login_url), true)
  assert.equal(url.search + url.hash + url.username + url.password, '')
  assert.equal(new Date(launch.expires_at).toISOString(), launch.expires_at)
  const headers = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-user': '?1' }
  return { launch, controller, url, headers, state: () => state }
}

// Use a fresh loopback socket even when an intentionally wrong Host header is supplied.
function send(url: URL, method = 'GET', suffix = '', headers: Record<string, string> = {}, body?: string) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: url.port,
        method,
        path: url.pathname + suffix,
        headers,
        agent: false,
        signal: AbortSignal.timeout(5000),
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('error', reject)
        response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }))
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

test('Предпросмотр не запускает профиль. После перехода доступен только текст подтверждения', async (t) => {
  const { url, launch, state, headers, controller } = await fixture(t)
  for (const bad of [
    url.href + '?next=abc',
    url.href + '#token',
    url.href.replace('127.0.0.1', '127.0.0.1.example.org'),
    url.href.replace('127.0.0.1', 'user@127.0.0.1'),
    url.href.replace(':' + url.port, ':65536'),
    url.href + '/other',
  ])
    assert.equal(isLaunchURL(bad), false)
  for (const result of [
    await send(url),
    await send(url, 'HEAD'),
    await send(url, 'POST', '', headers),
    await send(url, 'GET', '', { ...headers, host: 'example.invalid' }),
    await send(url, 'GET', '?extra=1', headers),
    await send(url, 'GET', '/other', headers),
    await send(url, 'GET', '', { ...headers, 'sec-fetch-mode': 'cors' }),
    await send(url, 'GET', '', { ...headers, 'sec-fetch-dest': 'iframe' }),
    await send(url, 'GET', '', { ...headers, 'sec-fetch-user': '?0' }),
    await send(url, 'GET', '', { ...headers, 'sec-purpose': 'prefetch' }),
    await send(url, 'GET', '', { ...headers, purpose: 'prefetch' }),
    await send(url, 'GET', '', { ...headers, 'x-moz': 'prefetch' }),
    await send(url, 'GET', '', { ...headers, 'content-length': '1' }, 'x'),
  ]) {
    assert.ok(result.status >= 400 && result.status < 500)
    assert.equal(result.body, '')
  }
  assert.equal(state(), 'pending')
  const action = await send(url, 'GET', '', headers)
  assert.equal(action.status, 200)
  assert.equal(action.headers['content-type'], 'text/plain; charset=utf-8')
  assert.equal(action.body, 'Запуск принят. Войдите в Uiverse в отдельном окне. Эту вкладку можно закрыть.')
  assert.equal(action.headers.location, undefined)
  assert.match(String(action.headers['cache-control']), /no-store/)
  await launch.started
  assert.equal(state(), 'started')
  assert.equal((await send(url)).status, 403)
  assert.equal((await send(url, 'GET', '/other', headers)).status, 404)
  assert.equal((await send(url, 'GET', '', headers)).body, action.body)
  controller.abort()
  await assert.rejects(send(url, 'GET', '', headers), { code: /^ECONN(?:REFUSED|RESET)$/ })
})

test('Повторная навигация не продлевает работу обработчика', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { url, launch, headers } = await fixture(t)
  assert.equal((await send(url, 'GET', '', headers)).status, 200)
  await launch.started
  t.mock.timers.tick(4000)
  assert.equal((await send(url, 'GET', '', headers)).status, 200)
  t.mock.timers.tick(1001)
  await assert.rejects(send(url, 'GET', '', headers), { code: /^ECONN(?:REFUSED|RESET)$/ })
})

test('Истёкшая и отменённая ссылки освобождают локальные слушатели', async (t) => {
  const expired = await fixture(t, 200)
  const cancelled = await fixture(t)
  assert.notEqual(expired.url.pathname, cancelled.url.pathname)
  const expiration = assert.rejects(expired.launch.started, { code: 'LOGIN_TIMEOUT' })
  const cancellation = assert.rejects(cancelled.launch.started)
  cancelled.controller.abort()
  await Promise.all([expiration, cancellation])
  await Promise.all(
    [expired, cancelled].map(async (item) => {
      assert.equal(item.state(), 'rejected')
      await assert.rejects(send(item.url), { code: /^ECONN(?:REFUSED|RESET)$/ })
    }),
  )
})

test('Переход в новую вкладку и повторная навигация показывают одно подтверждение без HTML', async (t) => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const { launch, url } = await fixture(t, 15000)
  const page = await browser.newPage()
  await page.setContent('<a target="_blank" href="' + url.href + '">Войти в Uiverse Design</a>')
  const popup = page.waitForEvent('popup', { timeout: 5000 })
  await page.getByRole('link').click()
  const confirmation = await popup
  await launch.started
  const text = await confirmation.locator('body').innerText()
  assert.match(text, /^Запуск принят/)
  assert.equal((await confirmation.reload())?.status(), 200)
  assert.equal(await confirmation.locator('body').innerText(), text)
  assert.equal(await confirmation.evaluate(() => document.contentType), 'text/plain')
})
