import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

const root = await mkdtemp(join(tmpdir(), 'studio-клиент '))
process.env.UIVERSE_HOME = join(root, 'cache')
process.env.CODEX_HOME = join(root, 'codex')
const { prepare, home, withLock, lockBusy } = await import('../src/core.js')
const { setup, codexHome, installed } = await import('../src/install.js')
const { startJob, waitJob, jobStatus, cancelJob } = await import('../src/jobs.js')
const { connect } = await import('../src/doctor.js')
const { parseComponent, searchComponents, syncGalaxy, getComponent } = await import('../src/galaxy.js')
const { invoke } = await import('../src/server.js')
await prepare()
after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
test('setup сохраняет другие записи и резервную копию, не дублирует данные, uninstall не трогает пользовательские правки', async () => {
  await mkdir(codexHome, { recursive: true })
  const config = join(codexHome, 'config.toml')
  const src = '# комментарий\n[mcp_servers.existing]\ncommand = "node"\n'
  await writeFile(config, src)
  const first = await setup()
  assert.equal(await readFile(first.backup!, 'utf8'), src)
  const text = await readFile(config, 'utf8')
  assert.ok(text.startsWith(src))
  const again = await setup()
  assert.equal(again.configChanged || again.skillChanged, false)
  assert.equal(await readFile(config, 'utf8'), text)
  const other = join(installed, 'local.txt')
  await writeFile(other, 'unrelated')
  await assert.rejects(setup(true), { code: 'CONFIG_CONFLICT' })
  assert.equal(await readFile(other, 'utf8'), 'unrelated')
  await rm(other)
  await setup(true)
  assert.equal(await readFile(config, 'utf8'), src)
  await writeFile(config, '[mcp_servers.uiverse-studio]\ncommand="someone-else"\n')
  await assert.rejects(setup(), { code: 'CONFIG_CONFLICT' })
})
test('быстрое обновление статуса при одновременном чтении, ошибки не раскрывают секреты', async () => {
  const job = await startJob('login', (ctx) =>
    withLock('profile', async () => {
      for (let i = 0; i < 36; i++) await ctx.progress('Проверка', i)
      throw Error('private-test-sentinel')
    }),
  )
  const reads = Array.from({ length: 3 }, async () => {
    for (let i = 0; i < 45; i++) assert.notEqual((await jobStatus(job.job_id)).state, 'interrupted')
  })
  await Promise.all(reads)
  const done = await waitJob(job.job_id)
  assert.equal(done.state, 'failed')
  assert.equal(done.percent, 35)
  assert.ok(!JSON.stringify(done).includes('private-test-sentinel'))
})
test('аварийный выход дочернего процесса освобождает lock, задание становится interrupted', async () => {
  const code = [
    "import {withLock} from './dist/core.js'",
    "import {startJob} from './dist/jobs.js'",
    'const ready = Promise.withResolvers()',
    "const job = await startJob('login',ctx=>withLock('profile',async()=>{await ctx.progress('running',5);ready.resolve();await new Promise(()=>{})}))",
    'await ready.promise',
    'process.stdout.write(job.job_id)',
  ].join(';\n')
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  let id: string
  try {
    id = String((await once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) }))[0])
    assert.equal(await lockBusy('profile'), true)
    assert.equal((await jobStatus(id)).state, 'running')
    await assert.rejects(
      startJob('login', async () => {}),
      { code: 'PROFILE_BUSY' },
    )
  } finally {
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }
  assert.equal(await lockBusy('profile'), false)
  assert.equal((await jobStatus(id)).state, 'interrupted')
  const next = await startJob('login', async (ctx) => delay(10000, null, { signal: ctx.signal }))
  await cancelJob(next.job_id)
  assert.equal((await waitJob(next.job_id)).state, 'cancelled')
})
test('парсер различает CSS, утилиты, некорректные данные и исходные теги', () => {
  const id = 'Buttons/name_with_underscore_little-sun'
  assert.equal(parseComponent(id, '<style>bad'), null)
  assert.equal(parseComponent(id, 'not markup'), null)
  assert.equal(parseComponent(id, '<button>ok</button><style>.x{}'), null)
  const tw = parseComponent(
    id,
    '<!-- From Uiverse.io by Name - Tags: play, Music --><button class="cursor-pointer duration-200">Play</button>',
  )
  assert.equal(tw?.technology, 'tailwind')
  assert.equal(tw?.author, 'name_with_underscore')
  assert.deepEqual(tw?.tags, ['play', 'music'])
  assert.equal(parseComponent(id, '<div></div><style>body{}</style><style>.x{}</style>')?.css, 'body{}\n.x{}')
})
test('локальный Git, сохранение прежнего индекса при потере сети, отмена и повреждение', async () => {
  const repo = join(root, 'test-repo')
  await mkdir(join(repo, 'Buttons'), { recursive: true })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', windowsHide: true })
  git('init', '-q')
  const raw =
    '<button>Play</button><style>/* From Uiverse.io by Test - Tags: glass, play */ button{color:red}</style>'
  for (let i = 0; i < 12; i++) await writeFile(join(repo, 'Buttons', 'Test_item-' + i + '.html'), raw)
  await writeFile(join(repo, 'Buttons', 'Broken_invalid.html'), 'bad')
  git('add', '.')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-qm',
    'test',
  )
  const env = { ...process.env }
  try {
    process.env.GIT_CONFIG_COUNT = '1'
    process.env.GIT_CONFIG_KEY_0 = 'url.' + pathToFileURL(repo).href + '.insteadOf'
    process.env.GIT_CONFIG_VALUE_0 = 'https://github.com/uiverse-io/galaxy.git'
    const ctx = { signal: new AbortController().signal, progress: async () => {} }
    const status = await syncGalaxy(ctx)
    assert.equal(status.ready, true)
    assert.equal('skipped' in status && status.skipped, 1)
    assert.equal((await searchComponents({ query: 'кнопка стекло', author: 'test', limit: 1 })).nextOffset, 1)
    assert.equal((await searchComponents({ query: 'unlikelynomatch' })).total, 0)
    const id = 'Buttons/Test_item-0'
    assert.equal((await getComponent(id)).raw, raw)
    await assert.rejects(syncGalaxy({ ...ctx, signal: AbortSignal.abort() }))
    process.env.GIT_CONFIG_KEY_0 = 'url.http://127.0.0.1:1/unreachable.insteadOf'
    await assert.rejects(syncGalaxy(ctx), { code: 'NETWORK_ERROR' })
    assert.equal((await getComponent(id)).raw, raw)
    assert.ok(!(await readdir(join(home, 'galaxy'))).some((f) => f.startsWith('stage-')))
    const dbfile = (await readdir(join(home, 'galaxy'))).find((f) => f.endsWith('.sqlite'))!
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(home, 'galaxy', dbfile))
    db.prepare('UPDATE components SET raw=? WHERE id=?').run('<div>changed</div>', id)
    db.close()
    await assert.rejects(getComponent(id), { code: 'CACHE_CORRUPT' })
  } finally {
    for (const k of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) {
      if (env[k] === undefined) delete process.env[k]
      else process.env[k] = env[k]
    }
  }
})
test('два stdio-клиента, строгие схемы, исправление ошибок, общая локальная копия и выход', async () => {
  const a = await connect()
  try {
    const b = await connect()
    try {
      assert.ok(a.protocol)
      assert.equal(a.tools.length, 20)
      assert.ok(a.tools.some((tool) => tool.name === 'select_components'))
      assert.ok(a.tools.some((tool) => tool.name === 'get_site_component'))
      assert.ok(a.tools.every((t) => t.annotations && t.inputSchema.additionalProperties === false))
      const call = async (client: typeof a.client, name: string, args: Record<string, unknown> = {}) => {
        const reply = await client.callTool({ name, arguments: args })
        assert.ok(reply.structuredContent)
        return reply.structuredContent as Record<string, any>
      }
      const invalid = await call(a.client, 'search_components', { query: 'x', unexpected: 'DO-NOT-ECHO' })
      assert.equal(invalid.error.code, 'INVALID_INPUT')
      assert.ok(!JSON.stringify(invalid).includes('DO-NOT-ECHO'))
      assert.equal((await call(a.client, 'get_preview', {})).error.code, 'INVALID_INPUT')
      assert.equal(
        (await call(a.client, 'import_local_design_system', { path: resolve(root) })).error.code,
        'INVALID_PACK',
      )
      const pack = join(home, 'inbox', 'Test')
      await mkdir(pack)
      await writeFile(join(pack, 'DESIGN.md'), 'Local design')
      await writeFile(join(pack, 'system.css'), 'body{color:navy}')
      const first = await call(a.client, 'import_local_design_system', { path: 'Test' })
      assert.equal(first.state, 'running')
      const result = await waitJob(first.job_id)
      assert.equal(result.state, 'succeeded')
      const second = await call(b.client, 'get_job_status', { job_id: first.job_id })
      const { id } = second.result
      assert.equal(second.result.source, 'local_import')
      assert.equal((await call(b.client, 'get_pack', { id })).ready, true)
      await call(a.client, 'auth_logout')
      assert.match(
        JSON.stringify(await call(b.client, 'read_design_file', { id, path: 'DESIGN.md' })),
        /Local design/,
      )
      assert.equal((await call(b.client, 'list_packs')).total, 1)
      assert.equal((await call(a.client, 'list_design_systems', { limit: 1 })).items.length, 1)
      await assert.rejects(invoke('get_component', { id: '../test', path: 'x' }), { code: 'INVALID_INPUT' })
    } finally {
      await b.client.close()
    }
  } finally {
    await a.client.close()
  }
})
test('запись режима не превращает отмену или демонстрацию в согласие', async () => {
  const script = resolve('skills/uiverse-design-orchestrator/scripts/mode.mjs')
  const cwd = join(root, 'ui')
  await mkdir(join(cwd, '.uiverse'), { recursive: true })
  const check = () =>
    JSON.parse(execFileSync(process.execPath, [script, cwd], { encoding: 'utf8', windowsHide: true }))
  const choice = { source: 'demo', approved: true, at: '2026-01-01T10:00:00Z', evidence: 'Тестовый ответ' }
  const save = () =>
    writeFile(
      join(cwd, '.uiverse', 'project.json'),
      JSON.stringify({ schemaVersion: 1, mode: 'custom', choice }),
    )
  assert.equal(check().state, 'unconfirmed')
  await save()
  assert.equal(check().state, 'unconfirmed')
  choice.source = 'user_message'
  choice.approved = false
  await save()
  assert.equal(check().state, 'unconfirmed')
  choice.approved = true
  await save()
  assert.equal(check().mode, 'custom')
  assert.equal(check().verifyEvidence, true)
  assert.equal(check().access, undefined)
  for (const access of ['components', 'design', 'other']) {
    Object.assign(choice, { access })
    await save()
    assert.equal(check().access, access === 'other' ? undefined : access)
  }
  Object.assign(choice, { access: 'design' })
  choice.evidence = 'Отмена'
  await save()
  assert.equal(check().state, 'unconfirmed')
  assert.equal(check().access, undefined)
  choice.evidence = 'Собственный дизайн'
  choice.at = '1'
  await save()
  assert.equal(check().state, 'unconfirmed')
})
