import { readFile, lstat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { home, sha, StudioError, withLock, type JobContext } from './core.js'
import {
  galaxyKeys,
  componentWords,
  getComponent,
  matchScore,
  norm,
  searchComponents,
  selectionPool,
  type Search,
} from './galaxy.js'
import { getSiteComponent } from './site-component.js'
import { fetchListing } from './site-listing.js'

// The homepage counter is an observation, never used to set a result count.
const reported = { value: 7484, observed: '2026-12-14', url: 'https://uiverse.io/' }
const snapshotHash = '16eeda9827a0a65f813d8dd669262f12cc1157d3d124ae603825f6ea4ca16e4d'
const kinds: Record<string, string> = {
  button: 'Buttons',
  card: 'Cards',
  loader: 'loaders',
  input: 'Inputs',
  radio: 'Radio-buttons',
  checkbox: 'Checkboxes',
  pattern: 'Patterns',
  tooltip: 'Tooltips',
  switch: 'Toggle-switches',
}
export const categories = [
  'Buttons',
  'Cards',
  'loaders',
  'Inputs',
  'Radio-buttons',
  'Checkboxes',
  'Patterns',
  'Tooltips',
  'Toggle-switches',
  'Forms',
  'Notifications',
] as const
const dbPath = join(home, 'site-cache.sqlite')
const key = (author: string, name: string) => author.toLowerCase() + '/' + name
type Meta = {
  author: string
  name: string
  category: string
  theme: string
  technology: string
  hash?: string
  words?: string
  origin: 'snapshot' | 'listing' | 'verified'
}
type Verified = Extract<Awaited<ReturnType<typeof getSiteComponent>>, { source: 'uiverse_site' }>
const corrupt = () =>
  new StudioError(
    'CACHE_CORRUPT',
    'Повреждены данные карточек Uiverse.',
    true,
    'Очистите только дополнительный кеш командой clear site.',
  )
function valid(author: string, name: string) {
  return (
    /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,62}$/.test(author) &&
    /^[a-z0-9]+-[a-z0-9]+-\d+$/.test(name) &&
    name.length <= 100
  )
}
let bundled: Map<string, Meta> | undefined
async function snapshot() {
  if (bundled) return bundled
  const text = (await readFile(new URL('../data/site-index.tsv', import.meta.url), 'utf8')).replaceAll(
    '\r\n',
    '\n',
  )
  if (sha(text) !== snapshotHash)
    throw new StudioError(
      'INVALID_SOURCE',
      'Не совпадает контрольная сумма data/site-index.tsv. Восстановите файл из поставки Studio.',
    )
  const entries = new Map<string, Meta>()
  for (const row of text.trimEnd().split('\n').slice(1)) {
    const [author, name, type, theme, tw] = row.split('\t')
    if (!valid(author, name) || !Object.hasOwn(kinds, type)) throw corrupt()
    entries.set(key(author, name), {
      author,
      name,
      category: kinds[type],
      theme,
      technology: tw === '1' ? 'tailwind' : 'css',
      origin: 'snapshot',
    })
  }
  bundled = entries
  return entries
}
async function cache<T>(write: boolean, action: (db: DatabaseSync) => T) {
  const stat = await lstat(dbPath).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw corrupt()
  if (!write && !stat) return
  try {
    const db = new DatabaseSync(dbPath, { readOnly: !write, timeout: 2000 })
    try {
      db.exec('PRAGMA trusted_schema=OFF')
      if (write) db.exec('CREATE TABLE IF NOT EXISTS site (k TEXT PRIMARY KEY, meta TEXT NOT NULL, code TEXT)')
      return action(db)
    } finally {
      db.close()
    }
  } catch (e) {
    if (e instanceof StudioError) throw e
    throw corrupt()
  }
}
export async function clearSite() {
  return withLock('site-cache', async () => {
    await rm(dbPath, { force: true })
    return { cleared: 'site' }
  })
}
function asCard(m: Meta) {
  const siteUrl = 'https://uiverse.io/' + m.author + '/' + m.name
  const id = 'site/' + m.author + '_' + m.name
  const ready = !!m.hash
  const tags = [m.theme, m.technology].filter((x) => x !== 'unknown')
  const { words: _, ...info } = m
  return {
    ...info,
    id,
    siteUrl,
    sourceUrl: siteUrl,
    source: ready ? 'uiverse_site' : 'site_link',
    codeReady: ready,
    siteVerified: ready,
    tags,
    ...(ready
      ? { license: 'MIT', licenseUrl: siteUrl, preview: { tool: 'get_preview', component_id: id } }
      : { resolve: { tool: 'get_site_component', url: siteUrl } }),
  }
}
async function entries() {
  const list = new Map(await snapshot())
  await cache(false, (db) => {
    for (const row of db.prepare('SELECT k,meta FROM site').iterate()) {
      const meta = JSON.parse(String(row.meta)) as Meta
      if (!valid(meta.author, meta.name) || row.k !== key(meta.author, meta.name)) throw corrupt()
      list.set(String(row.k), meta)
    }
  })
  return list
}
async function catalog() {
  const [list, galaxy] = await Promise.all([entries(), galaxyKeys()])
  let verifiedSite = 0
  for (const [k, meta] of list) {
    if (galaxy.has(k)) list.delete(k)
    else if (meta.hash) verifiedSite++
  }
  const known = galaxy.size + list.size
  const ready = galaxy.size + verifiedSite
  return {
    list,
    coverage: {
      known,
      ready,
      linksOnly: known - ready,
      galaxy: galaxy.size,
      verifiedSite,
      siteReported: reported,
    },
  }
}
export async function componentCoverage() {
  return (await catalog()).coverage
}

