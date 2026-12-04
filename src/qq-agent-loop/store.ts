// Luma · agent-loop 的实体仓库：Job / Subscription / Scheduler 的增删改查。
//
// 只做内存态。mock-qq 世界里的一切（含消息）都是内存态，重启即清空，
// 这样调试面板的行为可预测；接真实网关时再按同一接口换持久化实现。

import type { Job, JobState, Scheduler, Subscription, ToolExecutionResult } from './types.js'

/** 新建 Job 的入参。 */
export interface CreateJobInput {
  /** 名字；不传时用「未命名任务」。 */
  name?: string
  /** 完整需求描述。 */
  description?: string
  /** 当前进展摘要。 */
  abstract?: string
  /** 初始状态；默认 needs_info。 */
  state?: JobState
}

/** 更新 Job 的入参：只改传进来的字段。 */
export interface UpdateJobInput {
  name?: string
  description?: string
  abstract?: string
  state?: JobState
}

/** 任务结束时被级联关闭的子实体 id。 */
export interface ClosedEntities {
  /** 被关闭的订阅 id。 */
  subscriptions: string[]
  /** 被关闭的定时 id。 */
  schedulers: string[]
}

/** 更新任务的结果：任务本身 + 本次级联关闭的子实体。 */
export interface UpdateJobResult {
  /** 更新后的任务。 */
  job: Job
  /** 本次被级联关闭的子实体（仅「活跃 → 终态」那一次非空）。 */
  closed: ClosedEntities
}

/**
 * 任务状态是否已结束（done / stopped）。
 * @param state 任务状态。
 * @returns 已结束返回 true。
 */
export function isJobTerminal(state: JobState): boolean {
  return state === 'done' || state === 'stopped'
}

/** 新建 Subscription 的入参。 */
export interface CreateSubscriptionInput {
  title: string
  jobId: string | null
  scope: Subscription['scope']
  trigger: Subscription['trigger']
  once: boolean
  triggerAction: string
  dshContinue?: Subscription['dshContinue']
  attachmentDelivery?: Subscription['attachmentDelivery']
}

/** 新建 Scheduler 的入参（nextRunAt 由调用方算好）。 */
export interface CreateSchedulerInput {
  title: string
  jobId: string
  trigger: Scheduler['trigger']
  triggerAction: string
  nextRunAt: number | null
  attachmentDelivery?: Scheduler['attachmentDelivery']
  dshTask?: Scheduler['dshTask']
}

/** 更新 Scheduler 的入参：只改传进来的字段。 */
export interface UpdateSchedulerInput {
  jobId?: string
  status?: Scheduler['status']
  nextRunAt?: number | null
  missedRunAt?: number | null
  lastRunAt?: number | null
  runCount?: number
}

/** 实体仓库：agent-loop 内唯一能改 Job / Subscription / Scheduler 的地方。 */
export interface EntityStore {
  /** 全部任务（按创建顺序）。 */
  jobs(): Job[]
  /** 按 id 取任务；不存在返回 null。 */
  job(id: string): Job | null
  /** 新建任务。 */
  createJob(input: CreateJobInput): Job
  /** 更新任务；不存在返回 null。任务转入 done/stopped 时会级联关闭其订阅与定时。 */
  updateJob(id: string, patch: UpdateJobInput): UpdateJobResult | null
  /** 关联任务是否已结束（done / stopped 或任务不存在）；jobId 为 null 时返回 false。 */
  jobEnded(jobId: string | null): boolean
  /** 往任务的账本里追加一条工具执行记录；任务不存在时静默忽略。 */
  addToolResult(jobId: string, result: ToolExecutionResult): void
  /** 全部订阅（按创建顺序）。 */
  subscriptions(): Subscription[]
  /** 按 id 取订阅；不存在返回 null。 */
  subscription(id: string): Subscription | null
  /** 新建订阅。 */
  createSubscription(input: CreateSubscriptionInput): Subscription
  /** 更新订阅；不存在返回 null。 */
  updateSubscription(id: string, patch: Partial<Pick<Subscription, 'status' | 'triggeredCount' | 'lastTriggeredAt'>>): Subscription | null
  /** 全部定时（按创建顺序）。 */
  schedulers(): Scheduler[]
  /** 按 id 取定时；不存在返回 null。 */
  scheduler(id: string): Scheduler | null
  /** 新建定时。 */
  createScheduler(input: CreateSchedulerInput): Scheduler
  /** 更新定时；不存在返回 null。 */
  updateScheduler(id: string, patch: UpdateSchedulerInput): Scheduler | null
  entities(): StoredEntities
  replaceEntities(entities: StoredEntities): void
  /** 清空全部实体（面板「重置模拟」用）。 */
  reset(): void
}

