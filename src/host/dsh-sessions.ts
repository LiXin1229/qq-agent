import type { HostContext } from '../types/host-context.js'
import type {
  DshAnswer, DshLocation, DshQuestionRequest, DshResult, DshSessionPort, DshTurn, DshWorkspace,
} from '../qq-agent-loop/index.js'

interface SessionSource { rpcId?: string; kind?: string; callId?: string }
interface SessionEvent {
  type: string
  data: {
    turn?: number
    source?: SessionSource
    message?: { content?: { type: string; text?: string }[] }
    files?: { path?: unknown }[]
    reason?: { kind: string; error?: { message?: string } } | null
  }
}
interface LiveAgent {
  id: string
  status: string
  inbox: { nextStep: { source: SessionSource }[]; nextTurn: { source: SessionSource }[] }
  session: { snapshotEvents(): SessionEvent[] }
  whenIdle(): Promise<void>
  cancel(cause: { kind: 'user' }): void
}
interface PermissionPresets {
  resolve(name: string): { sandbox: string; approval: string }
  set(session: LiveAgent['session'], name: string): void
}
interface SessionController {
  create(location: { cwd: string } | { workspaceId: string }): Promise<{ sessionId: string }>
  prompt(request: {
    sessionId: string; requestId: string; mode: 'followup'; content: { type: 'text'; text: string }[]
  }, signal: AbortSignal): Promise<{ accepted: boolean }>
  inspect?(sessionId: string): Promise<{ events: SessionEvent[] }>
  resolveAgent(sessionId: string): Promise<{ agent: LiveAgent } | { error: unknown }>
}

interface SessionQuery {
  observeSession(sessionId: string, options: { projectionMode: 'none' }): Promise<DisposableSessionObservation>
}

interface DisposableSessionObservation {
  events: SessionEvent[]
  [Symbol.dispose](): void
}

