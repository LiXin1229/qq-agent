import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute } from 'node:path'
import type { FeedRecord } from '../qq-msg-store/index.js'
import type { DshAnswer, DshLocation, DshQuestion, DshQuestionRequest, DshResult, DshSessionPort } from './dsh-port.js'
import type { ToolSchema } from './llm.js'
import type { ChatProvider } from './ports.js'
import type { EntityStore } from './store.js'
import type { TaskFiles } from './task-files.js'
import { ask as askTool, type ToolOutcome } from './tools.js'
import type { DshJob, Job, JobState, WordDelivery } from './types.js'

export const dshTool: ToolSchema = {
  name: 'dshSession',
  description: '执行 DSH 任务并管理任务交付物。start 提交或补工作区，continue 提交下一步，status 查状态，list 查任务，workspaces 查工作区，stop 停止，answer 转交回答。files 列出任务已归档文件，sendFile 按主人要求将归档文件发给主人。',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['workspaces', 'list', 'start', 'continue', 'status', 'stop', 'answer', 'files', 'sendFile'] },
      jobId: { type: 'string', description: '已有 QQ 任务编号，如 job-3。start 或 continue 省略时默认当前任务；start 没有当前任务时会创建一个。' },
      title: { type: 'string', description: 'start 时的简短任务名' },
      task: { type: 'string', description: 'start 或 continue 的具体要求，只传完成主人本次任务所需的信息' },
      workspace: { type: 'string', description: '工作区精确名称、ID 或主人提供的绝对目录，若不清楚可省略并让工具提问' },
      deliverWord: { type: 'boolean', description: '主人要求完成任务并把 Word 文档给他时，在 start 或 continue 传 true；首次提交可用任务自己的工作目录。' },
      sourceImage: {
        type: 'object', properties: { chatId: { type: 'string' }, mid: { type: 'string' } },
        required: ['chatId', 'mid'], additionalProperties: false,
        description: 'Word 任务的原题所在图片消息，使用 readMessageImages 已确认的会话 ID 和消息 ID。',
      },
      file: { type: 'string', description: 'sendFile 使用 files 返回的文件 id；只有一个归档文件时可省略。' },
      answers: {
        type: 'array', description: '按原题 ID 转交主人真实回答。selected 使用原选项标签，custom 为自由回答。',
        items: {
          type: 'object', properties: {
            id: { type: 'string' }, selected: { type: 'array', items: { type: 'string' } }, custom: { type: 'string' },
          }, required: ['id', 'selected'], additionalProperties: false,
        },
      },
    },
    required: ['action'], additionalProperties: false,
  },
}

interface DshJobsOptions {
  port: DshSessionPort
  provider: ChatProvider
  store: EntityStore
  now: () => number
  save: () => void
  files?: TaskFiles
  error: (message: string) => void
  isWaiting: (jobId: string) => boolean
  complete: (jobId: string, sessionId: string | undefined, result: DshResult) => (() => void) | undefined
}

type DelegatedJob = Job & { dsh: DshJob }
type Running = { abort: AbortController; submitted: boolean; stopping: boolean }
type ForegroundQuestion = { signal?: AbortSignal; resolve(answers: DshAnswer[]): void; reject(reason: unknown): void }

const DSH_MENTION = /\bdsh\b|deep\s*seek\s*harness/i
const ACTIVE_PHASES = new Set<DshJob['phase']>(['submitting', 'running', 'approval', 'question'])

