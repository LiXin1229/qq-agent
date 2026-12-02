// Luma · agent-loop 的执行循环。
//
// 一次唤醒 = 一段多轮对话：模型可以连续调用工具，每轮都把工具结果回灌给模型，
// 直到模型不再调用工具（或达到最大轮数）。
// 工具执行成功时，结果会记进关联 Job 的 toolExecutionResults 账本，供下一轮/下次唤醒复盘。

import type { AgentContentBlock, AgentMessage, ImageContextBlock, LlmClient, ToolSchema } from './llm.js'
import { DEFAULT_OWNER_ROUND_BUDGET, DEFAULT_TOOL_LOG_MAX_CHARS, type OwnerRoundBudget } from '../core/config.js'
import { redact } from '../core/redact.js'
import { currentImageMessage, prepareImageResults, type ImageInput } from './image-results.js'
import { imageReference, type ImageReference, type TaskFiles } from './task-files.js'
import type { ChatProvider } from './ports.js'
import type { EntityStore } from './store.js'
import { rangeTool } from './offline.js'
import { TOOL_SCHEMAS, pendingPlanConfirmation, readMessageImagesTool, runTool, type ToolOutcome } from './tools.js'
import { dshTool } from './dsh-jobs.js'
import type { AttachmentCheckpoint, PendingWake } from './persistence.js'
import type { AgentEventKind, Scheduler, Subscription, WakeCause } from './types.js'
import type { AttachmentDeliveries } from './outgoing-attachments.js'
import type { FeedRecord } from '../qq-msg-store/index.js'
import { buildSystemPrompt, buildUserPrompt } from './prompt.js'
import { archiveJobsTool, queryHistoryTool, type ArchivedJob } from './archive.js'
import { createRoundProgress } from './round-progress.js'
import { ToolParameterError, validateToolArgs } from './tool-validation.js'

/** 执行循环依赖。 */
export interface LoopOptions {
  resume?: PendingWake['resume']
  scheduledDshResult?: Record<string, unknown>
  beforeEffects?: () => void
  afterTools?: (resume: NonNullable<PendingWake['resume']>) => void
  chooseRange?: (args: Record<string, unknown>) => Record<string, unknown>
  queueDshSubscription?: (
    subscription: Subscription, rec: FeedRecord, materials: Pick<NonNullable<PendingWake['dshSubscription']>, 'observations' | 'fileName'>,
  ) => { ok: true; duplicate?: boolean } | { ok: false; error: string }
  queryHistory?: (args: Record<string, unknown>) => Record<string, unknown>
  archiveJobs?: (args: Record<string, unknown>) => Record<string, unknown>
  dshTool?: (
    args: Record<string, unknown>,
    jobId: string | null,
    suspend: (jobId: string) => void,
    imageRequirements?: string,
  ) => Promise<ToolOutcome>
  suspendDsh?: (
    messages: AgentMessage[],
    call: NonNullable<PendingWake['dshCall']>,
    parameterRetryUsed: boolean,
    attachments: AttachmentCheckpoint,
  ) => void
  /** QQ 抽象（发消息 / 读历史）。 */
  provider: ChatProvider
  /** 实体仓库（任务 / 订阅 / 账本）。 */
  store: EntityStore
  files?: TaskFiles
  archivedJob?: (id: string) => ArchivedJob | undefined
  currentFileBusy?: (id: string) => boolean
  canRead?: (chatId: string) => boolean
  /** 查询当前写权限，用于提示词标注。 */
  canWrite?: (chatId: string) => boolean
  /** 取模型客户端（每次现取，宿主服务可能后注册）。 */
  llm: () => LlmClient
  /** 时钟。 */
  now: () => number
  /** 这次唤醒是否还有效（面板重置后旧任务会作废）。 */
  checkpoint?: () => void
  signal?: AbortSignal
  alive: () => boolean
  /** 记录活动日志。 */
  log(kind: AgentEventKind, text: string): void
  /** 显式指定时使用固定上限。 */
  maxRounds?: number
  ownerRoundBudget?: OwnerRoundBudget
  toolLogMaxChars?: number
}

/** 默认最大轮数。 */
const DEFAULT_MAX_ROUNDS = 6
const FINAL_REPLY_TIMEOUT_MS = 15_000
const JUDGMENT_TOOLS = new Set(['queryContacts', 'queryMessages', 'queryJobs', 'triggerSubscription'])
const DSML_TAG = /<\/?[|｜]{2}DSML[|｜]{2}\s*(?:function_calls|calls|invoke|parameter)\b/

type ReadImages = { blocks: ImageContextBlock[]; current: () => boolean }

/**
 * 跑一次唤醒：多轮模型 + 工具，直到模型不再调用工具。
 * @param options 见 LoopOptions。
 * @param wake 唤醒来源。
 * @returns 循环结束时 resolve；达到轮数上限时向主人私聊反馈。
 */
