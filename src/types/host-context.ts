// Luma · DSH 宿主服务的最小类型声明（纯类型，编译后不产出任何代码）。
//
// 为什么不用官方类型：DSH 的宿主服务（webServer / timer / agents / sessions …）
// 没有稳定的公开类型导出，直接依赖会把插件钉死在某个 DSH 版本上。
// 这里只声明「本插件实际用到的那几个方法」，随实现增长，不作为对外 API。

/** 可释放句柄：cordis 的 ctx.effect 返回它，调用即撤销该副作用。 */
export interface Disposable {
  (): void
}

/** 面板 HTTP 路由的匹配方式：exact 只匹配完全相同的路径。 */
export type RouteKind = 'exact' | 'prefix'

/** 面板 HTTP 请求（Node 的 IncomingMessage 子集）。 */
export interface HttpRequest extends AsyncIterable<Uint8Array | string> {
  /** 原始 URL，可能带查询串。 */
  readonly url?: string
  /** 请求方法。 */
  readonly method?: string
}

/** 面板 HTTP 响应（Node 的 ServerResponse 子集）。 */
export interface HttpResponse {
  statusCode?: number
  setHeader?(name: string, value: string): void
  end?(chunk?: string | Uint8Array): void
}

/** 一条面板路由的注册参数（由 DSH 的 webServer 服务消费）。 */
export interface RouteSpec {
  kind: RouteKind
  path: string
  handler: (req: HttpRequest, res: HttpResponse) => void
}

/** 面板 HTTP 服务：插件通过它暴露 /luma/api/* 。 */
export interface WebServerService {
  /** 插件实际监听的端口（面板拼接口地址时要用）。 */
  readonly port?: number
  /** 注册一条路由，返回释放句柄。 */
  register(spec: RouteSpec): Disposable
}

/** 定时器服务：interval 返回释放句柄，插件卸载时自动停。 */
export interface TimerService {
  /** 每 ms 毫秒执行一次 fn。 */
  interval(fn: () => void, ms: number): Disposable
}

/** DSH 宿主 logger 的最小形态（有就同步转一份过去，方便在 DSH 终端里看）。 */
export interface HostLogger {
  info?(message: string): void
  warn?(message: string): void
  error?(message: string): void
}

/** DSH 连接层用到的上下文子集：只写实际调用到的成员。 */
export interface HostContext {
  /** 注册一个副作用，返回时自动接上插件生命周期。 */
  effect(install: () => Disposable | void, label?: string): void
  /** 订阅宿主事件（例如 session/event），返回退订函数。 */
  on(event: string, listener: (...args: unknown[]) => unknown, options?: { global?: boolean; prepend?: boolean }): Disposable
  /** 按名字取一个服务；没有该服务时返回 undefined。 */
  get(name: string): unknown
  /** 宿主日志器。 */
  logger?: HostLogger
  /** 面板 HTTP 服务（cordis 在 inject 声明后注入）。 */
  webServer?: WebServerService
  /** 定时器服务。 */
  timer?: TimerService
}