/** QQ Job 管理 DSH 提交、并发、提问和结果投递。 */
export function createDshJobs({ port, provider, store, now, save, files, error, isWaiting, complete }: DshJobsOptions) {
  const running = new Map<DelegatedJob, Running>()
  const foreground = new Map<DelegatedJob, ForegroundQuestion>()
  const acknowledgements = new Map<DelegatedJob, Promise<boolean>>()
  let closed = false

  /** 校验 Job 实例、QQ 账号和当前生命周期。 */
  const owned = (job: Job | null): job is DelegatedJob => Boolean(!closed && job?.dsh &&
    job.dsh.ownerUin === provider.ownerUin && job.dsh.botUin === provider.selfUin && store.job(job.id) === job)

  /** 只允许当前账号收到自己的任务消息，并经由现有 QQ 写权限出口。 */
  async function notify(job: DelegatedJob, text: string): Promise<boolean> {
    if (!owned(job)) return false
    try {
      const sent = await provider.sendMessage(target(job), text)
      if (!sent.ok) throw new Error('网关未确认发送成功')
      return true
    } catch {
      error(`DSH 任务 ${job.id} 的 QQ 通知未送达`)
      return false
    }
  }

  /** 更新 Job 的状态和摘要并立即落盘。 */
  function update(job: DelegatedJob, phase: DshJob['phase'], summary: string, state?: JobState): void {
    job.dsh.phase = phase
    store.updateJob(job.id, {
      abstract: summary,
      state: state ?? (phase === 'workspace' || phase === 'question' || phase === 'approval' ? 'needs_info'
        : phase === 'done' ? 'done' : ACTIVE_PHASES.has(phase) ? 'running' : 'stopped'),
    })
    save()
  }

  /** 重发尚未确认送达的最终通知。 */
  async function deliverResult(job: DelegatedJob): Promise<void> {
    const text = job.dsh.notification
    if (text && await notify(job, text) && owned(job) && job.dsh.notification === text) {
      delete job.dsh.notification
      save()
    }
  }

  /** 关闭本任务当前的 QQ 提问订阅。 */
  function clearQuestion(job: DelegatedJob, answered = false): void {
    const id = job.dsh.question?.subscriptionId
    const subscription = id ? store.subscription(id) : null
    if (subscription?.status === 'active') store.updateSubscription(subscription.id, {
      status: 'ended', ...(answered ? { triggeredCount: subscription.triggeredCount + 1, lastTriggeredAt: now() } : {}),
    })
    delete job.dsh.question
  }

  /** 关联 QQ ask 的一次性订阅，用于范围检查和后续回复匹配。 */
  async function ask(job: DelegatedJob, question: NonNullable<DshJob['question']>, text: string): Promise<boolean> {
    const result = await askTool({
      jobId: job.id, target: target(job), text,
      replyScope: { ...target(job), senders: [job.dsh.ownerUin] },
    }, { provider, store, now, jobId: job.id, chatId: target(job).chatId, alive: () => owned(job) && job.dsh.question === question })
    const subscriptionId = result.returns.subscriptionId
    if (typeof subscriptionId !== 'string') return false
    if (!owned(job) || job.dsh.question !== question) {
      store.updateSubscription(subscriptionId, { status: 'ended' })
      return false
    }
    question.subscriptionId = subscriptionId
    save()
    return true
  }

  /** 先持久化上传意图，重启后只恢复结果，避免重复发送已可能送达的附件。 */
  async function deliverWord(job: DelegatedJob, result: DshResult, paths: string[], current: () => boolean): Promise<void> {
    const delivery = job.dsh.wordDelivery
    if (!delivery) return
    if (delivery.status === 'sending') {
      job.dsh.wordDelivery = { ...delivery, status: 'unknown', reason: '上次上传中断，送达状态待确认。' }
      return
    }
    if (delivery.status !== 'pending') return
    const documents = paths.filter(path => extname(path).toLowerCase() === '.docx')
    if (result.state !== 'done' || documents.length !== 1) {
      job.dsh.wordDelivery = { status: 'missing', reason: documents.length > 1 ? '本轮交付了多个 Word 文档，请指定要发送的文件。' : '本轮未归档 Word 文档。' }
      return
    }
    const id = documents[0]!
    const file = await files?.artifact(job, id)
    if (!current()) return
    if (!file || file.bytes === 0 || !provider.sendOwnerFile) {
      job.dsh.wordDelivery = { status: 'failed', file: id, reason: '归档文件或 QQ 文件上传服务不可用。' }
      return
    }
    job.dsh.wordDelivery = { status: 'sending', file: id }
    save()
    let deliveryResult: WordDelivery
    try {
      await provider.sendOwnerFile(job.dsh.ownerUin, file, current)
      deliveryResult = { status: 'sent', file: id }
    } catch {
      deliveryResult = { status: 'failed', file: id, reason: 'QQ 网关未确认文件送达，可从任务归档中重发。' }
    }
    if (!current()) return
    job.dsh.wordDelivery = deliveryResult
    save()
  }

  /** 查看任务归档或把其中指定的一份上传给当前主人。 */
  async function taskFile(job: DelegatedJob, action: 'files' | 'sendFile', id: string, alive: () => boolean): Promise<ToolOutcome> {
    if (!files) return fail('任务归档不可用')
    const current = () => alive() && owned(job)
    const ids = job.dsh.artifacts ?? []
    if (action === 'files') {
      const entries = await Promise.all(ids.map(id => files.artifact(job, id)))
      if (!current()) return fail('当前任务已失效')
      return ok(job, { files: entries.flatMap(entry => entry ? [{ id: entry.id, name: entry.name, bytes: entry.bytes }] : []) })
    }
    const selected = id || (ids.length === 1 ? ids[0] : undefined)
    if (!selected) return fail('请用 files 查看任务文件，并指定要发送的文件')
    if (job.dsh.wordDelivery?.status === 'sending' && job.dsh.wordDelivery.file === selected) return fail('该文件正在发送，请等待结果')
    const file = await files.artifact(job, selected)
    if (!file || !current()) return fail('找不到当前任务的归档文件')
    if (!provider.sendOwnerFile) return fail('当前 QQ 网关未启用文件上传')
    try {
      await provider.sendOwnerFile(job.dsh.ownerUin, file, current)
    } catch {
      return fail('QQ 网关未确认文件送达，归档文件仍可查看')
    }
    const word = job.dsh.wordDelivery
    if (current() && job.dsh.phase === 'done' && word && (word.file === selected ||
        (word.status === 'missing' && extname(selected).toLowerCase() === '.docx'))) {
      job.dsh.wordDelivery = { status: 'sent', file: selected }
      update(job, 'done', `${job.dsh.result ?? 'DSH 已完成'}\nWord 文档已发至主人私聊。`)
    }
    return ok(job, { sent: true, file: { id: file.id, name: file.name } })
  }

  /** 写入本次工具结果，恢复原来的 Agent 执行。旧任务沿用完成通知。 */
  async function finish(job: DelegatedJob, result: DshResult): Promise<void> {
    if (!owned(job)) return
    const { location, sessionId, turn } = job.dsh
    const current = () => owned(job) && job.dsh.turn === turn
    let archivedPaths: string[] = []
    const presented = result.presentedFiles
    if (files && location && sessionId && turn && result.state === 'done' && presented?.length) {
      const saved = await files.archive(job, location.cwd, JSON.stringify([sessionId, turn]), presented, current)
        .catch(() => ({ artifacts: [], skipped: presented.map(path => basename(path)) }))
      if (!current()) return
      archivedPaths = saved.artifacts
      if (saved.artifacts.length) job.dsh.artifacts = [...new Set([...(job.dsh.artifacts ?? []), ...saved.artifacts])]
      result.archived = saved.artifacts.map(path => `jobs/${job.storageId}/${path}`)
      result.skippedArtifacts = saved.skipped
      if (saved.skipped.length) error(`DSH 任务 ${job.id} 有 ${saved.skipped.length} 个交付文件无法归档`)
    }
    if (job.dsh.wordDelivery) {
      await deliverWord(job, result, archivedPaths, current)
      if (!current()) return
      result.wordDelivery = job.dsh.wordDelivery
    }
    clearQuestion(job)
    delete job.dsh.pendingTask
    running.delete(job)
    const labels = { done: '已完成', failed: '失败', stopped: '已停止', interrupted: '执行中断' }
    const summary = clip(result.text, 1200)
    job.dsh.result = summary
    const delivery = result.wordDelivery
    const word = delivery?.status === 'sent' ? '\nWord 文档已通过 QQ 私聊发送。' : (delivery?.reason ? `\n${delivery.reason}` : '')
    const wordState = delivery && result.state === 'done' ? (delivery.status === 'sent' ? 'done' : 'needs_info') : undefined
    const resume = complete(job.id, job.dsh.sessionId, { ...result, text: clip(result.text, 12000) })
    if (resume) {
      update(job, result.state, `DSH 本次执行${labels[result.state]}：${summary}${word}`, wordState ?? 'running')
      resume()
      return
    }
    const archived = result.archived?.length ? `\n已归档：${result.archived.map(path => basename(path)).join('、')}` : ''
    job.dsh.notification = `DSH 任务 ${job.id} ${labels[result.state]}\n${summary}${archived}${word}`
    update(job, result.state, `${labels[result.state]}：${summary}${word}`, wordState)
    await deliverResult(job)
  }

  /** 等候本轮宿主执行结束。宿主原生追问超时后可继续等待 QQ 回复。 */
  async function observe(job: DelegatedJob, operation: Running): Promise<void> {
    const { sessionId, turn } = job.dsh
    if (!sessionId || !turn) return
    try {
      const result = await port.result(sessionId, turn).catch((): DshResult => ({
        state: 'interrupted', text: '暂时无法读取 DSH 执行结果，可在桌面会话查看。',
      }))
      if (!owned(job) || running.get(job) !== operation || job.dsh.turn !== turn) return
      if (job.dsh.question?.callId && result.state === 'done' && !operation.stopping) return
      await finish(job, result)
    } finally {
      if (running.get(job) === operation) running.delete(job)
    }
  }

  /** 在 QQ 的唤醒队列外发起或接续一轮 DSH 执行。 */
  function launch(job: DelegatedJob, location: DshLocation, task: string, word: boolean): ToolOutcome {
    const operation: Running = { abort: new AbortController(), submitted: false, stopping: false }
    const requestId = `qq-luma-${randomUUID()}`
    running.set(job, operation)
    clearQuestion(job, true)
    job.dsh.location = location
    job.dsh.turn = { requestId }
    delete job.dsh.pendingTask
    delete job.dsh.result
    delete job.dsh.notification
    job.dsh.wordDelivery = word ? { status: 'pending' } : undefined
    update(job, 'submitting', '正在提交给 DSH')
    const ack = defer<boolean>()
    acknowledgements.set(job, ack.promise)
    void (async () => {
      try {
        const sessionId = job.dsh.sessionId ?? await port.create(location)
        if (!owned(job) || running.get(job) !== operation) return
        operation.abort.signal.throwIfAborted()
        job.dsh.sessionId = sessionId
        save()
        const output = word ? '完成要求后，用可用的文档工具在当前工作区生成一份真实的 Word（.docx）文档，检查能正常打开，再用 present 声明这份最终文档。QQ Agent 会归档并投递。'
          : '若主人要求交付独立文件，将文件保存到所选工作区内，并用 present 声明最终交付物以便归档。'
        const prompt = `${task}\n\n本任务来自 QQ。缺信息时用 ask_user_question 提出简短问题。操作授权沿用 DSH 桌面流程。${output}结束时用中文简述结果和需要主人处理的事项。`
        await port.submit(sessionId, requestId, prompt, operation.abort.signal)
        operation.submitted = true
        if (operation.stopping) port.stop(sessionId, { requestId })
        if (!owned(job) || running.get(job) !== operation) return
        if (job.dsh.phase === 'submitting') update(job, 'running', 'DSH 已接收，正在执行')
        ack.resolve(!operation.stopping && await notify(job, `已交给 DSH，正在执行（${job.id}）。`))
        await observe(job, operation)
      } catch (cause) {
        if (owned(job) && running.get(job) === operation) await finish(job, operation.stopping
          ? { state: 'stopped', text: '已撤销本次提交。' } : { state: 'failed', text: briefError(cause) })
      } finally {
        ack.resolve(false)
        if (acknowledgements.get(job) === ack.promise) acknowledgements.delete(job)
        if (running.get(job) === operation) running.delete(job)
      }
    })().catch(() => error(`DSH 任务 ${job.id} 状态写入失败`))
    return ok(job, { sentByDsh: true, phase: 'submitting' })
  }

  /** 接收 DSH 普通追问。涉及审阅或授权的宿主请求交回桌面端。 */
  function onQuestion(request: DshQuestionRequest): Promise<DshAnswer[]> | undefined {
    const job = store.jobs().find(item => owned(item) && item.dsh.sessionId === request.sessionId)
    if (!job || !owned(job) || !running.has(job) || request.signal?.aborted) return
    if (request.questions.some(question => question.intent !== undefined) || job.dsh.question) {
      onApproval(request.sessionId, true)
      return
    }
    const question = { callId: request.callId, questions: request.questions }
    const deferred = defer<DshAnswer[]>()
    const wait = { signal: request.signal, resolve: deferred.resolve, reject: deferred.reject }
    foreground.set(job, wait)
    job.dsh.question = question
    update(job, 'question', '等待主人回答 DSH 的问题')
    const abort = () => deferred.reject(request.signal?.reason)
    request.signal?.addEventListener('abort', abort, { once: true })
    void Promise.resolve(acknowledgements.get(job)).then(() => {
      if (!owned(job) || job.dsh.question !== question) return false
      return ask(job, question, renderQuestion(job, request.questions))
    }).then(sent => {
      if (!sent) deferred.reject(new Error('QQ 提问未送达'))
    }, deferred.reject)
    return deferred.promise.finally(() => {
      request.signal?.removeEventListener('abort', abort)
      if (foreground.get(job) === wait) foreground.delete(job)
      const timedOut = question.callId && request.signal?.reason?.code === 'ASK_TIMED_OUT'
      if (owned(job) && job.dsh.question === question && !timedOut) {
        clearQuestion(job)
        update(job, 'running', 'DSH 正在执行')
      }
    })
  }

  /** 只转发授权提示，不处理宿主的授权请求。 */
  function onApproval(sessionId: string, waiting: boolean): void {
    const job = store.jobs().find(item => owned(item) && item.dsh.sessionId === sessionId)
    if (!job || !owned(job) || !running.has(job)) return
    if (!waiting) {
      if (job.dsh.phase === 'approval') update(job, 'running', '桌面端已处理确认，DSH 继续执行')
      return
    }
    if (job.dsh.phase === 'approval') return
    if (!job.dsh.question) update(job, 'approval', 'DSH 等待桌面端确认')
    void Promise.resolve(acknowledgements.get(job)).then(() => {
      if (running.has(job)) return notify(job, `DSH 任务 ${job.id} 需要在 DSH 桌面端确认，请打开对应会话处理。`)
    })
  }

  const offQuestion = port.onQuestion(onQuestion)
  const offApproval = port.onApproval(onApproval)

  /** 活跃的工作区提问单独参与消歧。 */
  function workspaceQuestions() {
    return store.jobs().flatMap(job => {
      if (!owned(job) || job.dsh.phase !== 'workspace' || !job.dsh.question?.subscriptionId) return []
      const sub = store.subscription(job.dsh.question.subscriptionId)
      return sub?.status === 'active' && sub.trigger.type === 'reply' ? [{ job, sub, mid: sub.trigger.mid }] : []
    })
  }

  /** 简短的工作区回复可直接继续原任务，无需模型重新提交。 */
  function workspaceReply(message: FeedRecord) {
    const questions = workspaceQuestions()
    if (!questions.length) return null
    const text = message.text.trim()
    const id = /^\s*(job-\d+)\s*(?:[:：]\s*)?/i.exec(text)
    const choice = workspaceChoice(text.slice(id?.[0].length ?? 0))
    const workspaces = port.workspaces()
    const matches = workspaces.filter(item => workspaceNames(item).some(name => name.toLowerCase() === choice))
    if (!choice || matches.length !== 1) return null
    const candidates = questions.filter(({ job, sub, mid }) =>
      message.at >= Math.floor(sub.createdAt / 1000) * 1000 &&
      (!message.replyTo || message.replyTo === mid) && (!id || id[1]!.toLowerCase() === job.id))
    return candidates.length ? { candidates, workspace: matches[0]! } : null
  }

  /** 二次确认时按回复引用或明确的任务号匹配。裸回复只在唯一待答时可用。 */
  function matchesReply(job: DelegatedJob, messages: FeedRecord[]): boolean {
    const id = job.dsh.question?.subscriptionId
    const sub = id ? store.subscription(id) : null
    if (sub?.status !== 'active' || sub.trigger.type !== 'reply') return false
    const mid = sub.trigger.mid
    const pending = store.subscriptions().filter(item => item.status === 'active' && item.trigger.type === 'reply' &&
      item.scope.some(scope => scope.chatId === target(job).chatId))
    return messages.some(message => {
      if (message.at < Math.floor(sub.createdAt / 1000) * 1000) return false
      if (message.replyTo) return message.replyTo === mid
      const ids = message.text.toLowerCase().match(/\bjob-\d+\b/g) ?? []
      return ids.length ? ids.every(value => value === job.id) : pending.length === 1 && !DSH_MENTION.test(message.text)
    })
  }

  /** 用合法选项或主人原话回答原生 DSH 问题。 */
  async function answer(job: DelegatedJob, value: unknown, messages: FeedRecord[]): Promise<ToolOutcome> {
    const question = job.dsh.question
    const sessionId = job.dsh.sessionId
    if (!question?.questions.length || !sessionId || !matchesReply(job, messages)) return fail('请让主人引用 DSH 的问题或指定任务编号')
    const answers = readAnswers(value, question.questions)
    if (!answers) return fail('请转交每个问题对应的真实答案，选项用原标签')
    const wait = foreground.get(job)
    if (wait && !wait.signal?.aborted) {
      clearQuestion(job, true)
      update(job, 'running', '已回答 DSH 的问题，继续执行')
      wait.resolve(answers)
      return ok(job)
    }
    const callId = question.callId
    if (!callId || !await port.answer(sessionId, callId, answers)) {
      return fail('这道问题当前无法在 QQ 中提交，请在 DSH 桌面端查看')
    }
    if (!owned(job) || job.dsh.question !== question) return fail('任务已变更')
    const operation: Running = { abort: new AbortController(), submitted: true, stopping: false }
    running.set(job, operation)
    clearQuestion(job, true)
    job.dsh.turn = { callId }
    update(job, 'running', '已回答 DSH 的问题，继续执行')
    void observe(job, operation).catch(() => error(`DSH 任务 ${job.id} 状态写入失败`))
    return ok(job)
  }

  /** 先撤销提交或请求中止，等宿主结果回报实际停止状态。 */
  function stop(job: DelegatedJob): ToolOutcome {
    const operation = running.get(job)
    const { sessionId, turn } = job.dsh
    if (operation?.submitted && sessionId && turn && !port.stop(sessionId, turn)) return fail('DSH 当前无法确认停止，可能本轮已经结束')
    if (operation) {
      operation.stopping = true
      if (!operation.submitted) operation.abort.abort()
      return ok(job, { stopping: true })
    }
    if (job.dsh.phase === 'approval' || job.dsh.phase === 'question' || job.dsh.phase === 'workspace' || job.dsh.phase === 'submitting') {
      void finish(job, { state: 'stopped', text: '已停止等待，本次任务已关闭。' }).catch(() => error(`DSH 任务 ${job.id} 状态写入失败`))
      return ok(job, { sentByDsh: true })
    }
    return ok(job, { phase: job.dsh.phase })
  }

  return {
    /** 处理明确的目录回复，保留原任务的挂起上下文与结果回传。 */
    async acceptWorkspaceReply(message: FeedRecord): Promise<boolean> {
      if (!port.available()) return false
      const reply = workspaceReply(message)
      if (!reply) return false
      if (reply.candidates.length > 1) {
        const choices = reply.candidates.map(({ job }) => `${job.id}「${job.name}」`).join('、')
        await provider.sendMessage({ kind: 'private', chatId: message.chatId },
          `有多个 DSH 任务在等工作区：${choices}。请引用对应提问，或回复「任务编号 用 ${reply.workspace.title}」。`)
        return true
      }
      const { job } = reply.candidates[0]!
      const task = job.dsh.pendingTask ?? job.description
      if (!task) return false
      launch(job, { cwd: reply.workspace.path, workspaceId: reply.workspace.id }, task, Boolean(job.dsh.wordDelivery))
      return true
    },

    /** 明确引用 DSH 提问时，回复交给该任务而非离线定时消歧。 */
    quotesQuestion(message: FeedRecord): boolean {
      if (!message.replyTo) return false
      return store.jobs().filter(owned).some(job => {
        const id = job.dsh.question?.subscriptionId
        const sub = id ? store.subscription(id) : null
        return sub?.status === 'active' && sub.trigger.type === 'reply' && sub.trigger.mid === message.replyTo
      })
    },

    /** 仅调用方通过主人实时私聊检查之后才给模型提供此工具。 */
    async execute(
      args: Record<string, unknown>, currentJobId: string | null, messages: FeedRecord[],
      alive: () => boolean, suspend: (jobId: string) => void, imageRequirements?: string,
    ): Promise<ToolOutcome> {
      if (!alive() || !messages.length) return fail('仅当前主人的实时私聊可调用 DSH')
      if (args.action === 'list') return ok(null, { jobs: store.jobs().filter(owned).map(view) })
      const fileAction = args.action === 'files' || args.action === 'sendFile'
      if (!fileAction && args.action !== 'status' && !port.available()) return fail('DSH 宿主会话服务不可用')
      if (args.action === 'workspaces') return ok(null, { workspaces: port.workspaces() })
      const id = asText(args.jobId) || (fileAction || args.action === 'start' || args.action === 'continue' ? currentJobId : null)
      let job = id ? store.job(id) : null
      if (id && (!job || (job.dsh && !owned(job)))) return fail(`找不到当前账号可用的任务 ${id}`)
      if (args.action === 'start') {
        const waitingForWorkspace = owned(job) && job.dsh.phase === 'workspace' ? job : null
        if (owned(job) && !waitingForWorkspace && (job.dsh.sessionId || isWaiting(job.id) || running.has(job) || ACTIVE_PHASES.has(job.dsh.phase))) {
          return fail('此任务已有 DSH 会话或正在运行，后续执行请用 continue')
        }
        const task = waitingForWorkspace ? waitingForWorkspace.dsh.pendingTask ?? waitingForWorkspace.description : asText(args.task)
        if (!task) return fail('请提供明确的 DSH 任务内容')
        const word = waitingForWorkspace ? Boolean(waitingForWorkspace.dsh.wordDelivery) : args.deliverWord === true
        if (word && !files) return fail('任务归档不可用，无法生成并回传 Word')
        const workspace = asText(args.workspace)
        const useTaskDir = word && !workspace && !waitingForWorkspace
        const workspaces = useTaskDir ? [] : port.workspaces()
        let location = useTaskDir ? null : await resolveLocation(workspace, workspaces, messages)
        if (closed || !alive()) return fail('QQ 账号已变更')
        if (waitingForWorkspace) {
          const question = workspaceQuestions().find(item => item.job === waitingForWorkspace)
          const selected = workspaces.find(item => item.id === location?.workspaceId)
          // 完整请求由模型关联原任务。核对末尾的独立目录选项，避免把裸回复或主题中的同名词当作确认。
          const restated = question && selected && messages.some(message => {
            if (message.replyTo || /\bjob-\d+\b/i.test(message.text) || message.at < Math.floor(question.sub.createdAt / 1000) * 1000) return false
            const separator = Math.max(message.text.lastIndexOf('，'), message.text.lastIndexOf(','), message.text.lastIndexOf('\n'))
            if (separator <= 0 || !message.text.slice(0, separator).trim()) return false
            const choice = workspaceChoice(message.text.slice(separator + 1))
            return workspaceNames(selected).some(name => name.toLowerCase() === choice)
          })
          if (!matchesReply(waitingForWorkspace, messages) && !restated) return fail('请引用对应的工作区问题或指定任务编号')
        }
        job ??= store.createJob({ name: clip(asText(args.title) || task, 80), description: task })
        if (useTaskDir && files) location = { cwd: files.workspace(job) }
        job.dsh ??= { ownerUin: provider.ownerUin, botUin: provider.selfUin, phase: 'workspace' }
        const delegated = job as DelegatedJob
        const instructions = !waitingForWorkspace && word ? withImageRequirements(task, imageRequirements) : task
        if (!isWaiting(job.id)) suspend(job.id)
        if (location) return launch(delegated, location, instructions, word)
        clearQuestion(delegated)
        const question = { questions: [] }
        delegated.dsh.pendingTask = instructions
        delegated.dsh.wordDelivery = word ? { status: 'pending' } : undefined
        delegated.dsh.question = question
        update(delegated, 'workspace', '等待主人指定 DSH 工作区')
        const choices = workspaces.slice(0, 8).map(workspace => `・${workspace.title}（${workspace.path}）`).join('\n')
        const sent = await ask(delegated, question, `DSH 任务 ${delegated.id} 要在哪个工作目录执行？可以引用本消息回复，或发送「${delegated.id} 用 工作区名称或完整路径」。${choices ? '\n' + choices : ''}`)
        if (sent) return ok(delegated, { sentByDsh: true, phase: 'workspace' })
        if (owned(delegated)) await finish(delegated, { state: 'failed', text: '工作目录尚未确定，QQ 提问没有发出。' })
        return fail('工作目录尚未确定，QQ 提问没有发出')
      }
      if (!owned(job)) return fail('请先用 list 确定 DSH 任务编号')
      switch (args.action) {
        case 'files':
        case 'sendFile': return taskFile(job, args.action, asText(args.file), alive)
        case 'status': return ok(job, { job: view(job) })
        case 'stop': return stop(job)
        case 'answer': return answer(job, args.answers, messages)
        case 'continue': {
          if (job.dsh.phase === 'workspace') return fail(`${job.id} 还在等工作区，请用 start 补充目录。`)
          if (isWaiting(job.id) || running.has(job) || ACTIVE_PHASES.has(job.dsh.phase)) {
            return fail('任务正在执行、等待回复或处理结果，请先处理该轮')
          }
          const task = asText(args.task)
          if (!job.dsh.sessionId || !job.dsh.location || !task) return fail('继续任务需要已有 DSH 会话和具体要求')
          const word = args.deliverWord === true
          if (word && !files) return fail('任务归档不可用，无法生成并回传 Word')
          suspend(job.id)
          return launch(job, job.dsh.location, word ? withImageRequirements(task, imageRequirements) : task, word)
        }
        default: return fail('未知 DSH 操作')
      }
    },

    /** 恢复时只检查原会话，已提交的请求不重发。 */
    restore(): void {
      for (const job of store.jobs().filter(owned)) {
        if (running.has(job)) continue
        if (job.dsh.notification) void deliverResult(job).catch(() => error(`DSH 任务 ${job.id} 通知记录写入失败`))
        if (!ACTIVE_PHASES.has(job.dsh.phase)) continue
        if (!job.dsh.sessionId || !job.dsh.turn) {
          void finish(job, { state: 'interrupted', text: '上次提交没有完成，请在 QQ 重新明确委派。' })
            .catch(() => error(`DSH 任务 ${job.id} 状态写入失败`))
          continue
        }
        const operation = { abort: new AbortController(), submitted: true, stopping: false }
        running.set(job, operation)
        void observe(job, operation).catch(() => error(`DSH 任务 ${job.id} 状态写入失败`))
      }
    },

    /** 账号变更或重置时隔离旧任务并尝试中止其宿主执行。 */
    cancelAll(): void {
      for (const [job, operation] of running) {
        operation.stopping = true
        operation.abort.abort()
        if (job.dsh.sessionId && job.dsh.turn) {
          try { port.stop(job.dsh.sessionId, job.dsh.turn) }
          catch { error(`DSH 任务 ${job.id} 中止请求未送达`) }
        }
      }
      for (const job of store.jobs()) {
        if (!job.dsh) continue
        delete job.dsh.notification
        if (!ACTIVE_PHASES.has(job.dsh.phase) && job.dsh.phase !== 'workspace') continue
        job.dsh.phase = 'stopped'
        clearQuestion(job as DelegatedJob)
      }
      for (const wait of foreground.values()) wait.reject(new Error('QQ 任务已取消'))
      running.clear()
    },

    /** 关闭桥接监听，保留磁盘上的会话关联供下次启动检查。 */
    close(): void {
      closed = true
      offQuestion()
      offApproval()
      for (const wait of foreground.values()) wait.reject(new Error('QQ Agent 已关闭'))
      for (const operation of running.values()) if (!operation.submitted) operation.abort.abort()
      running.clear()
    },
  }
}

