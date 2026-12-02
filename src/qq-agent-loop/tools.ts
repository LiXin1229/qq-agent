// Luma · agent-loop 的工具集。
//
// 模型只能通过这里的工具改变世界：查会话 / 查消息 / 建任务 / 发消息 / 问主人 /
// 建订阅 / 触发订阅 / 建定时。每个工具都返回纯 JSON，loop 会把它记进当前 Job 的账本。
// 参数校验失败不抛异常，统一返回 { ok:false, error }，让模型自己改正。

import type { ChatProvider, Contact, SendTarget } from './ports.js'
import type { EntityStore } from './store.js'
import type { ToolSchema } from './llm.js'
import type { Job, JobState, Scheduler, SchedulerTrigger, Subscription, SubscriptionTrigger, WatchScope } from './types.js'
import type { ArchivedJob } from './archive.js'
import { DEFAULT_TIMEZONE, formatZoned, isValidTimeZone, nextCronRun, parseCron } from './cron.js'
import { CHAT_ID, GROUP_CHAT_ID, queryTime } from './tool-validation.js'
import { deliverAttachments, type Attachment, type AttachmentDeliveries } from './outgoing-attachments.js'
import type { TaskFiles } from './task-files.js'

/** 一次工具执行的环境。 */
export interface ToolRuntime {
  /** QQ 抽象（发消息 / 查会话 / 读历史）。 */
  provider: ChatProvider
  offlineSubscription?: boolean
  canRead?: (chatId: string) => boolean
  canWrite?: (chatId: string) => boolean
  signal?: AbortSignal
  files?: TaskFiles
  archivedJob?: (id: string) => ArchivedJob | undefined
  filePlanBlocked?: (jobId: string) => boolean
  currentFileBusy?: (jobId: string) => boolean
  canDeliverAttachment?: (target: SendTarget, attachment: Attachment) => boolean
  taskAttachmentDelivery?: (jobId: string, chatId?: string) => Scheduler['attachmentDelivery']
  canTriggerAttachmentSubscription?: (subscriptionId: string, messageId: unknown) => boolean
  attachmentDeliveries?: AttachmentDeliveries
  sentTexts?: Map<string, string>
  /** 实体仓库（任务 / 订阅）。 */
  store: EntityStore
  /** 时钟。 */
  now: () => number
  /** 当前唤醒关联的任务；工具没指定 jobId 时用它归账。 */
  jobId: string | null
  /** 当前唤醒所在会话；工具参数缺省时兜底。 */
  chatId: string
  /** 异步提问完成时，确认调用方和任务仍有效。 */
  alive?: () => boolean
  /** 确认方案只接受当前主人实时私聊中的回复。 */
  isOwnerWake?: () => boolean
  canResolvePlan?: (subscription: Subscription) => boolean
  queueDshSubscription?: (subscription: Subscription, args: Record<string, unknown>) => { ok: true; duplicate?: boolean } | { ok: false; error: string }
  /** 来自当前主人实时私聊，可查看和更新绑定的 DSH 任务。 */
  dshOwner?: boolean
  /** 主人查任务详情时可见的、当前仍可读的 QQ 图片来源。 */
  jobImages?: (job: Job) => { chatId: string; mid: string; at: number }[]
}

/** 一次工具执行的结果。 */
export interface ToolOutcome {
  /** 返回给模型的 JSON。 */
  returns: Record<string, unknown>
  /** 这次调用归属的 job（null 表示不入账）。 */
  jobId: string | null
}

export const readMessageImagesTool: ToolSchema = {
  name: 'readMessageImages',
  description: '读取一条群消息或私聊消息里的图片的已保存识图结果或原图。可从 queryMessages 或任务详情取得消息 ID，若有多个候选先向主人确认。',
  parameters: {
    type: 'object',
    properties: {
      chatId: CHAT_ID,
      mid: { type: 'string', description: '消息 ID' },
      refresh: { type: 'boolean', description: '需要重新看原图或核对缓存里没有的细节时传 true' },
    },
    required: ['chatId', 'mid'],
    additionalProperties: false,
  },
}

const sendTargetSchema = {
  type: 'object',
  description: '目标 QQ 会话',
  properties: {
    kind: { type: 'string', enum: ['group', 'private'] },
    chatId: CHAT_ID,
  },
  required: ['kind', 'chatId'],
  additionalProperties: false,
}

