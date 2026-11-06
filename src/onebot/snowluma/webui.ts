// Luma · SnowLuma 控制台（WebUI）客户端：登录换 token、读 QQ 进程列表、注入 / 撤销注入。
//
// 只在 127.0.0.1:<webuiPort> 上和本机的 SnowLuma 说话，不碰它的用户协议（同意与否由主人决定）。
// 密码由插件生成并保存（第一次启动 SnowLuma 时通过 SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD 交给它），
// 所以这里只管「拿密码换 token」，token 过期或密码变了就重新登录。

import { registerSecret } from '../../core/redact.js'
import type { LogSink } from '../../core/logger.js'

/** 控制台里一个 QQ 进程的状态（字段裁剪自 /api/processes）。 */
export interface SnowLumaProcess {
  /** 进程号。 */
  pid: number
  /** 进程名（一般是 QQ.exe）。 */
  name: string
  /** SnowLuma 已经把这个进程 hook 上了。 */
  injected: boolean
  /** hook 之后的连接是否正常。 */
  connected: boolean
  /** 这个进程里的 QQ 已经登录。 */
  loggedIn: boolean
  /** SnowLuma 给的原始状态文字。 */
  status: string
  /** SnowLuma 给的错误（没有就是空串）。 */
  error: string
  /** 登录的 QQ 号；认不出来是空串。 */
  uin: string
  /** 昵称。 */
  nickname: string
}

/** 控制台客户端需要的输入。 */
export interface SnowLumaWebUiOptions {
  /** 控制台端口（现取，面板改了不用重建）。 */
  port: () => number
  /** 控制台密码（现取）。 */
  password: () => string
  /** 日志出口。 */
  log: LogSink
}

/** 控制台客户端。 */
export interface SnowLumaWebUi {
  /** 控制台地址（面板上「打开控制台」用）。 */
  base(): string;
  /** 登录换 token；没密码 / 密码不对会抛错。 */
  login(): Promise<string>
  /** 控制台进程是否在（能回 /api/status 就算）。 */
  running(): Promise<boolean>
  /** 读 QQ 进程列表。 */
  processes(): Promise<SnowLumaProcess[]>
  /** 给某个进程注入 hook。 */
  load(pid: number): Promise<{ ok: boolean; message: string }>
  /** 撤销某个进程的注入。 */
  unload(pid: number): Promise<{ ok: boolean; message: string }>
  /** 忘掉缓存的 token（重启 SnowLuma / 改密码后调用）。 */
  resetToken(): void
}

/** token 有效期：30 分钟就重新登录一次，避免拿着过期 token 一直 401。 */
const TOKEN_TTL = 30 * 60_000

/** 控制台接口调用失败：status 是 HTTP 状态码，code 是插件自己的分类。 */
export class SnowLumaWebUiError extends Error {
  readonly status: number
  readonly code: string

  /**
   * @param message 给主人看的说明。
   * @param options.status HTTP 状态码（0 = 根本没连上）。
   * @param options.code 分类：no-password / must-change / unauthorized / offline。
   */
  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message)
    this.name = 'SnowLumaWebUiError'
    this.status = options.status ?? 0
    this.code = options.code ?? ''
  }
}

/**
 * 创建控制台客户端。
 * @param options 见 SnowLumaWebUiOptions。
 * @returns 客户端实例（token 缓存在闭包里）。
 */
