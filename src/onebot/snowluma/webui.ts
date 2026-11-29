// Luma · SnowLuma 控制台（WebUI）客户端：登录换 token、读 QQ 进程列表、注入 / 撤销注入。
//
// 只在 127.0.0.1:<webuiPort> 上和本机的 SnowLuma 说话，不碰它的用户协议（同意与否由主人决定）。
// 密码由插件生成并保存（第一次启动 SnowLuma 时通过 SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD 交给它），
// 所以这里只管「拿密码换 token」，token 过期或密码变了就重新登录。

import { registerSecret } from '../../core/redact.js'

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
}

/** 控制台客户端。 */
export interface SnowLumaWebUi {
  /** 控制台地址（面板上「打开控制台」用）。 */
  base(): string
  /** 登录换 token；没密码 / 密码不对会抛错。 */
  login(): Promise<string>
  /** 控制台进程是否在（能回 /api/status 就算）。 */
  running(): Promise<boolean>
  /** 最近一次已知的登录结论（只读缓存，不会触发真实登录）。 */
  loginState(): { ok: boolean; message: string; code: string }
  /** 手里有没有还在有效期内的登录 token（后台对账据此决定能不能查进程列表；没 token 就跳过，绝不触发登录）。 */
  hasToken(): boolean
  /** 读 QQ 进程列表。 */
  processes(): Promise<SnowLumaProcess[]>
  /**
   * 让 SnowLuma 重新探测某个进程登录的账号（会强制作废它的账号缓存），返回最新的进程信息。
   * @param pid 进程号。
   * @returns 最新进程信息；控制台没给回来时是 null。
   */
  refreshProcess(pid: number): Promise<SnowLumaProcess | null>
  /** 给某个进程注入 hook。 */
  load(pid: number): Promise<{ ok: boolean; message: string }>
  /** 撤销某个进程的注入。 */
  unload(pid: number): Promise<{ ok: boolean; message: string }>
  /** 忘掉缓存的 token（重启 SnowLuma / 改密码后调用）。 */
  resetToken(): void
}

/** token 有效期：30 分钟就重新登录一次，避免拿着过期 token 一直 401。 */
const TOKEN_TTL = 30 * 60_000

const AGREEMENT_REQUIRED = '请先阅读并同意用户协议与隐私政策'
const AGREEMENT_GUIDANCE = '请在 SnowLuma 控制台阅读并同意《用户协议》和《隐私政策》，完成后重试'

/** 登录失败后的封锁：同一密码、冷却没到之前不再打 /api/login（防止把尝试次数耗光）。 */
interface LoginBlock {
  /** 触发封锁时的密码：密码换了就自动解除。 */
  password: string
  /** 封锁原因分类（与 SnowLumaWebUiError.code 一致）。 */
  code: string
  /** 给主人看的说明。 */
  message: string
  /** 解除时间（毫秒）；Infinity = 等密码变更或 resetToken 才解除。 */
  until: number
}

/** 控制台接口调用失败：status 是 HTTP 状态码，code 是插件自己的分类。 */
export class SnowLumaWebUiError extends Error {
  readonly status: number
  readonly code: string

  /**
   * @param message 给主人看的说明。
   * @param options.status HTTP 状态码（0 = 根本没连上）。
   * @param options.code 分类：no-password / agreement-required / must-change / unauthorized / locked / stale / offline。
   */
  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message)
    this.name = 'SnowLumaWebUiError'
    this.status = options.status ?? 0
    this.code = options.code ?? ''
  }
}

/**
 * 把一个 /api/processes 条目裁剪成面板用的结构。
 * @param item 控制台返回的原始条目。
 * @returns 进程信息；不是对象或 pid 不合法时给 null。
 */
function toProcess(item: unknown): SnowLumaProcess | null {
  if (!item || typeof item !== 'object') return null
  const raw = item as Record<string, unknown>
  const pid = Number(raw.pid) || 0
  if (pid <= 0) return null
  const account = (raw.account && typeof raw.account === 'object' ? raw.account : {}) as Record<string, unknown>
  // SnowLuma 认不出号时可能给 null / '' / '0'：统一按空串处理，别当成真实账号
  const rawUin = String(account.uin ?? raw.uin ?? '').trim()
  return {
    pid,
    name: typeof raw.name === 'string' ? raw.name : '',
    injected: raw.injected === true,
    connected: raw.connected === true,
    loggedIn: raw.loggedIn === true,
    status: typeof raw.status === 'string' ? raw.status : '',
    error: typeof raw.error === 'string' ? raw.error : '',
    uin: rawUin === '0' ? '' : rawUin,
    nickname: typeof account.nickname === 'string' ? account.nickname : '',
  }
}

