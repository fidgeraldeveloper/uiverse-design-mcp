import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export function decision(record) {
  const { schemaVersion, mode, choice } = record ?? {}
  if (
    schemaVersion !== 1 ||
    !['system', 'custom'].includes(mode) ||
    !['user_message', 'host_action'].includes(choice?.source) ||
    choice.approved !== true ||
    typeof choice.evidence !== 'string' ||
    !choice.evidence.trim() ||
    /^(отмена|отменить|нет|cancel|no)[.!?]*$/i.test(choice.evidence.trim()) ||
    typeof choice.at !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(choice.at) ||
    !Number.isFinite(Date.parse(choice.at))
  )
    return { state: 'unconfirmed' }
  const access = ['components', 'design'].includes(choice.access) ? choice.access : undefined
  return { state: 'recorded', mode, access, source: choice.source, at: choice.at, verifyEvidence: true }
}

if (import.meta.main) {
  try {
    const data = await readFile(join(process.argv[2] || '.', '.uiverse', 'project.json'), 'utf8')
    console.log(JSON.stringify(decision(JSON.parse(data))))
  } catch (e) {
    if (e.code === 'ENOENT') console.log(JSON.stringify(decision(null)))
    else {
      console.error('Не удалось прочитать манифест. Сохраните текущий UI и проверьте запись.')
      process.exitCode = 1
    }
  }
}
