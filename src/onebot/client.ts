// Luma · OneBot v11 客户端：HTTP 调接口 + WS（Universal）收事件 + 断线退避重连。
//
// 只用 Node 22 自带的 fetch / WebSocket，不引第三方依赖。
// 分层约束：这里不认识 DSH，也不认识聊天业务，只认 OneBot 协议。

import type { OneBotApiResponse, OneBotEndpoint, OneBotEvent, OneBotState } from './types.js'

/** 重连退避：从 2 秒起翻倍，封顶 30 秒。 */
const RECONNECT_MIN = 2000
const RECONNECT_MAX = 30000

/** 网络层失败时的重试间隔（网关刚重启、端口还没释放时别急着丢消息）。 */
const RETRY_DELAYS: readonly number[] = [1000, 3000, 5000]

/**
 * 等待若干毫秒。
 * @param ms 毫秒数。
 * @returns 到点后 resolve。
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** OneBot 客户端需要的日志出口（结构上兼容 core/logger 的 LogSink）。 */
export interface OneBotLog {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  debug(...args: unknown[]): void
}

/** WS 客户端的最小形状：只声明本文件用到的成员，避开 @types/node 里没全局声明的 WebSocket。 */
interface WsSocket {
  readyState: number
  send(data: string): void
  close(): void
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code?: number }) => void) | null
  onerror: ((event: unknown) => void) | null
}

/** WebSocket 构造函数的最小形状。 */
type WsConstructor = new (url: string) => WsSocket

/** 一次 call 的可选项。 */
export interface OneBotCallOptions {
  /** 单次请求超时（毫秒）。 */
  timeoutMs?: number
  /** 网络层失败时最多重试几次。 */
  retries?: number
}

/** 客户端工厂参数。 */
export interface OneBotClientOptions {
  /** 每次连接 / 每次调用时现取地址：改了配置不用重建客户端。 */
  endpoint: () => OneBotEndpoint
  /** 收到事件（已确认不是接口回包）。 */
  onEvent?: (event: OneBotEvent) => void
  /** 状态变化回调。 */
  onState?: (state: OneBotState, detail?: string) => void
  log: OneBotLog
  /** 覆盖重试间隔（测试用）。 */
  retryDelays?: readonly number[]
}

/** 对外暴露的客户端。 */
export interface OneBotClient {
  /** 调一个 OneBot 接口，返回 data。 */
  call<T = unknown>(action: string, params?: Record<string, unknown>, options?: OneBotCallOptions): Promise<T>
  /** 开始连接（幂等）。 */
  start(): void
  /** 主动断开并停止重连。 */
  stop(): void
  /** 断开后重连。 */
  restart(): void
  /** 当前状态。 */
  readonly state: OneBotState
}

/** 失败信息：OneBot 回包或本地拼的错误都在这个形状里取说明。 */
export interface OneBotFailure {
  message?: string
  wording?: string
  retcode?: number | string
  status?: string
  data?: unknown
}

/** OneBot 调用失败：transport=true 表示「根本没连上网关」，可以重试。 */
export class OneBotError extends Error {
  readonly action: string
  readonly data: OneBotFailure
  readonly transport: boolean

  /**
   * @param action 接口名。
   * @param data 回包或错误信息。
   * @param options.transport 是否是网络层失败。
   */
  constructor(action: string, data: OneBotFailure, options: { transport?: boolean } = {}) {
    super(`${action} 失败：${data.message || data.wording || data.retcode || '未知错误'}`)
    this.name = 'OneBotError'
    this.action = action
    this.data = data
    this.transport = options.transport === true
  }
}

/**
 * 把 WS 收到的数据转成字符串（统一按 UTF-8 解码）。
 * @param data WebSocket 的 message.data（string / ArrayBuffer / TypedArray）。
 * @returns 解码后的文本；不认识的就给空串。
 */
function decodeWsData(data: unknown): string {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
  return ''
}

/**
 * 判断回包是不是成功（OneBot v11 用 status='ok' 或 retcode=0 表达）。
 * @param json 回包体。
 * @returns 是否成功。
 */
function isOk(json: OneBotApiResponse | null): boolean {
  return Boolean(json && (json.status === 'ok' || json.retcode === 0))
}

