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
  log(kind: 'error', text: string): void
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
  for (const scheduler of store.schedulers()) {
    const { id, status, nextRunAt, trigger, jobId } = scheduler
    if (status !== 'active' || nextRunAt === null || nextRunAt >= restartedAt || store.jobEnded(jobId)) continue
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
      if (entry.wake.kind === 'scheduler' && store.jobEnded(entry.wake.jobId)) {
        pending.splice(pending.indexOf(entry), 1)
      } else {
        enqueue(entry)
      }
    }
    const waiting = pendingMissedSchedules(store)
    save()
    resume()
    if (alive() && waiting.some(scheduler => missed.has(scheduler.id))) {
      try {
        await notifyOwner(missedScheduleNotice(waiting, 6))
      } catch (error) {
        log('error', `离线定时通知发送失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}
