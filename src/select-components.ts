import { StudioError } from './core.js'
import { catalogPool } from './component-catalog.js'

interface Brief {
  task: string
  scope?: 'project' | 'elements'
  access?: 'components' | 'design'
  technology?: 'css' | 'tailwind'
  theme?: 'light' | 'dark'
  components?: string[]
  exclude?: string[]
}

// Each purpose competes only with controls for the same task. Multiple
// distinct actions (for example download and add to cart) can share a category.
interface Role {
  match: RegExp
  category: string
  label: string
  intent?: RegExp
  markup?: RegExp
}
const roles: Role[] = [
  { match: /поиск|search/, category: 'Inputs', label: 'Поиск', intent: /search|поиск/ },
  { match: /почт|e-?mail/, category: 'Inputs', label: 'Электронная почта', intent: /e-?mail/ },
  { match: /скача|download/, category: 'Buttons', label: 'Скачивание', intent: /download|скача/ },
  {
    match: /воспроизвед|плеер|проигрыва|\bplay\b/,
    category: 'Buttons',
    label: 'Воспроизведение',
    intent: /\bplay\b/,
  },
  {
    match: /выход|выйти|log.?out|sign.?out/,
    category: 'Buttons',
    label: 'Выйти',
    intent: /log.?out|sign.?out/,
  },
  {
    match: /кноп\p{L}*\s+(?:для\s+)?(?:вход|войти|авторизац)|(?:log.?in|sign.?in)\s+button/u,
    category: 'Buttons',
    label: 'Войти',
    intent: /log.?in|sign.?in/,
  },
  { match: /корзин|\bcart\b|add.to.cart/, category: 'Buttons', label: 'В корзину', intent: /cart|корзин/ },
  { match: /отправ|submit|\bsend\b/, category: 'Buttons', label: 'Отправить', intent: /send|submit|отправ/ },
  { match: /фильтр|\bfilters?\b/, category: 'Buttons', label: 'Открыть фильтры', intent: /\bfilters?\b/ },
  {
    match: /избранн|лайк|favou?rite|\blike\b/,
    category: 'Buttons',
    label: 'В избранное',
    intent: /favou?rite|like|heart/,
  },
  {
    match: /логин|(?<!\p{L})вход|авторизац|login|sign.?in/iu,
    category: 'Forms',
    label: 'Вход',
    intent: /log.?in|sign.?in/,
    markup: /type\s*=\s*["']?password/i,
  },
  {
    match: /регистрац|sign.?up|register/,
    category: 'Forms',
    label: 'Регистрация',
    intent: /sign.?up|register|registration/,
  },
  {
    match: /обратн.{1,8}связ|связаться|contact|feedback|заяв(?:ок|к)|запис[ьи]/,
    category: 'Forms',
    label: 'Форма обращения',
    intent: /contact|feedback|message|enquir|book|appointment|request/,
  },
  {
    match: /товар|product|магазин|e-?commerce|\bshop\b|\bstore\b/,
    category: 'Cards',
    label: 'Карточка товара',
    intent: /product|cart|buy now|price|[$€£]\s*\d/,
  },
  { match: /профил|profile/, category: 'Cards', label: 'Карточка профиля', intent: /profile|follow/ },
  { match: /переключ|тумблер|toggle|switch/, category: 'Toggle-switches', label: 'Переключатель' },
  { match: /чекбокс|флаж|check.?box/, category: 'Checkboxes', label: 'Флажок' },
  {
    match: /радиокноп|радио.?кноп|radio.?button|выбор варианта/,
    category: 'Radio-buttons',
    label: 'Выбор варианта',
  },
  { match: /лоадер|загрузк|индикатор|прелоад|loading|loader|spinner/, category: 'loaders', label: 'Загрузка' },
  { match: /уведом|оповещ|alert|toast|notification/, category: 'Notifications', label: 'Уведомление' },
  { match: /подсказ|tooltip/, category: 'Tooltips', label: 'Подсказка' },
  { match: /узор|(?<!\p{L})фон|паттерн|pattern|background/u, category: 'Patterns', label: 'Фон' },
]
const generic: Role[] = [
  { match: /карточ|витрин|каталог|cards?\b|catalog/, category: 'Cards', label: 'Карточка' },
  { match: /(?<!\p{L})(?:форм[аыуе]|forms?\b)/u, category: 'Forms', label: 'Форма' },
  { match: /(?<!\p{L})кноп|(?<![a-z-])(?<!radio )buttons?\b|\bcta\b/u, category: 'Buttons', label: 'Кнопка' },
  { match: /ввод|поле|input/, category: 'Inputs', label: 'Поле ввода' },
]
const native: Record<string, RegExp> = {
  Inputs: /<input\b/i,
  Buttons: /<button\b/i,
  Forms: /<form\b/i,
  Checkboxes: /<input\b[^>]*\btype\s*=\s*["']?checkbox/i,
  'Toggle-switches': /<input\b[^>]*\btype\s*=\s*["']?checkbox/i,
  'Radio-buttons': /<input\b[^>]*\btype\s*=\s*["']?radio/i,
}
function infer(input: Brief) {
  const wanted = new Set<Role>()
  const missing: string[] = []
  const add = (text: string) => {
    const matches = roles.filter((r) => r.match.test(text))
    const loginButton = matches.some((r) => r.label === 'Войти')
    const specific = matches.filter((r) => !(loginButton && r.label === 'Вход' && !/форм|form/.test(text)))
    const other = generic.filter((r) => r.match.test(text) && !specific.some((s) => s.category === r.category))
    for (const role of [...specific, ...other]) wanted.add(role)
    if (!specific.length && !other.length && input.components) missing.push(text)
  }
  const text = input.task
    .toLowerCase()
    .replace(
      /без\s+(?:входа|авторизации|регистрации)|\b(?:no|without)\s+(?:login|sign.?in|registration)\b/g,
      '',
    )
  if (input.components) {
    for (const request of input.components) add(request.toLowerCase())
  } else {
    // For an isolated change "add search to the shop" names the surrounding
    // project. It does not request another product card.
    const isolated =
      input.scope !== 'project' &&
      /поиск|search|скача|download|кноп|button|переключ|toggle|input|поле/.test(text)
    add(
      isolated && !/карточ|\bcards?\b/.test(text)
        ? text.replace(/магазин|каталог|товар|product|e-?commerce|\bshop\b|\bstore\b/g, '')
        : text,
    )
    if (input.scope === 'project' || !wanted.size) {
      if (/магазин|e-?commerce|\bshop\b|\bstore\b|каталог товаров/.test(text)) add('product search cart')
      else if (/дашборд|кабинет|dashboard|панел|таблиц|admin|аналит/.test(text)) add('search filter toggle')
      else if (/лендинг|landing|портфолио|portfolio|витрин/.test(text)) add('button card')
    }
  }
  if (!wanted.size && !missing.length) missing.push('Укажите функциональные роли в components')
  return { wanted: [...wanted], missing }
}

type Candidate = Awaited<ReturnType<typeof catalogPool>>['components'][number]
const styles: [RegExp, RegExp][] = [
  [/минимал|сдержан|прост(?:ой|ая|ые)|minimal|simple|clean/, /minimal|simple|clean/],
  [/градиент|gradient/, /gradient/],
  [/стекл|glass/, /glass/],
  [/неон|neon/, /neon/],
  [/анимир|анимац|animated/, /animat/],
  [/скругл|округл|rounded/, /round/],
  [/син(?:ий|яя|его)|blue/, /blue/],
  [/зел[её]н|green/, /green/],
  [/фиолет|purple/, /purple/],
]
function evaluate(candidate: Candidate, role: Role, style: RegExp[], theme: Brief['theme']) {
  const { card, css } = candidate
  const html = candidate.html.replace(/<!--[\s\S]*?-->/g, '')
  // Skip obvious active content and external dependencies. The host still
  // reviews the source and renders it in isolation before integrating it.
  if (
    /<(?:script|iframe|object|embed|base|link|meta)\b|\son\w+\s*=|javascript:|(?:src|action)\s*=\s*["']?(?:https?:)?\/\//i.test(
      html,
    ) ||
    /@import\b|url\(\s*["']?(?:https?:)?\/\//i.test(css)
  )
    return
  const control = native[role.category]
  if ((control && !control.test(html)) || (role.markup && !role.markup.test(html))) return
  const tags = card.tags.join(' ')
  const visible = html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
  const markup = html.toLowerCase()
  const reasons = [role.category]
  let score = 0
  if (role.intent) {
    if (!role.intent.test(tags) && !role.intent.test(markup)) return
    if (role.intent.test(tags)) score += 4
    if (role.intent.test(markup)) score += 5
    if (role.intent.test(visible)) score += 5
    reasons.push(role.label)
  }
  if (role.label === 'Поиск' && /type\s*=\s*["']?search/i.test(html)) {
    score += 12
    reasons.push('type=search')
  }
  if (role.label === 'Вход' && /type\s*=\s*["']?email/i.test(html)) score += 6
  if (role.label === 'Карточка товара') {
    if (/\b(?:delete|edit|per month|monthly|subscription)\b/.test(visible)) return
    if (/[$€£]\s*\d|\d[\d.]*\s*[$€£]/.test(visible)) {
      score += 10
      reasons.push('есть цена')
    }
    if (/cart|buy now/.test(visible)) score += 5
  }
  if (role.label === 'В корзину' && /add to cart/.test(visible)) score += 12
  if (
    !role.intent &&
    role.category === 'Buttons' &&
    /\b(?:delete|twitter|facebook|github|instagram|login|cart|download)\b/.test(visible)
  )
    return
  if (!role.intent && role.category === 'Inputs' && /password|search|email|tel\b/.test(markup)) return
  if (
    (control && role.category !== 'Buttons' && /<label\b/i.test(html)) ||
    /aria-label(?:ledby)?\s*=/i.test(html)
  ) {
    score += 3
    reasons.push('есть подпись')
  }
  if (/:focus|focus:/i.test(css + ' ' + html)) {
    score += 3
    reasons.push('есть стили фокуса')
  }
  if (/input[^{]*\{[^}]*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(css)) score -= 8
  if (theme && card.tags.includes(theme)) {
    score += 7
    reasons.push(theme)
  }
  if (theme && card.tags.includes(theme === 'dark' ? 'light' : 'dark') && !card.tags.includes(theme)) score -= 6
  const matched = card.tags.filter((tag) => style.some((re) => re.test(tag)))
  if (matched.length) {
    score += 8
    reasons.push(...matched.slice(0, 2))
  }
  if (/simple|minimal|clean/.test(tags)) score += 2
  if (/:root|(^|[}\s])(?:body|html|\*)\s*\{/i.test(css)) score -= 3
  if (html.length + css.length > 6000) score -= 2
  return { score, reasons }
}

export async function selectComponents(input: Brief) {
  if (input.scope === 'project' && !input.access)
    return {
      status: 'needs_access_choice',
      question:
        'У вас есть подписка или купленная система Uiverse Design? Или собрать интерфейс из бесплатных элементов Uiverse?',
      options: [
        { access: 'components', label: 'Только бесплатные элементы, без входа' },
        { access: 'design', label: 'Есть доступ к Uiverse Design' },
      ],
      next: 'Уточните один раз. При выборе components не обращайтесь к Design и авторизации. Повторите вызов с access.',
    }
  const { wanted, missing } = infer(input)
  const categories = new Set(wanted.map((r) => r.category))
  const pool = await catalogPool(categories, input.technology).catch((e) => {
    if (e instanceof StudioError && e.code === 'CATALOG_NOT_READY') return null
    throw e
  })
  if (!pool)
    return {
      status: 'catalog_not_ready',
      next: 'Вызовите refresh_catalog с source=galaxy, дождитесь результата через get_job_status и повторите подбор. Вход не требуется.',
    }
  const text = [input.task, ...(input.components ?? [])].join(' ').toLowerCase()
  const dark = /т[её]мн|\bdark\b/.test(text),
    light = /светл|\blight\b/.test(text)
  const theme = input.theme ?? (dark === light ? undefined : dark ? 'dark' : 'light')
  const style = styles.filter(([re]) => re.test(text)).map(([, re]) => re)
  const used = new Set(input.exclude)
  const items = []
  for (const role of wanted) {
    let best
    for (const c of pool.components) {
      if (c.card.category !== role.category || used.has(c.card.id)) continue
      const result = evaluate(c, role, style, theme)
      if (result && (!best || result.score > best.score)) best = { ...result, card: c.card }
    }
    if (!best) {
      missing.push(role.label)
      continue
    }
    used.add(best.card.id)
    items.push({ role: role.label, ...best.card, codeReady: true, reasons: best.reasons })
  }
  // Metadata has no functional tags. Suggest at most one lead per category.
  // Never score a link as a working control until the markup is verified.
  const siteCandidates = []
  for (const category of categories) {
    const candidates = pool.links.filter((c) => c.category === category && !used.has(c.id))
    const card = candidates.find((c) => c.theme === theme) ?? candidates[0]
    if (card)
      siteCandidates.push({
        id: card.id,
        category,
        theme: card.theme,
        technology: card.technology,
        siteUrl: card.siteUrl,
        codeReady: false,
      })
  }
  return {
    status: 'selected',
    source: items.some((i) => i.source === 'uiverse_site') || !pool.commit ? 'catalog' : 'galaxy',
    total: pool.coverage.known,
    coverage: pool.coverage,
    siteCandidates,
    commit: pool.commit,
    items,
    missing,
    next: items.length
      ? 'Проверьте get_preview и get_component для каждого ID, адаптируйте к проекту. Если элемент не подходит, повторите подбор с exclude.'
      : 'Уточните назначение через components или search_components. Для ссылки из siteCandidates проверьте get_site_component и повторите подбор. При ограничениях сайта продолжайте с локальными элементами.',
  }
}
