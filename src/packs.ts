import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { home, prepare, sha as sha256, StudioError, withLock, writeJson, type JobContext } from './core.js'
import {
  assertDir,
  check,
  extract,
  inside,
  inspect,
  maxBytes,
  maxEntries,
  readSafe,
  treeDigest,
  validPath,
  type PackFile,
} from './packs-files.js'

type Origin =
  | { source: 'local_import' }
  | {
      source: 'uiverse_design'
      accountId: string
      designId: string
      url: string
      version?: string
      assertCurrent: () => Promise<void>
    }
const packs = join(home, 'packs')
const idPattern = /^pack-[a-f0-9]{64}$/
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const version = z.string().regex(/^[\w. +:-]{1,128}$/)
const fileSchema = z.strictObject({
  path: z.string().refine(validPath),
  size: z.number().int().min(0).max(maxBytes),
  checksum: digest,
})
const manifestSchema = z
  .strictObject({
    schema: z.literal(1),
    source: z.enum(['local_import', 'uiverse_design']),
    owner: digest.optional(),
    designId: z
      .string()
      .regex(/^[\w.:-]{1,256}$/)
      .optional(),
    url: z
      .string()
      .regex(/^https:\/\/uiverse\.io\/design(?:\/[\w./%-]*)?$/)
      .optional(),
    lastConfirmedAt: z.iso.datetime().optional(),
    version,
    importedAt: z.iso.datetime(),
    checksum: digest,
    format: z.enum(['zip', 'directory']),
    files: z.array(fileSchema).min(1).max(maxEntries),
  })
  .superRefine((m, ctx) => {
    const design = m.source === 'uiverse_design'
    if ([m.owner, m.designId, m.url, m.lastConfirmedAt].some((x) => !!x !== design)) {
      ctx.addIssue({ code: 'custom', message: 'Некорректный источник' })
    }
  })
type Manifest = z.infer<typeof manifestSchema>
export type Pack = Omit<Manifest, 'owner' | 'schema'> & {
  id: string
  hostPath: string
  design: string
  styles: string[]
  licenses: string[]
  preview?: string
}

function packId(m: Manifest) {
  return (
    'pack-' +
    sha256(
      JSON.stringify([
        m.source,
        m.owner,
        m.designId,
        m.url,
        m.version,
        m.format,
        m.checksum,
        treeDigest(m.files),
      ]),
    )
  )
}

function describe({ owner: _owner, schema: _schema, ...info }: Manifest, id: string): Pack {
  const paths = info.files.map((file) => file.path).sort((a, b) => a.length - b.length)
  const design = paths.find((path) => /^design\.md$/i.test(basename(path)))
  const styles = paths.filter((path) => /\.css$/i.test(path))
  const licenses = paths.filter((path) => /^(?:licen[cs]e|notice|copyright)(?:[._ -]|$)/i.test(basename(path)))
  const preview =
    paths.find((path) => /^preview\.html?$/i.test(basename(path))) ??
    paths.find((path) => /^index\.html?$/i.test(basename(path))) ??
    paths.find((path) => /\.html?$/i.test(path))
  check(
    design &&
      info.files.some((file) => file.path === design && file.size > 0) &&
      info.files.some((file) => /\.css$/i.test(file.path) && file.size > 0),
  )
  return { ...info, id, hostPath: join(packs, id, 'files'), design, styles, licenses, preview }
}

export function packSummary(pack: Pack) {
  const { files, styles, licenses, ...rest } = pack
  return { ...rest, fileCount: files.length, styles: styles.slice(0, 10), licenses: licenses.slice(0, 10) }
}

function missing(): never {
  throw new StudioError(
    'PACK_NOT_FOUND',
    'Пакет недоступен для текущего профиля.',
    false,
    'Проверьте ID и профиль, либо импортируйте DESIGN.md и CSS в составе пакета.',
  )
}

// Neither library exceptions nor private filesystem paths enter MCP errors.
async function guarded<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof StudioError) throw error
    throw new StudioError(
      'INVALID_PACK',
      'Не удалось прочитать или проверить пакет.',
      false,
      'Проверьте файлы, права и целостность архива. Для MCP используйте папку inbox.',
    )
  }
}

/** MCP accepts only explicit drops. A CLI argument is separately authorized by the local user. */
export async function resolveImportPath(input: string) {
  return guarded(async () => {
    const root = process.env.UIVERSE_IMPORT_DIR ?? join(home, 'inbox')
    check(isAbsolute(root) && input.length <= 4096 && !/^[\\/]{2}/.test(input))
    const path = resolve(root, input)
    check(inside(root, path))
    await inspect(root, relative(root, path).split(sep).join('/'))
    return path
  })
}

async function declaredVersion(root: string, files: PackFile[]) {
  const doc = files
    .filter((f) => /^(?:manifest|package|design)\.json$/i.test(basename(f.path)))
    .sort((a, b) => a.path.length - b.path.length)[0]
  if (doc && doc.size <= 256 * 1024) {
    const data = await readSafe(root, doc.path)
    try {
      return version.safeParse(JSON.parse(data.toString('utf8'))?.version).data
    } catch {
      /* Optional metadata may be in a different format. */
    }
  }
  return undefined
}