/** 给模型看的工具声明列表。 */
export const TOOL_SCHEMAS: ToolSchema[] = [
  {
    name: 'queryContacts',
    description:
      '查询有读权限或写权限的会话，返回会话 ID、名称和 canRead、canWrite。无参数时列出全部授权会话，传 keyword 可按名称或 ID 查询。传 chatId 时仅查询有读权限的群成员。',
    parameters: {
      type: 'object',
      properties: {
        chatId: GROUP_CHAT_ID,
        keyword: { type: 'string', description: '按群名 / 昵称 / chatId 过滤' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'queryMessages',
    description: '查询指定可读会话中已保存的消息，可按关键词或时间范围查正文，返回消息 ID、北京时间和图片数量。查最早可读的记录时传 order: oldest 和 limit: 1，无需指定时间范围。查指定分钟的图片时设置 imagesOnly，并用相邻两分钟作为起止时间。',
    parameters: {
      type: 'object',
      properties: {
        chatId: CHAT_ID,
        limit: { type: 'integer', minimum: 1, maximum: 50, description: '最多返回多少条，默认 20' },
        order: { type: 'string', enum: ['latest', 'oldest'], description: 'latest 取最近的记录（默认），oldest 从最早的记录开始取；结果均按时间升序' },
        keyword: { type: 'string', description: '只保留包含该关键词的消息' },
        fromTime: { type: 'string', description: '起始时间（含），例如 2026-11-25T12:33:00+08:00' },
        beforeTime: { type: 'string', description: '结束时间（不含），例如 2026-11-25T12:34:00+08:00' },
        imagesOnly: { type: 'boolean', description: '只返回含有可定位图片的消息' },
      },
      required: ['chatId'],
      additionalProperties: false,
    },
  },
  {
    name: 'queryJobs',
    description: '查询当前任务列表；传 id 时查单个任务。获授权的后台交付需要传关联任务 id，可查 DSH 进度与归档文件 ID。主人排查执行过程时传 id 和 toolResultOffset 查看工具记录。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '任务 id，例如 job-1' },
        toolResultOffset: { type: 'integer', minimum: 0, description: '从最新记录起分页，从 0 开始。省略时只返回工具执行次数。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'job',
    description:
      '创建或更新长期任务。新建时省略 id。主人修改需求时传原任务 id 和更新后的完整 description。只更新进展时传 id 和 abstract 或 state。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要更新的任务 id；新建时不要传' },
        name: { type: 'string', description: '任务名' },
        description: { type: 'string', description: '任务当前的完整需求。传入后整体替换旧描述，包含仍然有效的原要求和本次改动。' },
        abstract: { type: 'string', description: '当前进展摘要，供下一轮快速接上' },
        state: { type: 'string', enum: ['needs_info', 'running', 'done', 'stopped'], description: '任务状态' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'sendMessage',
    description: '往指定 QQ 会话发送文字、原图或可下载文件。text 或 attachments 至少填写一项。不需要回复时不要调用。',
    parameters: {
      type: 'object',
      properties: {
        target: sendTargetSchema,
        text: { type: 'string', description: '消息内容' },
        attachments: {
          type: 'array', maxItems: 4,
          description: '最多 4 项。QQ 原图用 chatId、messageId、index，原消息文件用 chatId、messageId、name。任务产物用 jobId、artifactId，可选以内嵌图片或文件发送。发送已发布的持续维护最新版时省略 artifactId。',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['image', 'file'] },
              source: {
                type: 'object',
                properties: {
                  chatId: CHAT_ID,
                  messageId: { type: 'string', pattern: '^-?\\d+$', description: '来源 QQ 消息 ID' },
                  index: { type: 'integer', minimum: 0, description: '原消息中的图片序号，从 0 开始，只数图片' },
                  name: { type: 'string', description: '原消息显示的完整文件名' },
                  jobId: { type: 'string', description: '已归档文件所在任务 ID' },
                  artifactId: { type: 'string', description: 'dshSession files 返回的归档文件 ID' },
                },
                additionalProperties: false,
              },
            },
            required: ['type', 'source'],
            additionalProperties: false,
          },
        },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask',
    description:
      '向某人提问并等待回复：发出问题，同时创建一个 reply 订阅，对方回复后自动唤醒并继续推进 job。需要主人确认信息时优先用它。',
    parameters: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: '关联任务 ID，例如 job-1。缺省用当前任务。' },
        target: {
          type: 'object',
          description: '问谁。confirmPlan 为 true 时可省略，由 Host 填写主人私聊。普通提问必填。',
          properties: {
            kind: { type: 'string', enum: ['group', 'private'] },
            chatId: CHAT_ID,
          },
          required: ['kind', 'chatId'],
          additionalProperties: false,
        },
        text: { type: 'string', description: '问题内容' },
        confirmPlan: { type: 'boolean', description: '复杂任务执行前，将简短方案作为 text 私聊发给主人，并暂停该任务等待确认。' },
        replyScope: {
          type: 'object',
          description: '监听哪里的回复；缺省等于 target',
          properties: {
            kind: { type: 'string', enum: ['group', 'private'] },
            chatId: CHAT_ID,
            senders: {
              type: 'array',
              items: { type: 'string' },
              description: '只监听这些 QQ 号；不传表示不限制，空数组表示任意人',
            },
          },
          required: ['kind', 'chatId'],
          additionalProperties: false,
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'subscription',
    description:
      '创建 / 查询 / 取消订阅。不传 id 表示新建；传 id 表示查询，传 id + status=ended 表示取消。订阅用于盯住某个会话的后续消息：keyword 由程序机械匹配（keywords 为空表示任意消息）；semantic / reply 由你在收到消息时判断是否命中。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要查询 / 取消的订阅 id；新建时不要传' },
        status: { type: 'string', enum: ['ended'], description: '传 ended 表示取消该订阅' },
        title: { type: 'string', description: '一句话标题，说明在等什么' },
        jobId: { type: 'string', description: '关联任务 id；缺省用当前任务' },
        scope: {
          type: 'array',
          description: '监听范围（多个会话取并集）',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['group', 'private'] },
              chatId: { ...CHAT_ID, pattern: '^(?:(?:private|group):)?[1-9]\\d{0,14}$',
                description: '应使用会话 ID，例如 private:123 或 group:456。兼容旧订阅调用传入裸号码。' },
              senders: {
                type: 'array',
                items: { type: 'string' },
                description: '只监听这些 QQ 号；不传表示不限制，空数组表示任意人',
              },
            },
            required: ['kind', 'chatId'],
            additionalProperties: false,
          },
        },
        trigger: {
          type: 'object',
          description: '触发条件',
          properties: {
            type: { type: 'string', enum: ['keyword', 'semantic', 'reply'] },
            keywords: { type: 'array', items: { type: 'string' }, description: 'type=keyword 时使用' },
            instruction: { type: 'string', description: 'type=semantic/reply 时使用：这条消息是否满足该条件' },
            mid: { type: 'string', description: 'type=reply 时使用：回复哪条消息' },
          },
          required: ['type'],
          additionalProperties: false,
        },
        once: { type: 'boolean', description: '只触发一次？默认 false' },
        triggerAction: { type: 'string', description: '命中后交给 agent 的下一步指令，例如「通知 master」' },
        attachmentTarget: { ...sendTargetSchema, description: '主人明确要求自动投递 QQ 附件时指定目标。附件来源限命中消息或绑定任务。' },
        dshContinue: { type: 'boolean', description: '主人在实时私聊明确要求订阅命中后通过 DSH 执行时传 true，须传现有 jobId。triggerAction 只写工作区操作。转发或通知 QQ 时，再调用一次 subscription 创建普通订阅，省略 dshContinue。新任务可先创建，首次 DSH 成功后自动接上。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'triggerSubscription',
    description: '把一个订阅标记为已触发，并取回它的 triggerAction。仅当当前消息确实满足订阅条件时调用。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '订阅 id' },
        messageId: { type: 'string', description: 'DSH 续跑或附件订阅的来源消息 ID。同一订阅命中批次内多条消息时，每条分别调用并指定该字段。' },
        observations: { type: 'string', description: 'DSH 续跑订阅的来源图片或附件可辨认的作业内容。只描述当前消息里的资料。' },
        fileName: { type: 'string', description: 'DSH 续跑需要读取当前群聊或私聊消息中的文件时，提供该消息内已确认的完整文件名。' },
        planDecision: { type: 'string', enum: ['approve', 'revise', 'cancel'],
          description: '仅用于方案确认，主人明确同意、要求调整或取消时选择对应值。指代不清或态度不明时先追问。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'scheduler',
    description:
      '创建 / 查询 / 取消定时唤醒。不传 id 表示新建；传 id 表示查询，传 id + status=ended 表示取消。once 用绝对毫秒时间戳；cron 用 5 段表达式（分 时 日 月 周），按 Asia/Shanghai。返回值里的 nextRunAt / nextRunAtLocal 用于核对时间是否换算正确。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要查询 / 取消的定时 id；新建时不要传' },
        status: { type: 'string', enum: ['ended'], description: '传 ended 表示取消该定时' },
        title: { type: 'string', description: '一句话标题，说明这个定时在等什么' },
        jobId: { type: 'string', description: '关联任务 id；缺省用当前任务' },
        trigger: {
          type: 'object',
          description: '触发条件',
          properties: {
            type: { type: 'string', enum: ['once', 'cron'] },
            at: { type: 'integer', description: 'type=once：触发时间（毫秒时间戳，必须在未来）' },
            expression: { type: 'string', description: 'type=cron：5 段表达式，例如 "0 9 * * 1-5"' },
            timezone: { type: 'string', description: 'type=cron：IANA 时区，缺省 Asia/Shanghai' },
          },
          required: ['type'],
          additionalProperties: false,
        },
        triggerAction: { type: 'string', description: '到点后交给 agent 的下一步指令，例如「提醒 master」' },
        attachmentTarget: { ...sendTargetSchema, description: '定时发送关联任务的文件时填写。主人可直接授权；获附件授权的订阅和定时可为同一任务和目标安排一次性检查。' },
        dshTask: { type: 'string', description: '仅主人实时私聊设置。填写到点后由宿主执行的工作区操作，包括需要生成并归档的文件。triggerAction 只写执行结束后的 QQ 交付、汇报等操作。' },
      },
      additionalProperties: false,
    },
  },
]

