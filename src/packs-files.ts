import { constants } from 'node:fs'
import { lstat, mkdir, open, opendir, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { crc32 } from 'node:zlib'
import { openPromise } from 'yauzl'
import { setting, sha, StudioError, type JobContext } from './core.js'

export interface PackFile {
  path: string
  size: number
  checksum: string
}
export const maxBytes = setting('UIVERSE_PACK_MB', 128, 1, 256) * 1024 * 1024
export const maxEntries = setting('UIVERSE_PACK_ENTRIES', 2048, 1, 4096)

export function check(valid: unknown): asserts valid {
  if (!valid)
    throw new StudioError(
      'INVALID_PACK',
      'Пакет повреждён, небезопасен или превышает лимиты.',
      false,
      'Проверьте ZIP, состав файлов, пути, отсутствие ссылок и лимиты импорта.',
    )
}

export function validPath(path: string) {
  const parts = path.split('/')
  return (
    path.length <= 512 &&
    parts.length <= 32 &&
    parts.every(
      (part) =>
        part.length > 0 &&
        Buffer.byteLength(part) <= 255 &&
        !/[<>:"\\|?*\x00-\x1f\x7f\ufffd]/.test(part) &&
        !/[ .]$/.test(part) &&
        !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³]) *(?:\.|$)/i.test(part),
    )
  )
}

export function inside(root: string, target: string) {
  const diff = relative(root, target)
  return !!diff && !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep)
}

export async function assertDir(dir: string) {
  check((await lstat(dir)).isDirectory())
}

// All external paths are checked component by component, including junctions.
export async function inspect(root: string, path: string) {
  check(validPath(path))
  await assertDir(root)
  let current = root
  for (const part of path.split('/').slice(0, -1)) {
    current = join(current, part)
    await assertDir(current)
  }
  const target = join(root, path)
  const st = await lstat(target)
  check(st.isDirectory() || (st.isFile() && st.nlink === 1))
  check(inside(await realpath(root), await realpath(target)))
  return st
}

// Pin the descriptor before reading. A file replaced or resized between the
// directory scan and open cannot silently change the approved input.
export async function readSafe(root: string, path: string, limit = maxBytes) {
  const st = await inspect(root, path)
  check(st.isFile() && st.size <= limit)
  const handle = await open(join(root, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const now = await handle.stat()
    check(now.dev === st.dev && now.ino === st.ino && now.size === st.size && now.nlink === 1)
    const data = Buffer.alloc(st.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      check(bytesRead > 0)
      offset += bytesRead
    }
    return data
  } finally {
    await handle.close()
  }
}

export function treeDigest(files: PackFile[]) {
  return sha(JSON.stringify(files.map((file) => [file.path, file.size, file.checksum])))
}

// ZIPs and directories share the same path, count, byte and duplicate policy.
export async function extract(source: string, zip: boolean, output: string, ctx: JobContext) {
  const seen = new Set<string>()
  const files: PackFile[] = []
  let total = 0
  function reserve(path: string, size: number) {
    ctx.signal.throwIfAborted()
    const key = path.normalize('NFC').toLowerCase()
    check(validPath(path) && !seen.has(key) && seen.size < maxEntries)
    check(Number.isSafeInteger(size) && size >= 0 && total + size <= maxBytes)
    seen.add(key)
    total += size
  }
  async function save(path: string, data: Buffer) {
    const target = join(output, path)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    await writeFile(target, data, { mode: 0o600, flag: 'wx' })
    files.push({ path, checksum: sha(data), size: data.length })
    if (files.length % 50 === 0) await ctx.progress(`Проверено файлов: ${files.length}`, 80)
  }
  async function walk(prefix: string) {
    for await (const entry of await opendir(join(source, prefix))) {
      const path = prefix + entry.name
      const st = await inspect(source, path)
      reserve(path, st.isDirectory() ? 0 : st.size)
      if (st.isDirectory()) await walk(path + '/')
      else {
        const bytes = await readSafe(source, path, st.size)
        check(bytes.length === st.size)
        await save(path, bytes)
      }
    }
  }
  if (!zip) await walk('')
  else {
    const archive = await openPromise(source, {
      lazyEntries: true,
      strictFileNames: true,
      validateEntrySizes: true,
      autoClose: false,
    })
    try {
      check(archive.entryCount > 0 && archive.entryCount <= maxEntries)
      for await (const entry of archive.eachEntry()) {
        const directory = entry.fileName.endsWith('/')
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000
        check(!mode || mode === (directory ? 0o040000 : 0o100000))
        check(!(entry.externalFileAttributes & 0x400) && !entry.isEncrypted() && entry.canDecodeFileData())
        const path = directory ? entry.fileName.slice(0, -1) : entry.fileName
        reserve(path, entry.uncompressedSize)
        const local = await archive.readLocalFileHeaderPromise(entry)
        check(local.fileName.equals(entry.fileNameRaw) && local.compressionMethod === entry.compressionMethod)
        if (directory) {
          check(entry.uncompressedSize === 0)
          continue
        }
        const bytes = await buffer(await archive.openReadStreamPromise(entry))
        check(bytes.length === entry.uncompressedSize && crc32(bytes) === entry.crc32)
        await save(path, bytes)
      }
    } finally {
      archive.close()
    }
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}