export function createSnowLumaWebUi(options: SnowLumaWebUiOptions): SnowLumaWebUi {
  const { port, password, log } = options
  let token = ''
  let tokenAt = 0
  let tokenPassword = ''

  /**
   * 控制台根地址。
   * @returns http://127.0.0.1:<port>。
   */
  function base(): string {
    return `http://127.0.0.1:${port()}`
  }

  /**
   * 登录换 token（30 分钟内复用）。
   * @returns 访问令牌。
   */
  async function login(): Promise<string> {
    const pw = password()
    if (token && tokenPassword === pw && Date.now() - tokenAt < TOKEN_TTL) return token
    if (!pw) throw new SnowLumaWebUiError('还没拿到 SnowLuma 控制台密码', { code: 'no-password' })
    registerSecret(pw)
    let response: Response
    try {
      response = await fetch(`${base()}/api/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: pw }),
        signal: AbortSignal.timeout(15000),
      })
    } catch (error) {
      throw new SnowLumaWebUiError(`连不上 SnowLuma 控制台（${base()}）：${(error as Error).message}`, { code: 'offline' })
    }
    const body = (await response.json().catch(() => ({}))) as { success?: boolean; token?: string; message?: string; mustChangePassword?: boolean }
    if (body.mustChangePassword) {
      throw new SnowLumaWebUiError('SnowLuma 要求先在它自己的控制台里改一次密码', { status: 403, code: 'must-change' })
    }
    if (!body.success || !body.token) {
      throw new SnowLumaWebUiError(body.message || '登录 SnowLuma 控制台失败（密码不对？）', { status: response.status, code: 'unauthorized' })
    }
    registerSecret(body.token)
    token = body.token
    tokenAt = Date.now()
    tokenPassword = pw
    return token
  }

  /**
   * 调一个控制台接口。
   * @param path 相对路径，例如 /api/processes。
   * @param init 请求参数。
   * @param auth 是否带 token（登录、状态接口不需要）。
   * @returns 解析后的响应体。
   */
  async function api<T>(path: string, init: { method?: string; body?: unknown } = {}, auth = true): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (auth) headers['x-snowluma-token'] = await login()
    let response: Response
    try {
      response = await fetch(base() + path, {
        method: init.method ?? 'GET',
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(20000),
      })
    } catch (error) {
      throw new SnowLumaWebUiError(`连不上 SnowLuma 控制台（${base()}）：${(error as Error).message}`, { code: 'offline' })
    }
    const body = (await response.json().catch(() => ({}))) as T & { message?: string }
    if (response.status === 401 && auth) token = ''
    if (!response.ok) {
      throw new SnowLumaWebUiError(body?.message || `SnowLuma 控制台返回 HTTP ${response.status}`, {
        status: response.status,
        code: response.status === 401 ? 'unauthorized' : '',
      })
    }
    return body
  }

  return {
    base,
    login,
    async running(): Promise<boolean> {
      try {
        const response = await fetch(`${base()}/api/status`, { signal: AbortSignal.timeout(3000) })
        return response.status > 0
      } catch {
        return false
      }
    },
    async processes(): Promise<SnowLumaProcess[]> {
      const body = await api<{ list?: unknown[] }>('/api/processes')
      const list = Array.isArray(body.list) ? body.list : []
      return list
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .map((item) => {
          const account = (item.account && typeof item.account === 'object' ? item.account : {}) as Record<string, unknown>
          const uin = account.uin ?? item.uin ?? ''
          return {
            pid: Number(item.pid) || 0,
            name: typeof item.name === 'string' ? item.name : '',
            injected: item.injected === true,
            connected: item.connected === true,
            loggedIn: item.loggedIn === true,
            status: typeof item.status === 'string' ? item.status : '',
            error: typeof item.error === 'string' ? item.error : '',
            uin: uin === 0 ? '' : String(uin ?? '').trim(),
            nickname: typeof account.nickname === 'string' ? account.nickname : '',
          }
        })
        .filter((item) => item.pid > 0)
    },
    async load(pid: number): Promise<{ ok: boolean; message: string }> {
      const body = await api<{ success?: boolean; message?: string }>(`/api/processes/${pid}/load`, { method: 'POST' })
      log.info(`给 QQ 进程 ${pid} 注入：${body.success ? '成功' : body.message || '失败'}`)
      return { ok: body.success === true, message: body.message || (body.success ? '' : '注入失败') }
    },
    async unload(pid: number): Promise<{ ok: boolean; message: string }> {
      const body = await api<{ success?: boolean; message?: string }>(`/api/processes/${pid}/unload`, { method: 'POST' })
      log.info(`撤销 QQ 进程 ${pid} 的注入：${body.success ? '成功' : body.message || '失败'}`)
      return { ok: body.success === true, message: body.message || (body.success ? '' : '撤销失败') }
    },
    resetToken(): void {
      token = ''
      tokenAt = 0
      tokenPassword = ''
    },
  }
}
