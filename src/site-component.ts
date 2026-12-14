import { parse, parseFragment, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { parse as parseCss } from 'postcss'
import { sha, StudioError } from './core.js'
import { getComponent, searchComponents } from './galaxy.js'
import { permalink, publicPage } from './site-http.js'

const unavailable = (code: string, message: string) =>
  new StudioError(
    code,
    message,
    false,
    'Найдите другой элемент в Galaxy или обновите локальный каталог через refresh_catalog.',
  )
const incomplete = () =>
  unavailable('SITE_CODE_UNAVAILABLE', 'Полный открытый код элемента с лицензией MIT не подтверждён.')

function attr(el: Tree.Element, key: string) {
  return el.attrs.find((a) => a.name === key)?.value
}

function completeHtml(html: string) {
  let valid = true
  const doc = parseFragment(html, {
    sourceCodeLocationInfo: true,
    onParseError: () => {
      valid = false
    },
  })
  const pending = [...doc.childNodes]
  if (!pending.some((n) => 'tagName' in n)) return false
  for (const n of pending) {
    if (!('tagName' in n)) continue
    const loc = n.sourceCodeLocation
    if (
      loc &&
      !loc.endTag &&
      !/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(n.tagName) &&
      !html.slice(loc.startOffset, loc.endOffset).endsWith('/>')
    )
      return false
    for (const child of n.childNodes) pending.push(child)
  }
  return valid
}

// Parse only explicit public, language-labelled source blocks. Agent prompts
// may contain a shortened preview which is not the component's source.
function publicSource(page: string, author: string) {
  const headings: string[] = []
  const snippets: { pre: Tree.Element; language?: string; text: string }[] = []
  let promptStart: number | undefined
  const tabs = new Map<string, string>()
  const panels = new Map<string, string>()
  function bind(map: Map<string, string>, id: string | undefined, label: string) {
    if (!id) return
    if (map.has(id)) throw incomplete()
    map.set(id, label)
  }
  function read(n: Tree.Node, depth: number, inCode = false): string {
    if (depth > 100) throw incomplete()
    if (n.nodeName === '#text' && 'value' in n) {
      // Some layouts put the preview between these two labels without
      // marking the surrounding panel. Do not mix it into the source tabs.
      if (!inCode) {
        if (/use with your AI agent/i.test(n.value)) promptStart ??= snippets.length
        if (/copy prompt/i.test(n.value) && promptStart !== undefined) {
          snippets.length = promptStart
          promptStart = undefined
        }
      }
      return n.value
    }
    if (!('childNodes' in n)) return ''
    if (
      'tagName' in n &&
      (/^(?:head|script|style|template|svg|noscript|iframe|footer|dialog|details)$/.test(n.tagName) ||
        attr(n, 'hidden') !== undefined ||
        attr(n, 'aria-hidden') === 'true' ||
        /(?:^|\s)(?:hidden|invisible|sr-only|truncate|line-clamp-\d+)(?:\s|$)/.test(attr(n, 'class') || '') ||
        /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr(n, 'style') || ''))
    ) {
      if (inCode) throw incomplete()
      return ''
    }
    const preserve = inCode || ('tagName' in n && n.tagName === 'pre')
    const text = n.childNodes.map((child) => read(child, depth + 1, preserve)).join(preserve ? '' : ' ')
    if (!('tagName' in n)) return text
    if (n.tagName === 'h1') headings.push(text.trim())
    if (n.tagName === 'button' || attr(n, 'role') === 'tab') {
      const label = (attr(n, 'aria-label') ?? text).trim().toLowerCase()
      if (/^(agent|html|css|tailwind)$/.test(label)) {
        bind(tabs, attr(n, 'id'), label)
        bind(panels, attr(n, 'aria-controls'), label)
      }
    }
    if (n.tagName !== 'pre') return text
    const children = n.childNodes.filter((node) => 'tagName' in node)
    const code = children.length === 1 && children[0].tagName === 'code' ? children[0] : n
    const languageOf = (element: Tree.Element) =>
      attr(element, 'data-language') ??
      /(?:^|\s)language-(html|css|tailwind)(?:\s|$)/.exec(attr(element, 'class') || '')?.[1]
    const language = languageOf(code) ?? languageOf(n)
    snippets.push({ pre: n, language, text: text.trim() })
    return ''
  }
  const text = read(parse(page), 0).replace(/\s+/g, ' ')
  const copyright =
    /MIT License\s+(Copyright\s*(?:-|©|\(c\))\s*\d{4}\s+([\w-]+)\b.{0,150}?)\s+Permission is hereby granted, free of charge/i.exec(
      text,
    )
  if (
    headings.length !== 1 ||
    !/\bby\s/i.test(headings[0]) ||
    !headings[0].toLowerCase().endsWith(' ' + author.toLowerCase()) ||
    !copyright ||
    copyright[2].toLowerCase() !== author.toLowerCase()
  )
    throw incomplete()
  // The Agent preview is often syntactically valid but shorter than the source.
  // On mixed pages require an explicit panel for each accepted language.
  const prompt = /use with your AI agent|copy prompt/i.test(text)
  const blocks = new Map<string, string>()
  for (const snippet of snippets) {
    const markers = new Set<string>()
    for (let el = snippet.pre.parentNode; el && 'tagName' in el; el = el.parentNode) {
      const labels = [attr(el, 'data-tab'), attr(el, 'data-tab-content'), panels.get(attr(el, 'id') || '')]
      if (attr(el, 'role') === 'tabpanel' || el.tagName === 'section')
        labels.push(attr(el, 'aria-label'), tabs.get(attr(el, 'aria-labelledby') || ''))
      for (const label of labels)
        if (label && /^(agent|html|css|tailwind)$/i.test(label)) markers.add(label.toLowerCase())
    }
    if (markers.has('agent')) continue
    const [panel] = markers
    const language = snippet.language ?? panel
    if (
      markers.size > 1 ||
      (prompt && !panel) ||
      (panel && language !== panel) ||
      !language ||
      !/^(html|css|tailwind)$/.test(language) ||
      blocks.has(language) ||
      !snippet.text ||
      /…|\.\.\.\s*$/.test(snippet.text)
    )
      throw incomplete()
    blocks.set(language, snippet.text)
  }
  const tailwind = blocks.has('tailwind')
  const html = blocks.get(tailwind ? 'tailwind' : 'html') || ''
  const css = blocks.get('css') || ''
  if (
    Buffer.byteLength(html + css) > 512 * 1024 ||
    !completeHtml(html) ||
    blocks.size !== (tailwind ? 1 : 2) ||
    (!tailwind && !css)
  )
    throw incomplete()
  if (css) {
    try {
      if (!parseCss(css).nodes.some((node) => node.type === 'rule' || node.type === 'atrule'))
        throw incomplete()
    } catch {
      throw incomplete()
    }
  }
  return { html, css, technology: tailwind ? 'tailwind' : 'css', copyright: copyright[1] }
}