/**
 * 创建控制台客户端。
 * @param options 见 SnowLumaWebUiOptions。
 * @returns 客户端实例（token 缓存在闭包里）。
 */
export function createSnowLumaWebUi(options: SnowLumaWebUiOptions): SnowLumaWebUi {
  const { port, password } = options
  let token = ''
  let tokenAt = 0
  let tokenPassword = ''
  /** 正在进行的登录（并发调用共享它，避免同时打好几次 /api/login）。 */
  let inflight: Promise<string> | null = null
  /** 登录失败后的封锁；密码换了或 resetToken 之前不再尝试。 */
  let blocked: LoginBlock | null = null
  /** 最近一次已知的登录结论（面板状态只读它，不再轮询触发登录）。 */
  let last: { ok: boolean; message: string; code: string } = {
    ok: false,
    message: '还没验证控制台登录；点「接入」或「看看有哪些 QQ 进程」时才会登录',
    code: 'unknown',
  }

  /**
   * 控制台根地址。
   * @returns http://127.0.0.1:<port>。
   */
  function base(): string {
    return `http://127.0.0.1:${port()}`
  }

  /**
   * 从 429 响应里算出要等多少秒：优先 Retry-After，其次读提示里的「N 秒」。
   * @param response 失败响应。
   * @param message SnowLuma 给的提示。
   * @returns 冷却秒数（至少 1）。
   */
  function lockSeconds(response: Response, message: string): number {
    const header = response.headers.get('retry-after')
    if (header) {
      const seconds = Number(header)
      if (Number.isFinite(seconds) && seconds > 0) return seconds
      const at = Date.parse(header)
      if (Number.isFinite(at)) return Math.max(1, Math.ceil((at - Date.now()) / 1000))
    }
    const found = /(\d+)\s*秒/.exec(message)
    return found ? Number(found[1]) : 60
  }

  /**
   * 看当前密码有没有还在生效的封锁（密码换了就自动解除）。
   * @param pw 当前密码。
   * @returns 生效中的封锁；没有则 null。
   */
  function activeBlock(pw: string): LoginBlock | null {
    if (!blocked) return null
    if (blocked.password !== pw || Date.now() >= blocked.until) {
      // 冷却结束后恢复成「未知」：下次操作会重新登录，别让面板一直停在那句旧提示上
      if (blocked.code === 'locked') {
        last = { ok: false, message: '登录冷却已结束；下次操作会重新登录', code: 'unknown' }
      }
      blocked = null
      return null
    }
    return blocked
  }

  /**
   * 真正发一次登录请求（由 login 的 single-flight 包住）。
   * @param pw 当前密码。
   * @returns 访问令牌。
   */
  async function doLogin(pw: string): Promise<string> {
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
      last = { ok: false, message: `连不上 SnowLuma 控制台（${base()}）：${(error as Error).message}`, code: 'offline' }
      throw new SnowLumaWebUiError(last.message, { code: 'offline' })
    }
    const body = (await response.json().catch(() => ({}))) as {
      success?: boolean
      token?: string
      message?: string
      mustChangePassword?: boolean
    }
    if (typeof body?.message === 'string' && body.message.includes(AGREEMENT_REQUIRED)) {
      // 用户可以在控制台确认协议后马上重试，这类响应不属于密码错误。
      last = { ok: false, message: AGREEMENT_GUIDANCE, code: 'agreement-required' }
      throw new SnowLumaWebUiError(last.message, { status: response.status, code: last.code })
    }
    if (body.mustChangePassword) {
      last = { ok: false, message: 'SnowLuma 要求先在它自己的控制台里改一次密码', code: 'must-change' }
      blocked = { password: pw, code: 'must-change', message: last.message, until: Infinity }
      throw new SnowLumaWebUiError(last.message, { status: 403, code: 'must-change' })
    }
    if (!body.success || !body.token) {
      const message = body.message || '登录 SnowLuma 控制台失败（密码不对？）'
      // SnowLuma 只对登录尝试限流：撞上限后就按它给的秒数冷却，期间绝不再打 /api/login
      if (response.status === 429 || /尝试过多|too many/i.test(message)) {
        const seconds = lockSeconds(response, message)
        last = { ok: false, message: `登录尝试过多，请 ${seconds} 秒后重试`, code: 'locked' }
        blocked = { password: pw, code: 'locked', message: last.message, until: Date.now() + seconds * 1000 }
        throw new SnowLumaWebUiError(last.message, { status: response.status, code: 'locked' })
      }
      // 密码不对 / 要求先改密码这类失败重试也没用：冻结到密码变更或 resetToken
      last = { ok: false, message, code: 'unauthorized' }
      blocked = { password: pw, code: 'unauthorized', message, until: Infinity }
      throw new SnowLumaWebUiError(message, { status: response.status, code: 'unauthorized' })
    }
    registerSecret(body.token)
    token = body.token
    tokenAt = Date.now()
    tokenPassword = pw
    blocked = null
    last = { ok: true, message: '', code: '' }
    return token
  }

  /**
   * 登录换 token（30 分钟内复用；同一时刻只发一次请求）。
   * @returns 访问令牌。
   */
  async function login(): Promise<string> {
    const pw = password()
    if (token && tokenPassword === pw && Date.now() - tokenAt < TOKEN_TTL) return token
    if (!pw) throw new SnowLumaWebUiError('还没拿到 SnowLuma 控制台密码', { code: 'no-password' })
    const block = activeBlock(pw)
    if (block) {
      const wait = block.until === Infinity ? 0 : Math.max(1, Math.ceil((block.until - Date.now()) / 1000))
      const message = block.code === 'locked' && wait ? `登录尝试过多，请 ${wait} 秒后重试` : block.message
      throw new SnowLumaWebUiError(message, { code: block.code })
    }
    if (!inflight) {
      inflight = doLogin(pw).finally(() => {
        inflight = null
      })
    }
    return inflight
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
      throw new SnowLumaWebUiError(`连不上 SnowLuma 控制台（${base()}）：${(error as Error).message}`, {
        code: 'offline',
      })
    }
    const body = (await response.json().catch(() => ({}))) as T & { message?: string }
    if (typeof body?.message === 'string' && body.message.includes(AGREEMENT_REQUIRED)) {
      throw new SnowLumaWebUiError(AGREEMENT_GUIDANCE, { status: response.status, code: 'agreement-required' })
    }
    if (response.status === 401 && auth) {
      // token 过期 / SnowLuma 重启：只清 token，下次操作会重新登录一次
      token = ''
      last = { ok: false, message: '控制台登录已失效，下次操作会自动重新登录', code: 'stale' }
    }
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
    loginState(): { ok: boolean; message: string; code: string } {
      // 冷却中的秒数要现算，面板每 2 秒轮询才能看到倒计时在走
      const block = activeBlock(password())
      if (block && block.code === 'locked') {
        const wait = Math.max(1, Math.ceil((block.until - Date.now()) / 1000))
        return { ok: false, message: `登录尝试过多，请 ${wait} 秒后重试`, code: 'locked' }
      }
      return { ...last }
    },
    async running(): Promise<boolean> {
      try {
        const response = await fetch(`${base()}/api/status`, { signal: AbortSignal.timeout(3000) })
        return response.status > 0
      } catch {
        return false
      }
    },
    hasToken(): boolean {
      return Boolean(token && tokenPassword === password() && Date.now() - tokenAt < TOKEN_TTL)
    },
    async processes(): Promise<SnowLumaProcess[]> {
      const body = await api<{ list?: unknown[] }>('/api/processes')
      const list = Array.isArray(body.list) ? body.list : []
      return list.map(toProcess).filter((item): item is SnowLumaProcess => item !== null)
    },
    /**
     * 让 SnowLuma 重新探测某个进程登录的账号（会强制作废它的账号缓存）。
     * @param pid 进程号。
     * @returns 最新进程信息；控制台没给回来时是 null。
     */
    async refreshProcess(pid: number): Promise<SnowLumaProcess | null> {
      const body = await api<{ success?: boolean; process?: unknown }>('/api/processes/' + pid + '/refresh', {
        method: 'POST',
      })
      return body.success === true ? toProcess(body.process) : null
    },
    async load(pid: number): Promise<{ ok: boolean; message: string }> {
      const body = await api<{ success?: boolean; message?: string }>(`/api/processes/${pid}/load`, { method: 'POST' })
      return { ok: body.success === true, message: body.message || (body.success ? '' : '注入失败') }
    },
    async unload(pid: number): Promise<{ ok: boolean; message: string }> {
      const body = await api<{ success?: boolean; message?: string }>(`/api/processes/${pid}/unload`, {
        method: 'POST',
      })
      return { ok: body.success === true, message: body.message || (body.success ? '' : '撤销失败') }
    },
    resetToken(): void {
      token = ''
      tokenAt = 0
      tokenPassword = ''
      blocked = null
      last = {
        ok: false,
        message: '还没验证控制台登录；点「接入」或「看看有哪些 QQ 进程」时才会登录',
        code: 'unknown',
      }
    },
  }
}
