#!/usr/bin/env node
import { join, resolve } from 'node:path'
import { readdir, rm } from 'node:fs/promises'
import { home, prepare, problem, StudioError, version } from './core.js'
import { startJob, cancelJob, waitJob } from './jobs.js'
import { setup } from './install.js'
import { doctor } from './doctor.js'
import { clearGalaxy } from './galaxy.js'
import { clearSite } from './component-catalog.js'
import { getAccountId } from './design.js'
import { importPack, packSummary, purgePack } from './packs.js'
import { invoke, registry, serve } from './server.js'

const [command = 'help', arg, value] = process.argv.slice(2)
const print = (data: unknown) => console.log(JSON.stringify(data, null, 2))
function help() {
  console.log(
    'Uiverse Studio ' +
      version +
      '  •  node dist/cli.js <команда>\n' +
      [
        'setup | uninstall       Установить или убрать только интеграцию Studio',
        'doctor                  Проверить stdio, инструменты, кеш и Chromium',
        'login [id] | logout     Одноразовая ссылка входа или очистка профиля',
        'login --managed         Вход в отдельном профиле Studio по явному запросу',
        'status --verify --managed [--visible]   Проверить выделенный профиль',
        'status [--verify]       Состояние, с --verify проверить сессию на сайте',
        'sync [galaxy|site|design] Обновить источник, по умолчанию Galaxy',
        'import <путь>           Скопировать в кеш локальный ZIP или папку',
        'download <id>           Получить пакет автоматически или из проверенного кеша',
        'login [id] --link | download <id> --link   Только для ручного получения ZIP',
        'search "<запрос>"       Найти исходники и карточки Uiverse',
        'clear galaxy|site|previews   Удалить выбранный кеш',
        'clear pack <pack-id>    Удалить одну копию из кеша',
        'tools                   Список инструментов и схем',
        'call <имя> [JSON]       Запустить инструмент локально',
        'serve                   Запустить MCP по stdio',
      ].join('\n'),
  )
}
async function clear() {
  if (arg === 'galaxy') return clearGalaxy()
  if (arg === 'site') return clearSite()
  if (arg === 'pack' && value && /^pack-[a-f0-9]{64}$/.test(value))
    return purgePack(value, await getAccountId())
  if (arg === 'previews') {
    const dir = join(home, 'previews')
    let count = 0
    for (const f of await readdir(dir).catch(() => []))
      if (/^[a-f0-9-]{36}\.png$/.test(f)) {
        await rm(join(dir, f), { force: true })
        count++
      }
    return { cleared: 'previews', count }
  }
  throw new StudioError('INVALID_INPUT', 'Укажите galaxy, previews или pack с точным ID.')
}
async function perform(): Promise<Record<string, unknown>> {
  switch (command) {
    case 'setup':
      return setup(false, arg === '--no-browser')
    case 'uninstall':
      return setup(true)
    case 'doctor':
      return doctor()
    case 'status':
      return arg === '--verify'
        ? invoke('auth_status', {
            verify: true,
            mode: value === '--managed' ? 'managed' : value === '--link' ? 'link' : 'auto',
            visible: process.argv.includes('--visible'),
          })
        : invoke('server_status', {})
    case 'login':
      return invoke(
        'auth_begin',
        arg === '--managed'
          ? { mode: 'managed' }
          : {
              id: arg === '--link' ? undefined : arg,
              mode: arg === '--link' || value === '--link' ? 'link' : 'auto',
            },
      )
    case 'logout':
      return invoke('auth_logout', {})
    case 'sync':
      return invoke('refresh_catalog', { source: arg || 'galaxy', visible: value === '--visible' })
    case 'download':
      return invoke('download_design_system', {
        id: arg,
        mode: value === '--managed' ? 'managed' : value === '--link' ? 'link' : 'auto',
      })
    case 'search':
      return invoke('search_components', { query: arg || '' })
    case 'import':
      if (!arg) throw new StudioError('INVALID_INPUT', 'Укажите путь к ZIP или каталогу.')
      return startJob('import', async (ctx) =>
        packSummary(await importPack(resolve(arg), { source: 'local_import' }, ctx)),
      )
    case 'clear':
      return clear()
    case 'call': {
      let args
      try {
        args = JSON.parse(value ?? '{}')
      } catch {
        throw new StudioError('INVALID_INPUT', 'Ожидается JSON-объект.')
      }
      return invoke(arg, args)
    }
    default:
      throw new StudioError('INVALID_INPUT', 'Неизвестная команда.', false, 'Откройте help.')
  }
}
async function main() {
  if (['help', '--help', '-h'].includes(command)) return help()
  if (command === 'tools') return print([...registry.values()].map((item) => item.tool))
  await prepare()
  if (command === 'serve') return serve()
  const result = await perform()
  if (
    typeof result.job_id === 'string' &&
    result.state === 'running' &&
    !['get_job_status', 'cancel_job'].includes(arg)
  ) {
    const id = result.job_id
    process.once('SIGINT', () => {
      void cancelJob(id)
    })
    let shown = ''
    const job = await waitJob(id, (j) => {
      console.error(j.job_id, j.percent + '%', j.message)
      if (j.login_url && j.login_url !== shown) {
        shown = j.login_url
        console.error(shown)
        if (j.inbox) console.error(j.inbox)
        console.error('До ' + j.expires_at)
      }
    })
    if (job.state !== 'succeeded') process.exitCode = 1
    print(job)
  } else {
    print(result)
    if (command === 'doctor' && !result.healthy) process.exitCode = 1
  }
}
main().catch((e) => {
  console.error(JSON.stringify({ error: problem(e) }))
  process.exitCode = 1
})