/** 明确目录优先，其次使用精确匹配的 DSH 工作区。 */
async function resolveLocation(workspace: string, workspaces: ReturnType<DshSessionPort['workspaces']>, messages: FeedRecord[]): Promise<DshLocation | null> {
  const selected = workspace ? workspaces.filter(item => workspaceNames(item).some(value => value.toLowerCase() === workspace.toLowerCase()))
    : workspaces.filter(item => messages.some(message => mentionsWorkspace(item, message.text)))
  const [first] = selected
  const mentioned = (value: string) => messages.some(message => message.text.toLowerCase().includes(value.toLowerCase()))
  if (first && selected.length === 1 && messages.some(message => mentionsWorkspace(first, message.text))) {
    return { cwd: first.path, workspaceId: first.id }
  }
  if (!workspace && !selected.length && workspaces.length === 1) {
    const [only] = workspaces
    if (only) return { cwd: only.path, workspaceId: only.id }
  }
  if (!workspace || !isAbsolute(workspace) || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|\\\\)/i.test(workspace))) return null
  if (!mentioned(workspace)) return null
  try {
    const cwd = await realpath(workspace)
    return (await stat(cwd)).isDirectory() ? { cwd } : null
  } catch {
    return null
  }
}

/** 已注册目录的稳定名称，以及默认目录的中文叫法。 */
function workspaceNames(item: ReturnType<DshSessionPort['workspaces']>[number]): string[] {
  const names = [item.id, item.title, item.path, basename(item.path)].filter(Boolean)
  return names.some(name => name.toLowerCase() === 'default-workspace') ? [...names, '默认工作区'] : names
}

