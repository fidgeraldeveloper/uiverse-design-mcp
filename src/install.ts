import { join, dirname, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { readFile, mkdir, writeFile, lstat, rename, rm, cp, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { parse } from 'smol-toml'
import { chromium } from 'playwright'
import { home, withLock, sha, StudioError } from './core.js'
export const dir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const cli = join(dir, 'dist', 'cli.js')
export const skill = 'uiverse-design-orchestrator'
export const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
export const installed = join(codexHome, 'skills', skill)
const config = join(codexHome, 'config.toml')
const bundled = join(dir, 'skills', skill)
const begin = '# BEGIN uiverse-studio managed',
  end = '# END uiverse-studio managed'
const marker = '.uiverse-installed'
const invalid = () =>
  new StudioError(
    'CONFIG_CONFLICT',
    'Обнаружена чужая или изменённая запись Studio.',
    false,
    'Сохраните изменения и проверьте config.toml и каталог skill. Автоматическая замена отменена.',
  )
const original = async () =>
  readFile(config, 'utf8').catch((e) => {
    if (e.code === 'ENOENT') return ''
    throw e
  })
const line = (name: string, value: unknown) => name + ' = ' + JSON.stringify(value)
export function block() {
  return [
    begin,
    '[mcp_servers.uiverse-studio]',
    line('command', process.execPath),
    line('args', [cli, 'serve']),
    'startup_timeout_sec = 45',
    'tool_timeout_sec = 150',
    end,
  ].join('\n')
}
function hasOwnServer(src: string) {
  const section = parse(src).mcp_servers
  return !!section && typeof section === 'object' && Object.hasOwn(section, 'uiverse-studio')
}
function plan(src: string, remove: boolean) {
  const left = src.indexOf(begin),
    right = src.indexOf(end)
  const managed = left !== -1
  if (managed !== (right !== -1) || managed !== hasOwnServer(src)) throw invalid()
  let rest = src
  if (managed) {
    const old = src.slice(left, right + end.length).replaceAll('\r\n', '\n')
    if (
      right < left ||
      !/^# BEGIN uiverse-studio managed\n\[mcp_servers\.uiverse-studio\]\ncommand = "[^\n]+"\nargs = \[.+,"serve"\]\nstartup_timeout_sec = 45\ntool_timeout_sec = 150\n# END uiverse-studio managed$/.test(
        old,
      )
    )
      throw invalid()
    if (!remove && old === block()) return src
    rest = src.slice(0, left) + src.slice(right + end.length).replace(/^\r?\n/, '')
    if (hasOwnServer(rest)) throw invalid()
  }
  if (remove) return rest
  const next = rest + (rest && !rest.endsWith('\n') ? '\n' : '') + block() + '\n'
  if (!hasOwnServer(next)) throw invalid()
  return next
}
async function fingerprint(path: string): Promise<string> {
  const map: string[] = []
  for (const name of (await readdir(path)).sort()) {
    if (name === marker) continue
    const here = join(path, name)
    const stat = await lstat(here)
    if (!stat.isFile() && !stat.isDirectory()) throw invalid()
    map.push(name + '=' + (stat.isDirectory() ? await fingerprint(here) : sha(await readFile(here))))
  }
  return sha(JSON.stringify(map))
}
export function runtime() {
  let git: string | null = null
  try {
    git = execFileSync('git', ['--version'], { windowsHide: true, encoding: 'utf8' }).trim()
  } catch {}
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    git,
    chromium: existsSync(chromium.executablePath()),
    skill: existsSync(join(installed, 'SKILL.md')),
  }
}
export async function setup(remove = false, noBrowser = false) {
  return withLock('setup', async () => {
    const env = runtime()
    if (!remove && !env.git)
      throw new StudioError(
        'GIT_REQUIRED',
        'Установите Git с https://git-scm.com/downloads и перезапустите терминал.',
      )
    if (!remove && !noBrowser && !env.chromium)
      throw new StudioError('BROWSER_UNAVAILABLE', 'Запустите npm run setup для установки Chromium.')
    if ((await lstat(config).catch(() => null))?.isSymbolicLink()) throw invalid()
    const src = await original()
    const next = plan(src, remove)
    const existing = await lstat(installed).catch(() => null)
    let prior = ''
    if (existing) {
      if (
        !existing.isDirectory() ||
        (await lstat(join(installed, marker)).catch(() => null))?.isFile() !== true
      )
        throw invalid()
      prior = await fingerprint(installed)
      if (prior !== (await readFile(join(installed, marker), 'utf8'))) throw invalid()
    }
    const hash = remove ? '' : await fingerprint(bundled)
    const skillChanged = prior !== hash
    const configChanged = src !== next
    const tmp = join(codexHome, '.uiverse-' + randomUUID())
    const staged = tmp + '-staged',
      saved = tmp + '-saved'
    const backup = configChanged && src ? join(home, 'backups', 'config-' + Date.now() + '.toml') : null
    if (configChanged) console.error(remove ? 'Удаляется только [mcp_servers.uiverse-studio]' : block())
    if (skillChanged) console.error((remove ? 'Удаление ' : 'Установка ') + installed)
    await mkdir(dirname(installed), { recursive: true })
    if (backup) {
      await mkdir(dirname(backup), { recursive: true, mode: 0o700 })
      await writeFile(backup, src, { mode: 0o600, flag: 'wx' })
      if ((await readFile(backup, 'utf8')) !== src) throw invalid()
      console.error('Резервная копия ' + backup)
    }
    let moved = false,
      added = false
    try {
      if (configChanged) await writeFile(tmp, next, { mode: 0o600, flag: 'wx' })
      if (skillChanged && !remove) {
        await cp(bundled, staged, { recursive: true, errorOnExist: true, force: false })
        await writeFile(join(staged, marker), hash, { flag: 'wx' })
        if ((await fingerprint(staged)) !== hash) throw invalid()
      }
      if ((await original()) !== src) throw invalid()
      if (skillChanged && existing) {
        await rename(installed, saved)
        moved = true
      }
      if (skillChanged && !remove) {
        await rename(staged, installed)
        added = true
      }
      if (configChanged) await rename(tmp, config)
    } catch (e) {
      if (added) await rename(installed, staged)
      if (moved) await rename(saved, installed)
      throw e
    } finally {
      await rm(tmp, { force: true })
      await rm(staged, { recursive: true, force: true })
    }
    if (moved) await rm(saved, { recursive: true, force: true })
    return {
      action: remove ? 'uninstall' : 'setup',
      configChanged,
      skillChanged,
      backup,
      config,
      installed,
      runtime: runtime(),
    }
  })
}
