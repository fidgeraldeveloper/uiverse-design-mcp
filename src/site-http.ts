import { StudioError } from './core.js'

export const permalink =
  /^https:\/\/uiverse\.io\/([a-zA-Z0-9_][a-zA-Z0-9_-]{0,62})\/([a-z0-9]+-[a-z0-9]+-\d+)\/?$/
const maxPage = 2 * 1024 * 1024
const unavailable = (code: string, message: string) =>
  new StudioError(code, message, false, 'Используйте уже доступные локальные элементы.')

// Callers construct a public URL from a fixed route or a validated permalink.
// Never forward a session, follow redirects, or retry a challenge.
export async function publicPage(url: string, invalid: () => StudioError, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const timeout = AbortSignal.timeout(12_000)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const response = await fetch(url, {
      headers: { accept: 'text/html' },
      credentials: 'omit',
      redirect: 'manual',
      referrerPolicy: 'no-referrer',
      signal: requestSignal,
    })
    reader = response.body?.getReader()
    if (
      response.status === 401 ||
      response.status === 403 ||
      response.headers.get('cf-mitigated') === 'challenge'
    )
      throw unavailable('SITE_BLOCKED', 'Uiverse ограничил доступ к публичной странице.')
    if (response.status === 429) throw unavailable('RATE_LIMITED', 'Uiverse ограничил частоту запросов.')
    if (response.status === 404) throw unavailable('NOT_FOUND', 'Страница Uiverse не найдена.')
    if (
      !reader ||
      response.status !== 200 ||
      response.redirected ||
      (response.url && response.url !== url) ||
      !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') || '') ||
      Number(response.headers.get('content-length')) > maxPage
    )
      throw invalid()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      requestSignal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxPage) throw invalid()
      chunks.push(value)
    }
    const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    if (/<title\b[^>]*>[^<]*(?:attention required|just a moment|cloudflare|verify you are human)/i.test(body))
      throw unavailable('SITE_BLOCKED', 'Сайт запросил дополнительную проверку.')
    return body
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof StudioError) throw error
    throw unavailable('NETWORK_ERROR', 'Не удалось получить публичную страницу Uiverse.')
  } finally {
    await reader?.cancel().catch(() => {})
  }
}
