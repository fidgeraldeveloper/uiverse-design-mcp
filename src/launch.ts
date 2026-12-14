import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { StudioError } from './core.js'

export type Operation = 'login' | 'download' | 'verify'
export function isLaunchURL(url: string) {
  const match =
    /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/start\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.exec(
      url,
    )
  return !!match && Number(match[1]) <= 65535
}

// This one-shot loopback service can only start one operation selected before
// listen(). It accepts neither a destination nor credentials, files or callbacks.
export async function createLaunch({ signal, timeoutMs }: { signal: AbortSignal; timeoutMs: number }) {
  signal.throwIfAborted()
  const path = '/start/' + randomUUID()
  const waiting = Promise.withResolvers<void>()
  // A cancellation can arrive while a caller is still persisting the job.
  void waiting.promise.catch(() => {})
  let host = ''
  let state: 'waiting' | 'accepted' | 'closed' = 'waiting'
  let timer: ReturnType<typeof setTimeout>
  let deadline = 0
  const stop = (reason?: unknown) => {
    if (state === 'closed') return
    state = 'closed'
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    server.close()
    server.closeAllConnections()
    if (reason !== undefined) waiting.reject(reason)
  }
  const cancel = () => stop(signal.reason ?? new StudioError('CANCELLED', 'Запуск отменён.'))
  const timeout = () =>
    stop(
      new StudioError(
        'LOGIN_TIMEOUT',
        'Срок действия ссылки истёк.',
        true,
        'Повторите запрос, чтобы получить новую ссылку.',
      ),
    )
  const server = createServer(
    { maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 5000, connectionsCheckingInterval: 1000 },
    (req, res) => {
      const reply = (status: number, body = '') =>
        res
          .writeHead(status, {
            Connection: 'close',
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
          })
          .end(body)
      if (state === 'closed' || Date.now() >= deadline) return reply(410)
      if (!host || req.headers.host !== host || req.socket.remoteAddress !== '127.0.0.1') return reply(403)
      if (req.url !== path) return reply(404)
      if (req.method !== 'GET') return reply(405)
      const h = req.headers
      // WebKit can omit Sec-Fetch-User on a real link click. Mandatory
      // navigation metadata excludes fetch, embeds and ordinary link previews.
      if (
        h['sec-fetch-mode'] !== 'navigate' ||
        h['sec-fetch-dest'] !== 'document' ||
        (h['sec-fetch-user'] !== undefined && h['sec-fetch-user'] !== '?1') ||
        h.purpose ||
        h['sec-purpose'] ||
        h['x-purpose'] ||
        h['x-moz'] ||
        h['transfer-encoding'] ||
        (h['content-length'] ?? '0') !== '0'
      )
        return reply(403)
      // Some embedded browsers repeat a navigation. Acknowledge it briefly
      // without rearming the operation or extending the retry window.
      reply(200, 'Запуск принят. Войдите в Uiverse в отдельном окне. Эту вкладку можно закрыть.')
      if (state === 'accepted') return
      state = 'accepted'
      clearTimeout(timer)
      deadline = Date.now() + 5000
      timer = setTimeout(stop, 5000).unref()
      server.unref()
      waiting.resolve()
    },
  )
  server.maxConnections = 12
  server.setTimeout(5000, (socket) => socket.destroy())
  const unavailable = () =>
    new StudioError(
      'LAUNCH_UNAVAILABLE',
      'Не удалось открыть локальную ссылку входа.',
      true,
      'Проверьте доступ к 127.0.0.1 на компьютере Studio.',
    )
  await new Promise<void>((ok, fail) => {
    server.once('error', () => fail(unavailable()))
    server.listen(0, '127.0.0.1', () => ok())
  })
  server.on('error', () => stop(unavailable()))
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw unavailable()
  }
  host = '127.0.0.1:' + address.port
  deadline = Date.now() + timeoutMs
  timer = setTimeout(timeout, timeoutMs)
  signal.addEventListener('abort', cancel, { once: true })
  if (signal.aborted) {
    cancel()
    signal.throwIfAborted()
  }
  return {
    login_url: 'http://' + host + path,
    expires_at: new Date(deadline).toISOString(),
    started: waiting.promise,
    close: cancel,
  }
}