export async function getSiteComponent(url: string) {
  const match = typeof url === 'string' && url.length <= 256 && permalink.exec(url)
  if (!match || /^(?:api|admin|auth|account|settings|login|logout|design|profile|assets)$/i.test(match[1]))
    throw new StudioError('INVALID_INPUT', 'Нужна публичная ссылка на элемент Uiverse без параметров.')
  const [, author, name] = match
  const siteUrl = 'https://uiverse.io/' + author + '/' + name
  try {
    const code = publicSource(await publicPage(siteUrl, incomplete), author)
    return {
      source: 'uiverse_site' as const,
      siteUrl,
      siteVerified: true,
      sourceUrl: siteUrl,
      author,
      name,
      ...code,
      hash: sha(JSON.stringify([code.html, code.css])),
      license: 'MIT',
      licenseUrl: siteUrl,
    }
  } catch (error) {
    const cause =
      error instanceof StudioError
        ? error
        : unavailable('NETWORK_ERROR', 'Не удалось получить публичную карточку Uiverse.')
    // Galaxy is an independent MIT source, which can differ from the live post.
    // Never return the first fuzzy search result as a match for the requested URL.
    const candidates = await searchComponents({ author, query: name, limit: 30 }).catch((e) => {
      if (e instanceof StudioError && e.code === 'CATALOG_NOT_READY') throw cause
      throw e
    })
    const exact = candidates.items.filter((c) => c.siteUrl === siteUrl)
    if (exact.length !== 1 || candidates.nextOffset !== null) throw cause
    const { raw: _, ...component } = await getComponent(exact[0].id)
    if (component.siteUrl !== siteUrl || component.commit !== exact[0].commit) throw cause
    return { ...component, source: 'galaxy' as const, siteUrl, siteVerified: false, fallbackReason: cause.code }
  }
}
