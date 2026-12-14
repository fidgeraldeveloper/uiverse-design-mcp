import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'

const tmp = await mkdtemp(join(tmpdir(), 'studio-connect-'))
after(() => rm(tmp, { force: true, recursive: true, maxRetries: 4 }))
process.env.UIVERSE_HOME = join(tmp, 'data')
const { importPack, getPack } = await import('../src/packs.js')
const fixture = join(tmp, 'fixture')
await mkdir(join(fixture, 'css'), { recursive: true })
await mkdir(join(fixture, 'fonts'))
await writeFile(join(fixture, 'DESIGN.md'), 'Local design')
await writeFile(join(fixture, 'LICENSE'), 'Fixture license')
await writeFile(join(fixture, 'preview.html'), '<script>throw 1</script>')
await writeFile(join(fixture, 'script.js'), 'throw 1')
await writeFile(
  join(fixture, 'css/system.css'),
  '@import "./colors.css"; @font-face {src:url(../fonts/f.woff2)}',
)
await writeFile(join(fixture, 'css/colors.css'), ':root{--accent:#f21}')
await writeFile(join(fixture, 'fonts/f.woff2'), Buffer.from([5, 4, 3]))
const context = { signal: new AbortController().signal, progress: async () => {} }
const pack = await getPack((await importPack(fixture, { source: 'local_import' }, context)).id)
const cli = resolve('skills/uiverse-design-orchestrator/scripts/connect.mjs')
function connect(project: string, entry: string, apply = true, success = true, style = 'css/system.css') {
  const child = spawnSync(
    process.execPath,
    [
      cli,
      '--pack',
      pack.hostPath,
      '--project',
      project,
      '--entry',
      entry,
      '--style',
      style,
      ...(apply ? ['--apply'] : []),
    ],
    { encoding: 'utf8', windowsHide: true },
  )
  assert.equal(child.status, success ? 0 : 1, child.stdout + child.stderr)
  const data = JSON.parse(child.stdout)
  if (!success) assert.ok(data.error.code)
  return data
}

test('Вставка стилей без запуска скриптов сохраняет CSS и шрифты. Повторный запуск и пользовательские правки', async () => {
  const root = await mkdtemp(join(tmp, 'проект '))
  const entry = 'main.tsx'
  const original = '\uFEFF// User header\r\n"use client";\r\nexport default function App() {return null}\r\n'
  await writeFile(join(root, entry), original)
  await writeFile(join(root, 'DESIGN.md'), 'Existing design')
  await writeFile(join(pack.hostPath, 'outside.txt'), 'outside manifest')
  const plan = connect(root, entry, false)
  assert.equal(plan.status, 'planned')
  assert.deepEqual((await readdir(root)).sort(), ['DESIGN.md', entry])
  assert.equal(await readFile(join(root, entry), 'utf8'), original)
  const result = connect(root, entry)
  assert.equal(result.status, 'applied')
  assert.equal(result.skipped, 2)
  assert.equal(result.copied, 5)
  const output = join(root, result.destination)
  assert.deepEqual((await readdir(output)).sort(), ['DESIGN.md', 'LICENSE', 'css', 'fonts'])
  assert.deepEqual(await readFile(join(output, 'fonts/f.woff2')), Buffer.from([5, 4, 3]))
  assert.equal(await readFile(join(root, 'DESIGN.md'), 'utf8'), 'Existing design')
  const afterInsert = await readFile(join(root, entry), 'utf8')
  assert.equal(afterInsert, original.replace('export default', result.instruction + '\r\nexport default'))
  assert.equal(connect(root, entry).status, 'unchanged')
  assert.equal(await readFile(join(root, entry), 'utf8'), afterInsert)
  await writeFile(join(output, 'css/colors.css'), 'My change')
  assert.equal(connect(root, entry, true, false).error.code, 'DESTINATION_CONFLICT')
  assert.equal(await readFile(join(output, 'css/colors.css'), 'utf8'), 'My change')
})

test('CSS и HTML получают относительный импорт ровно один раз', async () => {
  for (const [name, body, pattern] of [
    [
      'main.css',
      '@charset "UTF-8";\nbody{}',
      /^@charset "UTF-8";\n@import "\.\/uiverse-assets\/pack-.*\/css\/system\.css";\nbody\{\}$/,
    ],
    [
      'index.html',
      '<html><head></head><body></body></html>',
      /<link rel="stylesheet" href="\.\/uiverse-assets\/pack-.*\/css\/system\.css">\n<\/head>/,
    ],
  ] as const) {
    const root = await mkdtemp(join(tmp, 'project-'))
    await mkdir(join(root, 'app'))
    const entry = 'app/' + name
    await writeFile(join(root, entry), body)
    connect(root, entry)
    assert.equal(connect(root, entry).status, 'unchanged')
    assert.match(await readFile(join(root, entry), 'utf8'), pattern)
  }
})

test('CSS с внешними ссылками не подключается автоматически', async () => {
  const root = await mkdtemp(join(tmp, 'remote-'))
  await writeFile(join(root, 'entry.css'), 'body{}')
  await writeFile(join(fixture, 'css/system.css'), '@import "https://example.invalid/s.css";')
  const remote = await importPack(fixture, { source: 'local_import' }, context)
  const result = spawnSync(
    process.execPath,
    [
      cli,
      '--project',
      root,
      '--pack',
      remote.hostPath,
      '--style',
      'css/system.css',
      '--entry',
      'entry.css',
      '--apply',
    ],
    { encoding: 'utf8', windowsHide: true },
  )
  assert.equal(result.status, 1)
  assert.equal(JSON.parse(result.stdout).error.code, 'REVIEW_CSS')
  assert.deepEqual(await readdir(root), ['entry.css'])
  assert.equal(await readFile(join(root, 'entry.css'), 'utf8'), 'body{}')
})

test('Отказ при выходе за проект, symlink или hardlink, изменённом кеше и конфликте импорта', async () => {
  const root = await mkdtemp(join(tmp, 'unsafe-'))
  const outside = join(tmp, 'sensitive.ts')
  await writeFile(outside, 'user code')
  await link(outside, join(root, 'hard.ts'))
  await symlink(fixture, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(join(root, 'entry.css'), 'body{}')
  await writeFile(join(root, 'conflict.css'), '@import "./uiverse-assets/pack-other/css/main.css";')
  for (const entry of ['../sensitive.ts', 'hard.ts', 'escape/css/colors.css', 'conflict.css']) {
    connect(root, entry, true, false)
  }
  connect(root, 'entry.css', true, false, '../other.css')
  await writeFile(join(pack.hostPath, 'css/system.css'), 'damaged')
  connect(root, 'entry.css', true, false)
  assert.equal(await readFile(outside, 'utf8'), 'user code')
  assert.equal(await readFile(join(root, 'entry.css'), 'utf8'), 'body{}')
  assert.deepEqual((await readdir(root)).sort(), ['conflict.css', 'entry.css', 'escape', 'hard.ts'])
})
