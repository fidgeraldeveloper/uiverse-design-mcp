import type { Download, Locator, Page, Request, Response } from 'playwright'
import { setTimeout as sleep } from 'node:timers/promises'
import { setting, StudioError, type JobContext } from './core.js'
import { gallery, snapshot, designIdPattern, type Catalog, type Design } from './design-snapshot.js'

export const pageMs = setting('UIVERSE_PAGE_MS', 20_000, 2_000, 120_000)
export const loginMs = setting('UIVERSE_LOGIN_MS', 300_000, 5_000, 1_800_000)
const downloadMs = setting('UIVERSE_DOWNLOAD_MS', 120_000, 5_000, 600_000)
export const changed = () =>
  new StudioError(
    'ADAPTER_CHANGED',
    'Не удалось однозначно распознать интерфейс Uiverse Design.',
    true,
    'Проверьте карточку и библиотеку в интерфейсе сайта. Если разметка изменилась, обновите адаптер.',
  )
export const expired = () =>
  new StudioError(
    'AUTH_REQUIRED',
    'Uiverse запрашивает вход.',
    true,
    'Получите ссылку через auth_begin или повторите вход в режиме managed.',
  )
const denied = () =>
  new StudioError(
    'NOT_ENTITLED',
    'Uiverse не разрешил загрузку выбранного комплекта.',
    false,
    'Проверьте доступ в библиотеке вашего аккаунта.',
  )
export const network = () =>
  new StudioError(
    'NETWORK_ERROR',
    'Сбой соединения с Uiverse Design.',
    true,
    'Проверьте сеть и повторите операцию. Локальный импорт работает автономно.',
  )

export class InteractiveChallenge extends StudioError {}
export function responseError(status: number, title: string, pack = false) {
  if (status === 429)
    return new StudioError('RATE_LIMITED', 'Uiverse ограничил частоту запросов.', true, 'Повторите позже.')
  if (/just a moment|security verification|verify (?:that )?you are human/i.test(title))
    return new InteractiveChallenge(
      'ACTION_REQUIRED',
      'Сайт требует ручную проверку.',
      true,
      'Выполните проверку в окне входа Uiverse Design.',
    )
  if (/cloudflare|attention required/i.test(title) || (!pack && status === 403))
    return new StudioError(
      'ACTION_REQUIRED',
      'Сайт ограничил доступ к Uiverse Design или требует проверку в браузере (HTTP ' + status + ').',
      false,
      'Пройдите доступную проверку в окне входа. При блокировке обратитесь в поддержку Uiverse или импортируйте ZIP.',
    )
  if (status === 401) return expired()
  if (pack && [402, 403].includes(status)) return denied()
  if (status >= 500 || !status) return network()
  if (status >= 400) return changed()
}

export function detail(url: string) {
  try {
    const u = new URL(url)
    return (
      u.origin === 'https://uiverse.io' &&
      !u.username &&
      !u.password &&
      /^\/design\/systems\/[a-z0-9][a-z0-9_-]{0,127}\/?$/.test(u.pathname) &&
      !u.search &&
      !u.hash
    )
  } catch {
    return false
  }
}
function onSite(page: Page) {
  return page.url().startsWith(gallery) && !page.isClosed()
}
export async function visit(page: Page, url = gallery) {
  if (url !== gallery && !detail(url)) throw changed()
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: pageMs }).catch(() => null)
  const status = response?.status() ?? 0
  const error = responseError(status, await page.title().catch(() => ''))
  if (error) throw error
  if (!onSite(page)) throw changed()
}

// Server-rendered badges may switch to a price once the page hydrates.
// The word "premium" in a description and a zero price are not tier badges.
function galleryTier(labels: string[]): Design['tier'] {
  const free = labels.some((s) => /^free$/i.test(s))
  const premium = labels.some(
    (s) => /^premium$/i.test(s) || (/^\$\s*\d+(?:\.\d{2})?$/.test(s) && /[1-9]/.test(s)),
  )
  if (free === premium) return 'unknown'
  if (free && labels.some((s) => /[$£€]|\b(?:paid|trial|premium|subscribe|purchase|buy)\b/i.test(s)))
    return 'unknown'
  return free ? 'free' : 'premium'
}