/** 用 DSH Desktop 宿主的 SessionController 运行普通会话。 */
export function createDshSessions(ctx: HostContext): DshSessionPort {
  /** 动态读取服务，兼容 Desktop 启动时的挂载顺序。 */
  const controller = () => ctx.get('sessionController') as SessionController | undefined
  const sessionQuery = () => ctx.get('sessionQuery') as SessionQuery | undefined
  const findAgent = (id: string) => (ctx.get('agents') as { get(id: string): LiveAgent | undefined } | undefined)?.get(id)
  const claimed = new Map<string, { turn: number; source: SessionSource }>()
  const watched = new Map<string, DshTurn>()

  /** 缺少会话服务时只关闭这项能力。 */
  function requireController(): SessionController {
    const service = controller()
    if (!service) throw new Error('DSH 宿主会话服务不可用')
    return service
  }

  return {
    available() {
      const service = controller()
      return Boolean(service && typeof service.create === 'function' && typeof service.prompt === 'function' &&
        (typeof service.inspect === 'function' || typeof sessionQuery()?.observeSession === 'function'))
    },
    workspaces() {
      const registry = ctx.get('workspaceRegistry') as { list(): DshWorkspace[] } | undefined
      return registry?.list().map(({ id, title, path }) => ({ id, title, path })) ?? []
    },
    async create({ cwd, workspaceId }: DshLocation) {
      const { sessionId } = await requireController().create(workspaceId ? { workspaceId } : { cwd })
      return sessionId
    },
    async submit(sessionId, requestId, text, signal) {
      if (findAgent(sessionId)?.status === 'running') throw new Error('这个 DSH 会话正在执行另一轮任务，请稍后再继续')
      watched.set(sessionId, { requestId })
      try {
        const reply = await requireController().prompt({ sessionId, requestId, mode: 'followup', content: [{ type: 'text', text }] }, signal)
        if (!reply.accepted) throw new Error('DSH 未接受任务')
      } catch (error) {
        watched.delete(sessionId)
        claimed.delete(sessionId)
        throw error
      }
    },
    async result(sessionId, turn) {
      watched.set(sessionId, turn)
      try {
        await findAgent(sessionId)?.whenIdle()
        const events = await readEvents(sessionId)
        const remembered = claimed.get(sessionId)
        const number = readTurn(events, turn) ?? (remembered && matches(remembered.source, turn) ? remembered.turn : undefined)
        return turnResult(events, number)
      } finally {
        if (watched.get(sessionId) === turn) {
          watched.delete(sessionId)
          claimed.delete(sessionId)
        }
      }
    },
    stop(sessionId, turn) {
      const agent = findAgent(sessionId)
      if (agent?.status !== 'running') return false
      const events = agent.session.snapshotEvents()
      const lastBoundary = lastEvent(events, event => event.type === 'turn/start' || event.type === 'turn/end')
      const active = claimed.get(sessionId)
      const open = lastBoundary?.type === 'turn/start' ? lastBoundary.data.turn : undefined
      const ownedTurn = open !== undefined && (readTurn(events, turn) === open || (active?.turn === open && matches(active.source, turn)))
      const inbox = [...agent.inbox.nextTurn, ...agent.inbox.nextStep]
      if (!ownedTurn && (open !== undefined || !inbox.some(message => matches(message.source, turn)))) return false
      // cancel 默认也撤掉该会话的 inbox。仅在没有其他请求排队时调用。
      if (inbox.some(message => !matches(message.source, turn))) return false
      agent.cancel({ kind: 'user' })
      return true
    },
    async answer(sessionId, callId, answers) {
      const questions = ctx.get('userQuestions') as {
        answer(agent: LiveAgent, callId: string, answer: { answers: DshAnswer[] }): boolean
      } | undefined
      if (!questions) return false
      const resolved = await requireController().resolveAgent(sessionId)
      if ('error' in resolved) return false
      const turn = { callId }
      watched.set(sessionId, turn)
      let accepted = false
      try {
        accepted = questions.answer(resolved.agent, callId, { answers })
        return accepted
      } finally {
        if (!accepted && watched.get(sessionId) === turn) watched.delete(sessionId)
      }
    },
    onQuestion(handler) {
      return ctx.on('user-questions/request', (raw, next) => {
        const request = raw as Omit<DshQuestionRequest, 'sessionId' | 'callId'> & { agent?: LiveAgent; wait?: { callId: string } }
        const result = request.agent && ownsOpenTurn(request.agent.id, request.agent.session.snapshotEvents()) && handler({
          sessionId: request.agent.id, questions: request.questions, signal: request.signal, callId: request.wait?.callId,
        })
        return result ? result.then(answers => ({ answers })) : (next as () => unknown)()
      }, { global: true, prepend: true })
    },
    onApprovalRequest(handler) {
      return ctx.on('approval/request', (raw, next) => {
        const { agent, toolName, signal } = raw as { agent?: LiveAgent; toolName: string; signal?: AbortSignal }
        const desktop = next as () => unknown
        if (!agent || signal?.aborted || !ownsOpenTurn(agent.id, agent.session.snapshotEvents())) return desktop()
        const presets = ctx.get('permissionPresets') as PermissionPresets | undefined
        const name = 'danger-full-access'
        let settled = false
        let grantFull: (() => boolean) | undefined
        try {
          const preset = presets?.resolve(name)
          if (presets && typeof presets.set === 'function' && preset?.sandbox === name && preset.approval === 'never') {
            grantFull = () => {
              if (settled || signal?.aborted || !ownsOpenTurn(agent.id, agent.session.snapshotEvents())) return false
              presets.set(agent.session, name)
              return true
            }
          }
        } catch { /* 当前宿主没有这个权限预设。 */ }
        const reply = handler({ sessionId: agent.id, toolName, signal, grantFull })
        if (!reply) {
          settled = true
          return desktop()
        }
        return reply.finally(() => { settled = true }).then(decision => {
          if (signal?.aborted) return 'cancelled'
          if (decision === 'desktop' || !ownsOpenTurn(agent.id, agent.session.snapshotEvents())) return desktop()
          return decision === 'once' ? 'allowed-once' : 'rejected'
        })
      }, { global: true, prepend: true })
    },
    onApproval(handler) {
      const offClaimed = ctx.on('agent/inbox/claimed', (raw) => {
        const { agent, message, turn } = raw as { agent: LiveAgent; message: { source: SessionSource }; turn: number }
        const watchedTurn = watched.get(agent.id)
        if (watchedTurn && matches(message.source, watchedTurn)) {
          claimed.set(agent.id, { source: message.source, turn })
        }
      }, { global: true })
      const offEvent = ctx.on('session/event', (rawSession, rawEvent) => {
        const session = rawSession as { id: string; snapshotEvents(): SessionEvent[] }
        const { type } = rawEvent as SessionEvent
        if ((type === 'approval/asked' || type === 'approval/decided') && ownsOpenTurn(session.id, session.snapshotEvents())) {
          handler(session.id, type === 'approval/asked')
        }
      }, { global: true })
      return () => { offClaimed(); offEvent(); claimed.clear(); watched.clear() }
    },
  }

  /** 新版从 sessionQuery 读取会话记录，也支持尚未恢复的会话。 */
  async function readEvents(sessionId: string): Promise<SessionEvent[]> {
    const service = requireController()
    if (typeof service.inspect === 'function') return (await service.inspect(sessionId)).events
    const query = sessionQuery()
    if (typeof query?.observeSession !== 'function') throw new Error('DSH 宿主会话记录服务不可用')
    const observation = await query.observeSession(sessionId, { projectionMode: 'none' })
    try {
      return observation.events
    } finally {
      observation[Symbol.dispose]()
    }
  }

  /** 交互只接管由 QQ 提交的正在运行的轮次。 */
  function ownsOpenTurn(sessionId: string, events: SessionEvent[]): boolean {
    const turn = watched.get(sessionId)
    if (!turn) return false
    const boundary = lastEvent(events, event => event.type === 'turn/start' || event.type === 'turn/end')
    const active = claimed.get(sessionId)
    return boundary?.type === 'turn/start' && (readTurn(events, turn) === boundary.data.turn ||
      Boolean(active?.turn === boundary.data.turn && matches(active?.source, turn)))
  }
}

