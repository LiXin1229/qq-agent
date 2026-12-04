// Luma · 面板 HTTP 层：把 /luma/api/* 的路由挂到宿主 webServer 上。
//
// 分层：这里只做「HTTP 语义」——读请求体、拼 JSON 响应、包异常、解析查询参数；
// 业务判断转发给 host/control.ts（SnowLuma 控制面）与 qq-msg-store（感知层）。
// 所以加一条新接口时，只需要在 control / runtime 加一个方法。

import type { Disposable, HttpRequest, HttpResponse, WebServerService } from '../types/host-context.js'
import { redact } from '../core/redact.js'
import type { SessionContact } from '../onebot/chat-provider.js'
import type { AgentSnapshot } from '../qq-agent-loop/index.js'
import type { FeedRuntime } from '../qq-msg-store/index.js'
import type { LumaControl } from './control.js'

/** 一条路由的处理函数：返回的对象会被序列化成 JSON。 */
type Handler = (req: HttpRequest, res: HttpResponse) => unknown | Promise<unknown>

/** 注册路由需要的依赖。 */
export interface RegisterRoutesOptions {
  messageWindows?: () => Record<string, { recommendedSeconds: number; seconds: number; override?: number }>
  /** 改某个会话的消息窗口：'auto' 表示跟随推荐值。 */
  setMessageWindow?: (chatId: string, value: number | 'auto') => { ok: boolean; message?: string }
  /** 宿主提供的面板 HTTP 服务。 */
  webServer: WebServerService
  /** 宿主生命周期注册器（ctx.effect），用来在插件卸载时摘掉路由。 */
  effect(install: () => Disposable | void, label?: string): void
  /** 接口前缀，例如 /luma/api。 */
  prefix: string
  /** 连接控制面。 */
  control: LumaControl
  /** 感知层运行时（权限 / 存储 / 回补 / 清除）。 */
  runtime: FeedRuntime
  listSessionContacts(kind: 'group' | 'private'): Promise<SessionContact[]>
  /** 真实 QQ agent 的现场快照；还没接入时返回 null。 */
  liveAgent?: () => AgentSnapshot | null
}

/**
 * 注册全部面板接口。
 * @param options 见 RegisterRoutesOptions。
 * @returns 无（路由随插件生命周期自动注销）。
 */