/**
 * 执行一个工具。
 * @param name 工具名（与 TOOL_SCHEMAS 对应）。
 * @param args 模型给的参数。
 * @param runtime 执行环境。
 * @returns 返回给模型的 JSON + 归属任务。
 */
export async function runTool(name: string, args: Record<string, unknown>, runtime: ToolRuntime): Promise<ToolOutcome> {
  switch (name) {
    case 'queryContacts':
      return queryContacts(args, runtime)
    case 'queryMessages':
      return queryMessages(args, runtime)
    case 'queryJobs':
      return queryJobs(args, runtime)
    case 'job':
      return upsertJob(args, runtime)
    case 'sendMessage':
      return sendMessage(args, runtime)
    case 'ask':
      return ask(args, runtime)
    case 'subscription':
      return upsertSubscription(args, runtime)
    case 'triggerSubscription':
      return triggerSubscription(args, runtime)
    case 'scheduler':
      return upsertScheduler(args, runtime)
    default:
      return fail(`未知工具：${name}`)
  }
}

/**
 * 查会话 / 群成员。
 * @param args 见 TOOL_SCHEMAS。
 * @param runtime 执行环境。
 * @returns 会话或成员列表。
 */
async function queryContacts(args: Record<string, unknown>, runtime: ToolRuntime): Promise<ToolOutcome> {
  const chatId = asText(args.chatId)
  if (chatId) {
    const members = await runtime.provider.listMembers(chatId)
    if (!members) return fail(`不是群会话或不存在：${chatId}`)
    return ok({ chatId, members: members.map(contactView) })
  }
  const keyword = asText(args.keyword).toLowerCase()
  const { provider } = runtime
  if (!provider.resolveContacts && keyword && provider.searchContacts) {
    return ok({ chats: (await provider.searchContacts(keyword)).map(contactView) })
  }
  const contacts = provider.resolveContacts ? await provider.resolveContacts() : provider.listContacts()
  const chats = contacts.filter(contact =>
    !keyword || contact.name.toLowerCase().includes(keyword) || contact.chatId.toLowerCase().includes(keyword))
  return ok({ chats: chats.map(contactView) })
}

/**
 * 读会话历史。
 * @param args 见 TOOL_SCHEMAS。
 * @param runtime 执行环境。
 * @returns 消息列表（已脱去内部字段）。
 */
