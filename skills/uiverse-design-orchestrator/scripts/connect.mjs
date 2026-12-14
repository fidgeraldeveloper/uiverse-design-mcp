// Standalone helper for a local, already approved get_pack result. Never load project dependencies.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const limit = 256 * 1024 * 1024
function check(condition, code = 'UNSAFE_PATH') {
  if (!condition) throw Object.assign(new Error(), { reason: code })
}
function valid(value) {
  check(
    typeof value === 'string' &&
      value.length <= 512 &&
      value.split('/').length <= 32 &&
      value
        .split('/')
        .every(
          (part) =>
            part &&
            Buffer.byteLength(part) <= 255 &&
            !/^[.]|[ .]$|[<>:"\\|?*\x00-\x1f\x7f]/.test(part) &&
            !/^(?:node_modules|con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³]) *(?:\.|$)/i.test(part),
        ),
  )
}
const stat = (path) =>
  lstat(path).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
async function directory(path) {
  check((await stat(path))?.isDirectory())
  return realpath(path)
}
async function read(root, path, max) {
  valid(path)
  let parent = root
  for (const name of path.split('/').slice(0, -1)) {
    parent = join(parent, name)
    await directory(parent)
  }
  const file = join(root, path)
  const info = await stat(file)
  check(info?.isFile() && info.nlink === 1 && info.size <= max)
  const diff = relative(root, await realpath(file))
  check(diff && !diff.startsWith('..' + sep) && !isAbsolute(diff))
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const current = await handle.stat()
    check(
      info.dev === current.dev && info.ino === current.ino && info.size === current.size && current.nlink === 1,
    )
    const bytes = await handle.readFile()
    check(bytes.length === current.size, 'FILE_CHANGED')
    return { bytes, mode: info.mode & 0o777 }
  } finally {
    await handle.close()
  }
}
async function inspectPack(pack, style) {
  const root = await directory(dirname(pack))
  check(basename(pack) === 'files', 'INVALID_PACK')
  await directory(pack)
  const m = JSON.parse((await read(root, 'manifest.json', 16 * 1024 * 1024)).bytes.toString())
  check(
    m?.schema === 1 &&
      ['local_import', 'uiverse_design'].includes(m.source) &&
      Array.isArray(m.files) &&
      m.files.length > 0 &&
      m.files.length <= 4096,
    'INVALID_PACK',
  )
  const seen = new Set()
  let total = 0
  for (const f of m.files) {
    valid(f.path)
    const key = f.path.normalize('NFC').toLowerCase()
    check(
      !seen.has(key) && /^[a-f0-9]{64}$/.test(f.checksum) && Number.isSafeInteger(f.size) && f.size >= 0,
      'INVALID_PACK',
    )
    seen.add(key)
    total += f.size
  }
  check(total <= limit && m.files.some((f) => f.path === style && f.size > 0), 'INVALID_STYLE')
  const tree = sha(JSON.stringify(m.files.map((f) => [f.path, f.size, f.checksum])))
  const id =
    'pack-' + sha(JSON.stringify([m.source, m.owner, m.designId, m.url, m.version, m.format, m.checksum, tree]))
  check(basename(root) === id, 'INVALID_PACK')
  return { id, files: m.files }
}

