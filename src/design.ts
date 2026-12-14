import { chromium, type BrowserContext, type Page } from 'playwright'
import { join } from 'node:path'
import { lstat, mkdtemp, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  home,
  lockBusy,
  readJson,
  sha,
  StudioError,
  useNativeChrome,
  withLock,
  writeJson,
  type JobContext,
} from './core.js'
import { chromeExecutable, nativeLogin } from './native-login.js'
import { getPack, importPack, listPacks, packSummary } from './packs.js'
import { designIdPattern, snapshot, type Catalog, type Design } from './design-snapshot.js'
import {
  changed,
  expired,
  inspectAccess,
  inspectIdentity,
  InteractiveChallenge,
  loadGallery,
  logIn,
  loginMs,
  openDesign,
  pageMs,
  receiveDownload,
  visit,
} from './design-ui.js'

const catalogFile = join(home, 'design.json')
const authFile = join(home, 'auth.json')
const profile = join(home, 'profile')
const now = () => new Date().toISOString()
const catalog = () => readJson<Catalog>(catalogFile, snapshot)
const lockProfile = <T>(run: () => Promise<T>) =>
  withLock('profile', async () => {
    if (useNativeChrome && (await lockBusy('native-window')))
      throw new StudioError('PROFILE_BUSY', 'Сначала закройте отдельное окно входа Chrome.', true)
    return run()
  })
type Session = {
  status: 'signed_out' | 'authenticated' | 'login_pending' | 'expired' | 'action_required' | 'error'
  verifiedAt?: string
  accountId?: string
  epoch: string
  issue?: string
}

const read = () => readJson<Session>(authFile, { status: 'signed_out', epoch: '' })
async function save(session: Session) {
  await writeJson(authFile, session)
  return session
}
function report(s: Session, live = false) {
  return {
    status: s.status,
    authenticated: s.status === 'authenticated',
    live,
    verifiedAt: s.verifiedAt ?? null,
    issue: s.issue ?? null,
  }
}

// Signed-out access to the last local archive is deliberate. No purchases or
// current entitlements are inferred from the presence of that archive.
export async function getAccountId() {
  const s = await read()
  return s.status === 'login_pending' ? undefined : s.accountId
}

function safeError(e: unknown) {
  if (e instanceof StudioError) return e
  return changed()
}
const cancelled = () => new StudioError('CANCELLED', 'Окно входа было закрыто.', true, 'Повторите вход.')
const actionNeeded = () =>
  new InteractiveChallenge(
    'ACTION_REQUIRED',
    'Не подтверждён аккаунт Uiverse Design.',
    true,
    'Войдите на сайте Uiverse и проверьте, что через меню аккаунта доступна страница Account.',
  )

async function withPage<T>(
  persistent: boolean,
  visible: boolean,
  signal: AbortSignal,
  run: (page: Page) => Promise<T>,
) {
  signal.throwIfAborted()
  let context: BrowserContext
  const options = { headless: !visible, timeout: pageMs, chromiumSandbox: true }
  try {
    if (persistent) {
      const current = await lstat(profile).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (current && !current.isDirectory())
        throw new StudioError('INVALID_HOME', 'Профиль должен быть обычной папкой.')
    }
    context = await chromium.launchPersistentContext(persistent ? profile : '', {
      ...options,
      ...(persistent && useNativeChrome
        ? { channel: 'chrome', executablePath: await chromeExecutable(), headless: false }
        : {}),
      acceptDownloads: persistent,
      viewport: { width: 1360, height: 900 },
    })
  } catch (e) {
    if (e instanceof StudioError) throw e
    if (/ProcessSingleton|in use|already running/i.test(String(e))) {
      throw new StudioError(
        'PROFILE_BUSY',
        'Браузер ещё использует профиль.',
        true,
        'Закройте окно Uiverse Studio и повторите операцию.',
      )
    }
    throw new StudioError(
      'BROWSER_UNAVAILABLE',
      'Не удалось запустить Chromium.',
      true,
      visible
        ? 'Проверьте наличие графического сеанса и запустите doctor. Можно импортировать ZIP.'
        : 'Запустите doctor и проверьте установку Chromium.',
    )
  }
  const close = () => context.close().catch(() => {})
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    const page = context.pages()[0] ?? (await context.newPage())
    page.setDefaultTimeout(pageMs)
    return await run(page)
  } catch (e) {
    signal.throwIfAborted()
    throw safeError(e)
  } finally {
    signal.removeEventListener('abort', close)
    await close()
  }
}

