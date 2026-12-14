import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { mkdtemp, readdir, readFile, rm, rename, writeFile, link } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { buffer } from 'node:stream/consumers'
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright'
import { ZipFile } from 'yazl'
const root = await mkdtemp(join(tmpdir(), 'studio-link-'))
process.env.UIVERSE_HOME = join(root, 'data')
process.env.CODEX_HOME = join(root, 'codex')
process.env.UIVERSE_ZIP_WAIT_MS = '15000'
delete process.env.UIVERSE_IMPORT_DIR
const { prepare, home } = await import('../src/core.js')
const { loginURL } = await import('../src/browser-link.js')
const { invoke } = await import('../src/server.js')
const { waitJob } = await import('../src/jobs.js')
const { connect } = await import('../src/doctor.js')
const gallery = 'https://uiverse.io/design/'
const signIn = (id: string) => gallery + 'systems/' + id + '?auth=1&next=/systems/' + id
const cirrus = signIn('cirrus')
await prepare()
after(() => rm(root, { force: true, recursive: true, maxRetries: 4 }))

test('Обычный stdio-запрос сразу выдаёт одноразовую ссылку, отмена другим клиентом закрывает её', async (t) => {
  const { isLaunchURL } = await import('../src/launch.js')
  const a = await connect()
  t.after(() => a.client.close())
  const b = await connect()
  t.after(() => b.client.close())
  const request = async (name: string, args: Record<string, unknown>) => {
    const reply = await a.client.callTool({ name, arguments: args })
    assert.ok(!reply.isError)
    const result = reply.structuredContent as Record<string, any>
    assert.equal(result.status, 'awaiting_login')
    assert.ok(!result.inbox && !result.result && isLaunchURL(result.login_url))
    assert.ok(
      Array.isArray(reply.content) &&
        reply.content.some(
          (p) => p.type === 'text' && p.text.includes('[Войти в Uiverse Design](' + result.login_url + ')'),
        ),
    )
    return result
  }
  const first = await request('download_design_system', { id: 'cirrus' })
  assert.match(first.message, /скачивания комплекта «cirrus»/)
  assert.match(first.message, /127\.0\.0\.1.*отдельное окно.*uiverse\.io/)
  assert.equal((await request('get_job_status', { job_id: first.job_id })).login_url, first.login_url)
  const status = (await b.client.callTool({ name: 'auth_status', arguments: {} })).structuredContent as Record<
    string,
    unknown
  >
  assert.equal(status?.authenticated, false)
  assert.equal(status?.status, 'awaiting_login')
  // A non-navigation HTTP preview must neither launch a browser nor render an app.
  const page = await fetch(first.login_url)
  assert.equal(page.status, 403)
  assert.equal(await page.text(), '')
  assert.deepEqual(await readdir(join(home, 'inbox')), [])
  await b.client.callTool({ name: 'cancel_job', arguments: { job_id: first.job_id } })
  assert.equal((await waitJob(first.job_id)).state, 'cancelled')
  await assert.rejects(fetch(first.login_url))
  const second = await request('get_design_system', { id: 'cirrus', verify: true })
  assert.match(second.message, /проверки доступа к комплекту «cirrus» без скачивания/)
  assert.notEqual(first.login_url, second.login_url)
  await b.client.callTool({ name: 'auth_logout', arguments: {} })
  assert.equal((await waitJob(second.job_id)).state, 'cancelled')
  const third = await request('auth_begin', {})
  assert.doesNotMatch(third.message, /комплект|скачивани|undefined/)
  await a.client.close()
  const closed = await waitJob(third.job_id)
  assert.ok(['interrupted', 'cancelled'].includes(closed.state))
  assert.equal(closed.login_url, undefined)
  await assert.rejects(fetch(third.login_url))
})
async function archive() {
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from('Local sample'), 'DESIGN.md')
  zip.addBuffer(Buffer.from('.fixture{}'), 'css/system.css')
  zip.end()
  return buffer(zip.outputStream)
}

