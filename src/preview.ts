import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { parse, serialize, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { chromium, errors } from 'playwright'
import { home, prepare, setting, StudioError } from './core.js'
import { assertDir } from './packs-files.js'
import { getPack, verifiedAsset, type Pack } from './packs.js'

const origin = 'https://preview.invalid'
const types = new Map(
  Object.entries({
    css: 'text/css',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    webp: 'image/webp',
    avif: 'image/avif',
    ico: 'image/vnd.microsoft.icon',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
  }),
)
const headers = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; " +
    "font-src 'self' data:; img-src 'self' data:; base-uri 'none'; form-action 'none'; sandbox allow-same-origin",
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'Referrer-Policy': 'no-referrer',
}
const assetUrl = (path: string) => origin + '/' + path.split('/').map(encodeURIComponent).join('/')
const timeout = setting('UIVERSE_PREVIEW_TIMEOUT_MS', 30000, 2000, 60000)

function checkTimeout(error: unknown) {
  if (error instanceof errors.TimeoutError) {
    throw new StudioError(
      'PREVIEW_TIMEOUT',
      'Превью превысило время ожидания Chromium.',
      true,
      'Повторите при меньшей нагрузке или увеличьте UIVERSE_PREVIEW_TIMEOUT_MS до 60000.',
    )
  }
}

function stripActiveMarkup(source: string) {
  if (Buffer.byteLength(source) > 4 * 1024 * 1024) throw new StudioError('PREVIEW_LIMIT', 'HTML больше 4 МиБ.')
  const document = parse(source, { scriptingEnabled: false })
  function visit(parent: Tree.ParentNode) {
    parent.childNodes = parent.childNodes.filter((node) => {
      if (!('tagName' in node)) return true
      if (/^(script|base|meta|iframe|frame|object|embed|applet|portal|template)$/i.test(node.tagName))
        return false
      if (node.tagName === 'link' && !node.attrs.some((a) => a.name === 'rel' && a.value === 'stylesheet'))
        return false
      node.attrs = node.attrs.filter((a) => !/^(?:on|ping$|formaction$|action$)/i.test(a.name))
      visit(node)
      return true
    })
  }
  visit(document)
  return serialize(document)
}

type View = { width: number; height: number }
type Kind = 'css' | 'tailwind' | 'unknown' | 'package_html' | 'style_sample'

async function render(html: string, entry: string, kind: Kind, viewport: View, pack?: Pack) {
  if (Object.values(viewport).some((x) => !Number.isInteger(x) || x < 240 || x > 1920)) {
    throw new StudioError('INVALID_INPUT', 'Ширина и высота должны быть в пределах 240–1920 px.')
  }
  await prepare()
  const pageUrl = assetUrl(entry)
  const browser = await chromium
    .launch({
      headless: true,
      chromiumSandbox: true,
      timeout,
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
    })
    .catch((error) => {
      checkTimeout(error)
      throw new StudioError(
        'BROWSER_UNAVAILABLE',
        'Для превью нужен Chromium с поддержкой sandbox.',
        true,
        'Установите Chromium через npx playwright install chromium и повторите doctor.',
      )
    })
  try {
    const body = stripActiveMarkup(html)
    const context = await browser.newContext({
      viewport,
      javaScriptEnabled: false,
      serviceWorkers: 'block',
      acceptDownloads: false,
      offline: true,
      reducedMotion: 'reduce',
      permissions: [],
    })
    let served = false
    let resources = 0
    let blocked = 0
    let integrityError: unknown
    await context.route('**/*', async (route) => {
      try {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin === origin && request.method() === 'GET') {
          if (!served && request.isNavigationRequest() && request.url() === pageUrl) {
            served = true
            return await route.fulfill({ contentType: 'text/html; charset=utf-8', headers, body })
          }
          if (
            pack &&
            !request.isNavigationRequest() &&
            ['image', 'stylesheet', 'font'].includes(request.resourceType())
          ) {
            const path = decodeURIComponent(url.pathname.slice(1))
            const type = types.get(extname(path).toLowerCase().slice(1))
            if (type && pack.files.some((file) => file.path === path)) {
              const data = await verifiedAsset(pack, path)
              await route.fulfill({ contentType: type, headers, body: data })
              resources++
              return
            }
          }
        }
      } catch (error) {
        if (error instanceof StudioError) integrityError = error
      }
      blocked++
      await route.abort().catch(() => {})
    })
    const page = await context.newPage()
    page.setDefaultTimeout(timeout)
    await page.goto(pageUrl, { waitUntil: 'load' })
    const png = await page.screenshot({ animations: 'disabled', caret: 'hide', type: 'png' })
    if (integrityError) throw integrityError
    if (!served || page.url() !== pageUrl) throw new StudioError('PREVIEW_ERROR', 'Документ изменил адрес.')
    const dir = join(home, 'previews')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await assertDir(dir)
    const path = join(dir, randomUUID() + '.png')
    await writeFile(path, png, { mode: 0o600, flag: 'wx' })
    return { path, host: 'local', ...viewport, kind, mimeType: 'image/png', resources, blocked, offline: true }
  } catch (error) {
    if (error instanceof StudioError) throw error
    checkTimeout(error)
    throw new StudioError(
      'PREVIEW_ERROR',
      'Не удалось создать изолированный снимок.',
      true,
      'Проверьте doctor, размеры и структуру HTML.',
    )
  } finally {
    await browser.close().catch(() => {})
  }
}

export async function previewComponent(
  component: { html: string; css: string; technology: string },
  width: number,
  height: number,
) {
  let utilityStyles = ''
  if (component.technology === 'tailwind') {
    try {
      const { default: tailwind } = await import('tailwindcss')
      const { default: postcss } = await import('postcss')
      // Only a constant input stylesheet goes to PostCSS. Never import @config
      // from downloaded CSS, search the working tree or execute project plugins.
      const utilities = tailwind({ content: [{ raw: component.html, extension: 'html' }] })
      utilityStyles = (
        await postcss([utilities]).process('@tailwind base; @tailwind components; @tailwind utilities;', {
          from: undefined,
        })
      ).css
    } catch {
      throw new StudioError('PREVIEW_ERROR', 'Не удалось скомпилировать классы Tailwind 3.')
    }
  }
  const html = `<!doctype html><style>${utilityStyles}
    body{margin:0;display:grid;place-items:center;min-height:100vh;background:#f2f2f2}
    ${component.css}</style><body>${component.html}</body>`
  const kind =
    component.technology === 'tailwind' || component.technology === 'css' ? component.technology : 'unknown'
  return render(html, 'component.html', kind, { width, height })
}

export async function previewPack(
  id: string,
  path: string | undefined,
  accountId: string | undefined,
  width: number,
  height: number,
) {
  const pack = await getPack(id, accountId)
  const entry = path ?? pack.preview
  if (entry !== undefined) {
    if (!/\.html?$/i.test(entry)) throw new StudioError('INVALID_PACK', 'Требуется HTML из манифеста.')
    const bytes = await verifiedAsset(pack, entry)
    return render(bytes.toString('utf8'), entry, 'package_html', { width, height }, pack)
  }
  const style = pack.styles.find((p) => /^system\.css$/i.test(basename(p))) ?? pack.styles[0]!
  const html = `<!doctype html><link rel="stylesheet" href="${assetUrl(style)}">
    <main><h1>Образец стилей</h1><p>Кириллица · Latin · 123</p>
    <label>Имя <input type="text"></label> <button>Сохранить</button></main>`
  return render(html, 'sample.html', 'style_sample', { width, height }, pack)
}
