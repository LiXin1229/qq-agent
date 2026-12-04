// Luma · agent-loop 的实体类型（纯类型，编译后不产出代码）。
//
// 三层实体沿用 markdown/qq-agent-loop/方案.md：
//   - Job：一件需要长期推进的事，带 toolExecutionResults 作为「做过什么」的账本；
//   - Subscription：盯消息，命中后把 triggerAction 交给 agent 继续推进；
//   - Scheduler：盯时钟，到点后把 triggerAction 交给 agent 继续推进；
//   - 唤醒来源（WakeCause）：每次跑 loop 都能回答「为什么被叫醒」。

import type { FeedRecord } from '../qq-msg-store/index.js'
import type { DshLocation, DshQuestion, DshTurn } from './dsh-port.js'
import type { GroupFileSource } from './ports.js'

/** 任务状态：缺信息 / 推进中 / 完成 / 停下。 */
export type JobState = 'needs_info' | 'running' | 'done' | 'stopped'

/** Job 账本里的一条工具执行记录。 */
export interface ToolExecutionResult {
  /** 工具名，例如 job / ask / sendMessage。 */
  name: string
  /** 调用参数（原样保存，便于复盘）。 */
  params: Record<string, unknown>
  /** 工具返回值（已脱敏的纯 JSON）。 */
  returns: Record<string, unknown>
  /** 执行时间（ms）。 */
  at: number
}

/** 一件需要长期推进的事。 */
export interface Job {
  /** 任务 id，形如 job-1。 */
  id: string
  /** 本地任务目录的稳定标识，旧任务在第一次保存文件时补齐。 */
  storageId?: string
  /** 一句话名字，给人看的。 */
  name: string
  /** 完整需求描述（master 原话 + 必要解释）。 */
  description: string
  /** 当前进展摘要，给下一轮 AI 快速接上上下文。 */
  abstract: string
  /** 任务状态。 */
  state: JobState
  /** 这个任务上执行过的全部工具调用。 */
  toolExecutionResults: ToolExecutionResult[]
  createdAt: number
  updatedAt: number
  /** 最近一次进入结束状态的时间。 */
  endedAt?: number
  /** 仅 QQ 发起的 DSH 任务有此字段。 */
  dsh?: DshJob
}

export interface DshJob {
  ownerUin: string
  botUin: string
  phase: 'workspace' | 'submitting' | 'running' | 'question' | 'approval' | 'done' | 'failed' | 'stopped' | 'interrupted'
  location?: DshLocation
  sessionId?: string
  turn?: DshTurn
  pendingTask?: string
  result?: string
  /** 已归档的交付物路径，相对于本地任务目录。 */
  artifacts?: string[]
  currentFile?: CurrentDshFile
  inputFiles?: TaskInputFile[]
  /** 自动回传只处理当前 DSH 轮次明确交付的 Word。 */
  wordDelivery?: WordDelivery
  notification?: string
  question?: { callId?: string; questions: DshQuestion[]; subscriptionId?: string }
}

/** 由工作区固定路径发布的当前版本，历史归档继续通过 artifacts 寻址。 */
export interface CurrentDshFile {
  path: string
  status: 'ready' | 'updating' | 'unpublished'
  artifactId?: string
}

export interface TaskInputFile extends GroupFileSource {
  id: string
  at: number
  uid: string
}

export interface WordDelivery {
  status: 'pending' | 'sending' | 'sent' | 'missing' | 'failed' | 'unknown'
  file?: string
  reason?: string
}

/** 订阅的监听范围：会话 + 可选的发送者白名单。 */
export interface WatchScope {
  /** 会话类型。 */
  kind: 'group' | 'private'
  /** 会话 id：'group:123' | 'private:789'。 */
  chatId: string
  /** 监听哪些发送者：null = 不限制（私聊即对方）；[] = 任意人；[uin] = 指定人。 */
  senders: string[] | null
}

/** 订阅触发条件。 */
export type SubscriptionTrigger =
  /** 程序机械判定：关键词包含（keywords 为空表示匹配任意消息）。 */
  | { type: 'keyword'; keywords: string[] }
  /** AI 判定：这条消息是否满足 instruction。 */
  | { type: 'semantic'; instruction: string }
  /** AI 判定：这条消息是否在回答 mid 那条消息（instruction 描述问题）。 */
  | { type: 'reply'; mid: string; instruction: string; planConfirmation?: 'pending' | 'revision' }