async function probe(page: Page) {
  await visit(page)
  const deadline = Date.now() + Math.min(pageMs, 6000)
  do {
    const evidence = await inspectIdentity(page, true)
    if (evidence.state === 'authenticated') return sha('uiverse-design\0' + evidence.identity)
    if (evidence.state === 'anonymous') {
      // Give a client-rendered session a chance to replace the public header.
      await sleep(900)
      if ((await inspectIdentity(page)).state === 'anonymous') return undefined
    }
    await sleep(500)
  } while (Date.now() < deadline)
  throw actionNeeded()
}

// Require a second page load in the same context before accepting a manual login.
async function login(page: Page, ctx: JobContext, prior: Session) {
  await ctx.requestLogin?.()
  ctx.signal.throwIfAborted()
  await page.bringToFront().catch(() => {})
  await save({ ...prior, epoch: randomUUID(), status: 'login_pending', issue: undefined })
  await ctx.progress('Войдите на сайте Uiverse Design. Studio сама проверит аккаунт и продолжит задание.', 15)
  let clicked = false
  const deadline = Date.now() + loginMs
  while (Date.now() < deadline) {
    ctx.signal.throwIfAborted()
    if (page.isClosed()) throw cancelled()
    // Never inspect or fill credentials on an identity provider's page.
    const evidence = await inspectIdentity(page, true).catch(() => undefined)
    if (!clicked && evidence?.state === 'anonymous' && (await logIn(page).isVisible())) {
      clicked = true
      await logIn(page)
        .click({ timeout: 5000 })
        .catch(() => {})
    }
    if (evidence?.state === 'authenticated') {
      const check = await page.context().newPage()
      try {
        const confirmed = await probe(check)
        if (confirmed && confirmed === sha('uiverse-design\0' + evidence.identity)) return confirmed
      } finally {
        await check.close().catch(() => {})
      }
    }
    await sleep(1250, undefined, { signal: ctx.signal })
  }
  throw actionNeeded()
}

// All callers hold the application profile lock until the browser has closed.
// An epoch is generated anew on each verification, including a failed login.
async function verify(page: Page, ctx?: JobContext) {
  const prior = await read()
  try {
    let identity: string | undefined
    try {
      identity = await probe(page)
    } catch (e) {
      if (!(
        ctx &&
        (e instanceof InteractiveChallenge || (e instanceof StudioError && e.code === 'AUTH_REQUIRED'))
      ))
        throw e
    }
    if (!identity && ctx && !useNativeChrome) identity = await login(page, ctx, prior)
    ctx?.signal.throwIfAborted()
    if (!identity)
      return save({
        ...prior,
        epoch: randomUUID(),
        issue: undefined,
        status: prior.status === 'signed_out' ? 'signed_out' : 'expired',
      })
    return save({ accountId: identity, verifiedAt: now(), epoch: randomUUID(), status: 'authenticated' })
  } catch (e) {
    const issue = safeError(e)
    const aborted = ctx?.signal.aborted || issue.code === 'CANCELLED'
    await save({
      ...prior,
      epoch: randomUUID(),
      issue: aborted ? 'CANCELLED' : issue.code,
      status: aborted
        ? prior.accountId
          ? 'expired'
          : 'signed_out'
        : issue.code === 'AUTH_REQUIRED'
          ? 'expired'
          : issue.code === 'ACTION_REQUIRED'
            ? 'action_required'
            : 'error',
    })
    ctx?.signal.throwIfAborted()
    throw issue
  }
}

export async function authStatus(live = false, visible = false) {
  const s = await read()
  if (s.status === 'login_pending' && !(await lockBusy('profile'))) {
    return lockProfile(async () => {
      const current = await read()
      if (current.status !== 'login_pending') return report(current)
      return report(
        await save({ ...current, status: 'action_required', issue: 'INTERRUPTED', epoch: randomUUID() }),
      )
    })
  }
  if (!live || s.status === 'login_pending') return report(s)
  return lockProfile(() =>
    withPage(true, visible, new AbortController().signal, async (page) => report(await verify(page), true)),
  )
}