export async function runWake(options: LoopOptions, wake: WakeCause): Promise<boolean> {
  const { provider, store, now, log, files } = options
  const ownerUin = provider.ownerUin
  const selfUin = provider.selfUin
  const isCurrentOwnerWake = () =>
    Boolean(
      ownerUin &&
      provider.ownerUin === ownerUin &&
      provider.selfUin === selfUin &&
      wake.kind === 'master' &&
      wake.rec.src === 'live' &&
      !wake.rec.recalled &&
      wake.rec.chatId === `private:${ownerUin}` &&
      wake.rec.uid === ownerUin,
    )
  const budget =
    options.maxRounds === undefined && isCurrentOwnerWake()
      ? (options.ownerRoundBudget ?? DEFAULT_OWNER_ROUND_BUDGET)
      : undefined
  const maxRounds = options.maxRounds ?? budget?.hardRounds ?? DEFAULT_MAX_ROUNDS
  const toolLogMaxChars = options.toolLogMaxChars ?? DEFAULT_TOOL_LOG_MAX_CHARS
  const progress = budget ? createRoundProgress(options.resume?.messages ?? []) : undefined
  const canQueryImages = () => Boolean(provider.readImages && isCurrentOwnerWake())
  const history = Boolean(options.queryHistory && isCurrentOwnerWake())
  const manualArchive = Boolean(options.archiveJobs && isCurrentOwnerWake())
  const system = buildSystemPrompt(Boolean(options.dshTool), canQueryImages(), history, manualArchive)
  const tools = [
    ...TOOL_SCHEMAS,
    ...(options.chooseRange ? [rangeTool] : []),
    ...(options.dshTool ? [dshTool] : []),
    ...(canQueryImages() ? [readMessageImagesTool] : []),
    ...(history ? [queryHistoryTool] : []),
    ...(manualArchive ? [archiveJobsTool] : []),
  ]
  const schemas = new Map(tools.map((tool) => [tool.name, tool]))
  const judging = wake.kind === 'judge' || wake.kind === 'batch'
  const candidates = new Set(
    wake.kind === 'judge'
      ? wake.subscriptionIds
      : wake.kind === 'batch'
        ? wake.items.flatMap((item) => (item.kind === 'judge' ? item.subscriptionIds : []))
        : [],
  )
  const matchedSubscriptionIds = new Set(
    options.resume?.matchedSubscriptionIds ??
      (judging ? previouslyMatchedSubscriptions(options.resume?.messages ?? [], candidates) : []),
  )
  const alreadyTriggered = wake.kind === 'batch' && wake.items.some((item) => item.kind === 'subscription')
  const offlineSubscription = (judging || wake.kind === 'subscription') && wake.rec.src === 'backfill'
  const pendingJudgment = () => judging && !alreadyTriggered && matchedSubscriptionIds.size === 0
  const judgments = wake.kind === 'master' ? [wake, ...(wake.followups ?? [])]
    : wake.kind === 'batch' ? wake.items.filter(item => item.kind === 'judge') : wake.kind === 'judge' ? [wake] : []
  const attachmentDeliveries: AttachmentDeliveries = new Map(options.resume?.attachmentDeliveries)
  const attachmentSources: { id: string; record: FeedRecord }[] = []
  for (const item of wake.kind === 'batch' ? wake.items : [wake]) {
    if (item.kind === 'subscription') attachmentSources.push({ id: item.subscriptionId, record: item.rec })
  }
  const matchingAttachmentSource = (id: string, messageId: unknown) => {
    const sources = judgments.filter(item => item.subscriptionIds.includes(id) &&
      (messageId === undefined || item.rec.mid === messageId))
    return sources.length === 1 ? sources[0]?.rec : undefined
  }
  for (const { id, chatId, mid } of options.resume?.attachmentMatches ?? []) {
    const source = judgments.find(item => item.subscriptionIds.includes(id) && item.rec.chatId === chatId && item.rec.mid === mid)
    if (source) attachmentSources.push({ id, record: source.rec })
  }
  const matchesAccount = (delivery: NonNullable<Subscription['attachmentDelivery']>) =>
    !delivery.revoked && delivery.ownerUin === provider.ownerUin && delivery.botUin === provider.selfUin
  const subscriptionDelivery = (subscription: Subscription | null) => {
    const delivery = subscription?.attachmentDelivery
    return subscription && delivery && matchesAccount(delivery) &&
      (subscription.status === 'active' || (subscription.once && subscription.lastTriggeredAt !== null))
      ? delivery : undefined
  }
  const taskAttachmentDelivery = (jobId: string, chatId?: string): Scheduler['attachmentDelivery'] => {
    if (!options.alive()) return undefined
    if (wake.kind === 'scheduler') {
      const scheduler = store.scheduler(wake.schedulerId)
      const delivery = scheduler?.attachmentDelivery
      if (!scheduler || scheduler.jobId !== jobId || wake.jobId !== jobId || !delivery || !matchesAccount(delivery) ||
          store.jobEnded(jobId) || (chatId && delivery.chatId !== chatId) || scheduler.lastRunAt === null ||
          (scheduler.status === 'ended' && scheduler.trigger.type !== 'once')) return undefined
      if (delivery.subscriptionSource) {
        const { id, message } = delivery.subscriptionSource
        const subscription = store.subscription(id)
        if (subscription?.jobId !== jobId || subscriptionDelivery(subscription)?.chatId !== delivery.chatId ||
            options.canRead?.(message.chatId) === false || !currentImageMessage(provider, { ...message, recalled: false })) {
          return undefined
        }
      }
      return delivery
    }
    for (const { id, record } of attachmentSources) {
      const subscription = store.subscription(id)
      const delivery = subscriptionDelivery(subscription)
      if (subscription?.jobId === jobId && delivery && (!chatId || chatId === delivery.chatId) &&
          !record.recalled && options.canRead?.(record.chatId) !== false && currentImageMessage(provider, record)) {
        const { chatId, mid, at, uid } = record
        return { ...delivery, subscriptionSource: { id, message: { chatId, mid, at, uid } } }
      }
    }
    return undefined
  }
  const attachmentCheckpoint = (): AttachmentCheckpoint => ({
    ...(attachmentDeliveries.size ? { attachmentDeliveries: [...attachmentDeliveries] } : {}),
    ...(attachmentSources.length ? {
      attachmentMatches: attachmentSources.map(({ id, record }) => ({ id, chatId: record.chatId, mid: record.mid })),
    } : {}),
  })
  const cancelledPlans = new Set<string>()
  let askingPlan = false
  let parameterRetryUsed = options.resume?.parameterRetryUsed ?? false
  const parameterErrors = new Set<string>()
  const contacts = provider.resolveContacts ? await provider.resolveContacts() : undefined
  if (!options.alive()) return false
  /** 对话历史：首条是现场快照，之后是 assistant 工具调用与 tool 结果。 */
  const messages: AgentMessage[] = [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: buildUserPrompt({
            provider,
            contacts,
            store,
            wake,
            now: now(),
            dsh: Boolean(options.dshTool),
            canRead: options.canRead,
            canWrite: options.canWrite,
            scheduledDshResult: options.scheduledDshResult,
          }),
        },
      ],
    },
    ...(options.resume?.messages.slice(1) ?? []),
  ]
  /** 当前归属任务：工具没指定 jobId 时用它记账。 */
  let jobId = options.resume ? options.resume.jobId : initialJobId(store, wake)
  /** 本次唤醒里是否已经通过工具给主人私聊发过消息（避免最后一轮再复述一遍）。 */
  let sentToOwner = false
  /** 本次唤醒「会话 + 文本」→ mid：同一段话不重复发给同一个会话。 */
  const sentTexts = new Map<string, string>()
  let lastFailure: { detail: string; jobId: string | null } | undefined
  let incomingImages: ReadImages | undefined
  const queriedImages = new Map<string, ReadImages>()
  let imageInputUnsupported = false
  let imageReadFailed = false
  const imagesUsed = new Map<string, ImageReference>()

  async function chat(llm: LlmClient, instructions: string, tools: ToolSchema[], signal?: AbortSignal) {
    signal = signal && options.signal ? AbortSignal.any([signal, options.signal]) : (signal ?? options.signal)
    const sources = incomingImages ? [incomingImages, ...queriedImages.values()] : [...queriedImages.values()]
    const currentBlocks = () => sources.flatMap((source) => (source.current() ? source.blocks : []))
    const blocks = currentBlocks()
    const textOnly = (): ImageContextBlock[] => [
      { type: 'text', text: '当前模型拒绝接收图片附件，请使用可用的文字识图结果。' },
      ...currentBlocks().filter((block) => block.type === 'text'),
    ]
    try {
      return await llm.chat({
        system: instructions,
        messages,
        tools,
        signal,
        imageContext: imageInputUnsupported ? textOnly() : blocks.length ? blocks : undefined,
      })
    } catch (error) {
      if (
        imageInputUnsupported ||
        !blocks.some((block) => block.type === 'image') ||
        !options.alive() ||
        signal?.aborted ||
        (error as { code?: string } | null)?.code !== 'UNSUPPORTED_CONTENT'
      )
        throw error
      imageInputUnsupported = true
      return llm.chat({ system: instructions, messages, tools, signal, imageContext: textOnly() })
    }
  }

  /** 仅在本轮已关联任务时记录来源引用。 */
  function linkImages(id: string | null): void {
    const job = id ? store.job(id) : null
    if (!job || !files || !imagesUsed.size || !options.alive()) return
    try {
      files.linkImages(job, [...imagesUsed.values()])
    } catch {
      log('error', `任务 ${job.id} 的图片来源保存失败`)
    }
  }

  /** 本轮取图和缓存复用走同一条入口。 */
  async function prepare(sources: ImageInput[], llm: LlmClient, current: () => boolean, refresh = false) {
    const result = await prepareImageResults(sources, {
      provider,
      llm,
      files,
      alive: current,
      canRead: options.canRead,
      refresh,
      log: (message) => log('error', message),
    })
    for (const ref of result.refs) imagesUsed.set(ref.key, ref)
    linkImages(jobId)
    return result
  }

  function budgetStop(rounds: number): string | undefined {
    if (!budget || !progress) return undefined
    if (rounds >= budget.hardRounds) return `达到 ${budget.hardRounds} 轮硬上限`
    if (progress.stalledRounds >= budget.noProgressRounds) return `连续 ${progress.stalledRounds} 轮没有新进展`
    if (rounds === budget.softRounds && progress.stalledRounds > 0) {
      return `达到 ${budget.softRounds} 轮软上限，本轮没有新进展`
    }
    return undefined
  }

  const firstRound = (progress?.rounds ?? 0) + 1
  let stopReason = budgetStop(firstRound - 1)
  let retryStopReason: string | undefined
  for (let round = firstRound; round <= maxRounds && !stopReason; round += 1) {
    if (!options.alive()) return false
    log('round', `第 ${round} 轮`)
    const roundTools = pendingJudgment() ? tools.filter((tool) => JUDGMENT_TOOLS.has(tool.name)) : tools

    /** 本轮模型回复。 */
    let reply
    let llm: LlmClient
    try {
      llm = options.llm()
      if (round === firstRound && llm.prepareImages) {
        const sources = wakeImageSources(provider, wake)
        if (sources.length) {
          const blocks = (await prepare(sources, llm, options.alive)).blocks
          incomingImages = {
            blocks,
            current: () =>
              sources.every(
                ({ record }) =>
                  options.canRead?.(record.chatId) !== false &&
                  (record.src === 'backfill' || currentImageMessage(provider, record)),
              ),
          }
        }
      }
      if (!options.alive()) return false
      reply = await chat(llm, system, roundTools)
    } catch (error) {
      log('error', `模型请求失败：${messageOf(error)}`)
      return false
    }
    if (!options.alive()) return false

    const leakedToolMarkup = DSML_TAG.test(reply.text)
    if (leakedToolMarkup) log('error', '模型正文包含 DSML 工具调用标记，已拦截')

    // 没有工具调用：本轮结束
    if (reply.toolCalls.length === 0) {
      const text = leakedToolMarkup ? '这次没有生成可用的答复，请再试一次。' : reply.text.trim()
      // 本次唤醒已经通过 ask / sendMessage 给主人发过同样内容时，不再重复发送
      if (text !== '' && wake.kind === 'master' && !sentToOwner) {
        options.beforeEffects?.()
        await provider.sendMessage({ kind: 'private', chatId: `private:${provider.ownerUin}` }, text)
      }
      log('stop', '没有更多工具调用，本轮结束')
      return true
    }

    // 把 assistant 的文本 + 工具调用原样记进历史，保证 tool 结果有对应调用
    /** assistant 内容块。 */
    const blocks: AgentContentBlock[] = []
    if (!leakedToolMarkup && reply.text !== '') blocks.push({ type: 'text', text: reply.text })
    for (const call of reply.toolCalls) {
      blocks.push({ type: 'tool-call', id: call.id, name: call.name, arguments: JSON.stringify(call.args) })
    }
    messages.push({ role: 'assistant', content: blocks })

    // 逐个执行工具
    options.beforeEffects?.()
    askingPlan ||= reply.toolCalls.some((call) => call.name === 'ask' && call.args.confirmPlan === true)
    let freshParameterError = false
    for (const [index, rawCall] of reply.toolCalls.entries()) {
      let call = rawCall
      if (!options.alive()) return false
      /** 工具返回。 */
      let returns: Record<string, unknown>
      /** 工具归属的任务。 */
      let owner: string | null = null
      /** 本次调用的发送去重键（只有 ask / sendMessage 才有）。 */
      let sentKey: string | null = null
      let suspended = false
      try {
        const schema = schemas.get(call.name)
        if (!schema) throw new Error(`当前唤醒不可调用工具 ${call.name}，请从本轮提供的工具中选择`)
        if (call.argsError) throw new ToolParameterError('args', call.argsError)
        const requestedId = typeof call.args.jobId === 'string' ? call.args.jobId.trim() : jobId
        const legacyWorkspaceJob = call.name === dshTool.name && requestedId ? store.job(requestedId)?.dsh : undefined
        call = {
          ...call,
          args: validateToolArgs(schema, call.args, {
            ownerChatId: isCurrentOwnerWake() ? `private:${ownerUin}` : undefined,
            jobId,
            now: now(),
            legacyWorkspaceJob: legacyWorkspaceJob?.phase === 'workspace' && !legacyWorkspaceJob.sessionId,
          }),
        }
        const triggerId =
          call.name === 'triggerSubscription' && typeof call.args.id === 'string' ? call.args.id.trim() : ''
        if (judging && call.name === 'triggerSubscription' && !candidates.has(triggerId)) {
          throw new Error('只能触发本次唤醒中待判定的订阅')
        }
        if (pendingJudgment() && !JUDGMENT_TOOLS.has(call.name)) {
          throw new Error('订阅尚未命中，只能查询信息或判定本次订阅')
        }
        const id = typeof call.args.id === 'string' ? call.args.id.trim() : ''
        const requestedJob = typeof call.args.jobId === 'string' ? call.args.jobId.trim() : ''
        const affectedJob =
          call.name === 'job'
            ? id
            : call.name === 'subscription' && id
              ? store.subscription(id)?.jobId
              : call.name === 'scheduler' && id
                ? store.scheduler(id)?.jobId
                : requestedJob || jobId
        const pendingPlan = pendingPlanConfirmation(store, affectedJob || null)
        const draftJob = call.name === 'job' && (call.args.state === undefined || call.args.state === 'needs_info')
        const ownerMessage =
          call.name === 'sendMessage' && !(call.args.attachments as unknown[] | undefined)?.length &&
          isCurrentOwnerWake() && sendsToOwner(call.name, call.args, provider)
        const planAsk = call.name === 'ask' && call.args.confirmPlan === true
        const query = call.name.startsWith('query') || call.name === readMessageImagesTool.name
        const status = call.name === dshTool.name && ['list', 'status', 'files'].includes(String(call.args.action))
        const lookup =
          (call.name === 'subscription' || call.name === 'scheduler') && id && call.args.status === undefined
        const planFeedback =
          call.name === 'triggerSubscription' &&
          (call.args.planDecision === 'revise' || call.args.planDecision === 'cancel')
        if (askingPlan && !planAsk && !query && !draftJob && !ownerMessage && !planFeedback) {
          throw new Error('本轮先向主人确认方案，执行步骤留到确认之后')
        }
        if (
          affectedJob &&
          (pendingPlan || cancelledPlans.has(affectedJob)) &&
          !planAsk &&
          !query &&
          !draftJob &&
          !ownerMessage &&
          !status &&
          !lookup &&
          call.name !== 'triggerSubscription'
        ) {
          throw new Error('该任务尚未取得方案确认，请按主人的回复处理')
        }
        let outcome: ToolOutcome
        sentKey = sentTextKey(call.name, call.args)
        /** 本次唤醒里同一会话已发过的同文本 mid。 */
        const sentMid = call.name === 'sendMessage' && sentKey ? sentTexts.get(sentKey) : undefined
        if (sentMid !== undefined) {
          // 模型有时会在同一唤醒里把同一条提醒发两遍：这里只回放上次的 mid，不再真发
          outcome = {
            returns: {
              ok: true,
              mid: sentMid,
              duplicate: true,
              note: '本次唤醒已向该会话发送过相同内容，已跳过重复发送。',
            },
            jobId,
          }
        } else if (call.name === dshTool.name && options.dshTool) {
          const wordJob =
            call.args.deliverWord === true && (call.args.action === 'start' || call.args.action === 'continue')
          const source = call.args.sourceImage as { chatId?: unknown; mid?: unknown } | undefined
          const sourceCurrent = source
            ? queriedImages.get(JSON.stringify([source.chatId, source.mid]))?.current()
            : undefined
          const imageContextCurrent =
            (!incomingImages || incomingImages.current()) &&
            [...queriedImages.values()].every((image) => image.current())
          if (wordJob && (source ? !sourceCurrent : imageReadFailed || (imagesUsed.size && !imageContextCurrent))) {
            throw new Error('作业图片未能读取，请向主人确认要求，再提交 Word 任务。')
          }
          const selected = [...imagesUsed.values()].filter((ref) =>
            source ? source.chatId === ref.chatId && source.mid === ref.mid : imagesUsed.size === 1,
          )
          const requirements =
            wordJob && files
              ? selected.flatMap((ref) =>
                  currentImageMessage(provider, { ...ref, recalled: false })
                    ? files
                        .readImage(ref)
                        .map((image) =>
                          JSON.stringify({
                            消息: ref.mid,
                            图片: image.index,
                            文字: image.text,
                            画面: image.description,
                          }),
                        )
                    : [],
                )
              : []
          outcome = await options.dshTool(
            call.args,
            jobId,
            (owner) => {
              linkImages(owner)
              options.suspendDsh?.(
                messages.slice(),
                {
                  jobId: owner,
                  callId: call.id,
                  params: call.args,
                  deferredCallIds: reply.toolCalls.slice(index + 1).map((call) => call.id),
                },
                parameterRetryUsed,
                attachmentCheckpoint(),
              )
              suspended = true
            },
            requirements.length ? requirements.join('\n') : undefined,
          )
        } else if (call.name === rangeTool.name && options.chooseRange) {
          outcome = { returns: options.chooseRange(call.args), jobId: null }
        } else if (call.name === queryHistoryTool.name && options.queryHistory && isCurrentOwnerWake()) {
          outcome = { returns: options.queryHistory(call.args), jobId: null }
        } else if (call.name === archiveJobsTool.name && manualArchive && options.archiveJobs && isCurrentOwnerWake()) {
          outcome = { returns: options.archiveJobs(call.args), jobId: null }
        } else if (call.name === readMessageImagesTool.name) {
          const { chatId, mid, refresh } = call.args
          const readImages = provider.readImages?.bind(provider)
          let result: Record<string, unknown>
          if (!canQueryImages() || !llm.prepareImages || !readImages) {
            result = { ok: false, error: '当前会话无法按需读取 QQ 图片' }
          } else if (
            typeof chatId !== 'string' ||
            (!chatId.startsWith('group:') && !chatId.startsWith('private:')) ||
            typeof mid !== 'string' ||
            !mid
          ) {
            result = { ok: false, error: '请提供可读会话的 chatId 和消息 ID' }
          } else {
            const group = chatId.startsWith('group:')
            const sender = group ? undefined : chatId.slice('private:'.length)
            const record = provider
              .readMessages(chatId)
              .find((record) => record.mid === mid && !record.recalled && (group || record.uid === sender))
            const count = record?.segs.filter((type) => type === 'image').length
            if (!record || !count) {
              result = { ok: false, error: '找不到可读的含图消息，或消息已撤回' }
            } else {
              const current = () =>
                options.alive() &&
                canQueryImages() &&
                options.canRead?.(chatId) !== false &&
                currentImageMessage(provider, record)
              const prepared = await prepare(
                [
                  {
                    record,
                    label: `${chatId} 的 QQ 消息 ${mid}`,
                    count,
                    read: (limit, maxBytes) => readImages(record, limit, maxBytes, 'ownerQuery'),
                  },
                ],
                llm,
                current,
                refresh === true,
              )
              const attached = current() ? prepared.blocks.filter((block) => block.type === 'image').length : 0
              const cached = current() ? prepared.cached : 0
              if (attached || cached) {
                const key = JSON.stringify([chatId, mid])
                queriedImages.set(key, { blocks: prepared.blocks, current })
                result = { ok: true, chatId, mid, imageCount: count, attached, ...(cached ? { cached } : {}) }
              } else {
                const details = prepared.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
                result = {
                  ok: false,
                  error: current() && details.length ? details.join(' ') : '本轮未能读取这条消息的图片',
                }
              }
            }
          }
          imageReadFailed = result.ok === false
          outcome = { returns: result, jobId: null }
        } else {
          outcome = await runTool(call.name, call.args, {
            provider,
            store,
            now,
            jobId,
            offlineSubscription,
            dshOwner: Boolean(options.dshTool),
            alive: options.alive,
            canRead: options.canRead,
            canWrite: options.canWrite,
            signal: options.signal,
            files,
            archivedJob: options.archivedJob,
            currentFileBusy: options.currentFileBusy,
            filePlanBlocked: id => Boolean(pendingPlanConfirmation(store, id) || cancelledPlans.has(id)),
            sentTexts,
            attachmentDeliveries,
            canTriggerAttachmentSubscription: (id, mid) => Boolean(matchingAttachmentSource(id, mid)),
            taskAttachmentDelivery,
            canDeliverAttachment: (target, { source }) => {
              if ('jobId' in source) {
                const result = options.scheduledDshResult
                if (result && (result.ok !== true || !source.artifactId ||
                    !Array.isArray(result.artifactIds) || !result.artifactIds.includes(source.artifactId))) return false
                return Boolean(taskAttachmentDelivery(source.jobId, target.chatId))
              }
              return attachmentSources.some(({ id, record }) =>
                subscriptionDelivery(store.subscription(id))?.chatId === target.chatId &&
                !record.recalled && options.canRead?.(record.chatId) !== false &&
                source.chatId === record.chatId && source.messageId === record.mid,
              )
            },
            isOwnerWake: isCurrentOwnerWake,
            queueDshSubscription: options.queueDshSubscription && ((subscription, args) => {
              const sources = judgments.filter(item => item.subscriptionIds.includes(subscription.id) &&
                (args.messageId === undefined || args.messageId === item.rec.mid))
              if (sources.length !== 1) return { ok: false, error: '请指定本次命中的唯一来源消息 ID' }
              const { rec } = sources[0]!
              const observations = typeof args.observations === 'string' && rec.segs?.some(seg => seg === 'image' || seg === 'file')
                ? args.observations.trim().slice(0, 8000) : undefined
              const fileName = typeof args.fileName === 'string' ? args.fileName.trim() : undefined
              return options.queueDshSubscription!(subscription, rec, { observations, fileName })
            }),
            canResolvePlan: (subscription) =>
              isCurrentOwnerWake() &&
              wake.kind === 'master' &&
              subscription.trigger.type === 'reply' &&
              [wake, ...(wake.followups ?? [])].some(
                ({ rec, subscriptionIds }) =>
                  subscriptionIds.includes(subscription.id) &&
                  !rec.recalled &&
                  rec.src === 'live' &&
                  rec.chatId === `private:${ownerUin}` &&
                  rec.uid === ownerUin &&
                  (!rec.replyTo || (subscription.trigger.type === 'reply' && rec.replyTo === subscription.trigger.mid)),
              ),
            jobImages:
              files && canQueryImages()
                ? (job) =>
                    files
                      .imageLinks(job)
                      .flatMap((ref) =>
                        imageReference(ownerUin, selfUin, ref).key === ref.key &&
                        currentImageMessage(provider, { ...ref, recalled: false })
                          ? [{ chatId: ref.chatId, mid: ref.mid, at: ref.at }]
                          : [],
                      )
                : undefined,
            // 定时唤醒没有来源会话，默认目标回落到主人私聊。
            chatId: wake.kind === 'scheduler' ? `private:${provider.ownerUin}` : wake.rec.chatId,
          })
        }
        returns = outcome.returns
        owner = outcome.jobId
        if (owner && returns.planDecision === 'cancel') cancelledPlans.add(owner)
        if (triggerId && returns.ok === true) {
          if (judging) matchedSubscriptionIds.add(triggerId)
          const record = matchingAttachmentSource(triggerId, call.args.messageId)
          if (record && store.subscription(triggerId)?.attachmentDelivery) attachmentSources.push({ id: triggerId, record })
        }
      } catch (error) {
        if (error instanceof ToolParameterError) {
          const key = `${call.name}:${error.field}`
          if (!parameterErrors.has(key)) freshParameterError = true
          parameterErrors.add(key)
          returns = {
            ok: false,
            code: 'INVALID_TOOL_ARGUMENTS',
            field: error.field,
            error: `${error.message}。请修正该字段后再调用。`,
          }
        } else {
          returns = { ok: false, error: messageOf(error) }
        }
      }

      if (suspended) {
        log('stop', '当前执行已挂起，等待 DSH 返回结果')
        return true
      }

      if (!options.alive()) return false
      progress?.record(call, returns)
      if (owner && call.name !== dshTool.name) {
        jobId = owner
        linkImages(jobId)
        store.addToolResult(owner, { name: call.name, params: call.args, returns, at: now() })
      }
      options.checkpoint?.()
      const failed = returns.ok === false
      const failureDetail =
        failed && typeof returns.error === 'string'
          ? redact(returns.error).replace(/\s+/g, ' ').trim().slice(0, 200)
          : ''
      const requestedJob =
        call.name === dshTool.name && typeof call.args.jobId === 'string' ? store.job(call.args.jobId) : null
      if (failureDetail) lastFailure = { detail: failureDetail, jobId: requestedJob?.id ?? jobId }
      const description =
        call.name === dshTool.name
          ? [String(call.args.action), owner ?? (failed ? (requestedJob?.id ?? jobId) : null), failureDetail]
              .filter(Boolean)
              .join(' ')
          : failed
            ? `${failureDetail || '工具执行失败'} | 参数 ${summarize(toolLogMaxChars, call.args)}`
            : summarize(toolLogMaxChars, call.args, returns)
      log('tool', `${call.name}${failed ? ' 失败' : ''}：${description}`)
      // 记下「本次唤醒已给主人私聊发过消息」，最后一轮就不再重复同一段话
      if (returns.ok !== false && (returns.sentByDsh === true || sendsToOwner(call.name, call.args, provider)))
        sentToOwner = true
      // 记下本次唤醒已发到各会话的文本，后续同文本调用直接跳过
      if (returns.ok !== false && sentKey && typeof returns.mid === 'string') sentTexts.set(sentKey, returns.mid)
      messages.push(toolMessage(call.id, returns))
      if (returns.waitingForPlan === true) {
        log('stop', '已发送方案，等待主人确认')
        return true
      }
    }
    progress?.finishRound()
    stopReason = budgetStop(round) ?? (progress?.stalledRounds ? retryStopReason : undefined)
    retryStopReason = undefined
    if (stopReason && !parameterRetryUsed && freshParameterError && round < maxRounds) {
      retryStopReason = stopReason
      stopReason = undefined
      parameterRetryUsed = true
      log('round', '参数校验失败，保留一轮纠错机会')
    }
    options.afterTools?.({
      messages: messages.slice(),
      jobId,
      matchedSubscriptionIds: [...matchedSubscriptionIds],
      parameterRetryUsed,
      ...attachmentCheckpoint(),
    })
  }

  log('stop', `${stopReason ?? `达到最大轮数 ${maxRounds}`}，停止`)
  if (options.alive() && isCurrentOwnerWake()) {
    const relatedJob = lastFailure?.jobId ?? jobId
    const relatedName = relatedJob ? store.job(relatedJob)?.name : undefined
    const lines = [`这次处理${stopReason ?? `已达到 ${maxRounds} 轮上限`}，后续步骤已暂停。`]
    if (relatedJob) lines.push(relatedName ? `关联任务「${relatedName}」。` : `关联任务 ${relatedJob}。`)
    if (lastFailure) lines.push(`最近一次工具失败：${lastFailure.detail}`)
    let text = lines.join('\n')
    try {
      const final = await chat(
        options.llm(),
        `${system}\n\n工具执行已结束。直接给出已有结果，信息不足时说明已查到什么、还有什么没有完成。只依据本次请求及已取得的结果，不要调用工具，也不要把未执行的操作说成已完成。已通过工具给主人发送过的内容无需复述。`,
        [],
        AbortSignal.timeout(FINAL_REPLY_TIMEOUT_MS),
      )
      if (DSML_TAG.test(final.text)) log('error', '收尾答复包含 DSML 工具调用标记，已拦截')
      else if (!final.toolCalls.length && final.text.trim()) text = final.text.trim()
    } catch (error) {
      log('error', `轮数上限后的答复生成失败：${messageOf(error)}`)
    }
    if (!options.alive() || !isCurrentOwnerWake()) return false
    try {
      options.beforeEffects?.()
      const result = await provider.sendMessage({ kind: 'private', chatId: `private:${ownerUin}` }, text)
      if (!result.ok) log('error', '轮数上限提示未送达主人私聊')
    } catch {
      log('error', '轮数上限提示未送达主人私聊')
    }
  }
  return false
}

