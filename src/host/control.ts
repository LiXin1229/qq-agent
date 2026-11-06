// Luma · 连接控制面：一条 QQ 网关连接的全部业务状态。
//
// 分层：这里只认「配置 + OneBot 客户端 + 落盘」，不认 HTTP（req/res 在 host/routes.ts）、
// 不认面板 UI。对外只有动作（start / stop / connect / save …）和一份状态快照，
// 所以能脱离 webServer 单独测试，也方便以后接聊天中枢时在这里加消息入口。

import { loadConfig, mergeConfig, saveConfig } from '../core/config.js'
import type { LumaConfig } from '../core/config.js'
import type { Logger, LogEntry } from '../core/logger.js'
import { registerSecret } from '../core/redact.js'
import { configFile } from '../core/store.js'
import { createOneBotClient } from '../onebot/client.js'
import type { OneBotClient } from '../onebot/client.js'
import { describeEvent } from '../onebot/events.js'
import { detectInstall, DOWNLOAD_PAGE, readOneBotEndpoint } from '../onebot/snowluma/detect.js'
import type { DetectedEndpoint, InstallInfo } from '../onebot/snowluma/detect.js'
import { createSnowLumaManager } from '../onebot/snowluma/manager.js'
import type { AttachResult, SnowLumaManager } from '../onebot/snowluma/manager.js'
import type { SnowLumaProcess } from '../onebot/snowluma/webui.js'
import type { OneBotEndpoint, OneBotLoginInfo, OneBotState } from '../onebot/types.js'

/** 核对出来的登录信息。 */
export interface LoginInfo {
  /** 网关实际登录的 QQ 号。 */
  uin: string
  /** 昵称（OneBot 没给就是空串）。 */
  nickname: string
  /** 和配置里的机器人号不一致：说明连错号了。 */
  mismatch: boolean
}

/** 地址解析结果：手动填的优先，剩下从 SnowLuma 配置里读。 */
interface ResolvedEndpoint {
  endpoint: OneBotEndpoint
  /** SnowLuma 那边读到的（面板要展示「自动读到没有」）。 */
  auto: DetectedEndpoint
  /** 有没有手动覆盖过。 */
  manual: boolean
}

/** 面板 /status 返回的完整快照（前端 src/client/index.tsx 的 StatusPayload 与此对应）。 */
export interface PanelStatus {
  ok: true
  state: OneBotState
  stateDetail: string
  botQQ: string
  login: LoginInfo | null
  problem: string
  endpoint: {
    httpUrl: string
    wsUrl: string
    httpTokenSet: boolean
    wsTokenSet: boolean
    manual: boolean
  }
  snowluma: {
    dir: string
    installed: boolean
    reason: string
    version: string
    endpointFound: boolean
    httpUrl: string
    wsUrl: string
    /** 现在有没有在运行（端口在监听，或插件启动的那个进程还活着）。 */
    running: boolean
    /** 面板刚点了「启动」，还在等结果。 */
    starting: boolean
    /** 每次启动 DSH 时自动启动（面板开关）。 */
    autoStart: boolean
    /** 是不是插件自己启动的这个进程（决定要不要显示「停止」）。 */
    owns: boolean
    /** 控制台（WebUI）这一侧：面板要用它判断「能不能接入机器人号」。 */
    webui: {
      /** 控制台地址。 */
      url: string
      /** 插件能不能登录控制台（密码对不对）。 */
      loggedIn: boolean
      /** 登录不上时的一句人话。 */
      message: string
      /** 密码是插件自动生成的（面板可以显示）。 */
      passwordAuto: boolean
    }
    /** 最近一次「接入机器人号」的结论。 */
    attach: AttachResult
  }
  configFile: string
  downloadPage: string
  logs: LogEntry[]
}