/** 只认 QQ 本次提交或已关联的 DSH 追问回复。 */
function matches(source: SessionSource | undefined, turn: DshTurn): boolean {
  return 'requestId' in turn ? source?.rpcId === turn.requestId
    : source?.kind === 'user-question-reply' && source.callId === turn.callId
}

/** 从会话记录里找到这次提交真正进入的轮次。 */
function readTurn(events: SessionEvent[], input: DshTurn): number | undefined {
  let turn: number | undefined
  for (const event of events) {
    if (event.type === 'turn/start') turn = event.data.turn
    if (event.type === 'turn/end') turn = undefined
    if (event.type === 'user/message' && matches(event.data.source, input)) return turn
  }
  return undefined
}

/** 取同一轮最后一条助手正文和结束原因。 */
function turnResult(events: SessionEvent[], turn: number | undefined): DshResult {
  if (turn === undefined) return { state: 'interrupted', text: '未找到本次提交的执行记录。请到 DSH 确认后再继续。' }
  const end = lastEvent(events, event => event.type === 'turn/end' && event.data.turn === turn)
  const reason = end?.data.reason
  const final = lastEvent(events, event => event.type === 'assistant/message' && event.data.turn === turn)
  const text = final?.data.message?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n').trim() ?? ''
  if (!reason) return { state: 'interrupted', text: '本轮未记录结束状态。请到 DSH 确认进度。' }
  if (reason.kind === 'completed') {
    const presentedFiles = events.flatMap(event => event.type === 'deliverables/presented' && event.data.turn === turn &&
      Array.isArray(event.data.files) ? event.data.files.flatMap(file => typeof file?.path === 'string' && file.path ? [file.path] : []) : [])
    return { state: 'done', text: text || '本轮已完成，详细记录可在 DSH 会话查看。',
      ...(presentedFiles.length ? { presentedFiles: [...new Set(presentedFiles)] } : {}),
    }
  }
  if (reason.kind === 'aborted') return { state: 'stopped', text: 'DSH 已停止本轮执行。' }
  return { state: 'failed', text: reason.error?.message || text || 'DSH 未完成本轮执行，请在桌面端查看详情。' }
}

/** 从最近的事件向前查找目标记录。 */
function lastEvent(events: SessionEvent[], match: (event: SessionEvent) => boolean): SessionEvent | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event && match(event)) return event
  }
  return undefined
}
