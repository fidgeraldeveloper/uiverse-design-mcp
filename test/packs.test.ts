import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { ZipFile } from 'yazl'

const root = await mkdtemp(join(tmpdir(), 'studio-packs-'))
process.env.UIVERSE_HOME = join(root, 'studio')
process.env.UIVERSE_PACK_MB = '1'
process.env.UIVERSE_PACK_ENTRIES = '12'
delete process.env.UIVERSE_IMPORT_DIR
const { home, prepare, sha, StudioError } = await import('../src/core.js')
const { importPack, listPacks, getPack, readDesignFile, purgePack, packSummary, resolveImportPath } =
  await import('../src/packs.js')
await prepare()
after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
const ctx = { signal: new AbortController().signal, progress: async () => {} }
const local = { source: 'local_import' } as const
const invalid = { code: 'INVALID_PACK' }
const missing = { code: 'PACK_NOT_FOUND' }
const input = join(home, 'inbox', 'sample.zip')

async function zip(extra?: (file: ZipFile) => void) {
  const file = new ZipFile()
  file.addBuffer(Buffer.from('Цвета'), 'Kit/DESIGN.md')
  file.addBuffer(Buffer.from('body{}'), 'Kit/css/system.css')
  extra?.(file)
  file.end()
  return buffer(file.outputStream)
}

test('ZIP сохраняется целиком, структура находится на любой глубине, чтение разбивается по байтам', async () => {
  const data = await zip((file) => {
    file.addBuffer(Buffer.from('{"version":"2.1"}'), 'Kit/manifest.json')
    file.addBuffer(Buffer.from('body{--ink:black}'), 'Kit/css/variables.css')
    file.addBuffer(Buffer.from([0, 1, 255]), 'Kit/assets/F.woff2')
    file.addBuffer(Buffer.from('fixture'), 'Kit/LICENSE.txt')
    file.addBuffer(Buffer.from('<p>ok</p>'), 'Kit/html/preview.html')
  })
  await writeFile(input, data)
  assert.equal(await resolveImportPath('sample.zip'), input)
  assert.equal(await resolveImportPath(input), input)
  await assert.rejects(resolveImportPath('../.studio-v1'), invalid)
  await assert.rejects(resolveImportPath(join(root, 'elsewhere')), invalid)
  const pack = await importPack(input, local, ctx)
  assert.equal(pack.checksum, sha(data))
  assert.deepEqual(await readFile(join(pack.hostPath, '..', 'original.zip')), data)
  assert.equal(pack.version, '2.1')
  assert.equal(pack.styles.length, 2)
  assert.equal(pack.design, 'Kit/DESIGN.md')
  assert.equal(pack.preview, 'Kit/html/preview.html')
  assert.deepEqual(pack.licenses, ['Kit/LICENSE.txt'])
  assert.equal(packSummary(pack).fileCount, 7)
  assert.deepEqual(await getPack(pack.id), pack)
  assert.deepEqual(await importPack(input, local, ctx), pack)
  assert.equal((await listPacks()).length, 1)
  const first = await readDesignFile(pack.id, pack.design, undefined, 0, 3)
  assert.equal(first.content, 'Ц')
  assert.equal(first.nextOffset, 2)
  const second = await readDesignFile(pack.id, pack.design, undefined, first.nextOffset)
  assert.equal(second.content, 'вета')
  assert.equal(second.nextOffset, null)
  const font = await readDesignFile(pack.id, 'Kit/assets/F.woff2')
  assert.equal(font.encoding, 'base64')
  assert.equal(font.content, 'AAH/')
  await assert.rejects(readDesignFile(pack.id, '../manifest.json'), invalid)
  await assert.rejects(readDesignFile(pack.id, pack.design, undefined, 0, 65537), invalid)
  await assert.rejects(getPack('../../elsewhere'), missing)
  await purgePack(pack.id)
  await assert.rejects(getPack(pack.id), missing)
  assert.deepEqual(await readFile(input), data)
})

