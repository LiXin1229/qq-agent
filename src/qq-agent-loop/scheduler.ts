// Luma · 定时唤醒器：盯着 Scheduler 的 nextRunAt，到点把 triggerAction 交给 agent。
//
// 设计要点：
//   - 全局只有一个 setTimeout，每次 tick 后按「最近的 nextRunAt」重新上弦；
//   - 最长等待有上限（默认 60s），系统休眠 / 改时钟后最多一个 tick 内纠正；
//   - 只补触发一次：休眠期间跨过多个 cron 周期，也不连续补跑，避免雪崩；
//   - 定时器 unref，不阻塞宿主进程退出。

import type { EntityStore } from './store.js'
import type { AgentEventKind, Scheduler, WakeCause } from './types.js'
import { nextCronRun } from './cron.js'

/** 单次等待上限：兜底系统休眠 / 时钟调整。 */
const MAX_WAIT_MS = 60_000

/** 定时唤醒器的创建参数。 */
export interface SchedulerRunnerOptions {
  /** 实体仓库（读定时、改 nextRunAt）。 */
  store: EntityStore
  /** 时钟。 */
  now: () => number
  /** 把一次唤醒排进 agent 队列。 */
  dispatch: (wake: WakeCause) => void
  save?: () => void
  /** 活动日志。 */
  log: (kind: AgentEventKind, text: string) => void
}

/** 定时唤醒器。 */
export interface SchedulerRunner {
  /** 开始盯时钟（重复调用无副作用）。 */
  start(): void
  /** 停止盯时钟（reset 时用）。 */
  stop(): void
  /** 立即检查一次到期定时（测试直接调用，不等真实计时器）。 */
  tick(): void
  /** 处理主人对一项离线待补定时的决定。 */
  resolveMissed(scheduler: Scheduler, run: boolean): void
  /**
   * 定时集合被改动后重新上弦。
   * 唤醒过程中的工具（scheduler 创建 / 取消、job 更新）改了实体，
   * 但 timer 只在 start / tick 时上弦，必须在这里补一次，否则新定时永远不触发。
   */
  refresh(): void
}

/**
 * 建一个定时唤醒器。
 * @param options 见 SchedulerRunnerOptions。
 * @returns 唤醒器实例。
 */
export function createSchedulerRunner(options: SchedulerRunnerOptions): SchedulerRunner {
  const { store, now, dispatch, log } = options
  /** 当前挂在时钟上的 timer；没有待触发定时时为 null。 */
  let timer: ReturnType<typeof setTimeout> | null = null
  /** 是否处于运行状态。 */
  let running = false

  /**
   * 按最近的 nextRunAt 重新上弦（最多等 MAX_WAIT_MS）。
   * @returns 无。
   */
  function arm(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (!running) return

    const at = now()
    let next: number | null = null
    for (const scheduler of store.schedulers()) {
      if (scheduler.status !== 'active' || scheduler.nextRunAt === null) continue
      if (next === null || scheduler.nextRunAt < next) next = scheduler.nextRunAt
    }
    if (next === null) return

    const delay = Math.min(Math.max(next - at, 0), MAX_WAIT_MS)
    timer = setTimeout(() => {
      timer = null
      tick()
    }, delay)
    // Node 环境里 unref 掉，避免定时器把宿主进程吊住（浏览器环境没有此方法）
    ;(timer as unknown as { unref?: () => void }).unref?.()
  }

  /** 正常到期和主人批准的补执行共用唤醒和任务账本。 */
  function fire(scheduler: Scheduler, at: number, missedRunAt?: number): void {
    const { id, title, jobId, trigger, triggerAction } = scheduler
    if (scheduler.status !== 'active') return
    const job = jobId ? store.job(jobId) : null
    if (!job || store.jobEnded(job.id)) {
      store.updateScheduler(id, { status: 'ended', nextRunAt: null })
      log('skip', `定时 ${id} ${job ? '关联任务已结束' : '缺少有效的关联任务'}，已关闭，未执行`)
      options.save?.()
      return
    }
    const missed = missedRunAt !== undefined
    const nextRunAt = trigger.type === 'once' ? null : missed ? scheduler.nextRunAt
      : nextCronRun(trigger.expression, at, trigger.timezone)
    store.updateScheduler(id, {
      lastRunAt: at,
      runCount: scheduler.runCount + 1,
      nextRunAt,
      ...(trigger.type === 'once' ? { status: 'ended' as const } : {}),
      ...(missed ? { missedRunAt: null } : {}),
    })

    store.addToolResult(job.id, {
      name: 'scheduler',
      params: { id },
      returns: { ok: true, triggerAction, nextRunAt, ...(missed ? { missedRunAt } : {}) },
      at,
    })
    log('wake', `定时 ${id} ${missed ? '补执行' : '到点'}：${title}（动作：${triggerAction}）`)
    dispatch({ kind: 'scheduler', schedulerId: id, jobId: job.id, triggerAction, ...(scheduler.dshTask ? { firedAt: at } : {}),
      ...(missed ? { missedRunAt } : {}) })
  }

  /**
   * 检查并触发所有到期定时，然后重新上弦。
   * @returns 无。
   */
  function tick(): void {
    const at = now()
    const due = store.schedulers().filter(
      (scheduler) =>
        scheduler.status === 'active' && scheduler.nextRunAt !== null && scheduler.nextRunAt <= at,
    )

    for (const scheduler of due) fire(scheduler, at)

    arm()
  }

  return {
    start() {
      running = true
      arm()
    },

    stop() {
      running = false
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    },

    tick,

    resolveMissed(scheduler, run) {
      if (scheduler.status !== 'active' || scheduler.missedRunAt === undefined) return
      if (run) fire(scheduler, now(), scheduler.missedRunAt)
      else store.updateScheduler(scheduler.id, {
        missedRunAt: null,
        ...(scheduler.trigger.type === 'once' ? { status: 'ended' as const, nextRunAt: null } : {}),
      })
    },

    refresh() {
      arm()
    },
  }
}
