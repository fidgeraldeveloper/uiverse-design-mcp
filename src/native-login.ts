import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { StudioError, withLock, type JobContext } from './core.js'
import { loginURL } from './design-snapshot.js'

export function nativeArgs(profile: string, source?: string) {
  return [
    '--user-data-dir=' + profile,
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    loginURL(source),
  ]
}

const unavailable = () =>
  new StudioError(
    'BROWSER_UNAVAILABLE',
    'Не удалось запустить установленный Chrome для отдельного входа.',
    true,
    'Проверьте установку Chrome или запустите Studio без UIVERSE_NATIVE_LOGIN.',
  )

export async function chromeExecutable() {
  const candidates =
    process.platform === 'win32'
      ? [process.env.ProgramFiles, process.env.LOCALAPPDATA]
          .filter((dir): dir is string => !!dir && isAbsolute(dir))
          .map((dir) => join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/opt/google/chrome/google-chrome']
  for (const path of candidates) if ((await lstat(path).catch(() => undefined))?.isFile()) return path
  throw unavailable()
}

// The user alone operates the browser until it exits. No debugging connection,
// automation, form inspection, or transfer of credentials during sign-in.
export async function nativeLogin(ctx: JobContext, profile: string, timeoutMs: number, source?: string) {
  ctx.signal.throwIfAborted()
  await mkdir(profile, { recursive: true, mode: 0o700 })
  if (!(await lstat(profile)).isDirectory())
    throw new StudioError('INVALID_HOME', 'Требуется отдельная папка профиля.')
  const exe = await chromeExecutable()
  await ctx.progress(
    'Войдите на сайте Uiverse, затем закройте отдельное окно Chrome. Проверка продолжится автоматически.',
    15,
  )
  ctx.signal.throwIfAborted()
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])
  const cancelled = Promise.withResolvers<never>()
  const onAbort = () =>
    cancelled.reject(
      ctx.signal.reason ??
        new StudioError(
          'LOGIN_TIMEOUT',
          'Время входа истекло. Закройте отдельное окно Chrome и повторите вход.',
          true,
        ),
    )
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    // On cancellation leave the user's window alone and guard against
    // reopening its profile until the child exits.
    const closed = withLock('native-window', async () => {
      signal.throwIfAborted()
      const browser = spawn(exe, nativeArgs(profile, source), { stdio: 'ignore', windowsHide: false })
      const detach = () => browser.unref()
      signal.addEventListener('abort', detach, { once: true })
      try {
        const [code] = await once(browser, 'exit').catch(() => {
          throw unavailable()
        })
        if (code !== 0) throw unavailable()
      } finally {
        signal.removeEventListener('abort', detach)
      }
    })
    await Promise.race([closed, cancelled.promise])
    ctx.signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