test('профили A и B разделены, local_import читается везде, отзыв сессии не удаляет копию', async () => {
  await writeFile(input, await zip())
  const origin = (accountId: string) => ({
    source: 'uiverse_design' as const,
    accountId,
    designId: 'fixture',
    url: 'https://uiverse.io/design/',
    assertCurrent: async () => {},
  })
  const a = 'fixture-account-A',
    b = 'fixture-account-B'
  const own = await importPack(input, local, ctx)
  const pack = await importPack(input, origin(a), ctx)
  assert.ok(pack.lastConfirmedAt)
  assert.ok(!JSON.stringify(pack).includes(a))
  assert.ok(!(await readFile(join(pack.hostPath, '..', 'manifest.json'), 'utf8')).includes(a))
  assert.deepEqual(
    (await listPacks()).map((x) => x.id),
    [own.id],
  )
  assert.deepEqual(
    (await listPacks(b)).map((x) => x.id),
    [own.id],
  )
  assert.equal((await listPacks(a)).length, 2)
  assert.equal((await readDesignFile(pack.id, pack.design, a)).content, 'Цвета')
  await assert.rejects(readDesignFile(pack.id, pack.design, b), missing)
  await assert.rejects(purgePack(pack.id, b), missing)
  const second = await importPack(input, origin(b), ctx)
  assert.notEqual(pack.id, second.id)
  assert.notEqual(pack.id, own.id)
  await assert.rejects(
    importPack(input, { ...origin(a), url: 'https://uiverse.io/design/?token=private-test-marker' }, ctx),
    (error: Error) =>
      error instanceof StudioError &&
      error.code === 'INVALID_PACK' &&
      !JSON.stringify(error).includes('private-test-marker'),
  )
  const revoked = {
    ...origin('fixture-revoked'),
    assertCurrent: async () => {
      throw new StudioError('AUTH_REQUIRED', 'Тест смены аккаунта')
    },
  }
  await assert.rejects(importPack(input, revoked, ctx), { code: 'AUTH_REQUIRED' })
  assert.deepEqual(
    (await listPacks('fixture-revoked')).map((x) => x.id),
    [own.id],
  )
  await purgePack(pack.id, a)
  await purgePack(second.id, b)
  await purgePack(own.id)
})

test('проверяемая копия директории, отказ при junction, symlink, hardlink и подмене файла кеша', async () => {
  const source = join(root, 'sample')
  const sub = join(source, 'theme')
  await mkdir(sub, { recursive: true })
  await writeFile(join(source, 'DESIGN.md'), 'Guide')
  await writeFile(join(sub, 'tailwind.css'), '')
  await assert.rejects(importPack(source, local, ctx), invalid)
  await writeFile(join(sub, 'tailwind.css'), 'body{}')
  const pack = await importPack(source, local, ctx)
  await writeFile(join(sub, 'tailwind.css'), 'body{color:red}')
  assert.equal((await readDesignFile(pack.id, 'theme/tailwind.css')).content, 'body{}')
  await symlink(source, join(home, 'inbox', 'link'), 'junction')
  await assert.rejects(resolveImportPath('link/theme'), invalid)
  const outside = join(root, 'private')
  await mkdir(outside)
  await writeFile(join(outside, 'tailwind.css'), 'private')
  await symlink(outside, join(source, 'outside'), 'junction')
  await assert.rejects(importPack(source, local, ctx), invalid)
  await rm(join(source, 'outside'), { recursive: true })
  await link(join(outside, 'tailwind.css'), join(source, 'linked.css'))
  await assert.rejects(importPack(source, local, ctx), invalid)
  await rm(join(source, 'linked.css'))
  await rm(join(pack.hostPath, 'theme'), { recursive: true })
  await symlink(outside, join(pack.hostPath, 'theme'), 'junction')
  await assert.rejects(readDesignFile(pack.id, 'theme/tailwind.css'), invalid)
  await assert.rejects(getPack(pack.id), invalid)
  await purgePack(pack.id)
  assert.equal(await readFile(join(outside, 'tailwind.css'), 'utf8'), 'private')
})

test('опасные и неполные ZIP, CRC, квоты и отмена не публикуют пакет', async () => {
  const corrupt = await zip()
  const central = corrupt.indexOf(Buffer.from([0x50, 0x4b, 1, 2]))
  corrupt[central + 16] ^= 0x01
  const pathAttack = async (target: string) => {
    const placeholder = 'x'.repeat(target.length)
    const data = await zip((file) => file.addBuffer(Buffer.from('A'), placeholder))
    for (let i = data.indexOf(placeholder); i >= 0; i = data.indexOf(placeholder, i + target.length)) {
      data.write(target, i)
    }
    return data
  }
  for (const bad of [
    Buffer.from('not a zip'),
    corrupt,
    (await zip()).subarray(0, -5),
    await pathAttack('../outside'),
    await pathAttack('/root.css'),
    await pathAttack('C:/system.css'),
    await pathAttack('kit/a:stream'),
    await pathAttack('NUL.txt'),
    await zip((file) => file.addBuffer(Buffer.from('target'), 'Kit/link', { mode: 0o120777 })),
    await zip((file) => file.addBuffer(Buffer.from('a'), 'kit/design.md')),
    await zip((file) => file.addBuffer(Buffer.alloc(1024 * 1024), 'Kit/huge.bin')),
    await zip((file) => {
      for (let i = 0; i < 13; i++) file.addBuffer(Buffer.alloc(0), 'Kit/' + i)
    }),
  ]) {
    await writeFile(input, bad)
    await assert.rejects(importPack(input, local, ctx), invalid)
  }
  await writeFile(input, await zip())
  const abort = new AbortController()
  await assert.rejects(
    importPack(input, local, {
      signal: abort.signal,
      progress: async () => abort.abort(),
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(await listPacks(), [])
  assert.deepEqual(await readdir(join(home, 'packs')), [])
})
