import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { existsSync, writeJson } from '../core/store.js'
import { formatZoned } from './cron.js'
import type { ToolSchema } from './llm.js'
import { isJobTerminal, type EntityStore, type StoredEntities } from './store.js'
import type { Job, Scheduler, Subscription, TaskInputFile } from './types.js'

const RETENTION_MS = 72 * 60 * 60 * 1000
type Account = { ownerUin: string; botUin: string }
export type ArchivedJob = {
  kind: 'job'
  id: string
  title: string
  endedAt: number
  status: 'done' | 'stopped'
  summary: string
  storageId?: string
  dsh?: Account & { artifacts?: string[]; inputFiles?: TaskInputFile[] }
}
type ArchivedRecord = ArchivedJob | {
  kind: 'subscription' | 'scheduler'
  id: string
  title: string
  endedAt: number
  status: 'ended'
  jobId: string | null
  dsh?: Account
}

export const queryHistoryTool: ToolSchema = {
  name: 'queryHistory',
  description: '查询较早结束的任务、订阅和定时。先按时间或关键词缩小范围；用 nextOffset 翻页。历史任务要重做时新建任务。',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['job', 'subscription', 'scheduler'] },
      id: { type: 'string', description: '已知的任务、订阅或定时编号' },
      keyword: { type: 'string', description: '匹配标题或任务摘要' },
      fromTime: { type: 'string', description: '结束时间下限（含），ISO 8601，带时区' },
      beforeTime: { type: 'string', description: '结束时间上限（不含），ISO 8601，带时区' },
      offset: { type: 'integer', minimum: 0 },
    },
    additionalProperties: false,
  },
}

export const archiveJobsTool: ToolSchema = {
  name: 'archiveJobs',
  description: '应主人明确要求，立即归档已结束的任务。指定某项时只传 jobId；主人只说「归档」或要求全部归档时传 all: true。任务名称有歧义时先向主人确认。',
  parameters: {
    type: 'object',
    properties: {
      jobId: { type: 'string', description: '指定的任务 ID，例如 job-3。' },
      all: { type: 'boolean', enum: [true], description: '归档全部已结束的任务。' },
    },
    additionalProperties: false,
  },
}

