import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { StudioError } from './core.js'
import { permalink, publicPage } from './site-http.js'

const routes = new Map([
  ['Buttons', 'buttons'],
  ['Cards', 'cards'],
  ['Inputs', 'inputs'],
  ['loaders', 'loaders'],
  ['Toggle-switches', 'switches'],
  ['Radio-buttons', 'radio-buttons'],
  ['Patterns', 'patterns'],
  ['Checkboxes', 'checkboxes'],
  ['Forms', 'forms'],
  ['Tooltips', 'tooltips'],
])
const invalid = () =>
  new StudioError(
    'SITE_LISTING_UNAVAILABLE',
    'Не удалось распознать карточки публичного каталога Uiverse.',
    false,
    'Используйте сохранённый каталог. Обновление не применено.',
  )
const attr = (node: Tree.Element, name: string) => node.attrs.find((a) => a.name === name)?.value
const postLabel = /^(?:link to post|get code)$/i

// Discovery yields links only. It never follows a link or treats the markup
// of a showcase tile as a verified, usable component.
export async function fetchListing(category: string | undefined, signal: AbortSignal) {
  const route = category === undefined ? 'elements' : routes.get(category)
  if (!route) throw new StudioError('INVALID_INPUT', 'Неизвестная категория публичного каталога.')
  const html = await publicPage('https://uiverse.io/' + route + '?orderBy=recent', invalid, signal)
  signal.throwIfAborted()
  const cards = new Map<string, { author: string; name: string; category: string }>()
  function visit(n: Tree.Node, depth: number, insideLink = false): string {
    if (depth > 100) throw invalid()
    if (n.nodeName === '#text' && 'value' in n) return insideLink ? n.value : ''
    if (!('childNodes' in n)) return ''
    if ('tagName' in n && /^(?:head|script|style|template|svg|noscript|iframe)$/.test(n.tagName)) return ''
    const anchor = 'tagName' in n && n.tagName === 'a'
    const text = n.childNodes.map((child) => visit(child, depth + 1, insideLink || anchor)).join(' ')
    if (!anchor) return text
    const href = attr(n, 'href')
    if (
      !href ||
      href.length > 256 ||
      ![text, attr(n, 'aria-label') || ''].some((s) => postLabel.test(s.trim().replace(/\s+/g, ' ')))
    )
      return ''
    const match = permalink.exec(href.startsWith('/') ? 'https://uiverse.io' + href : href)
    if (!match || /^(?:api|admin|auth|account|settings|login|logout|design|profile|assets)$/i.test(match[1]))
      return ''
    const [, author, name] = match
    const key = author.toLowerCase() + '/' + name
    if (!cards.has(key)) cards.set(key, { author, name, category: category ?? 'Unknown' })
    return ''
  }
  visit(parse(html), 0)
  if (!cards.size) throw invalid()
  return [...cards.values()]
}