export async function updateSite(ctx: JobContext, category?: string) {
  await ctx.progress('Читаю публичную страницу новых элементов Uiverse.', 10)
  const found = await fetchListing(category, ctx.signal)
  ctx.signal.throwIfAborted()
  const added = await withLock('site-cache', async () => {
    const [known, galaxy] = await Promise.all([entries(), galaxyKeys()])
    ctx.signal.throwIfAborted()
    return cache(true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      let n = 0
      const put = db.prepare('INSERT OR REPLACE INTO site (k,meta) VALUES (?,?)')
      for (const row of found) {
        const k = key(row.author, row.name)
        const prev = known.get(k)
        if (
          galaxy.has(k) ||
          prev?.hash ||
          (prev && (prev.category !== 'Unknown' || row.category === 'Unknown'))
        )
          continue
        const meta: Meta = { ...row, theme: 'unknown', technology: 'unknown', origin: 'listing' }
        put.run(k, JSON.stringify(meta))
        known.set(k, meta)
        if (!prev) n++
      }
      ctx.signal.throwIfAborted()
      db.exec('COMMIT')
      return n
    })
  })
  return { pageLinks: found.length, added, coverage: await componentCoverage() }
}

// Only the fully verified public response enters the code cache. A Galaxy
// fallback is already indexed and must never be attributed to the site.
export async function resolveSite(url: string, category?: string) {
  const result = await getSiteComponent(url)
  if (result.source !== 'uiverse_site') return result
  const { author, name, technology, hash } = result
  if (!valid(author, name)) throw new StudioError('INVALID_INPUT', 'Неверный ID карточки.')
  return withLock('site-cache', async () => {
    const k = key(author, name)
    const previous = (await entries()).get(k)
    const meta: Meta = {
      author,
      name,
      technology,
      hash,
      words: componentWords(result.html, result.css),
      category: previous && previous.category !== 'Unknown' ? previous.category : (category ?? 'Unknown'),
      theme: previous?.theme ?? 'unknown',
      origin: 'verified',
    }
    await cache(true, (db) =>
      db
        .prepare('INSERT OR REPLACE INTO site (k,meta,code) VALUES (?,?,?)')
        .run(k, JSON.stringify(meta), JSON.stringify(result)),
    )
    return { ...asCard(meta), ...result }
  })
}
async function cachedCode(meta: Meta) {
  if (!meta.hash)
    throw new StudioError(
      'SITE_CODE_REQUIRED',
      'В индексе только ссылка. Исходник пока не проверен.',
      true,
      'Вызовите get_site_component с siteUrl этой карточки.',
    )
  const value = await cache(false, (db) => {
    const row = db.prepare('SELECT code FROM site WHERE k=?').get(key(meta.author, meta.name))
    if (row) return JSON.parse(String(row.code)) as Verified
  })
  const card = asCard(meta)
  if (
    !value ||
    value.source !== 'uiverse_site' ||
    value.siteVerified !== true ||
    value.siteUrl !== card.siteUrl ||
    value.sourceUrl !== card.siteUrl ||
    value.license !== 'MIT' ||
    value.author !== meta.author ||
    value.name !== meta.name ||
    value.technology !== meta.technology ||
    value.hash !== meta.hash ||
    sha(JSON.stringify([value.html, value.css])) !== meta.hash
  )
    throw corrupt()
  return { ...card, ...value }
}
export async function readComponent(id: string) {
  if (!id.startsWith('site/')) return getComponent(id)
  const split = id.lastIndexOf('_')
  const meta = (await entries()).get(key(id.slice(5, split), id.slice(split + 1)))
  if (!meta || asCard(meta).id !== id) throw new StudioError('NOT_FOUND', 'Неизвестная карточка Uiverse.')
  return cachedCode(meta)
}

