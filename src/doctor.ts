import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js'
import { chromium } from 'playwright'
import { rm } from 'node:fs/promises'
import { cli, runtime } from './install.js'
import { version, problem, StudioError } from './core.js'
import { registry } from './server.js'
import { previewComponent } from './preview.js'

export async function connect() {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env))
    if (
      v &&
      /^(UIVERSE_|PLAYWRIGHT_|LOCALAPPDATA$|APPDATA$|XDG_DATA_HOME$|ProgramFiles$|TEMP$|TMP$|SystemRoot$)/i.test(
        k,
      )
    )
      env[k] = v
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'serve'],
    env,
    stderr: 'pipe',
  })
  let protocol: string | undefined
  Object.assign(transport, {
    setProtocolVersion: (v: string) => {
      protocol = v
    },
  })
  const client = new Client({ name: 'studio-doctor', version })
  try {
    await client.connect(transport, { timeout: 45000 })
    const tools = (await client.listTools()).tools
    return { client, tools, protocol }
  } catch (e) {
    await client.close()
    throw e
  }
}
export async function doctor() {
  const env = runtime()
  const { client, tools, protocol } = await connect()
  try {
    const missing = [...registry.keys()].filter((name) => !tools.some((t) => t.name === name))
    const status = await client.callTool({ name: 'server_status', arguments: {} })
    const data = status.structuredContent as
      { galaxy?: { ready?: boolean }; design?: { auth?: { status: string } } } | undefined
    const compatible = !!protocol && SUPPORTED_PROTOCOL_VERSIONS.includes(protocol)
    if (!compatible || missing.length || status.isError)
      throw new StudioError('MCP_CHECK_FAILED', 'Не пройдена проверка контракта stdio.')
    let render: Record<string, unknown>
    try {
      const shot = await previewComponent(
        { html: '<button>Проверка</button>', css: 'button{color:navy}', technology: 'css' },
        320,
        240,
      )
      await rm(shot.path, { force: true })
      render = { ready: true }
    } catch (e) {
      render = { ready: false, error: problem(e) }
    }
    const linksReady = !!(env.skill && data?.design?.auth && tools.some((tool) => tool.name === 'auth_begin'))
    const healthy = !!(
      render.ready &&
      env.git &&
      env.chromium &&
      env.skill &&
      data?.galaxy?.ready &&
      data?.design?.auth
    )
    return {
      healthy,
      linksReady,
      runtime: env,
      chromium: chromium.executablePath(),
      render,
      mcp: {
        server: client.getServerVersion(),
        protocol,
        sdkDefault: LATEST_PROTOCOL_VERSION,
        compatible,
        tools: tools.length,
        missing,
      },
      cache: data,
      premium: {
        status: data?.design?.auth?.status ?? 'unknown',
        verifiedLive: false,
        entitlement: 'unknown',
        mode: 'auto',
        external_session: 'unknown',
        next: 'Вызовите download_design_system с ID. При первом входе откройте ссылку на компьютере с Codex.',
      },
    }
  } finally {
    await client.close()
  }
}
