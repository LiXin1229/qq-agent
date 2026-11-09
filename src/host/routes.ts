// Luma · 面板 HTTP 层：把 /luma/api/* 的路由挂到宿主 webServer 上。
//
// 分层：这里只做「HTTP 语义」——读请求体、拼 JSON 响应、包异常、解析查询参数；
// 业务判断全部转发给 host/control.ts。所以加一条新接口时，只需要在 control 加一个方法。

import type { Disposable, HttpRequest, HttpResponse, WebServerService } from '../types/host-context.js'
import { redact } from '../core/redact.js'
import type { LumaControl } from './control.js'

/** 一条路由的处理函数：返回的对象会被序列化成 JSON。 */
type Handler = (req: HttpRequest, res: HttpResponse) => unknown | Promise<unknown>

/** 注册路由需要的依赖。 */
export interface RegisterRoutesOptions {
  /** 宿主提供的面板 HTTP 服务。 */
  webServer: WebServerService
  /** 宿主生命周期注册器（ctx.effect），用来在插件卸载时摘掉路由。 */
  effect(install: () => Disposable | void, label?: string): void
  /** 接口前缀，例如 /luma/api。 */
  prefix: string
  /** 连接控制面。 */
  control: LumaControl
}

/**
 * 注册全部面板接口。
 * @param options 见 RegisterRoutesOptions。
 * @returns 无（路由随插件生命周期自动注销）。
 */
export function registerRoutes(options: RegisterRoutesOptions): void {
  const { webServer, effect, prefix, control } = options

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

  route('/status', () => control.status())

  route('/config', async (req) => {
    // GET 读配置，POST 存配置（含 token，本机面板自己用）
    if (req.method !== 'POST') return control.config()
    return control.save(await readBody(req))
  })

  route('/logs', (req) => control.logs(logLimit(req)))

  // 调试用：清空配置、日志和会话缓存。只接受 POST，避免误触
  route('/reset', (req) => (req.method === 'POST' ? control.reset() : { ok: false, message: '请用 POST 清空插件数据' }))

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

  route('/snowluma/start', () => control.snowlumaStart())

  route('/snowluma/attach', async (req) => control.snowlumaAttach(pidOf(await readBody(req))))
  route('/snowluma/unload', async (req) => control.snowlumaUnload(pidOf(await readBody(req))))

  route('/snowluma/processes', () => control.snowlumaProcesses())

  route('/snowluma/test-send', () => control.snowlumaTestSend())

  route('/snowluma/reset-password', () => control.snowlumaResetPassword())

  route('/snowluma/password', () => control.snowlumaPassword())
}