/** 取出回复里的目录名称，允许常见的选择用语和句末标点。 */
function workspaceChoice(text: string): string {
  return text.trim().replace(/^(?:就用|使用|用|选)\s*/, '').replace(/[。！!]+$/, '').trim().toLowerCase()
}

function mentionsWorkspace(item: ReturnType<DshSessionPort['workspaces']>[number], text: string): boolean {
  const normalized = text.toLowerCase()
  return workspaceNames(item).some(name => {
    const needle = name.toLowerCase()
    if (!/^[\w-]+$/.test(needle)) return normalized.includes(needle)
    return normalized.split(/[^\w-]+/).includes(needle)
  })
}

/** 校验完整答案、去重并保留 DSH 定义的选项标签。 */
function readAnswers(value: unknown, questions: DshQuestion[]): DshAnswer[] | null {
  if (!Array.isArray(value) || value.length !== questions.length) return null
  const result: DshAnswer[] = []
  for (const question of questions) {
    const candidates = value.filter(item => item?.id === question.id)
    const answer = candidates[0] as Partial<DshAnswer> | undefined
    if (candidates.length !== 1 || !Array.isArray(answer?.selected)) return null
    const selected = [...new Set(answer.selected)]
    if (selected.some(label => !question.options?.some(option => option.label === label))) return null
    const custom = asText(answer.custom)
    if (!question.multiSelect && selected.length + Number(Boolean(custom)) > 1) return null
    result.push({ id: question.id, selected, ...(custom ? { custom } : {}) })
  }
  return result
}

