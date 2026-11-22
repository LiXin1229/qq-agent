// Luma · agent-loop 的 HTTP 层：把 /agent/* 挂到宿主 webServer 上。
//
// 面板「agent 调试」页用它观察 agent 现场：
//   GET  /agent/state  队列 / 任务 / 订阅 / 最近活动日志
//   POST /agent/reset  清空任务与订阅（配合 mock 的「重置模拟」一起用）
// 只做 HTTP 语义，业务都在 AgentLoop 上。

import type { Disposable, HttpRequest, HttpResponse, WebServerService } from '../types/host-context.js'
import { redact } from '../core/redact.js'
import type { AgentLoop } from './index.js'

/** 注册 agent 路由需要的依赖。 */
export interface RegisterAgentRoutesOptions {
  /** 宿主提供的面板 HTTP 服务。 */
  webServer: WebServerService
  /** 宿主生命周期注册器（ctx.effect），用来在插件卸载时摘掉路由。 */
  effect(install: () => Disposable | void, label?: string): void
  /** 接口前缀，例如 /luma/api。 */
  prefix: string
  /** agent 运行时。 */
  agent: AgentLoop
}

/**
 * 注册 agent 调试接口。
 * @param options 见 RegisterAgentRoutesOptions。
 * @returns 无（路由随插件生命周期自动注销）。
 */
export function registerAgentRoutes(options: RegisterAgentRoutesOptions): void {
  const { webServer, effect, prefix, agent } = options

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
   * 执行处理函数并把结果写成 JSON；异常也包成 200 + ok:false（面板统一处理）。
   * @param res 响应对象。
   * @param handler 处理函数。
   * @returns 无。
   */
  async function answer(res: HttpResponse, handler: () => unknown | Promise<unknown>): Promise<void> {
    try {
      send(res, 200, await handler())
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
      `luma: agent 路由 ${path}`,
    )
  }

  // ---------- agent 现场 ----------
  route('/agent/state', () => ({ ok: true, ...agent.snapshot() }))

  // ---------- 重置 agent 状态 ----------
  route('/agent/reset', (req) => {
    if ((req.method ?? 'POST').toUpperCase() !== 'POST') return { ok: false, message: '请用 POST 重置 agent' }
    agent.reset()
    return { ok: true }
  })
}