/** 兼容尚未单独保存订阅命中 ID 的离线执行记录。 */
function previouslyMatchedSubscriptions(messages: AgentMessage[], candidates: ReadonlySet<string>): Set<string> {
  const matched = new Set<string>()
  const calls = new Map<string, string>()
  for (const message of messages) {
    if (message.role === 'assistant') {
      calls.clear()
      for (const block of message.content) {
        if (block.type !== 'tool-call' || block.name !== 'triggerSubscription') continue
        const args = JSON.parse(block.arguments) as { id?: unknown }
        if (typeof args.id === 'string' && candidates.has(args.id.trim())) calls.set(block.id, args.id.trim())
      }
    } else if (message.role === 'tool') {
      const id = calls.get(message.toolCallId)
      const result = message.content[0]
      if (id && result?.type === 'text' && JSON.parse(result.text)?.ok === true) matched.add(id)
    }
  }
  return matched
}

/** 获取本轮主人私聊和订阅判断所需的图片来源。 */
function wakeImageSources(provider: ChatProvider, wake: WakeCause): ImageInput[] {
  if (!provider.readImages) return []
  const readImages = provider.readImages.bind(provider)
  const records =
    wake.kind === 'master'
      ? [wake, ...(wake.followups ?? [])]
          .map(({ rec }) => rec)
          .filter(
            (rec) =>
              rec.src === 'live' && rec.chatId === `private:${provider.ownerUin}` && rec.uid === provider.ownerUin,
          )
      : (wake.kind === 'batch' ? wake.items : wake.kind === 'judge' || wake.kind === 'subscription' ? [wake] : [])
          .filter((item) => {
            const { rec } = item
            if (rec.src === 'backfill') return rec.bf === 'restart' || rec.bf === 'reconnect'
            return item.kind === 'judge' && item.subscriptionIds.length > 0
          })
          .map(({ rec }) => rec)
  return records.flatMap((rec, index) => {
    if (rec.recalled) return []
    const count = rec.segs?.filter((type) => type === 'image').length ?? 0
    if (!count) return []
    const label = rec.mid === null ? `本轮第 ${index + 1} 条消息` : `QQ 消息 ${rec.mid}`
    const source = rec.src === 'live' ? 'subscription' : undefined
    return [{ record: rec, label, count, read: (limit, maxBytes) => readImages(rec, limit, maxBytes, source) }]
  })
}