test('Явный режим link, ссылка только на Uiverse, без запуска браузера и без изменения состояния входа', async (t) => {
  const snapshotAuth = () =>
    readFile(join(home, 'auth.json'), 'utf8').catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return undefined
    })
  const before = await snapshotAuth()
  for (const bad of [
    gallery + 'systems/cirrus?key=private',
    'http://uiverse.io/design/systems/a',
    'https://uiverse.io.example.org/design/systems/a',
    gallery + 'systems/../b',
    gallery + 'systems/x#secret',
    gallery + 'systems/x) [click](file:///a',
    'https://name@uiverse.io/design/systems/grid',
  ]) {
    assert.equal(loginURL(bad), gallery)
  }
  const launch = t.mock.method(chromium, 'launchPersistentContext', () => {
    throw Error('Unexpected browser')
  })
  const { snapshot } = await import('../src/design-snapshot.js')
  const { loginMarkdown } = await import('../src/browser-link.js')
  for (const card of snapshot.items) {
    assert.equal(loginURL(card.source), signIn(card.id))
    assert.ok(loginMarkdown(signIn(card.id)).includes('](' + signIn(card.id) + ')'))
  }
  for (const bad of [
    cirrus + '&extra=secret',
    cirrus.replace('=/systems/cirrus', '=//example.invalid'),
    cirrus + '#foo',
    cirrus.replace('=/systems/cirrus', '=/systems/nightdesk'),
  ]) {
    assert.equal(loginMarkdown(bad), '[Войти в Uiverse Design](' + gallery + ')')
  }
  const normal = await invoke('auth_begin', { mode: 'link' })
  assert.equal(normal.login_url, gallery)
  assert.equal(normal.status, 'external_login')
  assert.equal(normal.external_session, 'unknown')
  assert.equal(normal.job_id, undefined)
  assert.equal((await invoke('auth_begin', { mode: 'link', id: 'cirrus' })).login_url, cirrus)
  await assert.rejects(invoke('auth_begin', { url: 'file:///none' }), { code: 'INVALID_INPUT' })
  await assert.rejects(invoke('auth_begin', { browser: 'x' }), { code: 'INVALID_INPUT' })
  await assert.rejects(invoke('download_design_system', { mode: 'link', id: 'no-known-id' }), {
    code: 'NOT_FOUND',
  })
  const card = await invoke('get_design_system', { id: 'cirrus' })
  assert.equal(card.login_url, undefined)
  assert.equal((await invoke('list_design_systems', {})).login_url, undefined)
  const check = await invoke('get_design_system', { id: 'cirrus', mode: 'link', verify: true, visible: true })
  assert.equal(check.login_url, cirrus)
  assert.equal(check.access, 'unknown')
  assert.equal((await invoke('auth_status', { mode: 'link', verify: true, visible: true })).login_url, gallery)
  const status = await invoke('auth_status', {})
  assert.equal(status.authenticated, false)
  assert.equal(status.login_url, undefined)
  assert.equal(launch.mock.callCount(), 0)
  assert.equal(await readFile(join(home, '.gitignore'), 'utf8'), '*\n')
  const result = JSON.parse(
    execFileSync(process.execPath, [resolve('dist/cli.js'), 'login', 'cirrus', '--link'], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  )
  assert.equal(result.login_url, cirrus)
  assert.ok(!(await readdir(home)).some((n) => n.startsWith('profile')))
  assert.equal(await snapshotAuth(), before)
})

