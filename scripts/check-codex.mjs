// Noninteractive discovery via the installed host. No chat, model request or account login.
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { realpathSync, statSync } from 'node:fs'
import { join, delimiter, isAbsolute } from 'node:path'
import { dir, skill } from '../dist/install.js'
import { registry } from '../dist/server.js'
function findNpmCodex() {
  const entry = join('node_modules', '@openai', 'codex', 'bin', 'codex.js')
  for (const bin of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    // npm puts Windows shims directly in the prefix and POSIX symlinks in prefix/bin.
    const candidate = process.platform === 'win32' ? join(bin, entry) : join(bin, '..', 'lib', entry)
    try {
      if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate
      if (process.platform !== 'win32') {
        const target = realpathSync(join(bin, 'codex'))
        if (target.endsWith('/' + entry) && statSync(target).isFile()) return target
      }
    } catch {
      // This PATH entry is inaccessible or has no resolvable codex executable.
    }
  }
}
const useNpm = process.argv.includes('--npm')
const npmCli = useNpm ? findNpmCodex() : undefined
if (useNpm && !npmCli) {
  console.error('Для --npm требуется @openai/codex из npm. Проверьте глобальную установку и PATH.')
  process.exit(1)
}
const command = npmCli ? process.execPath : 'codex'
const args = npmCli ? [npmCli] : []
const app = spawn(command, [...args, 'app-server', '--stdio'], {
  cwd: dir,
  stdio: ['pipe', 'pipe', 'ignore'],
  windowsHide: true,
})
const pending = new Map()
let id = 0
function send(packet) {
  app.stdin.write(JSON.stringify(packet) + '\n')
}
function request(method, params) {
  return new Promise((resolve, reject) => {
    const seq = ++id
    const timer = setTimeout(() => reject(new Error('Timeout ' + method)), 90000)
    pending.set(seq, (r) => {
      clearTimeout(timer)
      pending.delete(seq)
      if (r.error) reject(new Error(method + ' failed, code ' + r.error.code))
      else resolve(r.result)
    })
    send({ id: seq, method, params })
  })
}
createInterface({ input: app.stdout }).on('line', (line) => {
  try {
    const msg = JSON.parse(line)
    pending.get(msg.id)?.(msg)
  } catch {}
})
app.on('error', () => {
  console.error('Не удалось запустить Codex app-server. Проверьте PATH.')
  process.exitCode = 1
})
try {
  const version = execFileSync(command, [...args, '--version'], { windowsHide: true, encoding: 'utf8' }).trim()
  await request('initialize', {
    clientInfo: { name: 'studio_probe', title: 'Uiverse Studio', version: '1.0.0' },
    capabilities: { experimentalApi: true, requestAttestation: false },
  })
  send({ method: 'initialized' })
  const result = await request('skills/list', { cwds: [dir], forceReload: true })
  const matches = result.data.flatMap((x) => x.skills).filter((x) => x.name === skill)
  const { data } = await request('mcpServerStatus/list', { serverName: 'uiverse-studio', detail: 'full' })
  const server = data.find((x) => x.name === 'uiverse-studio')
  const names = Object.keys(server?.tools ?? {})
  const found = matches.length === 1 && matches[0].enabled
  const missing = [...registry.keys()].filter((k) => !names.includes(k))
  const linkTools = ['auth_begin', 'auth_status', 'get_design_system', 'download_design_system'].filter(
    (name) => server?.tools?.[name]?.inputSchema?.properties?.mode?.enum?.includes('auto'),
  )
  console.log(
    JSON.stringify(
      {
        version,
        skill: matches.map((x) => ({ name: x.name, enabled: x.enabled, scope: x.scope })),
        server: server?.serverInfo,
        tools: names.length,
        linkTools,
        missing,
      },
      null,
      2,
    ),
  )
  if (!found || missing.length || linkTools.length !== 4 || server?.toolsError) process.exitCode = 1
} finally {
  app.stdin.end()
  const timer = setTimeout(() => app.kill(), 5000)
  timer.unref()
}
