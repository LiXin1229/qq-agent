import type { FeedRecord } from '../qq-msg-store/index.js'
import type { PendingWake } from './persistence.js'
import type { EntityStore } from './store.js'
import { nextCronRun } from './cron.js'

interface RecoveryOptions {
  pending: PendingWake[]
  arriving: FeedRecord[]
  store: EntityStore
  now(): number
  alive(): boolean
  idle(): Promise<void>
  enqueue(entry: PendingWake): void
  handle(rec: FeedRecord): void
  historySinceShutdown?: () => FeedRecord[] | Promise<FeedRecord[]>
  log(kind: 'error', text: string): void
  save(): void
  resume(): void
}

export async function recoverAgent(options: RecoveryOptions): Promise<void> {
  const { pending, arriving, store, now, alive, idle, enqueue, handle, historySinceShutdown, log, save, resume } = options
  const due: PendingWake[] = []
  for (const entry of [...pending]) {
    if (entry.started) {
      log('error', `上次执行被中断，结果待确认（${entry.wake.kind}）`)
    } else if (entry.wake.kind === 'scheduler') {
      due.push(entry)
    } else {
      enqueue(entry)
    }
  }
  await idle()
  const history = await historySinceShutdown?.() ?? []
  if (!alive()) return
  for (const rec of history) arriving.push(rec)
  while (arriving.length && alive()) {
    const batch = arriving.splice(0).sort((a, b) => a.at - b.at)
    for (const rec of batch) {
      if (!alive()) break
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
    for (const scheduler of store.schedulers()) {
      if (scheduler.trigger.type === 'cron' && scheduler.nextRunAt !== null && scheduler.nextRunAt < now()) {
        store.updateScheduler(scheduler.id, {
          nextRunAt: nextCronRun(scheduler.trigger.expression, now(), scheduler.trigger.timezone),
        })
      }
    }
    save()
    resume()
  }
}