/** 控制面对外暴露的动作：路由层逐个转发，自身不做业务判断。 */
export interface LumaControl {
  /** 插件装载时调用：配置里已有地址就自动连（没有就等面板填）。 */
  start(): void
  /** 插件卸载时调用：断开并停止重连。 */
  stop(): void
  /** 拼一份面板要的完整状态。 */
  status(): PanelStatus
  /** 读当前配置（面板 GET /config）。 */
  config(): { ok: true; config: LumaConfig; configFile: string }
  /** 合并并保存面板提交的配置，必要时重连 / 断开（面板 POST /config）。 */
  save(patch: unknown): { ok: true; config: LumaConfig; status: PanelStatus }
  /** 按当前配置连接；没有地址时不发起连接。 */
  connect(): { ok: boolean; message: string }
  /** 主动断开并停止重连。 */
  disconnect(): { ok: true; message: string }
  /** 取最近日志（面板 GET /logs）。 */
  logs(limit?: number): { ok: true; logs: LogEntry[] }
  /** 校验某个目录是不是能用的 SnowLuma（面板输入框边上的即时检查，不动已保存的配置）。 */
  checkDir(dir: string): { ok: true; installed: boolean; reason: string; version: string }
  /** 启动 SnowLuma（面板「启动 SnowLuma」按钮）；起来后顺手把网关连上。 */
  snowlumaStart(): Promise<{ ok: boolean; message: string }>
  /** 只给机器人号注入 hook（面板「接入机器人号」按钮）。 */
  snowlumaAttach(): Promise<{ ok: boolean; message: string }>
  /** 读 QQ 进程列表（面板「看看有哪些 QQ 进程」）。 */
  snowlumaProcesses(): Promise<{ ok: boolean; message?: string; list: SnowLumaProcess[] }>
  /** 重置 SnowLuma 控制台密码（之前手动设过密码、插件登不上时用）。 */
  snowlumaResetPassword(): Promise<{ ok: boolean; message: string }>
  /** 现在存的控制台密码（面板「显示密码」，只在本机面板里看）。 */
  snowlumaPassword(): { ok: true; password: string; auto: boolean }
}

/**
 * 创建连接控制面。
 * @param logger 插件日志器（内部按区域取 core / onebot 两个出口）。
 * @returns 控制面实例，状态全部封装在闭包里。
 */
