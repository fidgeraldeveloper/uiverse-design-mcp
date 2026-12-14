// Run only on request. The browser handles interactive login, no credentials are accepted.
import { spawnSync } from 'node:child_process'
import { cli } from '../dist/install.js'
const id = process.argv[2]
function run(...args) {
  const child = spawnSync(process.execPath, [cli, ...args], {
    windowsHide: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let result
  try {
    result = JSON.parse(child.stdout)
  } catch {}
  if (child.status !== 0 || !result) {
    if (result?.error) console.error(JSON.stringify(result.error))
    process.exit(1)
  }
  return result
}
function call(name, args) {
  return run('call', name, JSON.stringify(args))
}
function check(ok, message) {
  if (!ok) {
    console.error(message)
    process.exit(1)
  }
}

if (id) call('get_design_system', { id })
check(run('login', '--managed').result?.authenticated, 'Вход не подтверждён.')
const session = run('status', '--verify', '--managed', '--visible')
check(session.live && session.authenticated, 'Сессия не подтверждена после перезапуска.')
console.log('Повторная проверка в отдельном процессе прошла.')
if (id) {
  const design = call('get_design_system', { id, verify: true, mode: 'managed', visible: true })
  check(design.access === 'available_in_ui', 'В интерфейсе нет подтверждения доступной загрузки.')
  const download = call('download_design_system', { mode: 'managed', id, refresh: true }).result
  check(
    download?.source === 'uiverse_design' && download.designId === id && !download.reused,
    'Нет свежего пакета сайта.',
  )
  const pack = call('get_pack', { id: download.id })
  check(pack.ready && pack.checksum === download.checksum && pack.styles.length, 'Пакет не прошёл проверку.')
  const doc = call('read_design_file', { id: pack.id, path: pack.design, limit: 256 })
  check(doc.size > 0, 'Пустой DESIGN.md.')
  const cached = call('download_design_system', { mode: 'managed', id }).result
  check(cached.id === pack.id && cached.reused, 'Кеш не переиспользован.')
  let files = pack.files,
    page = pack
  while (page.nextOffset !== null) {
    page = call('get_pack', { id: pack.id, offset: page.nextOffset })
    files = files.concat(page.files)
  }
  const styles = files.filter((f) => /\.css$/i.test(f.path)).length
  const fonts = files.filter((f) => /\.(?:woff2?|otf|ttf)$/i.test(f.path)).length
  const images = files.filter((f) => /\.(?:webp|png|jpe?g|avif|svg)$/i.test(f.path)).length
  const shots = []
  for (const [width, height] of [
    [1440, 940],
    [390, 844],
  ]) {
    const preview = call('get_preview', { pack_id: pack.id, width, height })
    shots.push({ kind: preview.kind, path: preview.path })
  }
  console.log(
    JSON.stringify(
      {
        id,
        source: pack.source,
        packId: pack.id,
        version: pack.version,
        checksum: pack.checksum,
        files: files.length,
        styles,
        fonts,
        images,
        shots,
      },
      null,
      2,
    ),
  )
}