export async function importPack(input: string, origin: Origin, ctx: JobContext): Promise<Pack> {
  return guarded(async () => {
    ctx.signal.throwIfAborted()
    await prepare()
    await mkdir(packs, { recursive: true, mode: 0o700 })
    await assertDir(packs)
    const source = resolve(input)
    check(source !== packs && !inside(source, packs) && !inside(packs, source))
    for (const internal of ['profile', 'profile-edge', 'backups', 'locks', 'jobs']) {
      const protectedDir = join(home, internal)
      check(source !== protectedDir && !inside(protectedDir, source))
    }
    const st = await lstat(source)
    check(st.isDirectory() || st.isFile())
    const stage = await mkdtemp(join(packs, '.partial-'))
    try {
      const output = join(stage, 'files')
      const original = join(stage, 'original.zip')
      let checksum: string | undefined
      if (st.isFile()) {
        const bytes = await readSafe(dirname(source), basename(source))
        checksum = sha256(bytes)
        await writeFile(original, bytes, { mode: 0o600, flag: 'wx' })
      }
      const files = await extract(st.isFile() ? original : source, st.isFile(), output, ctx)
      const now = new Date().toISOString()
      const external = origin.source === 'uiverse_design'
      if (external) check(origin.accountId && origin.accountId.length <= 256)
      const manifest = manifestSchema.parse({
        schema: 1,
        source: origin.source,
        importedAt: now,
        files,
        format: st.isFile() ? 'zip' : 'directory',
        checksum: checksum ?? treeDigest(files),
        version: (external ? origin.version : undefined) ?? (await declaredVersion(output, files)) ?? 'unknown',
        ...(external
          ? {
              owner: sha256(origin.accountId),
              designId: origin.designId,
              url: origin.url,
              lastConfirmedAt: now,
            }
          : {}),
      })
      const id = packId(manifest)
      const result = describe(manifest, id)
      await writeJson(join(stage, 'manifest.json'), manifest)
      await ctx.progress('Проверена целостность пакета', 95)
      return await withLock(id, async () => {
        const dest = join(packs, id)
        const existing = await lstat(dest).catch((error) => {
          if (error.code !== 'ENOENT') throw error
        })
        if (existing) {
          const cached = await getPack(id, external ? origin.accountId : undefined)
          if (external) await origin.assertCurrent()
          ctx.signal.throwIfAborted()
          if (external) {
            manifest.importedAt = cached.importedAt
            await writeJson(join(dest, 'manifest.json'), manifest)
            return describe(manifest, id)
          }
          return cached
        }
        if (external) await origin.assertCurrent()
        ctx.signal.throwIfAborted()
        await rename(stage, dest)
        return result
      })
    } finally {
      await rm(stage, { recursive: true, force: true, maxRetries: 3 })
    }
  }, ctx.signal)
}

async function load(id: string, accountId?: string) {
  if (!idPattern.test(id)) missing()
  const dir = join(packs, id)
  try {
    await assertDir(packs)
    await assertDir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') missing()
    throw error
  }
  const data = await readSafe(dir, 'manifest.json', 16 * 1024 * 1024)
  const m = manifestSchema.parse(JSON.parse(data.toString('utf8')))
  check(packId(m) === id && m.files.reduce((total, f) => total + f.size, 0) <= maxBytes)
  if (m.owner && (!accountId || sha256(accountId) !== m.owner)) missing()
  return describe(m, id)
}

/** Only call with a Pack obtained inside this module. */
export async function verifiedAsset(pack: Pack, path: string) {
  return guarded(async () => {
    const entry = pack.files.find((file) => file.path === path)
    check(entry)
    await assertDir(packs)
    await assertDir(join(packs, pack.id))
    const bytes = await readSafe(pack.hostPath, entry.path, entry.size)
    check(bytes.length === entry.size && sha256(bytes) === entry.checksum)
    return bytes
  })
}

export async function getPack(id: string, accountId?: string): Promise<Pack> {
  return guarded(async () => {
    const pack = await load(id, accountId)
    if (pack.format === 'zip') check(sha256(await readSafe(join(packs, id), 'original.zip')) === pack.checksum)
    for (const file of pack.files) await verifiedAsset(pack, file.path)
    return pack
  })
}

export async function listPacks(accountId?: string): Promise<Pack[]> {
  return guarded(async () => {
    const result: Pack[] = []
    try {
      await assertDir(packs)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result
      throw error
    }
    for (const id of await readdir(packs)) {
      if (!idPattern.test(id)) continue
      try {
        result.push(await load(id, accountId))
      } catch (error) {
        if (!(error instanceof StudioError && error.code === 'PACK_NOT_FOUND')) throw error
      }
    }
    return result.sort((a, b) => b.importedAt.localeCompare(a.importedAt))
  })
}

export async function readDesignFile(id: string, path: string, accountId?: string, offset = 0, limit = 32768) {
  return guarded(async () => {
    const pack = await load(id, accountId)
    const bytes = await verifiedAsset(pack, path)
    check(Number.isSafeInteger(offset) && offset >= 0 && offset <= bytes.length)
    check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 65536)
    let end = Math.min(offset + limit, bytes.length)
    let encoding: 'utf8' | 'base64' = 'base64'
    const text =
      /\.(?:css|scss|md|json|html?|txt|svg|xml|[jt]sx?|vue|svelte|ya?ml)$/i.test(path) ||
      pack.licenses.includes(path)
    if (text) {
      let boundary = end
      while (boundary > offset && boundary < bytes.length && (bytes[boundary]! & 0xc0) === 0x80) boundary--
      if (boundary > offset || offset === bytes.length) {
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset, boundary))
          end = boundary
          encoding = 'utf8'
        } catch {
          /* Return exact bytes for other encodings. */
        }
      }
    }
    return {
      id,
      path,
      encoding,
      content: bytes.subarray(offset, end).toString(encoding),
      size: bytes.length,
      offset,
      nextOffset: end < bytes.length ? end : null,
      checksum: sha256(bytes),
    }
  })
}

export async function purgePack(id: string, accountId?: string) {
  if (!idPattern.test(id)) missing()
  return guarded(() =>
    withLock(id, async () => {
      await load(id, accountId)
      await rm(join(packs, id), { recursive: true, maxRetries: 3 })
      return { removed: id }
    }),
  )
}