/**
 * 创建 OneBot 客户端。
 * @param options 见 OneBotClientOptions。
 * @returns 客户端实例。
 */
export function createOneBotClient(options: OneBotClientOptions): OneBotClient {
  const retryDelays = options.retryDelays ?? RETRY_DELAYS
  let ws: WsSocket | null = null
  let stopped = true
  let timer: ReturnType<typeof setTimeout> | null = null
  let backoff = RECONNECT_MIN
  let state: OneBotState = 'stopped'
  let echoSeq = 0
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  /**
   * 切换状态并通知外部（同状态不重复通知）。
   * @param next 新状态。
   * @param detail 附加说明（断开原因之类）。
   * @returns 无。
   */
  function setState(next: OneBotState, detail?: string): void {
    if (state === next) return
    state = next
    try {
      options.onState?.(next, detail)
    } catch {
      // 外部回调出错不影响客户端
    }
  }

  /**
   * 走 WS 调一次接口（HTTP 不可用时的退路）。
   * @param action 接口名。
   * @param params 参数。
   * @param timeoutMs 超时毫秒。
   * @returns data。
   */
  function callWs(action: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const socket = ws
    if (!socket || socket.readyState !== 1) {
      return Promise.reject(new OneBotError(action, { message: '没连上 QQ 网关' }, { transport: true }))
    }
    const echo = `luma-${Date.now()}-${++echoSeq}`
    return new Promise<unknown>((resolve, reject) => {
      const handle = setTimeout(() => {
        pending.delete(echo)
        reject(new OneBotError(action, { message: '超时' }))
      }, timeoutMs)
      pending.set(echo, { resolve, reject, timer: handle })
      socket.send(JSON.stringify({ action, params, echo }))
    })
  }

  /**
   * 拼一句人能看懂的「连不上」说明。
   * @param error 原始错误。
   * @param endpoint 当前地址。
   * @returns 说明文本。
   */
  function describeNetError(error: unknown, endpoint: OneBotEndpoint): string {
    const where = endpoint.httpUrl || endpoint.wsUrl || '(没配地址)'
    const cause = error as { cause?: { code?: string; message?: string }; message?: string }
    const why = cause?.cause?.code || cause?.cause?.message || cause?.message || String(error)
    return `连不上 QQ 网关（${where}）：${why}`
  }

  /**
   * 尝试一次调用：优先 HTTP，HTTP 不通且 WS 连着就走 WS。
   * @param action 接口名。
   * @param params 参数。
   * @param timeoutMs 超时毫秒。
   * @returns data。
   */
  async function callOnce(action: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const endpoint = options.endpoint()
    if (!endpoint.httpUrl) return callWs(action, params, timeoutMs)
    const controller = new AbortController()
    const abortTimer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (endpoint.httpToken) headers.authorization = `Bearer ${endpoint.httpToken}`
      const response = await fetch(`${endpoint.httpUrl.replace(/\/+$/, '')}/${action}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(params),
        signal: controller.signal,
      })
      const json = (await response.json().catch(() => ({ status: 'failed', retcode: response.status, message: `HTTP ${response.status}` }))) as OneBotApiResponse
      if (isOk(json)) return json.data
      throw new OneBotError(action, json)
    } catch (error) {
      if (error instanceof OneBotError) throw error
      // 超时可能是「已经发出去了只是没等到回执」，重试会重复发消息 —— 不重试
      if (error instanceof Error && error.name === 'AbortError') throw new OneBotError(action, { message: '超时' })
      if (ws && ws.readyState === 1) return callWs(action, params, timeoutMs)
      throw new OneBotError(action, { message: describeNetError(error, endpoint) }, { transport: true })
    } finally {
      clearTimeout(abortTimer)
    }
  }

  /**
   * 调一个 OneBot 接口，网络层失败时按 retryDelays 重试。
   * @param action 接口名，例如 get_login_info。
   * @param params 参数。
   * @param callOptions 超时 / 重试次数。
   * @returns 接口返回的 data。
   */
  async function call<T = unknown>(action: string, params: Record<string, unknown> = {}, callOptions: OneBotCallOptions = {}): Promise<T> {
    const timeoutMs = callOptions.timeoutMs ?? 30000
    const retries = callOptions.retries ?? retryDelays.length
    const current = options.endpoint()
    // 压根没配网关：立即失败，别让调用方白等重试
    if (!current.httpUrl && !current.wsUrl) {
      throw new OneBotError(action, { message: '还没配置 QQ 网关地址' }, { transport: true })
    }
    let lastError: unknown = null
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return (await callOnce(action, params, timeoutMs)) as T
      } catch (error) {
        lastError = error
        // 业务错误（没权限、参数不对）重试也没用
        if (!(error instanceof OneBotError) || !error.transport) throw error
        if (attempt === retries) break
        const wait = retryDelays[attempt] ?? retryDelays[retryDelays.length - 1] ?? 3000
        options.log.warn(`${action}：网关暂时连不上，${wait / 1000}s 后重试（${attempt + 1}/${retries}）`)
        await sleep(wait)
      }
    }
    throw lastError instanceof Error ? lastError : new OneBotError(action, { message: '未知错误' })
  }

  /**
   * 安排下一次重连（指数退避）。
   * @returns 无。
   */
  function schedule(): void {
    if (timer) clearTimeout(timer)
    if (stopped) return
    timer = setTimeout(connect, backoff)
    backoff = Math.min(RECONNECT_MAX, backoff * 2)
  }

  /**
   * 发起一次 WS 连接。失败或断开后由 schedule() 重新来。
   * @returns 无。
   */
  function connect(): void {
    if (stopped) return
    const endpoint = options.endpoint()
    if (!endpoint.wsUrl) {
      setState('unconfigured', '没有 WS 地址')
      schedule()
      return
    }
    const Ctor = (globalThis as { WebSocket?: WsConstructor }).WebSocket
    if (!Ctor) {
      setState('disconnected', '当前 Node 没有 WebSocket（需要 Node 22+）')
      return
    }
    setState('connecting')
    let url = endpoint.wsUrl
    if (endpoint.wsToken) url += `${url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(endpoint.wsToken)}`
    let socket: WsSocket
    try {
      socket = new Ctor(url)
    } catch (error) {
      options.log.warn('WS 连接失败：', (error as Error).message)
      schedule()
      return
    }
    ws = socket
    socket.onopen = (): void => {
      backoff = RECONNECT_MIN
      setState('connected')
      options.log.info('已连上 QQ 网关（WS）')
    }
    socket.onmessage = (event): void => {
      let payload: unknown
      try {
        payload = JSON.parse(decodeWsData(event.data))
        // options.log.info('[onmessage]', payload)
      } catch {
        return
      }
      const json = (payload && typeof payload === 'object' ? payload : {}) as OneBotApiResponse & { echo?: string; post_type?: string }
      if (json.echo && pending.has(json.echo)) {
        const task = pending.get(json.echo)
        if (!task) return
        pending.delete(json.echo)
        clearTimeout(task.timer)
        if (json.status === 'ok' || json.retcode === 0) task.resolve(json.data)
        else task.reject(new OneBotError('ws', json))
        return
      }
      if (json.post_type) {
        try {
          options.onEvent?.(json as OneBotEvent)
        } catch (error) {
          options.log.warn('处理事件出错：', (error as Error).message)
        }
      }
    }
    socket.onclose = (event): void => {
      if (ws === socket) ws = null
      for (const [echo, task] of pending) {
        clearTimeout(task.timer)
        task.reject(new OneBotError('ws', { message: '连接断开' }))
        pending.delete(echo)
      }
      if (!stopped) {
        setState('disconnected', `code ${event?.code ?? ''}`)
        schedule()
      }
    }
    socket.onerror = (): void => {
      // 错误细节由 onclose 统一处理，这里保持安静
    }
  }

  return {
    call,
    start(): void {
      if (!stopped) return
      stopped = false
      backoff = RECONNECT_MIN
      connect()
    },
    stop(): void {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
      setState('stopped')
      try {
        ws?.close()
      } catch {
        // 关不上就算了，下次 start 会新建
      }
      ws = null
    },
    restart(): void {
      this.stop()
      this.start()
    },
    get state(): OneBotState {
      return state
    },
  }
}