function queryMessages(args: Record<string, unknown>, runtime: ToolRuntime): ToolOutcome {
  const chatId = asText(args.chatId)
  if (!chatId) return fail('chatId 不能为空')
  const limit = clampNumber(args.limit, 20, 1, 50)
  const keyword = asText(args.keyword)
  const fromAt = queryTime(args.fromTime)
  const beforeAt = queryTime(args.beforeTime)
  if (Number.isNaN(fromAt) || Number.isNaN(beforeAt) ||
      (fromAt !== undefined && beforeAt !== undefined && fromAt >= beforeAt)) {
    return fail('时间范围无效，请使用带时区的 ISO 日期时间，并保证结束晚于开始')
  }
  const imagesOnly = args.imagesOnly === true
  const oldest = args.order === 'oldest'
  const filtered = keyword !== '' || imagesOnly || fromAt !== undefined || beforeAt !== undefined
  const records = runtime.provider
    .readMessages(chatId, oldest || filtered ? Infinity : limit + 1, { fromAt, toAt: beforeAt === undefined ? undefined : beforeAt - 1 })
    .filter(record => (!keyword || record.text.includes(keyword)) &&
      (!imagesOnly || (!record.recalled && record.mid !== null && record.segs.includes('image'))))
  const selected = oldest ? records.slice(0, limit) : records.slice(-limit)
  return ok({
    chatId,
    ...(records.length > limit ? { truncated: true } : {}),
    messages: selected.map((record) => ({
      at: record.at,
      atLocal: formatZoned(record.at),
      mid: record.mid,
      imageCount: record.recalled ? 0 : record.segs.filter(type => type === 'image').length,
      ...(!record.recalled && record.segs.includes('file') ? { fileCount: record.segs.filter(type => type === 'file').length } : {}),
      uid: record.uid,
      nick: record.nick,
      role: record.role,
      text: record.recalled ? '（已撤回）' : record.text,
      atBot: record.atBot,
    })),
  })
}

/**
 * 查任务。
 * @param args 见 TOOL_SCHEMAS。
 * @param runtime 执行环境。
 * @returns 任务列表或单个任务。
 */
function queryJobs(args: Record<string, unknown>, runtime: ToolRuntime): ToolOutcome {
  function summary({ toolExecutionResults, ...job }: Job) {
    return { ...job, toolExecutionCount: toolExecutionResults.length }
  }
  const id = asText(args.id)
  if (id) {
    const job = runtime.store.job(id)
    if (!job) return fail(`任务不存在：${id}`)
    if (!canSeeJob(runtime, job)) {
      const dsh = job.dsh
      if (!dsh || dsh.ownerUin !== runtime.provider.ownerUin || dsh.botUin !== runtime.provider.selfUin ||
          !runtime.taskAttachmentDelivery?.(id)) return fail(`任务不存在：${id}`)
      if (args.toolResultOffset !== undefined) return fail('后台交付只可查看关联任务的进度和文件')
      return ok({ job: { id, name: job.name, state: job.state, dsh: {
        phase: dsh.phase,
        updating: runtime.currentFileBusy?.(id) === true,
        artifacts: dsh.artifacts ?? [],
        ...(dsh.currentFile ? { currentFile: {
          status: dsh.currentFile.status,
          ...(dsh.currentFile.status === 'ready' ? { artifactId: dsh.currentFile.artifactId } : {}),
        } } : {}),
      } } })
    }
    const imageSources = runtime.jobImages?.(job)
    const offset = args.toolResultOffset
    const result = summary(job)
    const imageContext = imageSources?.length ? { imageSources } : {}
    if (offset === undefined) return ok({ job: result, ...imageContext })
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return fail('toolResultOffset 必须是非负整数')
    const end = Math.max(0, result.toolExecutionCount - offset)
    const toolExecutionResults = job.toolExecutionResults.slice(Math.max(0, end - 10), end).reverse()
    return ok({ job: { ...result, toolExecutionResults }, ...imageContext,
      ...(end > toolExecutionResults.length ? { nextToolResultOffset: offset + toolExecutionResults.length } : {}) })
  }
  return ok({ jobs: runtime.store.jobs().filter(job => canSeeJob(runtime, job)).map(summary) })
}

/**
 * 新建或更新任务。
 * @param args 见 TOOL_SCHEMAS。
 * @param runtime 执行环境。
 * @returns 任务 id。
 */
function upsertJob(args: Record<string, unknown>, runtime: ToolRuntime): ToolOutcome {
  const id = asText(args.id)
  const state = asJobState(args.state)
  if (args.state !== undefined && !state) return fail(`state 只能是 needs_info / running / done / stopped`)

  if (id) {
    const job = runtime.store.job(id)
    if (!job || !canSeeJob(runtime, job)) return fail(`任务不存在：${id}`)
    if ((state === 'done' || state === 'stopped') && job.dsh &&
        ['workspace', 'submitting', 'running', 'question', 'approval'].includes(job.dsh.phase)) {
      return fail('DSH 本次执行尚未结束，可用 dshSession 停止')
    }
    const updated = runtime.store.updateJob(id, {
      name: asText(args.name) || undefined,
      description: args.description === undefined ? undefined : asText(args.description),
      abstract: args.abstract === undefined ? undefined : asText(args.abstract),
      state: state ?? undefined,
    })
    if (!updated) return fail(`任务不存在：${id}`)
    // 任务结束时仓库会级联关闭关联订阅 / 定时，把结果回显给模型，避免它再手动取消一遍
    const closedCount = updated.closed.subscriptions.length + updated.closed.schedulers.length
    return {
      returns: {
        ok: true,
        id,
        ...(args.description !== undefined ? { description: updated.job.description } : {}),
        ...(closedCount > 0 ? { closed: updated.closed } : {}),
      },
      jobId: id,
    }
  }

  const job = runtime.store.createJob({
    name: asText(args.name) || undefined,
    description: args.description === undefined ? undefined : asText(args.description),
    abstract: args.abstract === undefined ? undefined : asText(args.abstract),
    state: state ?? undefined,
  })
  return { returns: { ok: true, id: job.id }, jobId: job.id }
}

function formatToolText(runtime: ToolRuntime, target: SendTarget, text: string) {
  const prefix = '【关机期间的订阅提醒】'
  if (runtime.offlineSubscription && target.kind === 'private' &&
      target.chatId === `private:${runtime.provider.ownerUin}` && !text.startsWith(prefix)) {
    text = `${prefix}\n${text}`
  }
  return text
}

function sendToolText(runtime: ToolRuntime, target: SendTarget, text: string) {
  return runtime.provider.sendMessage(target, formatToolText(runtime, target, text))
}

