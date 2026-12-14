import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const root = fileURLToPath(new URL('.', import.meta.url))
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 24 || (major === 24 && minor < 14)) {
  console.error('Установите Node.js 24.14+ LTS с https://nodejs.org/')
  process.exit(1)
}
function run(args) {
  const child = spawnSync(process.execPath, args, { cwd: root, windowsHide: true, stdio: 'inherit' })
  if (child.status !== 0) process.exit(child.status || 1)
}
if (!existsSync(join(root, 'node_modules', '.package-lock.json'))) {
  const npm = process.env.npm_execpath
  if (!npm) {
    console.error('Для первой установки выполните npm run setup в каталоге проекта.')
    process.exit(1)
  }
  run([npm, 'ci', '--include=dev', '--ignore-scripts'])
}
run(['node_modules/typescript/bin/tsc'])
const noBrowser = process.argv.includes('--no-browser')
if (!noBrowser) run(['node_modules/playwright/cli.js', 'install', 'chromium'])
run(['dist/cli.js', 'setup', ...(noBrowser ? ['--no-browser'] : [])])