export function registerRoutes(options: RegisterRoutesOptions): void {
  const { webServer, effect, prefix, control, runtime } = options

  /**
   * 返回 JSON 响应。
   * @param res 响应对象。
   * @param code HTTP 状态码。
   * @param body 响应体（自动 JSON 序列化）。
   * @returns 无。
   */
  function send(res: HttpResponse, code: number, body: unknown): void {
    try {
      res.statusCode = code
      res.setHeader?.('content-type', 'application/json; charset=utf-8')
      res.setHeader?.('cache-control', 'no-store')
      res.end?.(JSON.stringify(body))
    } catch {
      // 连接已经断了，写不进去就算了
    }
  }

  /**
   * 读完整个请求体并解析成 JSON；解析失败给空对象。
   * @param req 请求对象。
   * @returns 解析结果。
   */
  async function readBody(req: HttpRequest): Promise<unknown> {
    let text = ''
    try {
      for await (const chunk of req) text += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    } catch {
      return {}
    }
    try {
      return JSON.parse(text || '{}') as unknown
    } catch {
      return {}
    }
  }

  /**
   * 从请求体里取进程号；没给或不是正整数就返回 undefined。
   * @param body 解析后的请求体。
   * @returns 合法的 pid 或 undefined。
   */
  function pidOf(body: unknown): number | undefined {
    const src = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    const value = typeof src.pid === 'number' ? src.pid : Number(src.pid)
    return Number.isInteger(value) && value > 0 ? value : undefined
  }

  /**
   * 执行处理函数并把结果写成 JSON；异常也包成 200 + ok:false（面板统一处理）。
   * @param res 响应对象。
   * @param handler 处理函数。
   * @returns 无。
   */
  async function answer(res: HttpResponse, handler: () => unknown | Promise<unknown>): Promise<void> {
    try {
      const result = await handler()
      if (result !== undefined) send(res, 200, result)
    } catch (error) {
      send(res, 200, { ok: false, message: redact((error as Error)?.message ?? String(error)) })
    }
  }

  /**
   * 注册一条精确路径的面板接口，插件卸载时自动摘掉。
   * @param path 相对 prefix 的路径。
   * @param handler 处理函数。
   * @returns 无。
   */
  function route(path: string, handler: Handler): void {
    effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: prefix + path,
          handler: (req, res) => {
            void answer(res, () => handler(req, res))
          },
        }),
      `luma: 路由 ${path}`,
    )
  }

  /**
   * 从查询串里取日志条数（1–500，默认 200）。
   * @param req 请求对象。
   * @returns 合法条数。
   */
  function logLimit(req: HttpRequest): number {
    try {
      const query = new URL(req.url ?? '/', 'http://x').searchParams.get('limit')
      if (query) return Math.max(1, Math.min(500, Number(query) || 200))
    } catch {
      // URL 不合法就用默认条数
    }
    return 200
  }

  /**
   * 从查询串里取消息条数（1–1000，默认 200）。
   * @param req 请求对象。
   * @returns 合法条数。
   */
  function messageLimit(req: HttpRequest): number {
    const query = queryValue(req, 'limit')
    if (query) return Math.max(1, Math.min(1000, Number(query) || 200))
    return 200
  }

  /**
   * 注册一条带会话 id 的面板接口（路径形如 /access/:chatId），插件卸载时自动摘掉。
   * webServer 只认 exact / prefix 两种匹配，且前缀路径不能带结尾斜杠，
   * 所以这里按无斜杠前缀注册，再自己从 URL 尾段取会话 id。
   * @param base 相对 prefix 的前缀（不带结尾斜杠），例如 /access。
   * @param handler 处理函数，第一个参数是解码后的会话 id。
   * @returns 无。
   */
  function routePrefix(base: string, handler: (chatId: string, req: HttpRequest) => unknown | Promise<unknown>): void {
    const full = prefix + base
    effect(
      () =>
        webServer.register({
          kind: 'prefix',
          path: full,
          handler: (req, res) => {
            void answer(res, () => {
              const chatId = chatIdFrom(req, `${full}/`)
              if (chatId === null) return { ok: false, message: '缺少会话 id' }
              return handler(chatId, req)
            })
          },
        }),
      `luma: 路由 ${base}/:chatId`,
    )
  }

  /**
   * 从 URL 里取出前缀后面的会话 id 并解码。
   * @param req 请求对象。
   * @param base 完整前缀（含结尾斜杠）。
   * @returns 会话 id；路径不匹配或尾段为空时返回 null。
   */
  function chatIdFrom(req: HttpRequest, base: string): string | null {
    const path = (req.url ?? '/').split('?')[0] ?? ''
    if (!path.startsWith(base)) return null
    const rest = path.slice(base.length)
    if (rest === '') return null
    try {
      return decodeURIComponent(rest)
    } catch {
      return rest
    }
  }

  /**
   * 从请求体里取读写开关；非布尔值一律忽略。
   * @param body 解析后的请求体。
   * @returns 只含合法字段的补丁。
   */
  function accessPatch(body: unknown): { read?: boolean; write?: boolean } {
    const src = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    const patch: { read?: boolean; write?: boolean } = {}
    if (typeof src.read === 'boolean') patch.read = src.read
    if (typeof src.write === 'boolean') patch.write = src.write
    return patch
  }

  /**
   * 从查询串里取一个参数（取不到返回空串）。
   * @param req 请求对象。
   * @param name 参数名。
   * @returns 参数值。
   */
  function queryValue(req: HttpRequest, name: string): string {
    try {
      return new URL(req.url ?? '/', 'http://x').searchParams.get(name) ?? ''
    } catch {
      return ''
    }
  }

  route('/message-windows', async (req) => {
    if (req.method === 'GET' || req.method === undefined) return { ok: true, conversations: options.messageWindows?.() ?? {} }
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST 修改消息窗口' }
    const body = await readBody(req)
    const src = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    const chatId = typeof src.chatId === 'string' ? src.chatId : ''
    const value = src.seconds === 'auto' ? 'auto' : typeof src.seconds === 'number' ? src.seconds : undefined
    if (chatId === '') return { ok: false, message: '缺少会话 id' }
    if (value === undefined) return { ok: false, message: 'seconds 必须是 auto 或秒数' }
    if (!options.setMessageWindow) return { ok: false, message: '消息窗口配置不可用' }
    return options.setMessageWindow(chatId, value)
  })
  route('/status', () => control.status())

  // 真实 QQ agent 的现场（任务 / 订阅 / 定时 / 活动日志）；还没接入时给一句说明。
  route('/agent/live', () => {
    const snapshot = options.liveAgent?.()
    if (!snapshot) return { ok: false, message: '真实 agent 尚未启动：QQ 未接入或总开关关闭' }
    return { ok: true, ...snapshot }
  })

  route('/agent-enabled', async req => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST 修改总开关' }
    const body = await readBody(req)
    if (!body || typeof body !== 'object' || !('enabled' in body) || typeof body.enabled !== 'boolean') {
      return { ok: false, message: 'enabled 必须为布尔值' }
    }
    return control.setAgentEnabled(body.enabled)
  })

  route('/config', async (req) => {
    // GET 读配置，POST 存配置（含 token，本机面板自己用）
    if (req.method !== 'POST') return control.config()
    return control.save(await readBody(req))
  })

  route('/logs', (req) => control.logs(logLimit(req)))

  // 只接受 POST：避免 GET 预取 / 普通链接误触，顺手收窄跨站触发面
  route('/logs/open', (req) =>
    req.method === 'POST' ? control.openLogsDir() : { ok: false, message: '请用 POST 打开日志文件夹' },
  )

  route('/snowluma/check', (req) => {
    let dir = ''
    try {
      dir = new URL(req.url ?? '/', 'http://x').searchParams.get('dir') ?? ''
    } catch {
      // URL 不合法就按空目录检查（返回「还没填」）
    }
    return control.checkDir(dir)
  })

  route('/snowluma/start', async () => {
    const result = await control.snowlumaStart()
    // 网关刚起来：把 DSH 关闭期间的消息补一次（失败不要紧，下次启动 / 重连会再试）。
    // 只兜底「没配 WS 地址」的场景；配了 WS 就等登录号核对通过的 onReady——
    // 连的不是助手自己的号时绝不拉历史（行为表 S-01）
    if (result.ok && control.endpoint().wsUrl === '') runtime.start()
    return result
  })

  route('/snowluma/attach', async (req) => control.snowlumaAttach(pidOf(await readBody(req))))
  route('/snowluma/unload', async (req) => control.snowlumaUnload(pidOf(await readBody(req))))

  route('/snowluma/processes', () => control.snowlumaProcesses())

  route('/snowluma/test-send', () => control.snowlumaTestSend())

  route('/snowluma/reset-password', () => control.snowlumaResetPassword())

  route('/snowluma/password', () => control.snowlumaPassword())

  // ---------- 感知层：会话权限 / 回补进度 / 缺口 / 按会话清除 ----------

  route('/access', () => ({ ok: true, owner: runtime.access.ownerChatId(), chats: runtime.access.list() }))
  route('/sessions/groups', async () => ({ ok: true, contacts: await options.listSessionContacts('group') }))
  route('/sessions/friends', async () => ({ ok: true, contacts: await options.listSessionContacts('private') }))
  route('/sessions/activity', () => ({
    ok: true,
    lastMessageAt: Object.fromEntries([...runtime.feed.latestMessageTimes()].filter(([chatId]) => runtime.access.canRead(chatId))),
  }))

  route('/backfill', () => ({ ok: true, ...runtime.backfillState() }))

  route('/gaps', (req) => {
    const chatId = queryValue(req, 'chatId')
    return { ok: true, gaps: runtime.gaps.list(chatId === '' ? undefined : chatId) }
  })

  routePrefix('/access', async (chatId, req) => {
    if ((req.method ?? 'GET').toUpperCase() !== 'PUT') return { ok: false, message: '请用 PUT 修改会话权限' }
    return { ok: true, ...runtime.setAccess(chatId, accessPatch(await readBody(req))) }
  })

  // GET 读最近 N 条（开发调试用）；DELETE 清除（前端会先做二次确认，但后端不依赖它：
  // 直接调也执行，audit 里照样留痕）
  routePrefix('/feed', async (chatId, req) => {
    const method = (req.method ?? 'GET').toUpperCase()
    if (method === 'DELETE') return { ok: true, ...(await runtime.removeChat(chatId, 'api')) }
    if (method === 'GET') return { ok: true, chatId, messages: runtime.feed.read(chatId, { limit: messageLimit(req) }) }
    return { ok: false, message: '请用 GET 读取 / DELETE 清除会话数据' }
  })
}
