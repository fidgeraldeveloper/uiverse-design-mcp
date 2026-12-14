import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { buffer } from 'node:stream/consumers'
import { chromium } from 'playwright'
import { ZipFile } from 'yazl'

const root = await mkdtemp(join(tmpdir(), 'studio-design-'))
process.env.UIVERSE_HOME = join(root, 'data')
process.env.UIVERSE_LOGIN_MS = '30000'
process.env.UIVERSE_PAGE_MS = '45000'
process.env.UIVERSE_DOWNLOAD_MS = '15000'
const { prepare, home, withLock, writeJson, problem } = await import('../src/core.js')
const {
  authBegin,
  authLogout,
  authStatus,
  downloadDesign,
  getAccountId,
  getDesign,
  listDesigns,
  refreshDesign,
} = await import('../src/design.js')
const { detail, responseError, inspectIdentity, readGallery } = await import('../src/design-ui.js')
const { snapshot, gallery } = await import('../src/design-snapshot.js')
const { jobStatus, startJob, stopPrivateJobs, waitJob } = await import('../src/jobs.js')
const { invoke } = await import('../src/server.js')
await prepare()
after(() => rm(root, { force: true, recursive: true, maxRetries: 3 }))
const ctx = { signal: new AbortController().signal, progress: async () => {} }

test('Публичный снимок имеет явную границу, карточки и URLs, ID не подменяется произвольным URL', async () => {
  const page = await listDesigns({ limit: 1 })
  assert.equal(page.mode, 'snapshot')
  assert.equal(page.total, 30)
  assert.equal(page.reportedTotal, 58)
  assert.equal(page.partial, true)
  assert.equal(page.nextOffset, 1)
  assert.equal(page.items[0]?.access, 'unknown')
  assert.equal((await listDesigns({ query: 'NoSuchSystem123' })).total, 0)
  assert.equal((await listDesigns({ query: 'таблицы' })).items[0]?.id, 'nightdesk')
  const ids = new Set(snapshot.items.map((card) => card.id))
  assert.equal(ids.size, snapshot.items.length)
  for (const card of snapshot.items) {
    assert.equal(new URL(card.preview).host, 'storage.uiverse.io')
    assert.equal(new URL(card.preview).search, '')
    assert.equal(card.source === gallery || detail(card.source), true)
  }
  for (const url of [
    'https://evil.invalid',
    'file:///a',
    gallery + 'systems/grid?signature=hidden',
    'https://uiverse.io.example.org/design/systems/grid',
    'https://evil@uiverse.io/design/systems/grid',
  ]) {
    assert.equal(detail(url), false)
    await assert.rejects(downloadDesign(url, ctx), { code: 'NOT_FOUND' })
  }
})

test('Ограничение сайта, отсутствие прав и сетевые ошибки различимы, детали запроса скрыты', () => {
  assert.equal(responseError(403, 'Attention Required! | Cloudflare', true)?.code, 'ACTION_REQUIRED')
  assert.equal(responseError(403, '', true)?.code, 'NOT_ENTITLED')
  assert.equal(responseError(401, '')?.code, 'AUTH_REQUIRED')
  assert.equal(responseError(429, '')?.code, 'RATE_LIMITED')
  assert.equal(responseError(503, '')?.code, 'NETWORK_ERROR')
  assert.equal(responseError(404, '')?.code, 'ADAPTER_CHANGED')
  assert.ok(!JSON.stringify(problem(responseError(503, '?signature=hidden'))).includes('hidden'))
})

test('Параллельное открытие профиля и сбой предыдущего владельца', async () => {
  await writeJson(join(home, 'auth.json'), { status: 'login_pending', epoch: 'fixture' })
  await withLock('profile', async () => {
    assert.equal((await authStatus()).status, 'login_pending')
    await assert.rejects(authBegin(ctx), { code: 'PROFILE_BUSY' })
    await assert.rejects(authLogout(), { code: 'PROFILE_BUSY' })
  })
  assert.equal((await authStatus()).issue, 'INTERRUPTED')
  await authLogout()
})

