import assert from 'node:assert/strict'
import { lstat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const root = await mkdtemp(join(tmpdir(), 'studio-native-'))
after(() => rm(root, { force: true, recursive: true, maxRetries: 4 }))
const data = join(root, 'data')
process.env.UIVERSE_HOME = data
process.env.CODEX_HOME = join(root, 'codex')
process.env.UIVERSE_NATIVE_LOGIN = 'chrome'
const { home } = await import('../src/core.js')
const { nativeArgs } = await import('../src/native-login.js')
const { connect } = await import('../src/doctor.js')
const { jobStatus, waitJob } = await import('../src/jobs.js')
const { isLaunchURL } = await import('../src/launch.js')
const profile = join(home, 'profile')

test('Обычный Chrome получает только отдельный профиль и проверенный адрес Uiverse без отладки', () => {
  assert.equal(home, join(data, 'Uiverse Studio Native'))
  const gallery = 'https://uiverse.io/design/'
  const source = gallery + 'systems/cirrus'
  const flags = ['--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--new-window']
  assert.deepEqual(nativeArgs(profile, source), [...flags, source + '?auth=1&next=/systems/cirrus'])
  for (const invalid of [
    undefined,
    'https://uiverse.io.example.invalid/design/systems/cirrus',
    'file:///example',
    source + '?next=https://example.invalid',
    source + '#fragment',
    '--remote-debugging-port=9000',
    '--profile-directory=Default',
  ])
    assert.deepEqual(nativeArgs(profile, invalid), [...flags, gallery])
})

test('MCP в режиме Chrome ждёт открытия ссылки и допускает отмену без создания профиля', async (t) => {
  const { client } = await connect()
  t.after(() => client.close())
  const reply = await client.callTool({ name: 'download_design_system', arguments: { id: 'cirrus' } })
  assert.ok(!reply.isError)
  const result = reply.structuredContent as Record<string, unknown>
  assert.equal(result.status, 'awaiting_login')
  assert.ok(typeof result.login_url === 'string' && isLaunchURL(result.login_url))
  assert.ok(typeof result.job_id === 'string')
  const job = await jobStatus(result.job_id)
  assert.equal(job.job_id, result.job_id)
  assert.equal(job.state, 'running')
  assert.equal(job.status, 'awaiting_login')
  assert.equal(job.requested_id, 'cirrus')
  assert.equal(job.message, result.message)
  assert.match(job.message, /Chrome/)
  assert.match(job.message, /закройте (?:отдельное )?окно/i)
  await assert.rejects(lstat(profile), { code: 'ENOENT' })
  const cancel = await client.callTool({ name: 'cancel_job', arguments: { job_id: job.job_id } })
  assert.ok(!cancel.isError)
  const final = await waitJob(job.job_id)
  assert.equal(final.state, 'cancelled')
  assert.equal(final.login_url, undefined)
  await assert.rejects(lstat(profile), { code: 'ENOENT' })
})
