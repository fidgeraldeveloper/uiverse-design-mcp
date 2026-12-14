import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'

const root = await mkdtemp(join(tmpdir(), 'studio-preview-'))
process.env.UIVERSE_HOME = join(root, 'studio')
process.env.UIVERSE_PREVIEW_TIMEOUT_MS = '60000'
const { prepare } = await import('../src/core.js')
const { previewComponent, previewPack } = await import('../src/preview.js')
const { importPack } = await import('../src/packs.js')
const ctx = { signal: new AbortController().signal, progress: async () => {} }
await prepare()
after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))

// For the very first pixel all PNG filter predictors are zero.
async function checkPng(path: string, width: number, height: number, rgb: string) {
  const png = await readFile(path)
  assert.equal(png.toString('ascii', 1, 4), 'PNG')
  assert.equal(png.readUInt32BE(16), width)
  assert.equal(png.readUInt32BE(20), height)
  const chunks: Buffer[] = []
  for (let i = 8; i + 12 <= png.length;) {
    const length = png.readUInt32BE(i)
    if (png.toString('ascii', i + 4, i + 8) === 'IDAT') chunks.push(png.subarray(i + 8, i + 8 + length))
    i += 12 + length
  }
  assert.equal(inflateSync(Buffer.concat(chunks)).toString('hex', 1, 4), rgb)
}

test('изолированный Chromium рендерит CSS из пакета, блокирует сеть и скрипты, не раскрывает URL', async () => {
  const source = join(root, 'source')
  const sub = join(source, 'nested')
  await mkdir(sub, { recursive: true })
  let hits = 0
  const server = createServer((_req, res) => {
    hits++
    res.end('unexpected')
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const url = 'http://127.0.0.1:' + address.port + '/asset?token=fixture-only'
    await writeFile(join(source, 'DESIGN.md'), 'Guide')
    await writeFile(join(source, 'system.css'), '@import "./variables.css";body{background:var(--ink)}')
    await writeFile(join(source, 'variables.css'), ':root{--ink:#123456}')
    await writeFile(
      join(sub, 'preview.html'),
      `<!doctype html>
      <link rel="stylesheet" href="../system.css">
      <meta http-equiv="refresh" content="0;url=${url}">
      <img src="${url}"><img src="file:///not-an-asset.png">
      <img src="../missing.png"><iframe src="${url}"></iframe>
      <script>document.body.style.background="red";fetch("${url}")</script>`,
    )
    const pack = await importPack(source, { source: 'local_import' }, ctx)
    const screen = await previewPack(pack.id, undefined, undefined, 390, 844)
    assert.equal(screen.kind, 'package_html')
    assert.ok(screen.resources >= 2)
    assert.ok(screen.blocked > 0)
    assert.equal(hits, 0)
    assert.ok(!JSON.stringify(screen).includes('fixture-only'))
    await checkPng(screen.path, 390, 844, '123456')
    await assert.rejects(previewPack(pack.id, '../other.html', undefined, 390, 844), { code: 'INVALID_PACK' })
    await rm(join(pack.hostPath, 'nested'), { recursive: true })
    await symlink(sub, join(pack.hostPath, 'nested'), 'junction')
    await assert.rejects(previewPack(pack.id, undefined, undefined, 390, 844), { code: 'INVALID_PACK' })
  } finally {
    server.close()
  }
})

test('превью Tailwind компилирует реальные классы, CSS применяет стили без JS', async () => {
  const tw = await previewComponent(
    {
      html: '<div class="fixed inset-0 bg-red-500">Test</div>',
      css: '',
      technology: 'tailwind',
    },
    1280,
    720,
  )
  await checkPng(tw.path, 1280, 720, 'ef4444')
  const css = await previewComponent(
    {
      html: '<script>document.body.style.background="red"</script>',
      css: 'body{background:#ace}',
      technology: 'css',
    },
    320,
    480,
  )
  await checkPng(css.path, 320, 480, 'aaccee')
})

test('отсутствие HTML явно помечается как образец применения системного CSS', async () => {
  const source = join(root, 'styles')
  await mkdir(source)
  await writeFile(join(source, 'DESIGN.md'), 'Guide')
  await writeFile(join(source, 'system.css'), 'body{background:#2f5}')
  const pack = await importPack(source, { source: 'local_import' }, ctx)
  const sample = await previewPack(pack.id, undefined, undefined, 800, 600)
  assert.equal(sample.kind, 'style_sample')
  await checkPng(sample.path, 800, 600, '22ff55')
})