function short(text: string, limit: number): string {
  const line = text.trim().replace(/\s+/g, ' ')
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

function account(job: Job | null): Account | undefined {
  return job?.dsh && { ownerUin: job.dsh.ownerUin, botUin: job.dsh.botUin }
}

function visibleTo(binding: Account | undefined, owner: Account): boolean {
  return !binding || (binding.ownerUin === owner.ownerUin && binding.botUin === owner.botUin)
}

function summarizeJob(job: Job, endedAt: number): ArchivedJob {
  const binding = account(job)
  const artifacts = job.dsh?.artifacts
  const inputFiles = job.dsh?.inputFiles
  return { kind: 'job', id: job.id, title: short(job.name, 120),
    endedAt, status: job.state === 'done' ? 'done' : 'stopped',
    summary: short(job.abstract || job.dsh?.result || job.description || '', 500),
    ...(binding ? { dsh: { ...binding, artifacts, ...(inputFiles?.length ? { inputFiles } : {}) },
      storageId: artifacts?.length || inputFiles?.length ? job.storageId : undefined } : {}),
  }
}

function summarizeAutomation(item: Subscription | Scheduler, endedAt: number, job: Job | null): ArchivedRecord {
  const binding = account(job)
  return { kind: 'scope' in item ? 'subscription' : 'scheduler', id: item.id, title: short(item.title, 120),
    endedAt, status: 'ended', jobId: item.jobId, ...(binding ? { dsh: binding } : {}) }
}

export function openArchive(stateFile: string | undefined, store: EntityStore) {
  const file = stateFile && `${stateFile.slice(0, stateFile.length - extname(stateFile).length)}-archive.json`
  function read(): ArchivedRecord[] {
    if (!file || !existsSync(file)) return []
    const records: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(records)) throw new Error('历史记录格式无效')
    return records
  }

  function moveToArchive(selectJob: (job: Job, endedAt: number) => boolean, automationCutoff: number,
    protectedIds: ReadonlySet<string>, save: (entities: StoredEntities) => void): number {
    if (!file) return 0
    const current = store.entities()
    const records: ArchivedRecord[] = []
    const jobs = current.jobs.filter(job => {
      if (!isJobTerminal(job.state) || job.endedAt === undefined || protectedIds.has(job.id) || !selectJob(job, job.endedAt)) return true
      records.push(summarizeJob(job, job.endedAt))
      return false
    })
    const archivedJobs = new Set(records.map(record => record.id))
    const jobsById = new Map(current.jobs.map(job => [job.id, job]))
    function keep(item: Subscription | Scheduler): boolean {
      const job = item.jobId ? jobsById.get(item.jobId) ?? null : null
      const withJob = job && archivedJobs.has(job.id)
      if (item.status !== 'ended' || item.endedAt === undefined || protectedIds.has(item.id) ||
          (!withJob && item.endedAt > automationCutoff)) return true
      if (job?.dsh?.question?.subscriptionId !== item.id) {
        records.push(summarizeAutomation(item, item.endedAt, job))
      }
      return false
    }
    const subscriptions = current.subscriptions.filter(keep)
    const schedulers = current.schedulers.filter(keep)
    if (jobs.length === current.jobs.length && subscriptions.length === current.subscriptions.length &&
        schedulers.length === current.schedulers.length) return 0
    if (records.length) {
      // 先提交冷区。若热区写入失败，下次按 ID 覆盖同一条归档。
      const merged = new Map(read().map(record => [record.id, record]))
      for (const record of records) merged.set(record.id, record)
      writeJson(file, [...merged.values()])
    }
    const remaining = { ...current, jobs, subscriptions, schedulers }
    save(remaining)
    store.replaceEntities(remaining)
    return archivedJobs.size
  }

  function archivedJob(id: string): ArchivedJob | undefined {
    if (store.job(id)) return undefined
    return read().find((record): record is ArchivedJob => record.kind === 'job' && record.id === id)
  }

  return {
    archiveDue(now: number, protectedIds: ReadonlySet<string>, save: (entities: StoredEntities) => void): void {
      const cutoff = now - RETENTION_MS
      moveToArchive((_, endedAt) => endedAt <= cutoff, cutoff, protectedIds, save)
    },

    archiveJobs(args: Record<string, unknown>, owner: Account, protectedIds: ReadonlySet<string>,
      save: (entities: StoredEntities) => void): Record<string, unknown> {
      if (!file) return { ok: false, error: '任务归档不可用' }
      const jobId = typeof args.jobId === 'string' ? args.jobId.trim() : undefined
      if (Object.keys(args).length !== 1 || (!jobId && args.all !== true)) {
        return { ok: false, error: '请提供任务 ID，或传 all: true 归档全部已结束任务' }
      }
      if (jobId) {
        const job = store.job(jobId)
        if (!job || !visibleTo(account(job), owner)) {
          const previous = archivedJob(jobId)
          if (previous && visibleTo(previous.dsh, owner)) return { ok: true, jobId, archivedCount: 0, alreadyArchived: true }
          return { ok: false, error: `找不到任务 ${jobId}` }
        }
        if (!isJobTerminal(job.state)) return { ok: false, error: `任务 ${jobId} 尚未结束` }
        if (protectedIds.has(jobId)) return { ok: false, error: `任务 ${jobId} 仍有待处理的操作，请稍后再归档` }
      }
      const matches = (job: Job) => (!jobId || job.id === jobId) && visibleTo(account(job), owner)
      const pendingCount = store.jobs().filter(job => isJobTerminal(job.state) && matches(job) && protectedIds.has(job.id)).length
      const archivedCount = moveToArchive(matches, -Infinity, protectedIds, save)
      return { ok: true, archivedCount, ...(jobId ? { jobId } : {}), ...(pendingCount ? { pendingCount } : {}) }
    },

    job: archivedJob,

    query(args: Record<string, unknown>, owner: Account): Record<string, unknown> {
      const { id, kind } = args
      const keyword = typeof args.keyword === 'string' ? args.keyword.trim().toLowerCase() : ''
      const from = typeof args.fromTime === 'string' ? Date.parse(args.fromTime) : -Infinity
      const before = typeof args.beforeTime === 'string' ? Date.parse(args.beforeTime) : Infinity
      if (Number.isNaN(from) || Number.isNaN(before) || from >= before) return { ok: false, error: '请检查查询时间范围' }
      const offset = typeof args.offset === 'number' && Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
      const { jobs, subscriptions, schedulers } = store.entities()
      const hotIds = new Set([...jobs, ...subscriptions, ...schedulers].map(item => item.id))
      const recent: ArchivedRecord[] = []
      for (const job of jobs) {
        if (job.endedAt !== undefined && isJobTerminal(job.state)) recent.push(summarizeJob(job, job.endedAt))
      }
      const jobsById = new Map(jobs.map(job => [job.id, job]))
      for (const item of [...subscriptions, ...schedulers]) {
        const job = item.jobId ? jobsById.get(item.jobId) ?? null : null
        if (item.endedAt !== undefined && item.status === 'ended' && job?.dsh?.question?.subscriptionId !== item.id) {
          recent.push(summarizeAutomation(item, item.endedAt, job))
        }
      }
      const records = [...recent, ...read().filter(record => !hotIds.has(record.id))]
      const matches = records.filter(record =>
        visibleTo(record.dsh, owner) &&
        (!id || record.id === id) && (!kind || record.kind === kind) &&
        record.endedAt >= from && record.endedAt < before &&
        (record.title + '\n' + (record.kind === 'job' ? record.summary : '')).toLowerCase().includes(keyword))
      matches.sort((a, b) => b.endedAt - a.endedAt || b.id.localeCompare(a.id, 'en', { numeric: true }))
      const page = matches.slice(offset, offset + 10).map(record => ({
        kind: record.kind, id: record.id, title: record.title, endedAtLocal: formatZoned(record.endedAt), status: record.status,
        ...(record.kind === 'job' ? { summary: record.summary, fileCount: record.dsh?.artifacts?.length ?? 0 } : { jobId: record.jobId }),
      }))
      return { ok: true, records: page, ...(offset + page.length < matches.length ? { nextOffset: offset + page.length } : {}) }
    },

    reset(): void {
      if (file && existsSync(file)) writeJson(file, [])
    },
    available: Boolean(file),
  }
}