test('Два клиента MCP получают ссылку и одно задание. Импорт ровно одного нового ZIP не подтверждает подписку', async () => {
  const a = await connect()
  try {
    const b = await connect()
    try {
      const call = async (client: typeof a.client, name: string, args: Record<string, unknown> = {}) => {
        const reply = await client.callTool({ name, arguments: args })
        assert.ok(!reply.isError, JSON.stringify(reply.structuredContent))
        const data = reply.structuredContent as Record<string, any>
        if (data.login_url) {
          assert.ok(Array.isArray(reply.content))
          assert.equal(
            reply.content.filter(
              (x) => x.type === 'text' && x.text.includes('[Войти в Uiverse Design](' + data.login_url + ')'),
            ).length,
            1,
          )
        }
        return data
      }
      assert.equal((await call(a.client, 'auth_begin', { mode: 'link' })).login_url, gallery)
      const bytes = await archive()
      const old = join(home, 'inbox', 'old.zip')
      await writeFile(old, bytes)
      const job = await call(a.client, 'download_design_system', { mode: 'link', id: 'cirrus' })
      assert.equal(job.login_url, cirrus)
      assert.equal(job.state, 'running')
      assert.equal(job.status, 'awaiting_zip')
      assert.ok(Date.parse(job.expires_at) > Date.now())
      assert.equal(dirname(job.inbox), join(home, 'inbox'))
      assert.deepEqual(await readdir(job.inbox), [])
      assert.equal(
        (await call(b.client, 'download_design_system', { mode: 'link', id: 'cirrus' })).job_id,
        job.job_id,
      )
      const partial = join(job.inbox, 'system.zip.part')
      await writeFile(partial, bytes)
      await sleep(1450)
      const args = { job_id: job.job_id }
      assert.equal((await call(b.client, 'get_job_status', args)).status, 'awaiting_zip')
      assert.equal((await call(b.client, 'list_packs')).total, 0)
      const dest = join(job.inbox, 'system.ZIP')
      await rename(partial, dest)
      assert.equal((await waitJob(job.job_id)).state, 'succeeded')
      const ready = await call(b.client, 'get_job_status', args)
      assert.ok(!ready.status && !ready.login_url && !ready.inbox && !ready.expires_at)
      assert.equal(ready.result.source, 'local_import')
      assert.equal(ready.result.access, 'unknown')
      assert.equal(ready.result.designId, undefined)
      assert.equal(ready.result.requested_id, 'cirrus')
      assert.equal((await call(a.client, 'get_pack', { id: ready.result.id })).ready, true)
      assert.equal((await call(a.client, 'get_design_system', { id: 'cirrus' })).downloaded, false)
      assert.equal((await call(a.client, 'auth_status')).authenticated, false)
      assert.deepEqual(await readFile(dest), bytes)
      assert.deepEqual(await readFile(old), bytes)
      assert.ok(!(await readdir(home)).includes('profile'))
      const pending = await call(a.client, 'download_design_system', { mode: 'link', id: 'nightdesk' })
      assert.equal(pending.login_url, signIn('nightdesk'))
      await call(b.client, 'cancel_job', { job_id: pending.job_id })
      const cancelled = await waitJob(pending.job_id)
      assert.equal(cancelled.state, 'cancelled')
      assert.equal(cancelled.login_url, undefined)
      await assert.rejects(readdir(pending.inbox), { code: 'ENOENT' })
    } finally {
      await b.client.close()
    }
  } finally {
    await a.client.close()
  }
})

test('Неоднозначный выбор, копии-ссылки и повреждённый архив останавливают импорт, оригиналы сохраняются', async () => {
  const good = await archive()
  for (const expected of ['AMBIGUOUS_ZIP', 'INVALID_PACK', 'INVALID_PACK'] as const) {
    const job = await invoke('download_design_system', { mode: 'link', id: 'grid' })
    const target = join(String(job.inbox), 'image.zip')
    if (expected === 'AMBIGUOUS_ZIP') {
      await writeFile(target, good)
      await writeFile(join(String(job.inbox), 'second.zip'), good)
    } else if (!(await readdir(root)).includes('outside.zip')) {
      const outside = join(root, 'outside.zip')
      await writeFile(outside, good)
      await link(outside, target)
    } else await writeFile(target, 'not a zip')
    const result = await waitJob(String(job.job_id))
    assert.equal(result.state, 'failed')
    assert.equal(result.error?.code, expected)
    assert.equal(result.login_url, undefined)
    assert.ok((await readFile(target)).length > 0)
  }
})

test('Время ожидания ограничено, выход и закрытие клиента прекращают ожидание ZIP', async () => {
  process.env.UIVERSE_ZIP_WAIT_MS = '5000'
  const first = await invoke('download_design_system', { mode: 'link', id: 'grid' })
  const expired = await waitJob(String(first.job_id))
  assert.equal(expired.error?.code, 'ZIP_TIMEOUT')
  assert.equal(expired.inbox, undefined)
  await assert.rejects(readdir(String(first.inbox)), { code: 'ENOENT' })
  const second = await invoke('download_design_system', { mode: 'link', id: 'grid' })
  await invoke('auth_logout', {})
  assert.equal((await waitJob(String(second.job_id))).state, 'cancelled')
  const { client } = await connect()
  const third = (
    await client.callTool({ name: 'download_design_system', arguments: { mode: 'link', id: 'grid' } })
  ).structuredContent as Record<string, string>
  await client.close()
  const closed = await waitJob(third.job_id)
  assert.ok(['cancelled', 'interrupted'].includes(closed.state))
  assert.equal(closed.login_url, undefined)
})