export async function searchCatalog(input: Search & { source?: 'all' | 'galaxy' | 'site' | 'ready' }) {
  const { offset = 0, limit = 10, source = 'all' } = input
  const { list, coverage } = await catalog()
  const local =
    source === 'site' || !coverage.galaxy
      ? null
      : await searchComponents({ ...input, offset: 0, limit: offset + limit })
  const matches = []
  const score = matchScore(input)
  if (source !== 'galaxy')
    for (const meta of list.values()) {
      if (source === 'ready' && !meta.hash) continue
      const card = asCard(meta)
      const weight = score(
        card,
        norm([meta.category, meta.name, meta.author, ...card.tags].join(' ')),
        meta.words ?? '',
      )
      if (weight >= 0) matches.push({ card, weight })
    }
  matches.sort((a, b) => b.weight - a.weight || Number(b.card.codeReady) - Number(a.card.codeReady))
  const total = (local?.total ?? 0) + matches.length
  const ready = (local?.total ?? 0) + matches.filter((m) => m.card.codeReady).length
  const items = [
    ...matches.filter((m) => m.card.codeReady).map((m) => m.card),
    ...(local?.items ?? []).map((item) => ({ ...item, codeReady: true })),
    ...matches.filter((m) => !m.card.codeReady).map((m) => m.card),
  ].slice(offset, offset + limit)
  return {
    total,
    ready,
    linksOnly: total - ready,
    coverage,
    items,
    offset,
    nextOffset: offset + items.length < total ? offset + items.length : null,
  }
}
export async function catalogPool(requested: Set<string>, technology?: string) {
  const { list, coverage } = await catalog()
  const pool =
    !coverage.galaxy && coverage.verifiedSite
      ? { commit: null, components: [] }
      : await selectionPool(requested, technology)
  const extra = []
  const links = []
  for (const meta of list.values()) {
    if (
      !requested.has(meta.category) ||
      (technology && meta.technology !== 'unknown' && meta.technology !== technology)
    )
      continue
    if (!meta.hash) {
      links.push(asCard(meta))
      continue
    }
    const { html, css, ...card } = await cachedCode(meta)
    extra.push({ html, css, card })
  }
  return { ...pool, coverage, links, components: [...pool.components, ...extra] }
}