export function toolMessage(id: string, returns: Record<string, unknown>): AgentMessage {
  return { role: 'tool', toolCallId: id, content: [{ type: 'text', text: JSON.stringify(returns) }] }
}

/**
 * 判断一次工具调用是不是在给主人私聊发消息。
 * @param name 工具名。
 * @param args 调用参数。
 * @param provider QQ 抽象（取主人号）。
 * @returns 是 ask / sendMessage 且 target 为主人私聊时为 true。
 */
function sendsToOwner(name: string, args: Record<string, unknown>, provider: ChatProvider): boolean {
  if (name !== 'ask' && name !== 'sendMessage') return false
  const target = args.target as { chatId?: unknown } | undefined
  return target?.chatId === `private:${provider.ownerUin}`
}

/**
 * 取「会话 + 文本」的发送去重键。
 * @param name 工具名（只认 ask / sendMessage）。
 * @param args 已校验的工具参数。
 * @returns 去重键；不是发消息工具、缺少会话或文本时返回 null。
 */
function sentTextKey(name: string, args: Record<string, unknown>): string | null {
  if (name !== 'ask' && name !== 'sendMessage') return null
  if (name === 'sendMessage' && Array.isArray(args.attachments) && args.attachments.length) return null
  const target = args.target as { chatId?: unknown } | undefined
  const text = typeof args.text === 'string' ? args.text.trim() : ''
  if (!text || typeof target?.chatId !== 'string') return null
  return `${target.chatId}\u0000${text}`
}