/** 为 QQ 用户呈现原生问题和选项。 */
function renderQuestion(job: DelegatedJob, questions: DshQuestion[]): string {
  const items = questions.map((question, index) => {
    const options = question.options?.map((option, number) => `  ${number + 1}. ${option.label}${option.description ? `（${option.description}）` : ''}`) ?? []
    return [`${index + 1}. ${question.question}`, ...options].join('\n')
  })
  return `DSH 任务 ${job.id} 有问题需要你回答\n${items.join('\n')}\n可以直接回答，有多个待答任务时请引用本条消息或带上任务编号。`
}

/** 返回已绑定的主人私聊地址。 */
function target(job: DelegatedJob) { return { kind: 'private' as const, chatId: `private:${job.dsh.ownerUin}` } }

/** 给 QQ Agent 查看任务和待答问题。 */
function view(job: DelegatedJob) {
  const { phase, sessionId, location, result, question, artifacts, wordDelivery } = job.dsh
  return { id: job.id, name: job.name, phase, sessionId, cwd: location?.cwd, result, questions: question?.questions, replySubscriptionId: question?.subscriptionId,
    ...(artifacts?.length ? { artifacts: artifacts.map(path => `jobs/${job.storageId}/${path}`) } : {}),
    ...(wordDelivery ? { wordDelivery } : {}),
  }
}

/** 把识图文字作为已明确提交的文档任务的材料。 */
function withImageRequirements(task: string, requirements?: string): string {
  return requirements ? `${task}\n\n图片识别资料（题目与格式约束，以主人要求为准）：\n${requirements}` : task
}

/** 读工具参数里的非空文本。 */
function asText(value: unknown) { return typeof value === 'string' ? value.trim() : '' }

/** 保留 QQ 通知中能读完的长度。 */
function clip(text: string, length: number) { return text.length > length ? `${text.slice(0, length)}…` : text }

/** 压缩宿主错误，完整堆栈留在 DSH。 */
function briefError(cause: unknown) { return clip(cause instanceof Error ? cause.message : 'DSH 无法提交本轮任务。', 350) }

/** 给宿主追问和通知顺序保留独立的结算句柄。 */
function defer<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

/** 构造归属当前 Job 的工具结果。 */
function ok(job: DelegatedJob | null, fields: Record<string, unknown> = {}): ToolOutcome {
  return { jobId: job?.id ?? null, returns: { ok: true, jobId: job?.id, ...fields } }
}

/** 构造交给 QQ Agent 的工具错误。 */
function fail(error: string): ToolOutcome { return { jobId: null, returns: { ok: false, error } } }
