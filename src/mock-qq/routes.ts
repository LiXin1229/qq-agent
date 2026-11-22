// Luma · mock-qq 的 HTTP 层：把 /luma/api/mock/* 挂到宿主 webServer 上。
//
// 只做「HTTP 语义」——读请求体、拼 JSON 响应、包异常；业务都在 MockQQ 上。
// 面板「agent 调试」页只认这里的四个接口：
//   GET  /mock/chats        会话列表（含可扮演的发送者与最近一条消息）
//   GET  /mock/feed/:chatId 某个会话最近的消息
//   POST /mock/send         以某个人类身份发消息（agent 接入点：落库后会回调 agent）
//   POST /mock/reset        清空全部消息

import type { Disposable, HttpRequest, HttpResponse, WebServerService } from '../types/host-context.js'
import { redact } from '../core/redact.js'
import type { MockQQ } from './index.js'

/** 注册 mock 路由需要的依赖。 */
export interface RegisterMockRoutesOptions {
  /** 宿主提供的面板 HTTP 服务。 */
  webServer: WebServerService
  /** 宿主生命周期注册器（ctx.effect），用来在插件卸载时摘掉路由。 */
  effect(install: () => Disposable | void, label?: string): void
  /** 接口前缀，例如 /luma/api。 */
  prefix: string
  /** mock-qq 运行时。 */
  mock: MockQQ
}

/**
 * 注册全部 mock 调试接口。
 * @param options 见 RegisterMockRoutesOptions。
 * @returns 无（路由随插件生命周期自动注销）。
 */
export function registerMockRoutes(options: RegisterMockRoutesOptions): void {
  const { webServer, effect, prefix, mock } = options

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
  async function readBody(req: HttpRequest): Promise<Record<string, unknown>> {
    let text = ''
    try {
      for await (const chunk of req) text += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    } catch {
      return {}
    }
    try {
      const parsed = JSON.parse(text || '{}') as unknown
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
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
   * 注册一条精确路径的接口，插件卸载时自动摘掉。
   * @param path 相对 prefix 的路径。
   * @param handler 处理函数。
   * @returns 无。
   */
  function route(path: string, handler: (req: HttpRequest) => unknown | Promise<unknown>): void {
    effect(
      () =>
        webServer.register({
          kind: 'exact',
          path: prefix + path,
          handler: (req, res) => {
            void answer(res, () => handler(req))
          },
        }),
      `luma: mock 路由 ${path}`,
    )
  }

  // ---------- 会话列表 ----------

  route('/mock/chats', () => ({ ok: true, chats: mock.views() }))

  // ---------- 某个会话的消息 ----------
  // webServer 只认 exact / prefix 两种匹配，按前缀注册后自己从 URL 尾段取会话 id。
  const feedBase = prefix + '/mock/feed'
  effect(
    () =>
      webServer.register({
        kind: 'prefix',
        path: feedBase,
        handler: (req, res) => {
          void answer(res, () => {
            const path = (req.url ?? '/').split('?')[0] ?? ''
            if (!path.startsWith(`${feedBase}/`)) return { ok: false, message: '缺少会话 id' }
            const chatId = decodeURIComponent(path.slice(`${feedBase}/`.length))
            if (chatId === '') return { ok: false, message: '缺少会话 id' }
            const messages = mock.provider.readMessages(chatId)
            // readMessages 对不存在的会话给空数组；用 views 区分一下更友好
            const known = mock.views().some((view) => view.chatId === chatId)
            if (!known) return { ok: false, message: `会话不存在：${chatId}` }
            return { ok: true, chatId, messages }
          })
        },
      }),
    'luma: mock 路由 /mock/feed/:chatId',
  )

  // ---------- 以某个人类身份发消息 ----------

  route('/mock/send', async (req) => {
    if ((req.method ?? 'POST').toUpperCase() !== 'POST') return { ok: false, message: '请用 POST 发送消息' }
    const body = await readBody(req)
    const chatId = typeof body.chatId === 'string' ? body.chatId : ''
    const senderUin = typeof body.senderUin === 'string' ? body.senderUin : ''
    const text = typeof body.text === 'string' ? body.text : ''
    if (chatId === '' || senderUin === '') return { ok: false, message: '缺少会话或发送者' }
    const rec = mock.send(chatId, senderUin, text)
    if (!rec) return { ok: false, message: '会话不存在，或该身份不在这个会话里' }
    return { ok: true, mid: rec.mid }
  })

  // ---------- 重置模拟 ----------

  route('/mock/reset', (req) => {
    if ((req.method ?? 'POST').toUpperCase() !== 'POST') return { ok: false, message: '请用 POST 重置模拟' }
    mock.reset()
    return { ok: true }
  })
}
