import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { createLaunch, type Operation } from './launch.js'
import {
  home,
  useNativeChrome,
  setting,
  withLock,
  lockBusy,
  readJson,
  writeJson,
  StudioError,
  problem,
  type JobContext,
} from './core.js'

type Kind = Operation | 'galaxy' | 'site' | 'design' | 'import'
export type ZipRequest = {
  status: 'awaiting_zip'
  requested_id: string
  login_url: string
  external_session: 'unknown'
  inbox: string
  expires_at: string
}
type AutoRequest = { requested_id?: string; needsLogin: boolean }
type Job = Partial<Omit<ZipRequest, 'status'>> & {
  status?: 'awaiting_zip' | 'awaiting_login'
  job_id: string
  kind: Kind
  state: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
  message: string
  percent: number
  updatedAt: string
  error?: ReturnType<typeof problem>
  result?: unknown
}
const dir = join(home, 'jobs')
const path = (id: string) => {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new StudioError('INVALID_ID', 'Некорректный job_id.')
  return join(dir, id + '.json')
}
const cancelPath = (id: string) => path(id) + '.cancel'
const workers = new Map<string, AbortController>()
export function abortOwnJobs() {
  for (const worker of workers.values()) worker.abort()
}
function clearRequest(job: Job) {
  delete job.status
  delete job.requested_id
  delete job.login_url
  delete job.external_session
  delete job.inbox
  delete job.expires_at
}
async function save(job: Job) {
  if (job.state !== 'running') clearRequest(job)
  job.updatedAt = new Date().toISOString()
  await writeJson(path(job.job_id), job)
}
export async function jobStatus(id: string) {
  let job = await readJson<Job | null>(path(id), null)
  if (!job) throw new StudioError('NOT_FOUND', 'Задание не найдено.')
  if (job.state === 'running' && !workers.has(id) && !(await lockBusy('worker-' + id))) {
    job = await readJson(path(id), job)
    if (job.state === 'running') {
      job.state = 'interrupted'
      job.message =
        'Процесс завершился. Повторите исходную операцию для продолжения с последнего проверенного кеша.'
      await save(job)
    }
  }
  return job
}
export async function activeJobs() {
  const running: Job[] = []
  for (const name of await readdir(dir)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue
    const job = await jobStatus(name.slice(0, -5))
    if (job.state === 'running') running.push(job)
  }
  return running
}
export async function cancelJob(id: string) {
  const job = await jobStatus(id)
  if (job.state !== 'running') return job
  await writeFile(cancelPath(id), 'cancel', { mode: 0o600 })
  workers.get(id)?.abort()
  return { ...job, cancellationRequested: true }
}
export async function stopPrivateJobs() {
  const jobs = (await activeJobs()).filter((j) => ['login', 'download', 'verify'].includes(j.kind))
  await Promise.all(jobs.map((j) => cancelJob(j.job_id)))
  for (const job of jobs) {
    for (let i = 0; i < 100; i++) {
      if ((await jobStatus(job.job_id)).state !== 'running') break
      if (i === 99)
        throw new StudioError(
          'PROFILE_BUSY',
          'Браузер ещё завершает операцию.',
          true,
          'Повторите logout через несколько секунд.',
        )
      await delay(100)
    }
  }
}
export async function startJob(
  kind: Kind,
  run: (ctx: JobContext) => Promise<unknown>,
  request?: ZipRequest | AutoRequest,
): Promise<Job> {
  const id = randomUUID()
  const auto = request && 'needsLogin' in request ? request : undefined
  const manual = request && 'status' in request ? request : undefined
  const job: Job = {
    job_id: id,
    kind,
    state: 'running',
    ...manual,
    message: manual
      ? 'Войдите на сайте в любом браузере. Сохраните один ZIP выбранной системы в указанную папку.'
      : kind === 'login'
        ? 'login_pending'
        : 'Запуск',
    percent: 0,
    updatedAt: '',
  }
  const controller = new AbortController()
  const { signal } = controller
  const check = () => {
    if (existsSync(cancelPath(id))) controller.abort()
  }
  const ready = Promise.withResolvers<Job>()
  const worker = async () => {
    workers.set(id, controller)
    const timer = setInterval(check, 300)
    let launched = false
    const requestLogin = async () => {
      if (!auto || launched) return
      check()
      signal.throwIfAborted()
      const launch = await createLaunch({
        signal,
        timeoutMs: setting('UIVERSE_LINK_MS', 300000, 5000, 1800000),
      })
      try {
        job.status = 'awaiting_login'
        job.requested_id = auto.requested_id
        job.login_url = launch.login_url
        job.expires_at = launch.expires_at
        const purpose =
          kind === 'download'
            ? 'Вход нужен для скачивания комплекта «' + auto.requested_id + '». Покупок не будет.'
            : kind === 'verify'
              ? 'Вход нужен для проверки доступа к комплекту «' + auto.requested_id + '» без скачивания.'
              : 'Подтвердите вход в Uiverse Design.'
        job.message =
          purpose +
          ' Ссылка на 127.0.0.1 запускает отдельное окно с uiverse.io на этом компьютере. Входите только на сайте Uiverse или у выбранного провайдера.' +
          (useNativeChrome ? ' После входа закройте отдельное окно Chrome, чтобы продолжить.' : '')
        await save(job)
        ready.resolve({ ...job })
        await launch.started
        check()
        signal.throwIfAborted()
        launched = true
      } finally {
        if (!launched) launch.close()
        clearRequest(job)
      }
      job.message = 'Открываю Uiverse в отдельном профиле Studio.'
      await save(job)
    }
    try {
      if (auto?.needsLogin) await requestLogin()
      else {
        await save(job)
        ready.resolve({ ...job })
      }
      check()
      signal.throwIfAborted()
      const result = await run({
        signal,
        requestLogin: auto ? requestLogin : undefined,
        progress: async (message, percent) => {
          check()
          signal.throwIfAborted()
          if (job.status === 'awaiting_zip') clearRequest(job)
          job.message = message.slice(0, 320)
          job.percent = Math.max(0, Math.min(100, Math.trunc(percent)))
          await save(job)
        },
      })
      job.result = result
      job.state = 'succeeded'
      job.percent = 100
      job.message = 'Готово'
    } catch (error) {
      if (signal.aborted) {
        job.state = 'cancelled'
        job.message = 'Отменено'
      } else {
        job.state = 'failed'
        job.error = problem(error)
        job.message = job.error.message
      }
    } finally {
      clearInterval(timer)
      workers.delete(id)
      await save(job)
      ready.resolve({ ...job })
      await rm(cancelPath(id), { force: true })
    }
  }
  const locked = () => withLock('worker-' + id, worker)
  const task = ['login', 'download', 'verify'].includes(kind) ? withLock('account-job', locked) : locked()
  void task.catch((e) => ready.reject(e))
  return ready.promise
}
export async function waitJob(id: string, onUpdate?: (job: Job) => void) {
  let previous = ''
  for (;;) {
    const job = await jobStatus(id)
    if (previous !== job.updatedAt) {
      onUpdate?.(job)
      previous = job.updatedAt
    }
    if (job.state !== 'running') return job
    await delay(500)
  }
}