/**
 * 发一条消息。
 * @param args 见 TOOL_SCHEMAS。
 * @param runtime 执行环境。
 * @returns ok + mid。
 */
async function sendMessage(args: Record<string, unknown>, runtime: ToolRuntime): Promise<ToolOutcome> {
  const target = asTarget(args.target) ?? {
    kind: runtime.chatId.startsWith('group:') ? 'group' : 'private',
    chatId: runtime.chatId,
  }
  const text = asText(args.text)
  const attachments = args.attachments as Attachment[] | undefined
  if (attachments?.length) {
    const returns = await deliverAttachments(runtime, target, text, attachments, caption => formatToolText(runtime, target, caption))
    return { returns, jobId: runtime.jobId }
  }
  if (!text) return fail('text 不能为空')
  const sent = await sendToolText(runtime, target, text)
  if (!sent.ok) return fail(`发送失败：${target.chatId} 不存在或不可发`)
  return { returns: { ok: true, mid: sent.mid }, jobId: runtime.jobId }
}

/**
 * 提问 + 建 reply 订阅（一步完成「问 master 并等回复」）。
 * @param args 见 TOOL_SCHEMAS。
 * @param runtime 执行环境。
 * @returns 订阅 id 与 mid。
 */
export async function ask(args: Record<string, unknown>, runtime: ToolRuntime): Promise<ToolOutcome> {
  const jobId = asText(args.jobId) || runtime.jobId
  const target = asTarget(args.target)
  const question = asText(args.text)
  const confirmPlan = args.confirmPlan === true
  if (!jobId) return fail('ask 需要 jobId（先建任务再提问）')
  const job = runtime.store.job(jobId)
  if (!job || runtime.store.jobEnded(jobId)) return fail(`任务 ${jobId} 已结束，先把它改回 running 再提问`)
  if (!target) return fail('target 需要 kind + chatId')
  if (!question) return fail('text 不能为空')
  const pendingPlan = pendingPlanConfirmation(runtime.store, jobId)
  const ownerScope = { kind: 'private' as const, chatId: `private:${runtime.provider.ownerUin}`,
    senders: [runtime.provider.ownerUin] }
  if (confirmPlan && (!runtime.isOwnerWake?.() || target.kind !== ownerScope.kind || target.chatId !== ownerScope.chatId)) {
    return fail('方案确认只能在当前主人的实时私聊中发起')
  }
  if (confirmPlan && (!canSeeJob(runtime, job) ||
      (job.dsh && ['workspace', 'submitting', 'running', 'question', 'approval'].includes(job.dsh.phase)))) {
    return fail('请在此任务开始执行前发起方案确认')
  }
  if (confirmPlan && pendingPlan?.trigger.type === 'reply' && pendingPlan.trigger.planConfirmation === 'pending') {
    return fail('已有方案在等待回复，请先处理该回复')
  }

  const sent = await sendToolText(runtime, target, question)
  if (!sent.ok || !sent.mid) return fail(`提问发送失败：${target.chatId}`)

  if (runtime.alive?.() === false || runtime.store.jobEnded(jobId)) return fail('任务已结束')
  if (confirmPlan && !runtime.isOwnerWake?.()) return fail('当前主人会话已失效')
  const replyScope = confirmPlan ? ownerScope : asScope(args.replyScope) ?? { kind: target.kind, chatId: target.chatId, senders: null }
  const subscription = runtime.store.createSubscription({
    title: confirmPlan ? question : `等待 ${replyScope.chatId} 回复：${question}`,
    jobId,
    scope: [replyScope],
    trigger: {
      type: 'reply',
      mid: sent.mid,
      instruction: confirmPlan ? `判断主人是否明确同意、要求修改或取消这个方案：“${question}”`
        : `本消息能否回答 “${question}” 这个问题`,
      ...(confirmPlan ? { planConfirmation: 'pending' as const } : {}),
    },
    once: true,
    triggerAction: confirmPlan ? `只有主人明确同意时才按确认的方案执行 ${jobId}` : `继续推进 job:${jobId}`,
  })
  if (confirmPlan) {
    if (pendingPlan) runtime.store.updateSubscription(pendingPlan.id, { status: 'ended' })
    runtime.store.updateJob(jobId, { state: 'needs_info', abstract: `等待主人确认方案：${question}` })
  }
  return {
    returns: { ok: true, jobId, subscriptionId: subscription.id, mid: sent.mid, ...(confirmPlan ? { waitingForPlan: true } : {}) },
    jobId,
  }
}

export function pendingPlanConfirmation(store: EntityStore, jobId: string | null): Subscription | undefined {
  return jobId ? store.subscriptions().find(item => item.jobId === jobId && item.status === 'active' &&
    item.trigger.type === 'reply' && item.trigger.planConfirmation) : undefined
}

/**
 * 新建 / 查询 / 取消订阅。
 * @param args 见 TOOL_SCHEMAS：不传 id 新建；传 id 查询；传 id + status=ended 取消。
 * @param runtime 执行环境。
 * @returns 新建返回 id；查询返回订阅；取消返回状态。
 */