test('Изолированный Chromium, тестовое состояние сайта, реальные перезапуски профиля и download event', async (t) => {
  const source = snapshot.items.find((x) => x.id === 'cirrus')!
  async function fixtureZip(text: string) {
    const zip = new ZipFile()
    zip.addBuffer(Buffer.from(text), 'DESIGN.md')
    zip.addBuffer(Buffer.from('.fixture{color:rgb(17, 39, 67)}'), 'css/system.css')
    zip.end()
    return buffer(zip.outputStream)
  }
  const archive = await fixtureZip('Local fixture only')
  const expiredArchive = await fixtureZip('Unconfirmed download must never be published')
  const open = chromium.launchPersistentContext.bind(chromium)
  let mode = 'normal'
  let person = 'alice'
  let downloads = 0
  let logins = 0
  let launches = 0
  const headed: boolean[] = []
  const transfer = Promise.withResolvers<void>()
  const render = () =>
    '<header><button>My library</button><span>' +
    person +
    '@example.test</span></header><main><p>other@example.test</p></main>'
  // Local fixture, no real account, no network. Production has no configurable origin.
  t.mock.method(
    chromium,
    'launchPersistentContext',
    async (dir: string, options: Parameters<typeof open>[1]) => {
      launches++
      headed.push(options?.headless === false)
      const context = await open(dir, {
        ...options,
        headless: true,
        serviceWorkers: 'block',
      })
      await context.route('**/*', async (route) => {
        const url = route.request().url()
        if (!url.startsWith(gallery)) return route.abort()
        const html = (body: string, status = 200) =>
          route.fulfill({ contentType: 'text/html; charset=utf-8', body, status })
        if (url === gallery + 'fixture-only') {
          downloads++
          if (mode === 'expire-after-zip') {
            mode = 'normal'
            await context.clearCookies()
            return route.fulfill({ body: expiredArchive, contentType: 'application/zip' })
          }
          if (mode === 'switch-after-401') {
            mode = 'normal'
            person = 'bob'
            await context.clearCookies()
            return html('Unauthorized', 401)
          }
          if (mode === 'server-denied') return html('Forbidden', 403)
          if (mode === 'waiting') transfer.resolve()
          if (mode === 'switch') person = 'bob'
          return route.fulfill({ body: archive, contentType: 'application/zip' })
        }
        if (url === source.source) {
          const button =
            mode === 'denied'
              ? '<button>Buy</button>'
              : '<button onclick="save()">Download ZIP</button><script>async function save(){' +
                'const response = await fetch("/design/fixture-only");if(!response.ok)return;' +
                (mode === 'waiting' ? 'return;' : '') +
                'const file = await response.blob();' +
                'const link=document.createElement("a");link.download="Cirrus.zip";' +
                'link.href=URL.createObjectURL(file);link.click()}</script>'
          return html(render() + '<h1>Cirrus</h1>' + button)
        }
        if (mode === 'block') return html('<title>Attention Required! | Cloudflare</title>', 403)
        if (mode === 'challenge') return html('<title>Just a moment...</title>', 403)
        if (mode === 'expired') return html('<button>Log in</button>')
        if (mode === 'gallery')
          return html(
            '<div>1 of 1 Results</div><article><a href="' +
              source.source +
              '"><img alt="Cirrus cover screenshot" src="' +
              source.preview +
              '"><h2>Cirrus</h2></a>' +
              '<p>A public metadata fixture description</p><p>Premium</p><p>5 files 12 components 3 fonts 9 colors</p></article>',
          )
        if (mode === 'spoof')
          return html('<nav><button>My library</button></nav><main>other@example.test</main>')
        const signedIn = (await route.request().allHeaders()).cookie?.includes('fixture=yes')
        if (signedIn) {
          if (url === gallery + '?fixture-login') logins++
          return html(render())
        }
        return html(
          "<button onclick=\"document.cookie='fixture=yes; max-age=600; path=/';location.search='fixture-login'\">Log in</button>",
        )
      })
      return context
    },
  )
  const fixture = await chromium.launchPersistentContext('', { headless: true, chromiumSandbox: true })
  try {
    const page = fixture.pages()[0]!
    mode = 'spoof'
    await page.goto(gallery)
    assert.equal((await inspectIdentity(page)).state, 'unknown')
    mode = 'gallery'
    await page.goto(gallery)
    const result = await readGallery(page)
    assert.equal(result.items[0]?.preview, source.preview)
    assert.equal(result.items[0]?.components, 12)
  } finally {
    await fixture.close()
  }
  mode = 'block'
  await assert.rejects(refreshDesign(ctx), { code: 'ACTION_REQUIRED' })
  assert.equal((await listDesigns()).mode, 'snapshot')
  mode = 'challenge'
  const controller = new AbortController()
  await assert.rejects(
    authBegin({
      signal: controller.signal,
      progress: async (_message, percent) => {
        if (percent === 15) controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal((await authStatus()).issue, 'CANCELLED')
  mode = 'normal'
  const beforeLaunch = launches
  const auto = await invoke('download_design_system', { id: 'cirrus' })
  assert.equal(auto.status, 'awaiting_login')
  assert.equal(auto.inbox, undefined)
  assert.equal(launches, beforeLaunch)
  assert.equal((await invoke('auth_status', {})).authenticated, false)
  assert.equal((await invoke('download_design_system', { id: 'cirrus' })).job_id, auto.job_id)
  assert.equal((await invoke('auth_begin', {})).job_id, auto.job_id)
  const host = await chromium.launch({ headless: true })
  const client = await host.newPage()
  const url = String(auto.login_url)
  assert.equal(new URL(url).hostname, '127.0.0.1')
  let pack: Awaited<ReturnType<typeof downloadDesign>>
  try {
    await client.setContent('<a href="' + url + '">Войти в Uiverse Design</a>')
    const opened = client.waitForResponse((r) => r.url() === url, { timeout: 5000 })
    await client.getByRole('link').click({ noWaitAfter: true })
    assert.equal((await opened).status(), 200)
    await client.waitForURL(url)
    assert.equal((await client.reload())?.status(), 200)
    const final = await waitJob(String(auto.job_id))
    assert.equal(final.state, 'succeeded', JSON.stringify(final.error))
    assert.equal(final.login_url, undefined)
    const result = await invoke('get_job_status', { job_id: auto.job_id })
    pack = result.result as Awaited<ReturnType<typeof downloadDesign>>
    assert.equal(pack.source, 'uiverse_design')
    assert.equal(pack.designId, 'cirrus')
    assert.equal(logins, 1)
    assert.equal(downloads, 1)
    const checked = await invoke('get_pack', { id: pack.id })
    const project = await mkdtemp(join(root, 'project-'))
    const entry = join(project, 'index.html')
    await writeFile(
      entry,
      '<!doctype html><head><title>Fixture</title></head><body><p class="fixture">Sample</p></body>',
    )
    const script = resolve('skills/uiverse-design-orchestrator/scripts/connect.mjs')
    const connect = () =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            script,
            '--pack',
            String(checked.hostPath),
            '--project',
            project,
            '--style',
            'css/system.css',
            '--entry',
            'index.html',
            '--apply',
          ],
          { windowsHide: true, encoding: 'utf8' },
        ),
      )
    assert.equal(connect().status, 'applied')
    assert.equal(connect().status, 'unchanged')
    await client.goto(pathToFileURL(entry).href)
    assert.equal(await client.locator('link[rel=stylesheet]').count(), 1)
    assert.equal(
      await client.locator('.fixture').evaluate((el) => getComputedStyle(el).color),
      'rgb(17, 39, 67)',
    )
  } finally {
    await host.close()
  }
  const auth = await authStatus()
  assert.equal(auth.status, 'authenticated')
  const alice = await getAccountId()
  assert.ok(alice)
  assert.equal((await authStatus(true)).authenticated, true)
  assert.equal(await getAccountId(), alice)
  mode = 'denied'
  await assert.rejects(getDesign('cirrus', true), { code: 'NOT_ENTITLED' })
  mode = 'normal'
  assert.equal(pack.reused, false)
  assert.equal(downloads, 1)
  const count = launches
  const second = await downloadDesign('cirrus', ctx)
  assert.equal(second.reused, true)
  assert.equal(second.id, pack.id)
  const cachedJob = await invoke('download_design_system', { id: 'cirrus' })
  assert.equal(cachedJob.login_url, undefined)
  const cached = await waitJob(String(cachedJob.job_id))
  assert.equal(cached.state, 'succeeded')
  // Job results cross a JSON boundary, which omits optional undefined fields.
  assert.deepEqual(cached.result, JSON.parse(JSON.stringify(second)))
  assert.equal(launches, count)
  await t.test('Сохранённая сессия скачивает в фоне без новой ссылки или окна', async () => {
    const before = headed.length
    const known = await invoke('download_design_system', { id: 'cirrus', refresh: true })
    assert.equal(known.login_url, undefined)
    const job = await waitJob(String(known.job_id))
    assert.equal(job.state, 'succeeded')
    assert.deepEqual(headed.slice(before), [false])
    assert.equal((job.result as typeof pack).id, pack.id)
    assert.equal((job.result as typeof pack).reused, false)
  })
  assert.doesNotMatch(JSON.stringify({ pack, auth, second }), /alice|example\.test|fixture-hidden|fixture=yes/)
  await t.test(
    'После ZIP сессия истекла, один повторный вход A и повторная загрузка без публикации первого ZIP',
    async () => {
      mode = 'expire-after-zip'
      const before = { downloads, logins }
      const resumed = await downloadDesign('cirrus', ctx, true)
      assert.equal(downloads - before.downloads, 2)
      assert.equal(logins - before.logins, 1)
      assert.equal(resumed.id, pack.id)
      assert.equal(resumed.reused, false)
      assert.equal(await getAccountId(), alice)
      assert.equal((await authStatus()).status, 'authenticated')
      assert.deepEqual(await readdir(join(home, 'packs')), [pack.id])
      assert.ok(!(await readdir(home)).some((entry) => entry.startsWith('.download-')))
    },
  )
  mode = 'expired'
  assert.equal((await authStatus(true)).status, 'expired')
  assert.equal((await getDesign('cirrus')).ready, true)
  await authLogout()
  assert.equal((await authStatus()).status, 'signed_out')
  assert.equal((await getDesign('cirrus')).ready, true)
  assert.ok(!(await readdir(home)).includes('profile'))
  await t.test('После 401 повторный вход B не продолжает начатую A загрузку', async () => {
    mode = 'normal'
    await authBegin(ctx)
    assert.equal(await getAccountId(), alice)
    const before = { downloads, logins }
    mode = 'switch-after-401'
    await assert.rejects(downloadDesign('cirrus', ctx, true), { code: 'ACCOUNT_CHANGED' })
    assert.equal(downloads - before.downloads, 1)
    assert.equal(logins - before.logins, 1)
    assert.notEqual(await getAccountId(), alice)
    assert.equal((await getDesign('cirrus')).ready, false)
    assert.deepEqual(await readdir(join(home, 'packs')), [pack.id])
    assert.ok(!(await readdir(home)).some((entry) => entry.startsWith('.download-')))
    await authLogout()
    person = 'alice'
  })
  mode = 'switch'
  await assert.rejects(downloadDesign('cirrus', ctx, true), { code: 'ACCOUNT_CHANGED' })
  assert.notEqual(await getAccountId(), alice)
  assert.equal((await getDesign('cirrus')).ready, false)
  assert.equal((await readdir(join(home, 'packs'))).filter((x) => x.startsWith('pack-')).length, 1)
  assert.equal((await readdir(home)).filter((x) => x.startsWith('.download-')).length, 0)
  mode = 'server-denied'
  await assert.rejects(downloadDesign('cirrus', ctx, true), { code: 'NOT_ENTITLED' })
  mode = 'waiting'
  const job = await startJob('download', (context) => downloadDesign('cirrus', context, true))
  const started = AbortSignal.timeout(60000)
  await Promise.race([
    transfer.promise,
    new Promise((_, reject) => {
      started.addEventListener('abort', () => reject(new Error('Fixture transfer did not start')), {
        once: true,
      })
    }),
  ])
  await stopPrivateJobs()
  await withLock('account-job', authLogout)
  assert.equal((await jobStatus(job.job_id)).state, 'cancelled')
  assert.equal((await authStatus()).status, 'signed_out')
  assert.equal((await readdir(join(home, 'packs'))).filter((x) => x.startsWith('pack-')).length, 1)
  assert.equal((await readdir(home)).filter((x) => x.startsWith('.download-')).length, 0)
})