/**
 * 建一个内存态实体仓库。
 * @param now 时钟（测试可注入假时钟）。
 * @returns 仓库实例。
 */
export interface StoredEntities {
  jobs: Job[]
  subscriptions: Subscription[]
  schedulers: Scheduler[]
  sequences?: { job: number; subscription: number; scheduler: number }
}

function normalizeWatchScope(scope: Subscription['scope'][number]): Subscription['scope'][number] {
  if ((scope.kind === 'private' || scope.kind === 'group') && /^[1-9]\d{0,14}$/.test(scope.chatId)) {
    return { ...scope, chatId: `${scope.kind}:${scope.chatId}` }
  }
  return scope
}

export function createStore(now: () => number, initial?: StoredEntities, legacyEndedAt = now()): EntityStore {
  /** 全部任务，保持创建顺序。 */
  let jobList: Job[] = initial?.jobs ?? []
  /** 全部订阅，保持创建顺序。 */
  let subscriptionList: Subscription[] = initial?.subscriptions?.map((subscription) => ({
    ...subscription,
    scope: subscription.scope.map(normalizeWatchScope),
  })) ?? []
  /** 全部定时，保持创建顺序。 */
  let schedulerList: Scheduler[] = initial?.schedulers ?? []
  for (const job of jobList) {
    if (isJobTerminal(job.state)) job.endedAt ??= job.updatedAt
  }
  for (const item of [...subscriptionList, ...schedulerList]) {
    if (item.status === 'ended') item.endedAt ??= legacyEndedAt
  }
  /** job 的自增序号。 */
  let jobSeq = jobList.reduce((max, item) => Math.max(max, Number(item.id.split('-')[1])), initial?.sequences?.job ?? 0)
  /** subscription 的自增序号。 */
  let subscriptionSeq = subscriptionList.reduce((max, item) => Math.max(max, Number(item.id.split('-')[1])), initial?.sequences?.subscription ?? 0)
  /** scheduler 的自增序号。 */
  let schedulerSeq = schedulerList.reduce((max, item) => Math.max(max, Number(item.id.split('-')[1])), initial?.sequences?.scheduler ?? 0)

  return {
    jobs() {
      return jobList
    },

    job(id) {
      return jobList.find((job) => job.id === id) ?? null
    },

    createJob(input) {
      const at = now()
      const job: Job = {
        id: `job-${++jobSeq}`,
        name: input.name?.trim() || '未命名任务',
        description: input.description ?? '',
        abstract: input.abstract ?? '',
        state: input.state ?? 'needs_info',
        toolExecutionResults: [],
        createdAt: at,
        updatedAt: at,
      }
      if (isJobTerminal(job.state)) job.endedAt = at
      jobList.push(job)
      return job
    },

    updateJob(id, patch) {
      const job = jobList.find((item) => item.id === id)
      if (!job) return null
      // 记录迁移前的状态：只有「活跃 → 终态」那一次才级联，重复置终态不会重复关子实体
      const wasTerminal = isJobTerminal(job.state)
      if (patch.name !== undefined) job.name = patch.name.trim() || job.name
      if (patch.description !== undefined) job.description = patch.description
      if (patch.abstract !== undefined) job.abstract = patch.abstract
      if (patch.state !== undefined) job.state = patch.state
      job.updatedAt = now()

      const closed: ClosedEntities = { subscriptions: [], schedulers: [] }
      if (!wasTerminal && isJobTerminal(job.state)) {
        job.endedAt = job.updatedAt
        // 任务结束：该任务名下的活跃订阅与定时一并关闭（定时还要清掉 nextRunAt，避免继续上弦）
        for (const subscription of subscriptionList) {
          if (subscription.jobId !== id || subscription.status !== 'active') continue
          subscription.status = 'ended'
          subscription.endedAt = job.endedAt
          closed.subscriptions.push(subscription.id)
        }
        for (const scheduler of schedulerList) {
          if (scheduler.jobId !== id || scheduler.status !== 'active') continue
          scheduler.status = 'ended'
          scheduler.endedAt = job.endedAt
          scheduler.nextRunAt = null
          delete scheduler.missedRunAt
          closed.schedulers.push(scheduler.id)
        }
      }
      if (!isJobTerminal(job.state)) delete job.endedAt
      return { job, closed }
    },

    jobEnded(jobId) {
      if (!jobId) return false
      const job = jobList.find((item) => item.id === jobId)
      // 任务已被回收（不存在）也按已结束处理，防止孤儿实体一直触发
      return job === undefined || isJobTerminal(job.state)
    },

    addToolResult(jobId, result) {
      const job = jobList.find((item) => item.id === jobId)
      if (!job) return
      job.toolExecutionResults.push(result)
      job.updatedAt = now()
    },

    subscriptions() {
      return subscriptionList
    },

    subscription(id) {
      return subscriptionList.find((item) => item.id === id) ?? null
    },

    createSubscription(input) {
      const subscription: Subscription = {
        id: `sub-${++subscriptionSeq}`,
        title: input.title,
        jobId: input.jobId,
        scope: input.scope.map(normalizeWatchScope),
        trigger: input.trigger,
        once: input.once,
        triggerAction: input.triggerAction,
        ...(input.dshContinue ? { dshContinue: input.dshContinue } : {}),
        ...(input.attachmentDelivery ? { attachmentDelivery: input.attachmentDelivery } : {}),
        status: 'active',
        triggeredCount: 0,
        lastTriggeredAt: null,
        createdAt: now(),
      }
      subscriptionList.push(subscription)
      return subscription
    },

    updateSubscription(id, patch) {
      const subscription = subscriptionList.find((item) => item.id === id)
      if (!subscription) return null
      if (patch.status === 'ended' && subscription.status !== 'ended') subscription.endedAt = now()
      if (patch.status === 'active') delete subscription.endedAt
      if (patch.status !== undefined) subscription.status = patch.status
      if (patch.triggeredCount !== undefined) subscription.triggeredCount = patch.triggeredCount
      if (patch.lastTriggeredAt !== undefined) subscription.lastTriggeredAt = patch.lastTriggeredAt
      return subscription
    },

    schedulers() {
      return schedulerList
    },

    scheduler(id) {
      return schedulerList.find((item) => item.id === id) ?? null
    },

    createScheduler(input) {
      const job = jobList.find(item => item.id === input.jobId)
      if (!job || isJobTerminal(job.state)) throw new Error('定时必须关联实际存在且未结束的任务')
      const scheduler: Scheduler = {
        id: `sch-${++schedulerSeq}`,
        title: input.title,
        jobId: input.jobId,
        trigger: input.trigger,
        triggerAction: input.triggerAction,
        status: 'active',
        nextRunAt: input.nextRunAt,
        ...(input.attachmentDelivery ? { attachmentDelivery: input.attachmentDelivery } : {}),
        ...(input.dshTask ? { dshTask: input.dshTask } : {}),
        lastRunAt: null,
        runCount: 0,
        createdAt: now(),
      }
      schedulerList.push(scheduler)
      return scheduler
    },

    updateScheduler(id, patch) {
      const scheduler = schedulerList.find((item) => item.id === id)
      if (!scheduler) return null
      if (patch.jobId !== undefined || patch.status === 'active') {
        const job = jobList.find(item => item.id === (patch.jobId ?? scheduler.jobId))
        if (!job || isJobTerminal(job.state)) throw new Error('定时必须关联实际存在且未结束的任务')
        scheduler.jobId = job.id
      }
      if (patch.status === 'ended' && scheduler.status !== 'ended') scheduler.endedAt = now()
      if (patch.status === 'active') delete scheduler.endedAt
      if (patch.status !== undefined) scheduler.status = patch.status
      if (patch.nextRunAt !== undefined) scheduler.nextRunAt = patch.nextRunAt
      if (patch.status === 'ended' || patch.status === 'paused' || patch.missedRunAt === null) delete scheduler.missedRunAt
      else if (patch.missedRunAt !== undefined) scheduler.missedRunAt = patch.missedRunAt
      if (patch.lastRunAt !== undefined) scheduler.lastRunAt = patch.lastRunAt
      if (patch.runCount !== undefined) scheduler.runCount = patch.runCount
      return scheduler
    },

    entities() {
      return { jobs: jobList, subscriptions: subscriptionList, schedulers: schedulerList,
        sequences: { job: jobSeq, subscription: subscriptionSeq, scheduler: schedulerSeq } }
    },

    replaceEntities({ jobs, subscriptions, schedulers }) {
      jobList = jobs
      subscriptionList = subscriptions
      schedulerList = schedulers
    },

    reset() {
      jobList = []
      subscriptionList = []
      schedulerList = []
      jobSeq = 0
      subscriptionSeq = 0
      schedulerSeq = 0
    },
  }
}