/**
 * 取这次唤醒的初始归属任务。
 * @param store 实体仓库。
 * @param wake 唤醒来源。
 * @returns 任务 id；没有返回 null。
 */
function initialJobId(store: EntityStore, wake: WakeCause): string | null {
  if (wake.kind === 'batch') {
    const jobs = new Set(wake.items.map((item) => initialJobId(store, item)))
    return jobs.size === 1 ? (jobs.values().next().value ?? null) : null
  }
  if (wake.kind === 'subscription') return wake.jobId
  if (wake.kind === 'scheduler') return wake.jobId
  if (wake.kind === 'judge') {
    for (const id of wake.subscriptionIds) {
      const job = store.subscription(id)?.jobId ?? null
      if (job) return job
    }
  }
  return null
}

/**
 * 把错误压成一句话。
 * @param error 捕获到的异常。
 * @returns 错误描述。
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 把一次工具调用压成一行日志。
 * @param args 调用参数。
 * @param returns 返回结果。
 * @param maxChars 最大摘要长度，0 表示不截断。
 * @returns 一行脱敏后的说明。
 */
function summarize(maxChars: number, args: Record<string, unknown>, returns?: Record<string, unknown>): string {
  const text = redact(returns ? `${JSON.stringify(args)} → ${JSON.stringify(returns)}` : JSON.stringify(args))
  return maxChars > 0 && text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
}