// Retain the package layout. Keep executable examples, build configuration and unrelated files in the cache.
function resource(path) {
  return (
    /\.(?:css|woff2?|otf|ttf|eot|png|jpe?g|gif|webp|avif|ico|svg|bmp|mp4|webm|txt)$/i.test(path) ||
    /^(?:(?:licen[cs]e|notice|copyright|ofl)(?:\.md)?|design\.(?:json|md))$/i.test(basename(path))
  )
}
// Conservative check for common CSS references. Build-time directives and remote
// styles require project-specific review. This does not replace reviewing the CSS.
function checkStyle(bytes, path, resources) {
  const css = bytes.toString().replace(/\/\*[\s\S]*?\*\//g, '')
  check(!/@(?:plugin|config|source|reference)\b|(?:^|[^-])image-set\s*\(/i.test(css), 'REVIEW_CSS')
  const links = /(?:@import\s+(?!url\s*\()|url\s*\(\s*)(?:"([^"]*)"|'([^']*)'|([^\s)]*))/gi
  for (const [, double, single, bare] of css.matchAll(links)) {
    const url = (double ?? single ?? bare).trim()
    if (url.startsWith('#') || /^data:(?:image|font)\//i.test(url)) continue
    const asset = url.split(/[?#]/)[0]
    check(
      asset && !/^[\\/]|[:%\\]/.test(asset) && resources.has(posix.join(posix.dirname(path), asset)),
      'REVIEW_CSS',
    )
  }
}
function spliceImport(original, entry, url) {
  const value = original.toString('utf8')
  check(Buffer.from(value).equals(original) && !value.includes('\0'), 'UNSUPPORTED_ENTRY')
  const text = value.replace(/^\uFEFF/, '')
  const bom = value.slice(0, value.length - text.length)
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const type = extname(entry).toLowerCase()
  let offset = 0,
    instruction
  if (type === '.css') {
    offset = text.match(/^@charset "[^"\r\n]+";[ \t]*(?:\r?\n)?/i)?.[0].length ?? 0
    instruction = '@import "' + url + '";'
  } else if (type === '.html') {
    check(
      (text.match(/<head(?:\s[^>]*)?>/gi) ?? []).length === 1 &&
        (text.match(/<\/head\s*>/gi) ?? []).length === 1 &&
        !/<base\b/i.test(text),
      'UNSUPPORTED_ENTRY',
    )
    offset = text.search(/<\/head\s*>/i)
    instruction = '<link rel="stylesheet" href="' + url + '">'
  } else {
    check(/^\.[jt]sx?$/.test(type) && !text.startsWith('#!') && !/\.d\.ts$/i.test(entry), 'UNSUPPORTED_ENTRY')
    // Keep directive prologues and leading comments intact, particularly Next.js "use client".
    const prefix = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|(["'])use [\w -]+\1[ \t]*;?/y
    while (prefix.exec(text)) offset = prefix.lastIndex
    instruction = "import '" + url + "';"
  }
  const references = text.split('uiverse-assets/pack-').length - 1
  if (references) {
    check(
      references === 1 && text.split(/\r?\n/).some((line) => line.trim() === instruction),
      'IMPORT_CONFLICT',
    )
    return { instruction, updated: value }
  }
  const before = text.slice(0, offset)
  const updated =
    bom + before + (before && !before.endsWith('\n') ? nl : '') + instruction + nl + text.slice(offset)
  return { instruction, updated }
}
async function connect({ pack, project, entry, style, apply }) {
  check(pack && project && entry && style, 'INVALID_ARGUMENTS')
  valid(entry)
  valid(style)
  check(/^[\p{L}\p{N} _./-]+\.css$/iu.test(style), 'INVALID_STYLE')
  const root = await directory(resolve(project))
  const source = await directory(resolve(pack))
  check(!root.startsWith(source + sep) && source !== root && !source.startsWith(root + sep))
  const { id, files } = await inspectPack(resolve(pack), style)
  const resources = new Set(files.filter((f) => resource(f.path)).map((f) => f.path))
  const original = await read(root, entry, 8 * 1024 * 1024)
  const target = join(root, entry)
  const base = dirname(target)
  const parent = join(base, 'uiverse-assets')
  const output = join(parent, id)
  const destination = relative(root, output).split(sep).join('/')
  const { updated, instruction } = spliceImport(original.bytes, entry, './uiverse-assets/' + id + '/' + style)
  if (await stat(parent)) await directory(parent)
  const exists = !!(await stat(output))
  if (exists) await directory(output)
  const changed = updated !== original.bytes.toString()
  const plan = {
    status: exists && !changed ? 'unchanged' : 'planned',
    pack_id: id,
    entry,
    style,
    destination,
    copied: 0,
    skipped: 0,
    instruction,
  }
  let stage
  try {
    if (apply && (!exists || changed)) stage = await mkdtemp(join(base, '.uiverse-'))
    for (const f of files) {
      const { bytes } = await read(source, f.path, f.size)
      check(bytes.length === f.size && sha(bytes) === f.checksum, 'INTEGRITY_ERROR')
      if (!resources.has(f.path)) {
        plan.skipped++
        continue
      }
      if (/\.css$/i.test(f.path)) checkStyle(bytes, f.path, resources)
      if (exists) {
        check((await stat(join(output, f.path)))?.size === f.size, 'DESTINATION_CONFLICT')
        check(sha((await read(output, f.path, f.size)).bytes) === f.checksum, 'DESTINATION_CONFLICT')
      } else if (stage) {
        const path = join(stage, 'files', f.path)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
        plan.copied++
      }
    }
    if (!stage) return plan
    const temp = join(stage, 'entry')
    if (changed) await writeFile(temp, updated, { flag: 'wx', mode: original.mode })
    check((await read(root, entry, original.bytes.length)).bytes.equals(original.bytes), 'FILE_CHANGED')
    if (!exists) {
      if (!(await stat(parent))) await mkdir(parent)
      await directory(parent)
      check(!(await stat(output)), 'DESTINATION_CONFLICT')
      await rename(join(stage, 'files'), output)
    }
    // Publish the import last. A failed edit leaves at most a verified, reusable asset tree.
    if (changed) {
      check((await read(root, entry, original.bytes.length)).bytes.equals(original.bytes), 'FILE_CHANGED')
      await rename(temp, target)
    }
    return { ...plan, status: 'applied' }
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

try {
  const path = { type: 'string' }
  const { values } = parseArgs({
    options: { pack: path, project: path, entry: path, style: path, apply: { type: 'boolean' } },
  })
  console.log(JSON.stringify(await connect(values)))
} catch (e) {
  console.log(
    JSON.stringify({
      error: {
        code: e.reason ?? 'CONNECT_FAILED',
        message: 'Проверьте манифест, ресурсы, пути и текущие импорты перед подключением.',
      },
    }),
  )
  process.exitCode = 1
}