/** 一条订阅：盯消息 → 命中后把 triggerAction 交给 agent。 */
export interface Subscription {
  /** 订阅 id，形如 sub-1。 */
  id: string
  /** 一句话标题，进入上下文让 AI 一眼看懂在等什么。 */
  title: string
  /** 关联任务；没有关联时为 null。 */
  jobId: string | null
  /** 监听范围（多个会话取并集）。 */
  scope: WatchScope[]
  /** 触发条件。 */
  trigger: SubscriptionTrigger
  /** 只触发一次？触发后自动 ended。 */
  once: boolean
  /** 命中后交给 agent 的下一步指令。 */
  triggerAction: string
  /** 主人在实时私聊中为本订阅指定的附件投递目标。 */
  attachmentDelivery?: { chatId: string; ownerUin: string; botUin: string; revoked?: boolean }
  /** 主人私聊设置的 DSH 续跑绑定。动作指令沿用 triggerAction。 */
  dshContinue?: { ownerUin: string; botUin: string; revoked?: boolean } & (
    { sessionId: string; location: DshLocation } | { sessionId?: undefined; location?: undefined }
  )
  /** 订阅状态。 */
  status: 'active' | 'ended'
  /** 已触发次数。 */
  triggeredCount: number
  /** 最近一次触发时间（ms）；从未触发为 null。 */
  lastTriggeredAt: number | null
  createdAt: number
  endedAt?: number
}

/** 定时触发条件：一次性时间点 / cron 周期。 */
export type SchedulerTrigger =
  /** 一次性：在 at 这个毫秒时间点唤醒（触发后自动 ended）。 */
  | { type: 'once'; at: number }
  /** 周期：按 5 段 cron 表达式唤醒（分 时 日 月 周，默认按 Asia/Shanghai）。 */
  | { type: 'cron'; expression: string; timezone: string }

/** 一条定时：盯时钟 → 到点后把 triggerAction 交给 agent。 */
export interface Scheduler {
  /** 定时 id，形如 sch-1。 */
  id: string
  /** 一句话标题，进入上下文让 AI 一眼看懂在等什么。 */
  title: string
  /** 关联任务；没有关联时为 null。 */
  jobId: string | null
  /** 触发条件。 */
  trigger: SchedulerTrigger
  /** 到点后交给 agent 的下一步指令。 */
  triggerAction: string
  /** 定时只能把关联任务的附件发到授权会话。 */
  attachmentDelivery?: NonNullable<Subscription['attachmentDelivery']> & {
    subscriptionSource?: { id: string; message: Pick<FeedRecord, 'chatId' | 'mid' | 'at' | 'uid'> }
  }
  /** 主人在实时私聊中授权的工作区任务，与 QQ 交付动作分别保存。 */
  dshTask?: { text: string; ownerUin: string; botUin: string; revoked?: boolean }
  /** 定时状态。 */
  status: 'active' | 'paused' | 'ended'
  /** 程序维护的下一次触发时间（ms）；已结束为 null。 */
  nextRunAt: number | null
  /** 离线期间到期、等待主人决定是否补执行的时间。 */
  missedRunAt?: number
  /** 最近一次触发时间（ms）；从未触发为 null。 */
  lastRunAt: number | null
  /** 已触发次数。 */
  runCount: number
  createdAt: number
  endedAt?: number
}

/** 一次唤醒的来源。 */
export type SubscriptionWake = Extract<SingleWake, { kind: 'judge' | 'subscription' }>
export type WakeCause = SingleWake | { kind: 'batch'; rec: FeedRecord; items: SubscriptionWake[] }
export type OwnerMessage = { rec: FeedRecord; subscriptionIds: string[] }
type SingleWake =
  /** 主人私聊消息：必定唤醒；同一条消息若落在订阅的监听范围里，AI 还要顺手判定。 */
  | ({ kind: 'master'; followups?: OwnerMessage[] } & OwnerMessage)
  /** 有 reply / semantic 订阅落在该会话：唤醒让 AI 判断是否命中。 */
  | { kind: 'judge'; rec: FeedRecord; subscriptionIds: string[] }
  /** keyword 订阅被程序机械命中：带上 triggerAction 直接推进。 */
  | {
      kind: 'subscription'
      rec: FeedRecord
      subscriptionId: string
      jobId: string | null
      triggerAction: string
    }
  /** Scheduler 到点：不带消息，只带 triggerAction 直接推进。 */
  | {
      kind: 'scheduler'
      schedulerId: string
      jobId: string | null
      triggerAction: string
      firedAt?: number
      missedRunAt?: number
    }

/** 活动日志的分类。 */
export type AgentEventKind = 'message' | 'skip' | 'wake' | 'round' | 'tool' | 'error' | 'stop'

/** 一条活动日志（面板「agent 状态」里展示）。 */
export interface AgentEvent {
  /** 自增序号，面板用来做 key。 */
  seq: number
  /** 发生时间（ms）。 */
  at: number
  /** 分类。 */
  kind: AgentEventKind
  /** 一句话说明。 */
  text: string
}

/** 面板轮询拿到的一帧 agent 状态。 */
export interface AgentSnapshot {
  messageWindows?: Record<string, { recommendedSeconds: number; seconds: number; override?: number }>
  /** 队列里还有任务（含正在跑的那个）。 */
  busy: boolean
  /** 待执行任务数。 */
  queue: number
  /** 当前全部任务。 */
  jobs: Job[]
  /** 当前全部订阅。 */
  subscriptions: Subscription[]
  /** 当前全部定时。 */
  schedulers: Scheduler[]
  /** 最近的活动日志（最多 200 条，按时间升序）。 */
  events: AgentEvent[]
}
