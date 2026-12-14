// Maintainer command. Installation, startup and normal searches use bundled data.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const revision = '018200b3fb9d1fd604ddb17bd58f2f36cd61e874'
const upstream = 'https://raw.githubusercontent.com/mishafyi/OpenDesign-MCP/' + revision + '/'
const sourceHash = 'b4dc52c1378d91fcf4f9f3748bacfac6395299d4d8e95040bc79f279716bd370'
const licenseHash = '0244a3cb5bc614c0ca6eda706d6aa7921bd26aed4ab566ec739283ff8a6f3837'
const header = 'author\tslug\ttype\ttheme\ttailwind'
const categories = new Set([
  'button',
  'card',
  'checkbox',
  'input',
  'loader',
  'pattern',
  'radio',
  'switch',
  'tooltip',
])
const sha = (data) => createHash('sha256').update(data).digest('hex')

async function download(path, expected) {
  const response = await fetch(upstream + path, { redirect: 'error', signal: AbortSignal.timeout(30000) })
  if (response.status !== 200 || !response.body) throw Error(path + ' HTTP ' + response.status)
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > 1024 * 1024) throw Error('Превышен размер файла ' + path)
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks)
  if (sha(data) !== expected) throw Error('Не совпадает SHA-256 файла ' + path)
  return data
}

function project(data) {
  const [first, ...rows] = data.toString('utf8').trimEnd().split('\n')
  if (first !== header + '\tfavorites\tviews\turl' || rows.length !== 4386)
    throw Error('Неожиданный формат исходного каталога')
  const output = [header]
  const seen = new Set()
  for (const [i, line] of rows.entries()) {
    const fields = line.split('\t')
    const [author, slug, type, theme, tailwind, favorites, views, url] = fields
    if (
      fields.length !== 8 ||
      (author !== '' && !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,62}$/.test(author)) ||
      !/^[a-z0-9]+-[a-z0-9]+-\d+$/.test(slug) ||
      !categories.has(type) ||
      !['light', 'dark'].includes(theme) ||
      !['0', '1'].includes(tailwind) ||
      !/^\d+$/.test(favorites) ||
      !/^\d+$/.test(views) ||
      url !== 'https://uiverse.io/' + author + '/' + slug
    )
      throw Error('Некорректная строка ' + (i + 2))
    // Two entries lack an author and therefore have no valid permalink.
    if (!author) continue
    const key = author.toLowerCase() + '/' + slug
    if (seen.has(key)) throw Error('Повторная ссылка в строке ' + (i + 2))
    seen.add(key)
    output.push(fields.slice(0, 5).join('\t'))
  }
  if (seen.size !== 4384) throw Error('Неожиданное количество ссылок')
  return Buffer.from(output.join('\n') + '\n')
}

const args = process.argv.slice(2)
if (args.length > 1 || (args.length && args[0] !== '--check'))
  throw Error('node scripts/update-site-index.mjs [--check]')
const [source, license] = await Promise.all([
  download('data/uiverse-components.tsv', sourceHash),
  download('LICENSE', licenseHash),
])
const index = project(source)
for (const [path, data] of [
  ['licenses/opendesign-mcp-MIT.txt', license],
  ['data/site-index.tsv', index],
]) {
  const file = new URL('../' + path, import.meta.url)
  if (!args.length) {
    await mkdir(new URL('.', file), { recursive: true })
    await writeFile(file, data)
  }
  if (!(await readFile(file)).equals(data)) throw Error('Не совпадает файл ' + path)
  console.log(sha(data) + '  ' + path)
}
