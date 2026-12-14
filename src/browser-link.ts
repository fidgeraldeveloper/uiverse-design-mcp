import { isAbsolute, join, resolve } from 'node:path'
import { mkdtemp, readdir, rmdir } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { home, setting, StudioError, type JobContext } from './core.js'
import { getAccountId, getDesign } from './design.js'
import { isLaunchURL } from './launch.js'
import { gallery } from './design-snapshot.js'
import { activeJobs, startJob, type ZipRequest } from './jobs.js'
import { getPack, importPack, packSummary, resolveImportPath } from './packs.js'
import { assertDir, inside, inspect, maxBytes } from './packs-files.js'

// Public "Sign in to access" links use a same-card return path. Build both parts
// from one validated slug. A supplied redirect, token or extra field is never used.
export function loginURL(source?: string) {
  const id =
    typeof source === 'string' &&
    /^https:\/\/uiverse\.io\/design\/systems\/([a-z0-9][a-z0-9_-]{0,127})\/?$/.exec(source)?.[1]
  if (!id) return gallery
  const path = '/systems/' + id
  return gallery + 'systems/' + id + '?auth=1&next=' + path
}
export function externalLogin(source?: string) {
  return {
    status: 'external_login',
    login_url: loginURL(source),
    external_session: 'unknown',
    message:
      'Откройте ссылку в любом браузере и при необходимости нажмите Log in или Sign in to access. Сессия остаётся на сайте. Для получения ZIP вызовите download_design_system с ID системы.',
  }
}
export function loginMarkdown(url: string) {
  if (isLaunchURL(url)) return '[Войти в Uiverse Design](' + url + ')'
  const canonical = loginURL(url.split('?')[0])
  return '[Войти в Uiverse Design](' + (url === canonical ? url : gallery) + ')'
}

const invalidDrop = () =>
  new StudioError(
    'INVALID_INBOX',
    'Нужна отдельная локальная папка для импорта.',
    false,
    'Проверьте UIVERSE_IMPORT_DIR. По умолчанию Studio использует собственную папку inbox.',
  )

async function createDrop(id: string) {
  const root = process.env.UIVERSE_IMPORT_DIR ?? join(home, 'inbox')
  if (
    !isAbsolute(root) ||
    /^[\\/]{2}/.test(root) ||
    resolve(root) === resolve(home) ||
    (inside(home, root) && resolve(root) !== resolve(home, 'inbox'))
  )
    throw invalidDrop()
  try {
    await assertDir(root)
    const inbox = await mkdtemp(join(root, 'uiverse-' + id.slice(0, 40) + '-'))
    return { root, inbox }
  } catch {
    throw invalidDrop()
  }
}

// Never inspect Downloads. Only accept one completed file in the new directory
// shown to this user. Keep their original, even on failure or cancellation.
export async function receiveZip(root: string, request: ZipRequest, ctx: JobContext) {
  const { inbox, expires_at, requested_id } = request
  const deadline = Date.parse(expires_at)
  let previous = ''
  let stable = 0
  while (Date.now() < deadline) {
    ctx.signal.throwIfAborted()
    await assertDir(root)
    await assertDir(inbox)
    const names = await readdir(inbox)
    const archives = names.filter((name) => /\.zip$/i.test(name))
    if (archives.length > 1)
      throw new StudioError(
        'AMBIGUOUS_ZIP',
        'В папке несколько ZIP.',
        false,
        'Укажите нужный архив через import_local_design_system.',
      )
    const name = archives[0]
    if (name && !names.some((n) => /\.(crdownload|part|download|tmp)$/i.test(n))) {
      const file = await resolveImportPath(join(inbox, name))
      const stat = await inspect(inbox, name)
      if (!stat.isFile() || stat.size > maxBytes)
        throw new StudioError('INVALID_PACK', 'Нужен обычный ZIP в пределах лимита импорта.')
      const fingerprint = JSON.stringify([name, stat.ino, stat.size, stat.mtimeMs])
      stable = fingerprint === previous ? stable + 1 : 0
      previous = fingerprint
      if (stable >= 2 && Date.now() < deadline) {
        await ctx.progress('Проверяю полученный ZIP.', 10)
        const pack = await importPack(file, { source: 'local_import' }, ctx)
        return { ...packSummary(pack), requested_id, access: 'unknown', reused: false }
      }
    } else {
      previous = ''
      stable = 0
    }
    await sleep(Math.min(600, Math.max(0, deadline - Date.now())), undefined, { signal: ctx.signal })
  }
  throw new StudioError(
    'ZIP_TIMEOUT',
    'Истекло время ожидания ZIP.',
    true,
    'Запросите пакет ещё раз или импортируйте уже сохранённый ZIP через import_local_design_system.',
  )
}

export async function downloadByLink(id: string, refresh = false) {
  const card = await getDesign(id)
  const cached = card.pack
  if (cached && !refresh)
    return startJob('download', async () => ({
      ...packSummary(await getPack(cached.id, await getAccountId())),
      reused: true,
      access: 'unknown',
    }))
  const existing = (await activeJobs()).find((j) => j.status === 'awaiting_zip' && j.requested_id === id)
  if (existing) return existing
  const { root, inbox } = await createDrop(id)
  const request: ZipRequest = {
    status: 'awaiting_zip',
    requested_id: id,
    login_url: loginURL(card.source),
    external_session: 'unknown',
    inbox,
    expires_at: new Date(Date.now() + setting('UIVERSE_ZIP_WAIT_MS', 600_000, 5_000, 3_600_000)).toISOString(),
  }
  // rmdir is intentionally non-recursive and succeeds only when the drop is empty.
  const cleanup = () => rmdir(inbox).catch(() => {})
  try {
    return await startJob('download', (ctx) => receiveZip(root, request, ctx).finally(cleanup), request)
  } catch (e) {
    await cleanup()
    throw e
  }
}
