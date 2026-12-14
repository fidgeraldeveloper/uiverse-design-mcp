// Public Uiverse Design gallery, 2026-12-14. First 30 of 58 cards visible without
// a session. Only public cover references and counts. Summaries written in Russian.
// Columns: name, summary, preview, files, logos, components, fonts, colors.
// null = not specified by the gallery, never inferred as a zero count.
const rows = [
  [
    'Softroster',
    'Кадровый кабинет, отпуска и согласования в пастельных тонах.',
    'https://storage.uiverse.io/design-systems/softroster/images/2026-12-08T23-47-43-246Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Loggia',
    'Недвижимость, планы квартир и заявки на просмотр.',
    'https://storage.uiverse.io/design-systems/loggia/images/2026-12-09T00-07-13-667Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Transect',
    'Научные данные и станции экологического мониторинга.',
    'https://storage.uiverse.io/design-systems/transect/images/2026-09-30T10-34-39-187Z/cover.png',
    5,
    1,
    null,
    3,
    6,
  ],
  [
    'Headcount',
    'Городские отчёты и пиктограммы в статистике.',
    'https://storage.uiverse.io/design-systems/headcount/images/2026-09-29T19-41-37-625Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Sgraffito',
    'Керамика и ремесленные мастерские, терракота и штукатурка.',
    'https://storage.uiverse.io/design-systems/sgraffito/images/2026-10-01T16-01-50-179Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Savepoint',
    'Архив игровых интерфейсов, тёмный фон и рамки.',
    'https://storage.uiverse.io/design-systems/savepoint/images/2026-09-27T15-45-45-892Z/cover.png',
    5,
    1,
    null,
    2,
    6,
  ],
  [
    'Fairweather',
    'Сообщения и поддержка клиентов, облака и светлые панели.',
    'https://storage.uiverse.io/design-systems/fairweather/images/2026-09-25T21-55-18-756Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Nightdesk',
    'Тёмный рабочий кабинет, таблицы и диаграммы Ганта.',
    'https://storage.uiverse.io/design-systems/nightdesk/images/2026-09-25T21-55-37-007Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Caliper',
    'Монохромный интерфейс разработчика с измерительными шкалами.',
    'https://storage.uiverse.io/design-systems/caliper/images/2026-09-25T20-50-54-772Z/cover.png',
    5,
    null,
    null,
    2,
    7,
  ],
  [
    'Blindstamp',
    'Тактильная бумага, тиснение и угольные оттенки.',
    'https://storage.uiverse.io/design-systems/blindstamp/images/2026-09-25T20-51-51-878Z/cover.png',
    5,
    1,
    null,
    3,
    7,
  ],
  [
    'Grid',
    'Тёмный брутализм, адаптивная сетка для всего интерфейса.',
    'https://storage.uiverse.io/design-systems/grid/images/2026-09-25T20-41-20-916Z/cover.png',
    5,
    null,
    null,
    2,
    8,
  ],
  [
    'Halcyon',
    'Светлый фон с переходами цвета и полупрозрачными вставками.',
    'https://storage.uiverse.io/design-systems/halcyon/images/2026-09-25T20-41-02-421Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Cirrus',
    'Светлый SaaS с небом, облаками и округлыми контролами.',
    'https://storage.uiverse.io/design-systems/cirrus/images/2026-09-11T19-07-15-606Z/cover.png',
    5,
    1,
    12,
    3,
    9,
  ],
  [
    'Glitchtype',
    'Светлый терминал с моноширинным шрифтом и глитчем.',
    'https://storage.uiverse.io/design-systems/bad-dolphin-14-186e4d54/images/2026-09-11T18-08-50-226Z/cover.png',
    5,
    null,
    8,
    3,
    8,
  ],
  [
    'Lumenwave Finance',
    'Финтех с контрастной типографикой и лаймовыми акцентами.',
    'https://storage.uiverse.io/design-systems/lumenwave-finance/images/2026-09-02T12-13-16-749Z/cover.png',
    5,
    null,
    null,
    3,
    8,
  ],
  [
    'Mossforge',
    'Промышленное оборудование, светлая бумага и тёмная зелень.',
    'https://storage.uiverse.io/design-systems/mossforge/images/2026-09-01T16-57-22-288Z/cover.png',
    5,
    null,
    8,
    2,
    8,
  ],
  [
    'Voltline Analytics',
    'Финансовая аналитика, светлые панели и рыночные графики.',
    'https://storage.uiverse.io/design-systems/voltline-analytics/images/2026-08-25T18-05-55-437Z/cover.png',
    5,
    null,
    8,
    3,
    8,
  ],
  [
    'Emberspire',
    'Аналитика новостей с тёмным фоном и крупными заголовками.',
    'https://storage.uiverse.io/design-systems/emberspire/images/2026-08-22T11-47-07-709Z/cover.png',
    5,
    1,
    null,
    1,
    6,
  ],
  [
    'Halogen Kit',
    'Тёмный интерфейс с неоновыми линиями и анимацией.',
    'https://storage.uiverse.io/design-systems/loud-chicken-53-300d149e/images/2026-08-19T15-25-15-319Z/cover.png',
    5,
    null,
    6,
    3,
    8,
  ],
  [
    'Dithersmith',
    'Пиксельный стиль, растровая графика и янтарные акценты.',
    'https://storage.uiverse.io/design-systems/dithersmith/images/2026-07-27T20-48-49-571Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Intaglio',
    'Архивы и исследования, гравюры, бумага и тонкие линии.',
    'https://storage.uiverse.io/design-systems/intaglio/images/2026-07-27T16-59-49-459Z/cover.png',
    5,
    1,
    null,
    3,
    6,
  ],
  [
    'Clinch',
    'Согласование и завершение задач с лаймовыми акцентами.',
    'https://storage.uiverse.io/design-systems/clinch/images/2026-07-27T16-39-33-626Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Deckle',
    'Печатный плакат, крупный шрифт и рваная бумага.',
    'https://storage.uiverse.io/design-systems/deckle/images/2026-07-27T14-13-38-786Z/cover.png',
    5,
    1,
    null,
    2,
    7,
  ],
  [
    'Marque',
    'Руководство по бренду, лавандовые и фиолетовые тона.',
    'https://storage.uiverse.io/design-systems/marque/images/2026-07-24T13-05-44-386Z/cover.png',
    5,
    1,
    7,
    3,
    8,
  ],
  [
    'Orbit Index',
    'ИИ и данные, чередование бумаги в клетку и чёрных панелей.',
    'https://storage.uiverse.io/design-systems/orbit-index/images/2026-06-05T15-00-59-182Z/cover.png',
    5,
    1,
    null,
    3,
    7,
  ],
  [
    'Lattice',
    'Тёмный технический стиль, геометрия и яркий лайм.',
    'https://storage.uiverse.io/design-systems/lattice-2/images/2026-06-08T15-27-04-390Z/cover.png',
    5,
    1,
    null,
    3,
    8,
  ],
  [
    'Reverie',
    'Тихий литературный стиль, бумага и рисованный луг.',
    'https://storage.uiverse.io/design-systems/reverie/images/2026-07-17T16-01-21-430Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
  [
    'Aether',
    'Аналитика, тёмные сетки и призматическое стекло.',
    'https://storage.uiverse.io/design-systems/aether/images/2026-07-17T08-17-12-705Z/cover.png',
    5,
    1,
    8,
    3,
    9,
  ],
  [
    'Chamfer',
    'Канцелярский стиль с обрезанными углами и вкладками.',
    'https://storage.uiverse.io/design-systems/chamfer/images/2026-07-15T08-03-26-769Z/cover.png',
    5,
    1,
    null,
    2,
    7,
  ],
  [
    'Meadowlark',
    'Иллюстрации природы, кремовая основа и тёплые акценты.',
    'https://storage.uiverse.io/design-systems/meadowlark/images/2026-07-15T14-04-56-432Z/cover.png',
    5,
    1,
    null,
    2,
    8,
  ],
] as const

export const gallery = 'https://uiverse.io/design/'
export const designIdPattern = /^[a-z0-9][a-z0-9_-]{0,127}$/
export interface Design {
  id: string
  name: string
  preview: string
  source: string
  description: string
  descriptionSource: 'ru_summary' | 'gallery'
  tier: 'premium' | 'free' | 'unknown'
  theme: 'light' | 'dark' | 'unknown'
  files: number | null
  logos: number | null
  components: number | null
  fonts: number | null
  colors: number | null
}

export interface Catalog {
  mode: 'snapshot' | 'browser'
  observed: string
  reportedTotal: number | null
  items: Design[]
}

export const snapshot: Catalog = {
  mode: 'snapshot',
  observed: '2026-12-14',
  reportedTotal: 58,
  items: rows.map(([name, description, preview, files, logos, components, fonts, colors]) => {
    const id = preview.split('/')[4]!
    return {
      id,
      name,
      description,
      descriptionSource: 'ru_summary',
      preview,
      files,
      logos,
      components,
      fonts,
      colors,
      tier: 'premium',
      theme: id === 'cirrus' ? 'light' : id === 'grid' ? 'dark' : 'unknown',
      // All 30 public detail pages and their Sign in to access destinations were checked.
      source: gallery + 'systems/' + id,
    }
  }),
}

// Public "Sign in to access" links use a same-card return path. Build both parts
// from one validated slug. A supplied redirect, token or extra field is never used.
export function loginURL(source?: string) {
  const id =
    typeof source === 'string' &&
    /^https:\/\/uiverse\.io\/design\/systems\/([a-z0-9][a-z0-9_-]{0,127})\/?$/.exec(source)?.[1]
  if (!id) return gallery
  const path = '/systems/' + id
  return gallery + 'systems/' + id + '?auth=1&next=' + path
}
