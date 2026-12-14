import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, parse } from 'node:path'
import { readFile, mkdir, writeFile, rm, rename, chmod, lstat, readdir } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const version = '1.0.0'
export class StudioError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryable = false,
    public next = 'Проверьте параметры и запустите doctor.',
  ) {
    super(message)
  }
}
export type JobContext = {
  signal: AbortSignal
  requestLogin?: () => Promise<void>
  progress: (message: string, percent: number) => Promise<void>
}
export function problem(error: unknown) {
  const err =
    error instanceof StudioError
      ? error
      : new StudioError('INTERNAL_ERROR', 'Операцию не удалось завершить.', true)
  return { code: err.code, message: err.message, retryable: err.retryable, next: err.next }
}
export const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export function setting(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name])
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback
}
const base =
  process.platform === 'win32'
    ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support')
      : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
// Chrome and bundled Chromium must never open the same user data directory.
export const useNativeChrome = process.env.UIVERSE_NATIVE_LOGIN === 'chrome'
export const home = useNativeChrome
  ? join(process.env.UIVERSE_HOME || base, 'Uiverse Studio Native')
  : process.env.UIVERSE_HOME || join(base, 'Uiverse Studio')
let ready: Promise<void> | undefined
export function prepare() {
  return (ready ??= init().catch((e) => {
    ready = undefined
    throw e
  }))
}

async function init() {
  if (!isAbsolute(home) || [parse(home).root, homedir(), process.cwd()].includes(resolve(home)))
    throw new StudioError('INVALID_HOME', 'Укажите отдельную абсолютную папку данных.')
  await mkdir(home, { recursive: true, mode: 0o700 })
  const info = await lstat(home)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new StudioError('INVALID_HOME', 'Требуется обычная папка данных.')
  const marker = join(home, '.studio-v1')
  if (!(await lstat(marker).catch(() => null))) {
    // Never change permissions of an unrelated pre-existing folder.
    if ((await readdir(home)).some((name) => name !== '.studio-v1') && !(await lstat(marker).catch(() => null)))
      throw new StudioError('INVALID_HOME', 'Для первой инициализации нужна пустая папка данных.')
    if (process.platform === 'win32') {
      const sid = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
        encoding: 'utf8',
        windowsHide: true,
      }).match(/S-1-\d+(?:-\d+)+/)?.[0]
      if (!sid) throw new StudioError('PERMISSIONS', 'Не удалось определить владельца каталога.')
      execFileSync('icacls.exe', [home, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'], {
        windowsHide: true,
        stdio: 'pipe',
      })
    } else await chmod(home, 0o700)
    await writeFile(marker, '1\n', { mode: 0o600 })
  }
  // A custom data directory can sit inside a checkout. Keep its private contents out of Git.
  await writeFile(join(home, '.gitignore'), '*\n', { mode: 0o600, flag: 'wx' }).catch((e) => {
    if (e.code !== 'EEXIST') throw e
  })
  for (const name of ['locks', 'jobs', 'inbox']) await mkdir(join(home, name), { recursive: true, mode: 0o700 })
}
export async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw new StudioError(
      'CACHE_CORRUPT',
      'Не удаётся прочитать данные Studio.',
      false,
      'Проверьте doctor и обновите затронутый источник.',
    )
  }
}
export async function writeJson(path: string, data: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
    // A concurrent Windows reader may briefly prevent replacement of the old entry.
    for (let i = 0; ; i++) {
      try {
        await rename(tmp, path)
        break
      } catch (e) {
        if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
        await delay(20 * (i + 1))
      }
    }
  } finally {
    await rm(tmp, { force: true })
  }
}
// OS locks held by SQLite disappear on close/crash, without PID guessing or lock-file deletion.
export async function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  await prepare()
  const db = new DatabaseSync(join(home, 'locks', sha(name) + '.sqlite'))
  try {
    try {
      db.exec('BEGIN EXCLUSIVE')
    } catch (e) {
      if ((e as { errcode?: number }).errcode !== 5) throw e
      throw new StudioError(
        'PROFILE_BUSY',
        'Ресурс занят другой операцией.',
        true,
        'Дождитесь завершения операции или отмените её.',
      )
    }
    return await fn()
  } finally {
    db.close()
  }
}
export async function lockBusy(name: string) {
  try {
    return await withLock(name, async () => false)
  } catch (e) {
    if (e instanceof StudioError && e.code === 'PROFILE_BUSY') return true
    throw e
  }
}