function upsertSubscription(args: Record<string, unknown>, runtime: ToolRuntime): ToolOutcome {
  const id = asText(args.id)
  if (id) {
    const subscription = runtime.store.subscription(id)
    if (isDshQuestion(runtime, subscription)) return fail('DSH 的提问由 dshSession 管理')
    if (!subscription) return fail(`订阅不存在：${id}`)
    if (subscription.dshContinue && !runtime.isOwnerWake?.()) return fail('仅主人实时私聊可查询或取消 DSH 续跑订阅')
    if (subscription.attachmentDelivery && !runtime.isOwnerWake?.()) return fail('仅主人实时私聊可查询或取消附件投递订阅')
    // 取消：只允许转向 ended（与定时一致）
    if (args.status !== undefined) {
      if (args.status !== 'ended') return fail('status 目前只支持 ended')
      if (subscription.trigger.type === 'reply' && subscription.trigger.planConfirmation) {
        return fail('待确认的方案须根据主人回复处理')
      }
      // 一次性订阅命中即结束。显式取消也要撤回尚未提交的 DSH 动作。
      if (subscription.dshContinue) subscription.dshContinue.revoked = true
      if (subscription.attachmentDelivery) subscription.attachmentDelivery.revoked = true
      runtime.store.updateSubscription(id, { status: 'ended' })
      return { returns: { ok: true, id, status: 'ended' }, jobId: subscription.jobId ?? runtime.jobId }
    }
    return { returns: { ok: true, subscription }, jobId: subscription.jobId ?? runtime.jobId }
  }

  const title = asText(args.title)
  const scope = asScopes(args.scope)
  const trigger = asTrigger(args.trigger)
  const triggerAction = asText(args.triggerAction)
  if (!title) return fail('title 不能为空')
  if (!scope.length) return fail('scope 至少需要一个会话')
  if (!trigger) return fail('trigger.type 只能是 keyword / semantic / reply，且参数完整')
  if (!triggerAction) return fail('triggerAction 不能为空')

  const jobId = asText(args.jobId) || runtime.jobId
  if (jobId && runtime.store.jobEnded(jobId)) {
    return fail(`任务 ${jobId} 已结束，先把它改回 running 再创建订阅`)
  }
  let dshContinue: Subscription['dshContinue']
  let attachmentDelivery: Subscription['attachmentDelivery']
  const attachmentTarget = asTarget(args.attachmentTarget)
  if (attachmentTarget) {
    if (!runtime.isOwnerWake?.()) return fail('仅主人实时私聊可设置订阅的附件发送目标')
    if (!(runtime.canWrite?.(attachmentTarget.chatId) ?? runtime.provider.listContacts().some(
      contact => contact.chatId === attachmentTarget.chatId && contact.canWrite !== false,
    ))) return fail('附件目标会话未开启写权限')
    attachmentDelivery = { chatId: attachmentTarget.chatId, ownerUin: runtime.provider.ownerUin, botUin: runtime.provider.selfUin }
  }
  if (args.dshContinue === true) {
    if (!runtime.isOwnerWake?.() || !runtime.dshOwner) return fail('仅主人实时私聊可设置 DSH 续跑订阅')
    // 拒绝明确的 QQ 发送指令，避免把转发交给没有 QQ 工具的 DSH 会话。
    if (/(?:调用|使用|用)\s*[`「“]?sendMessage\b/i.test(triggerAction) ||
        /(?:发送|转发|发)(?:到|至|给)[^，。；！？\r\n]{0,80}\b(?:group|private):[1-9]\d*\b/i.test(triggerAction)) {
      return fail('DSH 续跑订阅只能处理工作区操作。请拆成两条：本条仅保留 DSH 动作；另建普通订阅用 sendMessage 发送到 QQ。两条均创建成功后再确认。')
    }
    const job = runtime.store.job(asText(args.jobId))
    if (!job || !canSeeJob(runtime, job)) return fail('请指定当前账号下的任务 jobId')
    const account = { ownerUin: runtime.provider.ownerUin, botUin: runtime.provider.selfUin }
    const { sessionId, location } = job.dsh ?? {}
    if (sessionId && !location) return fail('原 DSH 会话缺少工作区信息')
    dshContinue = sessionId && location ? { ...account, sessionId, location: { ...location } } : account
  }
  const subscription = runtime.store.createSubscription({
    title,
    jobId,
    scope,
    trigger,
    once: args.once === true,
    triggerAction,
    dshContinue,
    attachmentDelivery,
  })
  return { returns: { ok: true, id: subscription.id,
    ...(attachmentDelivery ? { attachmentTarget } : {}),
    ...(dshContinue ? { dshContinue: true, awaitingDsh: !dshContinue.sessionId } : {}) }, jobId }
}

/**
 * 标记订阅已触发。
 * @param args 见 TOOL_SCHEMAS。
 * @param runtime 执行环境。
 * @returns triggerAction 与关联任务。
 */
function triggerSubscription(args: Record<string, unknown>, runtime: ToolRuntime): ToolOutcome {
  const id = asText(args.id)
  if (!id) return fail('id 不能为空')
  const subscription = runtime.store.subscription(id)
  if (!subscription) return fail(`订阅不存在：${id}`)
  if (isDshQuestion(runtime, subscription)) return fail('DSH 的提问由 dshSession 管理')
  if (subscription.status !== 'active') return fail(`订阅已结束：${id}`)

  if (subscription.trigger.type === 'reply' && subscription.trigger.planConfirmation) {
    const { jobId } = subscription
    const decision = args.planDecision
    if (!jobId || runtime.store.jobEnded(jobId) || !runtime.canResolvePlan?.(subscription)) {
      return fail('方案须由当前主人在私聊回复后确认')
    }
    if (decision !== 'approve' && decision !== 'revise' && decision !== 'cancel') return fail('请根据主人的明确回复提供方案决定')
    if (decision === 'revise') {
      subscription.trigger.planConfirmation = 'revision'
      runtime.store.updateJob(jobId, { abstract: '主人要求调整方案，等待修改后的方案确认' })
      return { jobId, returns: { ok: true, jobId, planDecision: decision,
        description: runtime.store.job(jobId)?.description,
        triggerAction: '如果主人明确修改了任务需求，先用 job 更新原任务的完整 description，再用 ask 确认调整后的方案。' } }
    }
    if (decision === 'approve' && subscription.trigger.planConfirmation === 'revision') {
      return fail('主人已要求修改，请先提交新方案供确认')
    }
    runtime.store.updateSubscription(id, {
      triggeredCount: subscription.triggeredCount + 1, lastTriggeredAt: runtime.now(), status: 'ended',
    })
    runtime.store.updateJob(jobId, { state: decision === 'approve' ? 'running' : 'stopped',
      abstract: decision === 'approve' ? '主人已确认方案，按已确认方案执行' : '主人取消了方案' })
    return { jobId, returns: { ok: true, jobId, planDecision: decision,
      ...(decision === 'approve' ? { triggerAction: subscription.triggerAction, approvedPlan: subscription.title } : {}) } }
  }
  if (args.planDecision !== undefined) return fail('这条订阅不是方案确认')

  if (subscription.attachmentDelivery && !runtime.canTriggerAttachmentSubscription?.(id, args.messageId)) {
    return fail('请指定本次命中的唯一来源消息 ID')
  }
  if (subscription.dshContinue) {
    const queued = runtime.queueDshSubscription?.(subscription, args)
    if (!queued || !queued.ok) return fail(queued?.error ?? '只有本次匹配的来源消息可以触发 DSH 续跑')
    if (!queued.duplicate) recordSubscriptionHit(runtime, subscription)
    return { returns: { ...queued, dshQueued: true, jobId: subscription.jobId }, jobId: subscription.jobId }
  }
  recordSubscriptionHit(runtime, subscription)
  return {
    returns: { ok: true, triggerAction: subscription.triggerAction, jobId: subscription.jobId,
      ...(subscription.attachmentDelivery ? { attachmentTarget: subscription.attachmentDelivery.chatId } : {}) },
    jobId: subscription.jobId ?? runtime.jobId,
  }
}

function recordSubscriptionHit(runtime: ToolRuntime, subscription: Subscription): void {
  runtime.store.updateSubscription(subscription.id, {
    triggeredCount: subscription.triggeredCount + 1,
    lastTriggeredAt: runtime.now(),
    ...(subscription.once ? { status: 'ended' as const } : {}),
  })
}

/**
 * 新建 / 查询 / 取消定时。
 * @param args 见 TOOL_SCHEMAS。
 * @param runtime 执行环境。
 * @returns 定时 id、下一次触发时间，或定时详情。
 */
function upsertScheduler(args: Record<string, unknown>, runtime: ToolRuntime): ToolOutcome {
  const id = asText(args.id)
  if (id) {
    const existing = runtime.store.scheduler(id)
    if (!existing) return fail(`定时不存在：${id}`)
    if (args.status === 'ended') {
      if (existing.attachmentDelivery) existing.attachmentDelivery.revoked = true
      if (existing.dshTask) existing.dshTask.revoked = true
      runtime.store.updateScheduler(id, { status: 'ended', nextRunAt: null })
      return { returns: { ok: true, id, status: 'ended' }, jobId: existing.jobId ?? runtime.jobId }
    }
    return { returns: { ok: true, scheduler: schedulerView(existing, runtime.isOwnerWake?.() === true) }, jobId: existing.jobId ?? runtime.jobId }
  }

  const title = asText(args.title)
  const triggerAction = asText(args.triggerAction)
  if (!title) return fail('title 不能为空')
  if (!triggerAction) return fail('triggerAction 不能为空')
  const trigger = asSchedulerTrigger(args.trigger, runtime.now())
  if (!trigger) {
    return fail('trigger 需要 type=once（at 为未来毫秒时间戳）或 type=cron（合法 5 段表达式 + 有效时区）')
  }

  const nextRunAt = trigger.type === 'once' ? trigger.at : nextCronRun(trigger.expression, runtime.now(), trigger.timezone)
  if (nextRunAt === null) return fail('cron 表达式在 5 年内没有下一次触发时间')

  const jobId = asText(args.jobId) || runtime.jobId
  if (jobId && runtime.store.jobEnded(jobId)) {
    return fail(`任务 ${jobId} 已结束，先把它改回 running 再创建定时`)
  }
  const attachmentTarget = asTarget(args.attachmentTarget)
  const task = asText(args.dshTask)
  const { ownerUin, selfUin: botUin } = runtime.provider
  const jobBinding = jobId ? runtime.store.job(jobId)?.dsh : undefined
  const sameAccount = !jobBinding || (jobBinding.ownerUin === ownerUin && jobBinding.botUin === botUin)
  if (!task && /(?:调用|使用|用|执行)\s*[\x60「“]?\s*dshSession\b/i.test(triggerAction)) {
    return fail('定时无法直接调用 dshSession。工作区操作请写入 dshTask，triggerAction 只写执行结束后的 QQ 动作。')
  }
  if (task && (!runtime.isOwnerWake?.() || !runtime.dshOwner)) return fail('仅主人实时私聊可配置定时 DSH 执行')
  if (task && (!jobId || !sameAccount)) return fail('定时 DSH 执行需要关联当前账号下的 jobId')
  if (task && pendingPlanConfirmation(runtime.store, jobId)) return fail('请先确认关联任务的方案')
  const dshTask = task ? { text: task, ownerUin, botUin } : undefined
  let attachmentDelivery: Scheduler['attachmentDelivery']
  if (attachmentTarget) {
    if (!jobId) return fail('定时发送任务附件时需要关联任务 jobId')
    const { chatId } = attachmentTarget
    if (runtime.isOwnerWake?.()) {
      if (!sameAccount) return fail('请指定当前账号下的任务 jobId')
      attachmentDelivery = { chatId, ownerUin, botUin }
    } else if (trigger.type === 'once') {
      const inherited = runtime.taskAttachmentDelivery?.(jobId, chatId)
      if (inherited) attachmentDelivery = { ...inherited }
    }
    if (!attachmentDelivery) return fail('仅主人实时私聊可授权，或由已获授权的订阅和定时按原任务及目标安排一次性检查')
    if (!(runtime.canWrite?.(chatId) ?? runtime.provider.listContacts().some(
      contact => contact.chatId === chatId && contact.canWrite !== false,
    ))) return fail('附件目标会话未开启写权限')
  }
  const scheduler = runtime.store.createScheduler({ title, jobId, trigger, triggerAction, nextRunAt, attachmentDelivery, dshTask })
  return {
    returns: {
      ok: true,
      id: scheduler.id,
      nextRunAt,
      ...(attachmentDelivery ? { attachmentTarget, jobId } : {}),
      ...(dshTask ? { scheduledDsh: true, jobId } : {}),
      nextRunAtLocal: formatZoned(nextRunAt, trigger.type === 'cron' ? trigger.timezone : DEFAULT_TIMEZONE),
    },
    jobId,
  }
}

/**
 * 把定时压成给模型看的纯 JSON。
 * @param scheduler 定时实体。
 * @returns 含可读时间字段的视图。
 */
function schedulerView(scheduler: Scheduler, owner: boolean): Record<string, unknown> {
  const timezone = scheduler.trigger.type === 'cron' ? scheduler.trigger.timezone : DEFAULT_TIMEZONE
  const { dshTask, ...view } = scheduler
  return {
    ...view,
    ...(dshTask && !dshTask.revoked ? { scheduledDsh: true, ...(owner ? { dshTask: dshTask.text } : {}) } : {}),
    nextRunAtLocal: scheduler.nextRunAt === null ? null : formatZoned(scheduler.nextRunAt, timezone),
  }
}

/**
 * 读取定时触发条件。
 * @param value 原始值。
 * @param now 当前时间戳（once 必须严格晚于它）。
 * @returns 合法触发条件；不合法给 null。
 */
function asSchedulerTrigger(value: unknown, now: number): SchedulerTrigger | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record.type === 'once') {
    const at = typeof record.at === 'number' && Number.isFinite(record.at) ? Math.floor(record.at) : NaN
    if (!Number.isFinite(at) || at <= now) return null
    return { type: 'once', at }
  }
  if (record.type === 'cron') {
    const expression = asText(record.expression)
    const timezone = asText(record.timezone) || DEFAULT_TIMEZONE
    if (!parseCron(expression) || !isValidTimeZone(timezone)) return null
    return { type: 'cron', expression, timezone }
  }
  return null
}

/**
 * 把会话描述压成给模型看的纯 JSON。
 * @param contact 会话描述。
 * @returns 只保留决策需要的字段。
 */
function contactView(contact: Contact): Record<string, unknown> {
  return {
    kind: contact.kind,
    chatId: contact.chatId,
    name: contact.name,
    uin: contact.uin,
    memberCount: contact.memberCount,
    ownerIn: contact.ownerIn,
    canRead: contact.canRead,
    canWrite: contact.canWrite,
  }
}

/**
 * 失败结果。
 * @param error 一句话原因。
 * @returns { ok:false, error }。
 */
function fail(error: string): ToolOutcome {
  return { returns: { ok: false, error }, jobId: null }
}

function canSeeJob(runtime: ToolRuntime, job: Job): boolean {
  return !job.dsh || Boolean(runtime.dshOwner && job.dsh.ownerUin === runtime.provider.ownerUin &&
    job.dsh.botUin === runtime.provider.selfUin)
}

function isDshQuestion(runtime: ToolRuntime, subscription: Subscription | null): boolean {
  return Boolean(subscription?.jobId && runtime.store.job(subscription.jobId)?.dsh?.question?.subscriptionId === subscription.id)
}

/**
 * 成功结果。
 * @param returns 返回字段。
 * @returns { ok:true, ...returns }。
 */
function ok(returns: Record<string, unknown>): ToolOutcome {
  return { returns: { ok: true, ...returns }, jobId: null }
}

/**
 * 读字符串参数。
 * @param value 原始值。
 * @returns 去空白后的字符串；非字符串给空串。
 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 读数字参数并夹到区间里。
 * @param value 原始值。
 * @param fallback 缺省值。
 * @param min 下限。
 * @param max 上限。
 * @returns 夹好的整数。
 */
function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback
  return Math.min(max, Math.max(min, number))
}

/**
 * 读任务状态。
 * @param value 原始值。
 * @returns 合法状态；不合法给 null。
 */
function asJobState(value: unknown): JobState | null {
  return value === 'needs_info' || value === 'running' || value === 'done' || value === 'stopped' ? value : null
}

/**
 * 读发送目标。
 * @param value 原始值。
 * @returns 合法目标；不合法给 null。
 */
function asTarget(value: unknown): SendTarget | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const kind = record.kind
  const chatId = asText(record.chatId)
  if ((kind !== 'group' && kind !== 'private') || !chatId) return null
  return { kind, chatId }
}

/**
 * 读监听范围。
 * @param value 原始值。
 * @returns 合法范围；不合法给 null。
 */
function asScope(value: unknown): WatchScope | null {
  const target = asTarget(value)
  if (!target) return null
  const record = value as Record<string, unknown>
  const senders = record.senders
  return {
    kind: target.kind,
    chatId: target.chatId,
    senders: Array.isArray(senders) ? senders.filter((item): item is string => typeof item === 'string') : null,
  }
}

/**
 * 读监听范围数组。
 * @param value 原始值。
 * @returns 合法范围列表（跳过不合法项）。
 */
function asScopes(value: unknown): WatchScope[] {
  if (!Array.isArray(value)) return []
  return value.map(asScope).filter((scope): scope is WatchScope => scope !== null)
}

/**
 * 读订阅触发条件。
 * @param value 原始值。
 * @returns 合法条件；不合法给 null。
 */
function asTrigger(value: unknown): SubscriptionTrigger | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const type = record.type
  if (type === 'keyword') {
    const keywords = Array.isArray(record.keywords)
      ? record.keywords.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : []
    return { type: 'keyword', keywords }
  }
  if (type === 'semantic') {
    const instruction = asText(record.instruction)
    return instruction ? { type: 'semantic', instruction } : null
  }
  if (type === 'reply') {
    const mid = asText(record.mid)
    const instruction = asText(record.instruction)
    return mid && instruction ? { type: 'reply', mid, instruction } : null
  }
  return null
}

/** 订阅触发条件是否需要 AI 判定（reply / semantic）。 */
export function needsJudgement(subscription: Subscription): boolean {
  return subscription.trigger.type !== 'keyword'
}
