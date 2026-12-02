import type { FeedRecord } from '../qq-msg-store/index.js'
import { nextCronRun } from './cron.js'
import { missedScheduleNotice, pendingMissedSchedules } from './missed-schedules.js'
import type { PendingWake } from './persistence.js'
import type { EntityStore } from './store.js'

interface RecoveryOptions {
  pending: PendingWake[]
  arriving: FeedRecord[]
  store: EntityStore
  restartedAt: number
  alive(): boolean
  idle(): Promise<void>
  enqueue(entry: PendingWake): void
  handle(rec: FeedRecord): void
  historySinceShutdown?: () => FeedRecord[] | Promise<FeedRecord[]>
  log(kind: 'error' | 'skip', text: string): void
  notifyOwner(text: string): Promise<void>
  save(): void
  resume(): void
}

/** 恢复已有唤醒和定时，并汇报启动前到期的定时。 */
export async function recoverAgent(options: RecoveryOptions): Promise<void> {
  const {
    pending, arriving, store, restartedAt, alive, idle, enqueue, handle, historySinceShutdown, log,
    notifyOwner, save, resume,
  } = options
  const missed = new Set<string>()
  const paused: string[] = []
  const schedulers = store.schedulers()
  const unbound = new Set(schedulers.filter(item => item.status === 'active' &&
    (!item.jobId || !store.job(item.jobId))).map(item => item.id))
  const recordedJobs = new Map<string, Set<string>>()
  if (unbound.size) {
    for (const job of store.jobs()) {
      for (const result of job.toolExecutionResults) {
        const id = result.returns.id
        if (result.name !== 'scheduler' || result.params.id || result.returns.ok !== true ||
            typeof id !== 'string' || !unbound.has(id)) continue
        const ids = recordedJobs.get(id) ?? new Set<string>()
        ids.add(job.id)
        recordedJobs.set(id, ids)
      }
    }
  }
  for (const scheduler of schedulers) {
    const { id, status, nextRunAt, trigger, jobId } = scheduler
    if (status !== 'active') continue
    if (jobId && store.job(jobId)) {
      if (store.jobEnded(jobId)) {
        store.updateScheduler(id, { status: 'ended', nextRunAt: null })
        log('skip', `定时 ${id} 的关联任务已结束，已关闭`)
        continue
      }
    } else {
      const candidates = recordedJobs.get(id)
      const candidate = candidates?.size === 1 ? [...candidates][0] : undefined
      if (!candidate || store.jobEnded(candidate)) {
        store.updateScheduler(id, { status: 'paused', nextRunAt: null })
        paused.push(`${id} ${scheduler.title}`)
        log('skip', `定时 ${id} 无法确认关联任务，已暂停`)
        continue
      }
      store.updateScheduler(id, { jobId: candidate })
    }
    if (nextRunAt === null || nextRunAt >= restartedAt) continue
    store.updateScheduler(id, {
      missedRunAt: nextRunAt,
      nextRunAt: trigger.type === 'cron' ? nextCronRun(trigger.expression, restartedAt, trigger.timezone) : null,
    })
    missed.add(id)
  }
  const due: PendingWake[] = []
  for (const entry of [...pending]) {
    // 由 DSH 队列恢复，已提交的轮次先由宿主按请求 ID 查结果。
    if (entry.dshSubscription) continue
    if (entry.dshCall && !entry.dshCall.returns) continue
    if (entry.started) {
      log('error', `上次执行被中断，结果待确认（${entry.wake.kind}）`)
    } else if (entry.wake.kind === 'scheduler') {
      due.push(entry)
    } else {
      enqueue(entry)
    }
  }
  await idle()
  if (!alive()) return
  const history = await historySinceShutdown?.() ?? []
  if (!alive()) return
  for (const rec of history) arriving.push(rec)
  while (arriving.length && alive()) {
    arriving.sort((a, b) => a.at - b.at)
    const count = arriving.length
    for (let index = 0; index < count && alive(); index++) {
      const rec = arriving.shift()!
      handle(rec)
      await idle()
    }
  }
  if (alive()) {
    for (const entry of due) {
      if (entry.wake.kind === 'scheduler') {
        const scheduler = store.scheduler(entry.wake.schedulerId)
        const jobId = scheduler?.jobId
        if (!jobId || store.jobEnded(jobId) || scheduler.status === 'paused') {
          log('skip', `定时 ${entry.wake.schedulerId} 缺少有效的关联任务，已跳过`)
          pending.splice(pending.indexOf(entry), 1)
          continue
        }
        if (!entry.dshCall && entry.wake.jobId !== jobId) {
          entry.wake.jobId = jobId
          if (entry.resume) entry.resume.jobId = jobId
        }
      }
      enqueue(entry)
    }
    const waiting = pendingMissedSchedules(store)
    save()
    resume()
    if (alive() && paused.length) {
      try {
        const summary = paused.slice(0, 6).join('\n')
        await notifyOwner(`${paused.length} 项旧定时因无法确认关联任务已暂停。请指定任务和执行时间后重新安排。\n${summary}`)
      } catch (error) {
        log('error', `旧定时暂停通知发送失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (alive() && waiting.some(scheduler => missed.has(scheduler.id))) {
      try {
        await notifyOwner(missedScheduleNotice(waiting, 6))
      } catch (error) {
        log('error', `离线定时通知发送失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}