// The public gallery has h2 headings and alt="<name> cover screenshot".
// Use the actual storage identifier; in some cards it differs from the name.
export async function readGallery(page: Page): Promise<Catalog> {
  if (!onSite(page)) throw changed()
  const raw = await page.locator('h2').evaluateAll((headings) =>
    headings.slice(0, 1000).flatMap((h) => {
      const name = h.textContent?.trim()
      if (!name || name.length > 100) return []
      let parent = h.parentElement
      while (parent && parent.querySelectorAll('h2').length === 1) {
        const cover = [...parent.querySelectorAll('img')].find((i) => i.alt === name + ' cover screenshot')
        if (cover) {
          while (
            parent.parentElement &&
            parent.parentElement !== document.body &&
            parent.parentElement.querySelectorAll('h2').length === 1 &&
            !/\d+\s*files?\b/i.test(parent.innerText)
          )
            parent = parent.parentElement
          // A separate View link can be positioned over the cover. Other
          // links on the card can be unrelated to this design.
          const targets = new Set(
            [parent, ...parent.querySelectorAll('a[href]')]
              .filter(
                (el): el is HTMLAnchorElement =>
                  el instanceof HTMLAnchorElement &&
                  el.hasAttribute('href') &&
                  (el.contains(h) ||
                    el.contains(cover) ||
                    el.getAttribute('aria-label')?.trim() === 'View ' + name),
              )
              .map((el) => el.href),
          )
          const labels = [
            ...parent.querySelectorAll<HTMLElement>('span, div, small, strong, b, mark, s, del, ins'),
          ]
            .filter(
              (el) =>
                !el.closest('p,h1,h2,h3,button,[role="heading"],[role="button"]') &&
                !el.contains(h) &&
                !el.querySelector('p') &&
                [...el.childNodes].some(
                  (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
                ) &&
                el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
            )
            .map((el) => el.innerText.trim())
            .filter((s) => s && s.length < 60 && !s.includes('\n'))
          const description =
            [...parent.querySelectorAll('p')]
              .map((p) => p.textContent?.trim() ?? '')
              .find((text) => text.length > 25) ?? 'unknown'
          return [
            {
              name,
              preview: cover.src,
              source: targets.size === 1 ? [...targets][0] : undefined,
              labels,
              description: description.slice(0, 600),
              metadata: parent.innerText.slice(0, 2500),
            },
          ]
        }
        parent = parent.parentElement
      }
      return []
    }),
  )
  const cards = new Map<string, Design>()
  for (const card of raw) {
    const { name, preview, description, metadata } = card
    const id =
      /^https:\/\/storage\.uiverse\.io\/design-systems\/([a-z0-9_-]+)\/images\/[\w.-]+\/cover\.(?:png|webp|jpe?g)$/.exec(
        preview,
      )?.[1]
    if (!id || !designIdPattern.test(id) || /https?:|@/i.test(name + description)) continue
    const amount = (type: string) => Number(new RegExp('(\\d+)\\s*' + type, 'i').exec(metadata)?.[1]) || null
    const tier = galleryTier(card.labels)
    const previous = cards.get(id)
    cards.set(id, {
      id,
      name,
      preview,
      description,
      descriptionSource: 'gallery',
      source:
        card.source && detail(card.source)
          ? card.source
          : (snapshot.items.find((known) => known.id === id)?.source ?? gallery),
      tier: previous && previous.tier !== tier ? 'unknown' : tier,
      theme: 'unknown',
      files: amount('files?'),
      logos: amount('logos?'),
      components: amount('components?'),
      fonts: amount('fonts?'),
      colors: amount('colors?'),
    })
  }
  if (!cards.size) throw changed()
  const results = /(\d+)\s+Results\b/i.exec(await page.locator('body').innerText())
  return {
    mode: 'browser',
    observed: new Date().toISOString(),
    reportedTotal: Number(results?.[1]) || null,
    items: [...cards.values()],
  }
}

export async function loadGallery(page: Page, signal: AbortSignal) {
  await visit(page)
  await page
    .locator('h2')
    .first()
    .waitFor({ timeout: pageMs })
    .catch(() => {
      throw changed()
    })
  let last = 0
  for (let pass = 0; pass < 15; pass++) {
    signal.throwIfAborted()
    const result = await readGallery(page)
    if (result.items.length <= last || result.items.length === result.reportedTotal) return result
    last = result.items.length
    const covers = page.locator('img[alt$=" cover screenshot"]')
    const count = await covers.count()
    await covers
      .last()
      .scrollIntoViewIfNeeded({ timeout: 2000 })
      .catch(() => {})
    if (result.reportedTotal && result.reportedTotal > last) {
      await covers
        .nth(count)
        .waitFor({ state: 'attached', timeout: 2500 })
        .catch(() => {})
    } else await sleep(900, undefined, { signal })
  }
  return readGallery(page)
}

export async function openDesign(page: Page, design: Design, signal: AbortSignal) {
  if (detail(design.source)) {
    await visit(page, design.source)
  } else {
    const catalog = await loadGallery(page, signal)
    // Navigate via the observed gallery card rather than guessing a system URL from a storage slug.
    const selected = catalog.items.find((item) => item.id === design.id && item.name === design.name)
    if (!selected || !detail(selected.source)) throw changed()
    signal.throwIfAborted()
    await visit(page, selected.source)
  }
  if (!detail(page.url()) || !(await page.getByRole('heading', { name: design.name, exact: true }).count()))
    throw changed()
  return page.url()
}

export const logIn = (page: Page) => page.getByText('Log in', { exact: true }).filter({ visible: true }).first()
const interactive = 'a,button,[role="button"],[role="link"],[role="menuitem"]'
function control(scope: Page | Locator, label: RegExp) {
  return scope.locator(interactive).filter({ visible: true, hasText: label }).first()
}
const library = (page: Page) => control(page, /^(?:(?:my|your)\s+)?library$/i)

// On the current site the account menu contains only actions. Use the visible
// Username on the corresponding Account page, never the display name or avatar.
async function accountUsername(page: Page) {
  const menu = page
    .getByRole('menu')
    .filter({ has: control(page, /^log out$/i) })
    .filter({ has: control(page, /^your library$/i) })
  if ((await menu.count()) !== 1) return
  const account = menu.locator('a').filter({ visible: true, hasText: /^account$/i })
  const destination = gallery + 'account'
  if (
    (await account.count()) !== 1 ||
    !(await account.evaluate(
      (el, url) => el instanceof HTMLAnchorElement && !el.target && el.href === url,
      destination,
    ))
  )
    return
  await account.click({ timeout: 3000 })
  await page.waitForURL(destination, { timeout: pageMs })
  const main = page
    .getByRole('main')
    .filter({ has: page.getByRole('heading', { level: 1, name: /^account(?: settings)?$/i }) })
  const label = main.getByText(/^username:?$/i).filter({ visible: true })
  await label.first().waitFor({ timeout: 3000 })
  if ((await main.count()) !== 1 || (await label.count()) !== 1) return
  return label.evaluate((el, url) => {
    const value = el.nextElementSibling
    if (
      location.href !== url ||
      el.parentElement?.childElementCount !== 2 ||
      !(value instanceof HTMLElement) ||
      value.childElementCount ||
      !value.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return
    return /^@?([a-z0-9][a-z0-9._-]{0,127})$/i.exec(value.innerText.trim())?.[1]
  }, destination)
}

// Generic visible account evidence. Never treat missing login buttons, browser storage,
// page URL or a cookie alone as successful authentication.
export async function inspectIdentity(
  page: Page,
  allowMenu = false,
): Promise<{ state: 'unknown' | 'anonymous' } | { state: 'authenticated'; identity: string }> {
  if (!onSite(page)) return { state: 'unknown' } as const
  if (
    (await logIn(page).isVisible()) ||
    (await page.getByText('Sign in to access', { exact: true }).filter({ visible: true }).count())
  )
    return { state: 'anonymous' } as const
  const accountRegion = page
    .locator('header,nav,[role="banner"],[role="menu"],[role="dialog"]')
    .filter({ visible: true, has: control(page, /^(?:(?:log|sign)\s*out|(?:(?:my|your)\s+)?library)$/i) })
  const visible = (await accountRegion.allInnerTexts()).join('\n')
  const emails = new Set(
    (visible.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) ?? [])
      .map((x) => x.toLowerCase())
      .filter((x) => !x.endsWith('@uiverse.io')),
  )
  if (emails.size === 1) return { state: 'authenticated', identity: [...emails][0]! }
  if (allowMenu) {
    const menu = page
      .locator('header [aria-haspopup="menu"],nav [aria-haspopup="menu"]')
      .filter({ visible: true })
    if ((await menu.count()) === 1 && (await menu.getAttribute('aria-expanded')) !== 'true') {
      await menu.click({ timeout: 1500 }).catch(() => {})
      await sleep(300)
      const evidence = await inspectIdentity(page, false)
      if (evidence.state !== 'unknown') return evidence
    }
    if (!emails.size && onSite(page)) {
      const name = await accountUsername(page).catch(() => undefined)
      if (name) return { state: 'authenticated', identity: 'username:' + name }
    }
  }
  return { state: 'unknown' } as const
}

const downloadLabel =
  /^download(?:\s+(?:the\s+)?(?:zip|\.zip|files|pack|design system|system|kit|all files|package))?$/i
const purchaseLabel = /^(?:buy|purchase|unlock|upgrade|get all access|subscribe)(?:\s|$)/i

export async function findAccess(page: Page, design: Design, source: string) {
  if (!onSite(page)) throw changed()
  if (
    (await logIn(page).isVisible()) ||
    (await page.getByText('Sign in to access', { exact: true }).filter({ visible: true }).count())
  )
    throw expired()
  const headings = page.getByRole('heading', { name: design.name, exact: true })
  if (!(await headings.count())) return undefined
  const direct = page.url() === source && detail(source)
  // On library pages only consider actions within a uniquely matched card.
  const scoped = page
    .locator('article,li,[role="listitem"]')
    .filter({ has: headings })
    .filter({ has: page.locator('img[src*="/design-systems/' + design.id + '/"]') })
  if (!direct && (await scoped.count()) !== 1) return undefined
  const scope = direct ? page : scoped
  const download = scope.locator(interactive).filter({ visible: true, hasText: downloadLabel })
  if ((await download.count()) > 1) {
    // The full package link and the preview's generic Download button can
    // coexist. Only accept one explicit ZIP link in the selected system section.
    if (!direct) return undefined
    const zip = download.filter({ hasText: /^download\s+zip$/i })
    if ((await zip.count()) !== 1 || !(await zip.isEnabled())) return undefined
    const matches = await zip.evaluate((el, name) => {
      if (!(el instanceof HTMLAnchorElement) || el.origin !== location.origin || el.username || el.password)
        return false
      const section = el.closest('section')
      if (!section) return false
      const titles = [...section.querySelectorAll<HTMLElement>('h1,h2,[role="heading"]')].filter((heading) =>
        heading.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
      )
      return titles.length === 1 && titles[0].innerText.trim() === name
    }, design.name)
    return matches ? zip : undefined
  }
  if ((await download.isVisible()) && (await download.isEnabled())) {
    const sameSite = await download.evaluate((el) => {
      const link = el.closest('a')
      return !link || (link.origin === location.origin && !link.username && !link.password)
    })
    return sameSite ? download : undefined
  }
  if (await control(scope, purchaseLabel).isVisible()) throw denied()
}

export async function inspectAccess(page: Page, design: Design, source: string) {
  const button = await findAccess(page, design, source)
  if (button) return button
  const link = library(page)
  if (await link.isVisible()) {
    await link.click({ timeout: pageMs }).catch(() => {
      throw changed()
    })
    await page
      .getByRole('heading', { name: design.name, exact: true })
      .first()
      .waitFor({ timeout: 3000 })
      .catch(() => {})
    return findAccess(page, design, source)
  }
}

// No request interception, header forwarding or direct download URL handling.
// Retain only the attachment emitted by the selected site page.
export async function receiveDownload(
  page: Page,
  design: Design,
  source: string,
  target: string,
  ctx: JobContext,
) {
  const button = await inspectAccess(page, design, source)
  if (!button) throw changed()
  await ctx.progress('Скачиваю комплект с сайта Uiverse.', 55)
  ctx.signal.throwIfAborted()
  const refusal = Promise.withResolvers<never>()
  const relevant = (request: Request) => {
    if (!['document', 'xhr', 'fetch'].includes(request.resourceType())) return false
    const host = new URL(request.url()).hostname
    return host === 'uiverse.io' || host === 'storage.uiverse.io'
  }
  const checkResponse = (r: Response) => {
    if (!relevant(r.request())) return
    const error = responseError(r.status(), '', true)
    if (error) refusal.reject(error)
  }
  const checkFailure = (request: Request) => {
    // Chromium intentionally aborts document navigation when it turns into a download.
    if (relevant(request) && !request.failure()?.errorText.includes('ERR_ABORTED')) refusal.reject(network())
  }
  page.on('requestfailed', checkFailure)
  page.on('response', checkResponse)
  let download: Download | undefined
  const start = Date.now()
  try {
    const event = page.waitForEvent('download', { timeout: downloadMs })
    const [file] = await Promise.race([
      Promise.all([event, button.click({ timeout: pageMs })]),
      refusal.promise,
    ])
    download = file
    if (!onSite(page) || !/\.zip$/i.test(file.suggestedFilename())) throw changed()
    ctx.signal.throwIfAborted()
    const timer = setTimeout(
      () => {
        void file.cancel().catch(() => {})
      },
      Math.max(1, downloadMs - (Date.now() - start)),
    )
    try {
      await Promise.race([file.saveAs(target), refusal.promise])
    } finally {
      clearTimeout(timer)
    }
    ctx.signal.throwIfAborted()
  } catch (e) {
    ctx.signal.throwIfAborted()
    if (e instanceof StudioError) throw e
    if (page.isClosed()) throw new StudioError('CANCELLED', 'Окно загрузки закрыто.')
    if (download) throw network()
    throw changed()
  } finally {
    page.off('requestfailed', checkFailure)
    page.off('response', checkResponse)
    await download?.cancel().catch(() => {})
    await download?.delete().catch(() => {})
  }
}