async function signInChrome(ctx: JobContext, source?: string) {
  const prior = await read()
  await save({ ...prior, epoch: randomUUID(), status: 'login_pending', issue: undefined })
  try {
    await nativeLogin(ctx, profile, loginMs, source)
  } catch (error) {
    await save({
      ...prior,
      epoch: randomUUID(),
      status: 'action_required',
      issue: ctx.signal.aborted ? 'CANCELLED' : safeError(error).code,
    })
    throw error
  }
}

export function authBegin(ctx: JobContext, source?: string) {
  return lockProfile(async () => {
    await ctx.progress('Открываю отдельный профиль Uiverse Design.', 5)
    if (useNativeChrome) await signInChrome(ctx, source)
    return withPage(true, true, ctx.signal, async (page) => {
      const session = await verify(page, useNativeChrome ? undefined : ctx)
      if (session.status !== 'authenticated') throw expired()
      return report(session, true)
    })
  })
}

export function authLogout() {
  return lockProfile(async () => {
    const previous = await read()
    await save({ status: 'signed_out', epoch: randomUUID(), accountId: previous.accountId })
    try {
      // Include the legacy profile on upgrades, without launching or reading it.
      for (const dir of [profile, join(home, 'profile-edge')])
        await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
    } catch {
      await save({ status: 'error', issue: 'PROFILE_BUSY', epoch: randomUUID(), accountId: previous.accountId })
      throw new StudioError(
        'PROFILE_BUSY',
        'Не удалось полностью очистить профиль.',
        true,
        'Закройте оставшееся окно Uiverse Studio и повторите logout.',
      )
    }
    return { ...report(await read()), localPacksRetained: true }
  })
}

function coverage(data: Catalog) {
  return {
    source: 'uiverse_design',
    mode: data.mode,
    observed: data.observed,
    indexed: data.items.length,
    reportedTotal: data.reportedTotal,
    partial: data.reportedTotal == null || data.reportedTotal > data.items.length,
  }
}

export async function designStatus() {
  return {
    ...coverage(await catalog()),
    default_mode: 'auto',
    external_session: 'unknown',
    auth: await authStatus(),
  }
}

export function refreshDesign(ctx: JobContext, visible = false) {
  return withLock('design', async () => {
    await ctx.progress('Загружаю публичный каталог Uiverse Design без сессии.', 5)
    const data = await withPage(false, visible, ctx.signal, (page) => loadGallery(page, ctx.signal))
    await ctx.progress('Число распознанных систем — ' + data.items.length, 90)
    ctx.signal.throwIfAborted()
    await writeJson(catalogFile, data)
    return coverage(data)
  })
}

async function byId(id: string) {
  const data = await catalog()
  const item = designIdPattern.test(id) && data.items.find((d) => d.id === id)
  if (!item)
    throw new StudioError(
      'NOT_FOUND',
      'Такого ID нет в каталоге Uiverse Design.',
      false,
      'Обновите каталог или выберите ID из list_design_systems.',
    )
  return { item, data }
}

export async function listDesigns({
  query = '',
  offset = 0,
  limit = 10,
}: {
  query?: string
  offset?: number
  limit?: number
} = {}) {
  const data = await catalog()
  const terms = query.toLowerCase().trim().split(/\s+/)
  const matches = data.items.filter((d) => {
    const fields = [d.id, d.name, d.description, d.tier, d.theme].join(' ').toLowerCase()
    return terms.every((t) => fields.includes(t))
  })
  const packs = await listPacks(await getAccountId())
  const items = matches
    .slice(offset, offset + limit)
    .map((item) => ({ ...item, access: 'unknown', downloaded: packs.some((p) => p.designId === item.id) }))
  return {
    ...coverage(data),
    items,
    offset,
    total: matches.length,
    nextOffset: offset + items.length < matches.length ? offset + items.length : null,
  }
}

async function cached(item: Design) {
  const accountId = await getAccountId()
  const pack = (await listPacks(accountId)).find((p) => p.designId === item.id)
  return pack ? getPack(pack.id, accountId) : undefined
}

