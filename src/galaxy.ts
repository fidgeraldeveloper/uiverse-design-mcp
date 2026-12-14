// Adapted from Fabi-SPL/uiverse-mcp src/parse.ts (Apache-2.0). See NOTICE.
// Modified for category-scoped IDs, HTML tags, multiple styles and exact source.
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { mkdir, mkdtemp, rm, rename, readdir, lstat } from 'node:fs/promises'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { home, withLock, sha, StudioError, readJson, writeJson, setting, type JobContext } from './core.js'
const repo = 'https://github.com/uiverse-io/galaxy'
const root = join(home, 'galaxy'),
  pointer = join(root, 'active.json')
const git = promisify(execFile)
const timeout = setting('UIVERSE_GIT_TIMEOUT_MS', 120_000, 1000, 600_000)
const maxBytes = setting('UIVERSE_GALAXY_BYTES', 100 * 1024 * 1024, 1024, 500 * 1024 * 1024)
export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim()
export const componentPattern = /^[\w.-]{1,60}\/[\w.-]{1,180}$/
export function parseComponent(id: string, raw: string) {
  const [category, stem] = id.split('/')
  const i = stem.lastIndexOf('_')
  const author = i < 0 ? 'unknown' : stem.slice(0, i)
  const name = stem.slice(i + 1)
  const tags = Array.from(
    new Set(
      (raw.match(/From Uiverse\.io[^\r\n]*?Tags:\s*([^\r\n]*?)(?:\*\/|-->)/i)?.[1] || '')
        .toLowerCase()
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t && t.length < 60),
    ),
  ).slice(0, 20)
  const styles: string[] = []
  const html = raw
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_, css) => {
      styles.push(css)
      return ''
    })
    .trim()
  if (
    !componentPattern.test(id) ||
    !/<[a-z][\w-]*[\s/>]/i.test(html) ||
    /<style\b/i.test(html) ||
    raw.includes('\0') ||
    raw.includes('\uFFFD')
  )
    return null
  const css = styles.join('\n').trim()
  const utility =
    tags.some((t) => t.startsWith('tailwind')) ||
    /class\s*=\s*["'][^"']*(?:flex|grid|rounded|text-|[whpm]-|bg-|border-|items-|duration-|cursor-|stroke-|shadow|absolute|relative)/i.test(
      html,
    )
  const technology = !css && utility ? 'tailwind' : css ? 'css' : 'unknown'
  return {
    id,
    category,
    author,
    name,
    tags,
    technology,
    technologyBasis: css ? 'style' : utility ? 'tags-or-classes' : 'unknown',
    html,
    css,
  }
}
type Entry = {
  id: string
  category: string
  author: string
  name: string
  tags: string[]
  technology: string
  technologyBasis: string
  hash: string
}
type Meta = {
  file: string
  commit: string
  total: number
  skipped: number
  categories: Record<string, number>
  syncedAt: string
}
type IndexRow = { data: Entry; description: string; body: string }
let loaded: { file: string; rows: IndexRow[] } | undefined
async function metadata() {
  const m = await readJson<Meta | null>(pointer, null)
  if (!m) return null
  if (
    !/^[a-f0-9]{40}\.sqlite$/.test(m.file) ||
    m.file !== m.commit + '.sqlite' ||
    !(await lstat(join(root, m.file)).catch(() => null))?.isFile()
  )
    throw new StudioError('CACHE_CORRUPT', 'Индекс Galaxy повреждён.', true, 'Запустите sync galaxy.')
  return m
}
export async function galaxyStatus() {
  const m = await metadata()
  if (!m) return { ready: false, source: repo }
  const { file, ...summary } = m
  return { ready: true, source: repo, ...summary }
}
function validEntry(raw: string, id: string) {
  const entry = parseComponent(id, raw)
  if (!entry) return
  const { html, css, ...info } = entry
  return { data: { ...info, hash: sha(raw) }, body: componentWords(html, css) }
}
export function componentWords(html: string, css: string) {
  const words = (
    html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]{1,2048}>/g, ' ') +
    ' ' +
    [...html.matchAll(/(?:class|placeholder|aria-label)=["']([^"']{1,100})["']/gi)].map((m) => m[1]).join(' ') +
    ' ' +
    [...css.matchAll(/(?:^|\s)\.([\w-]+)/g)].map((m) => m[1]).join(' ')
  ).slice(0, 2000)
  return norm(words)
}
async function build(dir: string, commit: string, ctx: JobContext) {
  const tree = await git('git', ['ls-tree', '-rlz', commit], {
    cwd: dir,
    signal: ctx.signal,
    windowsHide: true,
    maxBuffer: 8_000_000,
  })
  const items = tree.stdout
    .split('\0')
    .filter((line) => line.endsWith('.html'))
    .map((line) => line.match(/^100644 blob (\w{40})\s+(\d+)\t(.+)\.html$/))
  const files = items.filter(
    (m): m is RegExpMatchArray => !!m && componentPattern.test(m[3]) && +m[2] > 0 && +m[2] <= 512 * 1024,
  )
  if (files.length > 30000 || files.reduce((total, x) => total + Number(x[2]), 0) > maxBytes)
    throw new StudioError(
      'LIMIT_EXCEEDED',
      'Каталог превышает заданный лимит.',
      false,
      'Проверьте UIVERSE_GALAXY_BYTES.',
    )
  const meta: Meta = {
    commit,
    file: commit + '.sqlite',
    total: 0,
    skipped: 0,
    categories: {},
    syncedAt: new Date().toISOString(),
  }
  const db = new DatabaseSync(join(dir, 'index.sqlite'))
  try {
    db.exec('CREATE TABLE components (id TEXT PRIMARY KEY, summary TEXT, words TEXT, raw TEXT); BEGIN')
    const put = db.prepare('INSERT INTO components VALUES (?,?,?,?)')
    for (let i = 0; i < files.length; i += 100) {
      await ctx.progress(
        'Индексация Galaxy ' + i + '/' + files.length,
        20 + Math.floor((i / files.length) * 75),
      )
      ctx.signal.throwIfAborted()
      const batch = files.slice(i, i + 100)
      const buffer = execFileSync('git', ['cat-file', '--batch'], {
        cwd: dir,
        input: batch.map((m) => m[1] + '\n').join(''),
        maxBuffer: 55 * 1024 * 1024,
        timeout: Math.min(15_000, timeout),
        windowsHide: true,
        stdio: 'pipe',
      })
      let pos = 0
      for (const [, oid, size, id] of batch) {
        const header = buffer.indexOf(10, pos)
        if (buffer.toString('utf8', pos, header) !== oid + ' blob ' + size)
          throw new StudioError('INVALID_SOURCE', 'Git не вернул ожидаемый объект.')
        const raw = buffer.toString('utf8', header + 1, header + 1 + Number(size))
        pos = header + 2 + Number(size)
        const entry = validEntry(raw, id)
        if (!entry) continue
        put.run(id, JSON.stringify(entry.data), entry.body, raw)
        const cat = entry.data.category
        meta.categories[cat] = (Object.hasOwn(meta.categories, cat) ? meta.categories[cat] : 0) + 1
        meta.total++
      }
    }
    meta.skipped = items.length - meta.total
    if (!meta.total || meta.skipped > items.length * 0.1)
      throw new StudioError('INVALID_SOURCE', 'Структура каталога Galaxy изменилась.')
    db.exec('COMMIT')
  } finally {
    db.close()
  }
  return meta
}
export async function syncGalaxy(ctx: JobContext) {
  return withLock('galaxy', async () => {
    await mkdir(root, { recursive: true })
    for (const f of await readdir(root))
      if (/^stage-[\w-]{6}$/.test(f)) await rm(join(root, f), { recursive: true, force: true })
    for (let attempt = 0; ; attempt++) {
      const dir = await mkdtemp(join(root, 'stage-'))
      try {
        await ctx.progress('Получение Galaxy с GitHub', 5)
        const opt = {
          timeout,
          signal: ctx.signal,
          windowsHide: true,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        }
        let commit: string
        try {
          await git('git', ['clone', '--quiet', '--depth=1', '--no-checkout', repo + '.git', dir], opt)
          commit = (await git('git', ['rev-parse', 'HEAD'], { ...opt, cwd: dir })).stdout.trim()
        } catch (e) {
          ctx.signal.throwIfAborted()
          if ((e as NodeJS.ErrnoException).code === 'ENOENT')
            throw new StudioError('GIT_REQUIRED', 'Установите Git и проверьте PATH.')
          if (attempt < 1) {
            await delay(900, undefined, { signal: ctx.signal })
            continue
          }
          throw new StudioError(
            'NETWORK_ERROR',
            'Не удалось получить Galaxy с GitHub.',
            true,
            'Проверьте сеть и повторите sync galaxy. Предыдущий индекс сохранён.',
          )
        }
        if (!/^[a-f0-9]{40}$/.test(commit))
          throw new StudioError('INVALID_SOURCE', 'Некорректный commit Galaxy.')
        const meta = await build(dir, commit, ctx)
        await ctx.progress('Публикация индекса', 98)
        ctx.signal.throwIfAborted()
        await rename(join(dir, 'index.sqlite'), join(root, meta.file))
        await writeJson(pointer, meta)
        loaded = undefined
        for (const file of await readdir(root))
          if (file !== meta.file && /^[a-f0-9]{40}\.sqlite$/.test(file))
            await rm(join(root, file), { force: true }).catch(() => {})
        return galaxyStatus()
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 })
      }
    }
  })
}
async function active() {
  const m = await metadata()
  if (!m)
    throw new StudioError(
      'CATALOG_NOT_READY',
      'Galaxy ещё не загружен.',
      true,
      'Запустите refresh_catalog с source=galaxy и дождитесь завершения задания.',
    )
  return m
}
function database<T>(m: Meta, fn: (db: DatabaseSync) => T): T {
  try {
    const db = new DatabaseSync(join(root, m.file), { readOnly: true })
    try {
      return fn(db)
    } finally {
      db.close()
    }
  } catch (e) {
    if (e instanceof StudioError) throw e
    throw new StudioError('CACHE_CORRUPT', 'Индекс Galaxy недоступен.', true, 'Выполните sync galaxy.')
  }
}
function card(e: Entry, m: Meta) {
  return {
    ...e,
    source: 'galaxy',
    commit: m.commit,
    license: 'MIT',
    licenseUrl: repo + '/blob/' + m.commit + '/LICENSE',
    sourceUrl: repo + '/blob/' + m.commit + '/' + e.id + '.html',
    siteUrl:
      e.author !== 'unknown' &&
      /^[a-z0-9][a-z0-9_-]{0,62}$/i.test(e.author) &&
      /^[a-z0-9]+-[a-z0-9]+-\d+$/.test(e.name)
        ? 'https://uiverse.io/' + e.author + '/' + e.name
        : null,
    preview: { tool: 'get_preview', component_id: e.id },
  }
}
const synonym: Record<string, string[]> = {
  кнопк: ['button'],
  карточ: ['card'],
  карт: ['card'],
  форм: ['form'],
  ввод: ['input'],
  поле: ['input'],
  поиск: ['search'],
  загруз: ['loader', 'loading', 'spinner'],
  лоадер: ['loader'],
  крутил: ['spinner'],
  переключ: ['toggle', 'switch'],
  тумблер: ['toggle'],
  чекбокс: ['checkbox'],
  флаж: ['checkbox'],
  подсказ: ['tooltip'],
  уведом: ['notification'],
  фон: ['pattern', 'background'],
  узор: ['pattern'],
  радио: ['radio'],
  стекл: ['glass', 'glassmorphism'],
  неон: ['neon'],
  темн: ['dark'],
  светл: ['light'],
  кругл: ['round', 'circle'],
  градиент: ['gradient'],
  аним: ['animat', 'motion'],
  серд: ['heart'],
  син: ['blue'],
  зелен: ['green'],
  красн: ['red'],
  черн: ['black'],
  бел: ['white'],
  навед: ['hover'],
  минимал: ['minimal', 'simple'],
  объем: ['3d'],
  скача: ['download'],
  отправ: ['send', 'submit'],
  вход: ['login', 'sign in'],
}
function variants(word: string) {
  const root = Object.keys(synonym).find((k) => word.startsWith(k))
  return root ? [word, ...synonym[root]] : [word]
}
export type Search = {
  query?: string
  category?: string
  author?: string
  tag?: string
  technology?: string
  limit?: number
  offset?: number
}
function index(m: Meta) {
  if (loaded?.file !== m.file) {
    const rows = database(m, (db) => db.prepare('SELECT summary,words FROM components ORDER BY id').all())
    loaded = {
      file: m.file,
      rows: rows.map((r) => {
        const data: Entry = JSON.parse(String(r.summary))
        return {
          data,
          description: norm([data.category, data.name, data.author, ...data.tags].join(' ')),
          body: String(r.words),
        }
      }),
    }
  }
  return loaded.rows
}
export async function galaxyKeys() {
  const m = await metadata()
  return new Set(m ? index(m).map(({ data }) => data.author.toLowerCase() + '/' + data.name) : [])
}
export function matchScore({ query = '', category, author, tag, technology }: Search) {
  const terms = norm(query)
    .split(' ')
    .filter((x) => x && !['с', 'для', 'и', 'на', 'в'].includes(x))
    .map(variants)
  const categories = category ? variants(norm(category)) : null
  return (e: Pick<Entry, 'category' | 'author' | 'technology' | 'tags'>, description: string, body: string) => {
    if (
      (categories && !categories.some((x) => norm(e.category) === x || norm(e.category).startsWith(x))) ||
      (author && e.author.toLowerCase() !== author.toLowerCase()) ||
      (technology && e.technology !== technology) ||
      (tag && !e.tags.includes(tag.toLowerCase()))
    )
      return -1
    let score = 0
    for (const words of terms) {
      const weight = words.some((w) => e.tags.includes(w))
        ? 5
        : words.some((w) => description.includes(w))
          ? 3
          : words.some((w) => body.includes(w))
            ? 1
            : 0
      if (!weight) {
        score = -1
        break
      }
      score += weight
    }
    return score
  }
}
export async function searchComponents(filters: Search) {
  const m = await active()
  const { offset = 0, limit = 10 } = filters
  const scoreOf = matchScore(filters)
  const matches: { e: Entry; score: number }[] = []
  for (const { data: e, description, body } of index(m)) {
    const score = scoreOf(e, description, body)
    if (score >= 0) matches.push({ e, score })
  }
  matches.sort((a, b) => b.score - a.score)
  return {
    total: matches.length,
    offset,
    nextOffset: offset + limit < matches.length ? offset + limit : null,
    items: matches.slice(offset, offset + limit).map((x) => card(x.e, m)),
  }
}
// Read just the requested categories from one pinned revision. The selector
// needs the actual markup, including controls that are not mentioned in tags.
export async function selectionPool(categories: Set<string>, technology?: string) {
  const m = await active()
  return database(m, (db) => {
    const components = []
    const source = db.prepare('SELECT id,raw,summary FROM components WHERE id GLOB ? ORDER BY id')
    for (const category of categories) {
      for (const row of source.iterate(category + '/*')) {
        const data = JSON.parse(String(row.summary)) as Entry
        if (technology && data.technology !== technology) continue
        const raw = String(row.raw)
        const parsed = parseComponent(String(row.id), raw)
        if (!parsed || parsed.technology === 'unknown') continue
        const { html, css, ...info } = parsed
        const entry = { ...info, hash: sha(raw) }
        if (JSON.stringify(entry) !== row.summary)
          throw new StudioError(
            'CACHE_CORRUPT',
            'Исходник не совпадает с индексом.',
            true,
            'Запустите sync galaxy.',
          )
        components.push({ card: card(entry, m), html, css })
      }
    }
    return { commit: m.commit, total: m.total, components }
  })
}
export async function getComponent(id: string) {
  const m = await active()
  const row = database(m, (db) => db.prepare('SELECT raw,summary FROM components WHERE id=?').get(id))
  if (!row)
    throw new StudioError(
      'NOT_FOUND',
      'Элемент Galaxy не найден.',
      false,
      'Скопируйте id из search_components.',
    )
  const raw = String(row.raw)
  const e = validEntry(raw, id)
  const parsed = parseComponent(id, raw)
  if (!e || !parsed || JSON.stringify(e.data) !== row.summary)
    throw new StudioError('CACHE_CORRUPT', 'Исходник не совпадает с индексом.', true, 'Запустите sync galaxy.')
  return { ...card(e.data, m), html: parsed.html, css: parsed.css, raw }
}
export async function clearGalaxy() {
  return withLock('galaxy', async () => {
    loaded = undefined
    await rm(pointer, { force: true })
    for (const f of await readdir(root).catch(() => []))
      if (/^[a-f0-9]{40}\.sqlite$/.test(f)) await rm(join(root, f), { force: true })
    return { cleared: 'galaxy' }
  })
}