export function createControl(logger: Logger): LumaControl {
  const log = logger.child('core')
  const onebotLog = logger.child('onebot')

  let cfg: LumaConfig = loadConfig()
  let state: OneBotState = 'stopped'
  let stateDetail = ''
  let login: LoginInfo | null = null
  /** 主人希望连着（保存配置后据此决定要不要重连）；点「断开」会置 false。 */
  let wanted = false
  /** 上次核对发现连上了别的号：记住它，别让面板一直显示「连接中」的模糊提示。 */
  let wrongAccount = ''
  /** 缓存上一次探测到的「SnowLuma 在运行」（面板状态是同步拼的，探测在后台刷新）。 */
  let snowlumaRunning = false
  /** 正在探测中：同时来几个 /status 只探一次。 */
  let probingSnowLuma = false
  /** 缓存「插件能不能登录 SnowLuma 控制台」。 */
  let webuiLogin = { ok: false, message: '', code: '' }
  /** 上次检查控制台登录的时间（毫秒）。 */
  let webuiCheckedAt = 0

  /**
   * 登记当前配置里的所有敏感值（token / 控制台密码），保证日志里出现就被抹掉。
   * @returns 无。
   */
  function syncSecrets(): void {
    registerSecret(cfg.gateway.httpToken)
    registerSecret(cfg.gateway.wsToken)
    registerSecret(cfg.snowluma.webuiPassword)
  }

  syncSecrets()

  /**
   * 读 SnowLuma 配置拿 OneBot 地址；没填目录就返回空结果。
   * @returns 检测结果。
   */
  function autoEndpoint(): DetectedEndpoint {
    if (!cfg.snowluma.dir) return { httpUrl: '', wsUrl: '', httpToken: '', wsToken: '', found: false }
    return readOneBotEndpoint(cfg.snowluma.dir, cfg.botQQ)
  }

  /**
   * 算出实际要连的地址：手动填的字段优先，空着的从 SnowLuma 配置里补。
   * @returns 地址与来源信息。
   */
  function resolveEndpoint(): ResolvedEndpoint {
    const auto = autoEndpoint()
    const gateway = cfg.gateway
    /**
     * 手动值优先。
     * @param manual 面板里填的值。
     * @param detected SnowLuma 里读到的值。
     * @returns 最终使用的值。
     */
    const pick = (manual: string, detected: string): string => manual || detected
    const endpoint: OneBotEndpoint = {
      httpUrl: pick(gateway.httpUrl, auto.httpUrl),
      wsUrl: pick(gateway.wsUrl, auto.wsUrl),
      httpToken: pick(gateway.httpToken, auto.httpToken),
      wsToken: pick(gateway.wsToken, auto.wsToken),
    }
    registerSecret(endpoint.httpToken)
    registerSecret(endpoint.wsToken)
    return { endpoint, auto, manual: Boolean(gateway.httpUrl || gateway.wsUrl) }
  }

  const snowluma: SnowLumaManager = createSnowLumaManager({
    dir: () => cfg.snowluma.dir,
    port: () => cfg.snowluma.webuiPort,
    password: () => cfg.snowluma.webuiPassword,
    botQQ: () => cfg.botQQ,
    endpoint: () => resolveEndpoint().endpoint,
    // 控制台密码由插件自动生成并保存，主人不用管
    savePassword: (pw: string, auto: boolean): void => {
      cfg = saveConfig({ ...cfg, snowluma: { ...cfg.snowluma, webuiPassword: pw, passwordAuto: auto } })
      syncSecrets()
    },
    log: logger.child('snowluma'),
  })

  /**
   * 后台刷新「SnowLuma 在运行」的缓存（/status 每 2 秒会调一次，这里不阻塞它）。
   * @returns 刷新后的结果。
   */
  async function refreshSnowLumaRunning(): Promise<boolean> {
    if (probingSnowLuma) return snowlumaRunning
    probingSnowLuma = true
    try {
      snowlumaRunning = await snowluma.running()
    } catch {
      snowlumaRunning = false
    } finally {
      probingSnowLuma = false
    }
    return snowlumaRunning
  }

  /**
   * 后台刷新「插件能不能登录控制台」的缓存（8 秒内只查一次；没运行时不去打接口）。
   * @returns 无。
   */
  async function refreshWebuiLogin(): Promise<void> {
    if (Date.now() - webuiCheckedAt < 8_000) return
    webuiCheckedAt = Date.now()
    if (!snowlumaRunning) {
      webuiLogin = { ok: false, message: 'SnowLuma 还没在运行', code: 'offline' }
      return
    }
    webuiLogin = await snowluma.canLogin()
  }

  /**
   * 连不上时给一句人话，说明卡在哪一步。
   * @returns 说明文本；一切正常时是空串。
   */
  function problem(): string {
    const { endpoint, auto } = resolveEndpoint()
    if (login?.mismatch) {
      return `连上的是 ${login.uin}，不是机器人号 ${cfg.botQQ}：让网关登录机器人号`
    }
    if (wrongAccount) {
      return `上一次连上的是 ${wrongAccount}，不是机器人号 ${cfg.botQQ}：点「接入机器人号」只把这个号注入 SnowLuma`
    }
    if (!cfg.botQQ) return '还没填机器人 QQ 号'
    const inst: InstallInfo = detectInstall(cfg.snowluma.dir)
    if (!endpoint.wsUrl) {
      if (!inst.installed) return `还没连上：${inst.reason}`
      if (!auto.found) return `SnowLuma 里没找到机器人号 ${cfg.botQQ} 的 OneBot 端口：确认这个号已登录并在 SnowLuma 里接入`
      return '还没填 OneBot 的 WS 地址'
    }
    if (state === 'unconfigured') return '没有 WS 地址，收不到消息'
    return `连 ${endpoint.wsUrl} 没连上：确认 SnowLuma 在运行、机器人号已登录`
  }

  /**
   * 连上之后核对登录的到底是不是机器人号。
   * 号不对：撤销这次注入（如果是「认不出号」才注入的），也不继续用这条连接——
   * 宁可不上线，也不能让主人的号替机器人说话。
   * @returns 无（结果写进 login）。
   */
  async function checkLogin(): Promise<void> {
    try {
      const info = await onebot.call<OneBotLoginInfo>('get_login_info', {}, { timeoutMs: 10000, retries: 1 })
      if (state !== 'connected') return
      const uin = String(info?.user_id ?? '')
      const nickname = typeof info?.nickname === 'string' ? info.nickname : ''
      if (!uin) {
        login = null
        onebotLog.warn('网关连上了，但拿不到登录的 QQ 号')
        return
      }
      const mismatch = Boolean(cfg.botQQ) && uin !== cfg.botQQ
      login = { uin, nickname, mismatch }
      if (!mismatch) {
        onebotLog.info(`网关登录的号：${uin}${nickname ? `（${nickname}）` : ''}`)
        wrongAccount = ''
        await snowluma.confirmLogin(uin)
        return
      }
      onebotLog.warn(`连上的是 ${uin}${nickname ? `（${nickname}）` : ''}，不是机器人号 ${cfg.botQQ}`)
      wrongAccount = uin
      await snowluma.confirmLogin(uin)
      wanted = false
      onebot.stop()
    } catch (error) {
      onebotLog.warn('核对登录的 QQ 号失败：', (error as Error).message)
    }
  }

  const onebot: OneBotClient = createOneBotClient({
    endpoint: () => resolveEndpoint().endpoint,
    log: onebotLog,
    onState: (next: OneBotState, detail?: string): void => {
      state = next
      stateDetail = detail || ''
      if (next !== 'connected') login = null
      else void checkLogin()
      log.info(`QQ 网关：${next}${detail ? `（${detail}）` : ''}`)
    },
    onEvent: (event): void => {
      // 这轮只把事件记到调试日志，证明 WS 真的收到了东西；聊天中枢接入后改喂 hub。
      onebotLog.debug(describeEvent(event))
    },
  })

  /**
   * 拼一份面板要的完整状态（面板每 2 秒轮询一次）。
   * @returns 状态对象。
   */
  function status(): PanelStatus {
    const { endpoint, auto, manual } = resolveEndpoint()
    const inst = detectInstall(cfg.snowluma.dir)
    // 顺带在后台探一次「SnowLuma 在不在跑」「控制台登不登得上」，下次轮询就能显示准
    void refreshSnowLumaRunning().then(() => refreshWebuiLogin())
    return {
      ok: true,
      state,
      stateDetail,
      botQQ: cfg.botQQ,
      login,
      // 连上了、号也对，就没有问题；否则给一句人话
      problem: state === 'connected' && login && !login.mismatch ? '' : problem(),
      endpoint: {
        httpUrl: endpoint.httpUrl,
        wsUrl: endpoint.wsUrl,
        httpTokenSet: Boolean(endpoint.httpToken),
        wsTokenSet: Boolean(endpoint.wsToken),
        manual,
      },
      snowluma: {
        dir: cfg.snowluma.dir,
        installed: inst.installed,
        reason: inst.reason,
        version: inst.version,
        endpointFound: auto.found,
        httpUrl: auto.httpUrl,
        wsUrl: auto.wsUrl,
        running: snowlumaRunning,
        starting: snowluma.isStarting(),
        autoStart: cfg.snowluma.autoStart,
        owns: snowluma.ownsProcess,
        webui: {
          url: snowluma.webuiUrl,
          loggedIn: webuiLogin.ok,
          message: webuiLogin.message,
          passwordAuto: cfg.snowluma.passwordAuto,
        },
        attach: snowluma.lastAttach,
      },
      configFile: configFile(),
      downloadPage: DOWNLOAD_PAGE,
      logs: logger.recent(80),
    }
  }

  /**
   * 按当前配置尝试连接（地址都不存在就只记一条日志）。
   * @returns 是否发起连接，以及给面板的一句话。
   */
  function connect(): { ok: boolean; message: string } {
    const { endpoint } = resolveEndpoint()
    if (!endpoint.httpUrl && !endpoint.wsUrl) {
      log.warn('还没有可用的 OneBot 地址，先填 SnowLuma 目录或手动地址')
      return { ok: false, message: problem() }
    }
    wanted = true
    onebot.restart()
    return { ok: true, message: '正在连接…' }
  }

  /**
   * 有地址就接着连（没有就等主人在面板里填）。
   * @returns 无。
   */
  function connectIfPossible(): void {
    const { endpoint } = resolveEndpoint()
    if (endpoint.httpUrl || endpoint.wsUrl) {
      wanted = true
      onebot.start()
      return
    }
    log.info('还没有 OneBot 地址，等待在面板里配置')
  }

  /**
   * 插件装载时如果勾了「自动启动」：先拉起 SnowLuma，再连网关。
   * @returns 无。
   */
  async function autoStartSnowLuma(): Promise<void> {
    const inst = detectInstall(cfg.snowluma.dir)
    if (!inst.installed) {
      log.info(`没自动启动 SnowLuma：${inst.reason}`)
      return
    }
    if (await snowluma.running()) {
      snowlumaRunning = true
      log.info('SnowLuma 已经在运行，直接连网关')
      return
    }
    const result = await snowluma.start()
    snowlumaRunning = result.ok
    log.info(`自动启动 SnowLuma：${result.message}`)
    if (result.ok) connectIfPossible()
  }

  /**
   * 面板点「启动 SnowLuma」：拉起进程，起来后顺手连网关。
   * @returns 启动结果与一句话说明。
   */
  async function snowlumaStart(): Promise<{ ok: boolean; message: string }> {
    const result = await snowluma.start()
    snowlumaRunning = result.ok || (await snowluma.running())
    if (result.ok) connectIfPossible()
    return result
  }

  /**
   * 面板点「接入机器人号」：只给机器人号注入，然后立刻重连网关（端口这时才可能起来）。
   * @returns 接入结果与一句话说明。
   */
  async function snowlumaAttach(): Promise<{ ok: boolean; message: string }> {
    const result = await snowluma.attachBot()
    if (result.ok) {
      wrongAccount = ''
      snowluma.clearRejected()
      connect()
    }
    return { ok: result.ok, message: result.message }
  }

  /**
   * 读 QQ 进程列表（面板「看看有哪些 QQ 进程」）。
   * @returns 进程列表；控制台登不上时 ok=false + 原因。
   */
  async function snowlumaProcesses(): Promise<{ ok: boolean; message?: string; list: SnowLumaProcess[] }> {
    try {
      const list = await snowluma.processes()
      return { ok: true, list, message: list.length ? '' : 'SnowLuma 还没看到 QQ 进程：先把机器人号那个 QQ 打开' }
    } catch (error) {
      return { ok: false, message: (error as Error).message, list: [] }
    }
  }

  /**
   * 重置控制台密码：停 SnowLuma → 删旧凭据 → 用插件生成的新密码重启。
   * 用于「之前手动设过密码，插件登不上」的情况。
   * @returns 结果与一句话说明。
   */
  async function snowlumaResetPassword(): Promise<{ ok: boolean; message: string }> {
    const result = await snowluma.resetPassword()
    snowlumaRunning = result.ok || (await snowluma.running())
    webuiCheckedAt = 0
    webuiLogin = { ok: false, message: '', code: '' }
    if (result.ok) connectIfPossible()
    return result
  }

  /**
   * 主动断开网关并停止重连。
   * @returns 给面板的确认信息。
   */
  function disconnect(): { ok: true; message: string } {
    wanted = false
    onebot.stop()
    log.info('已按要求断开 QQ 网关')
    return { ok: true, message: '已断开' }
  }

  /**
   * 合并并保存面板提交的配置；内容有变化时按新地址重连或断开。
   * @param patch 面板提交的补丁。
   * @returns 保存后的配置与最新状态。
   */
  function save(patch: unknown): { ok: true; config: LumaConfig; status: PanelStatus } {
    const before = JSON.stringify(cfg)
    cfg = saveConfig(mergeConfig(cfg, patch))
    syncSecrets()
    log.info('配置已保存')
    // 保存连接设置等于「想连」：有地址就按新配置重连，没地址就把旧连接断掉
    if (JSON.stringify(cfg) !== before) {
      const { endpoint } = resolveEndpoint()
      if (endpoint.httpUrl || endpoint.wsUrl) connect()
      else if (wanted) {
        wanted = false
        onebot.stop()
      }
    }
    return { ok: true, config: cfg, status: status() }
  }

  return {
    /**
     * 插件装载时调用：勾了「自动启动」就先把 SnowLuma 拉起来；
     * 配置里已有地址就接着连网关，没有地址就等主人填。
     * @returns 无。
     */
    start(): void {
      if (cfg.snowluma.autoStart) {
        void autoStartSnowLuma().catch((error: unknown) => {
          log.warn('自动启动 SnowLuma 出错：', (error as Error).message)
        })
      }
      connectIfPossible()
    },
    stop(): void {
      onebot.stop()
      snowluma.dispose()
    },
    status,
    config(): { ok: true; config: LumaConfig; configFile: string } {
      return { ok: true, config: cfg, configFile: configFile() }
    },
    save,
    connect,
    disconnect,
    logs(limit = 200): { ok: true; logs: LogEntry[] } {
      return { ok: true, logs: logger.recent(limit) }
    },
    checkDir(dir: string): { ok: true; installed: boolean; reason: string; version: string } {
      const inst: InstallInfo = detectInstall(typeof dir === 'string' ? dir : '')
      return { ok: true, installed: inst.installed, reason: inst.reason, version: inst.version }
    },
    snowlumaStart,
    snowlumaAttach,
    snowlumaProcesses,
    snowlumaResetPassword,
    snowlumaPassword(): { ok: true; password: string; auto: boolean } {
      return { ok: true, password: snowluma.password(), auto: cfg.snowluma.passwordAuto }
    },
  }
}