// Callers hold the profile lock throughout a retry so an operation cannot
// cross account boundaries. Native sign-in always finishes before automation.
async function withSession<T>(
  ctx: JobContext,
  source: string,
  use: (page: Page, session: Session) => Promise<T>,
) {
  const prior = await read()
  let expected = prior.status === 'authenticated' ? prior.accountId : undefined
  let visible = (!ctx.requestLogin && !useNativeChrome) || prior.status !== 'authenticated'
  for (let attempt = 0; ; attempt++) {
    if (visible) {
      await ctx.requestLogin?.()
      if (useNativeChrome) await signInChrome(ctx, source)
    }
    try {
      return await withPage(true, visible, ctx.signal, async (page) => {
        const session = await verify(page, visible && !useNativeChrome ? ctx : undefined)
        if (session.status !== 'authenticated' || !session.accountId) throw expired()
        if (expected && expected !== session.accountId) throw switched()
        expected = session.accountId
        return use(page, session)
      })
    } catch (error) {
      if (
        !(error instanceof StudioError) ||
        (error.code !== 'AUTH_REQUIRED' && !(error instanceof InteractiveChallenge && !visible))
      )
        throw error
      const current = await read()
      await save({ ...current, status: 'expired', epoch: randomUUID(), issue: error.code })
      if (attempt || (visible && useNativeChrome)) throw error
      await ctx.progress('Uiverse требует повторного входа.', 15)
      visible = true
    }
  }
}

async function checkAccess(item: Design, visible: boolean, ctx?: JobContext) {
  const signal = ctx?.signal ?? new AbortController().signal
  const inspect = async (page: Page) => {
    const source = await openDesign(page, item, signal)
    if (!(await inspectAccess(page, item, source))) throw changed()
    return { access: 'available_in_ui', checkedAt: now(), source }
  }
  return lockProfile(() =>
    ctx
      ? withSession(ctx, item.source, inspect)
      : withPage(true, visible, signal, async (page) => {
          const auth = await verify(page)
          if (!auth.accountId || auth.status !== 'authenticated') throw expired()
          return inspect(page)
        }),
  )
}

export async function verifyDesign(id: string, ctx: JobContext) {
  const { item } = await byId(id)
  return { id, ...(await checkAccess(item, true, ctx)) }
}
export async function getDesign(id: string, live = false, visible = false) {
  const { item, data } = await byId(id)
  const access = live ? await checkAccess(item, visible) : { access: 'unknown' }
  const pack = await cached(item)
  return {
    ...coverage(data),
    ...item,
    ...access,
    auth: await authStatus(),
    downloaded: !!pack,
    ready: !!pack,
    pack: pack ? packSummary(pack) : null,
  }
}

function switched() {
  return new StudioError(
    'ACCOUNT_CHANGED',
    'Аккаунт изменился во время загрузки.',
    false,
    'Войдите снова и выберите пакет под нужным аккаунтом.',
  )
}

async function acquire(page: Page, item: Design, ctx: JobContext, session: Session) {
  const { accountId, epoch } = session
  if (!accountId || session.status !== 'authenticated') throw expired()
  ctx.signal.throwIfAborted()
  await ctx.progress('Проверяю доступ к ' + item.name + ' через сайт.', 35)
  const source = await openDesign(page, item, ctx.signal)
  const staging = await mkdtemp(join(home, '.download-'))
  const path = join(staging, 'package.zip')
  try {
    await receiveDownload(page, item, source, path, ctx)
    const confirm = await page.context().newPage()
    const assertCurrent = async () => {
      ctx.signal.throwIfAborted()
      const current = await read()
      if (current.epoch !== epoch || current.accountId !== accountId || current.status !== 'authenticated')
        throw expired()
      const found = await probe(confirm)
      if (!found) throw expired()
      if (found !== accountId) {
        await save({ status: 'expired', epoch: randomUUID(), accountId: found, issue: 'ACCOUNT_CHANGED' })
        throw switched()
      }
      ctx.signal.throwIfAborted()
    }
    const pack = await importPack(
      path,
      { source: 'uiverse_design', designId: item.id, accountId, url: source, assertCurrent },
      ctx,
    )
    return { ...packSummary(pack), reused: false, access: 'downloaded' }
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function downloadDesign(id: string, ctx: JobContext, refresh = false) {
  const { item } = await byId(id)
  return lockProfile(async () => {
    const pack = refresh ? undefined : await cached(item)
    if (pack) return { ...packSummary(pack), reused: true, access: 'unknown' }
    return withSession(ctx, item.source, (page, session) => acquire(page, item, ctx, session))
  })
}
