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

  /**
   * 登记当前配置里的所有敏感值（token），保证日志里出现就被抹掉。
   * @returns 无。
   */
  function syncSecrets(): void {
    registerSecret(cfg.gateway.httpToken)
    registerSecret(cfg.gateway.wsToken)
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

  /**
   * 连不上时给一句人话，说明卡在哪一步。
   * @returns 说明文本；一切正常时是空串。
   */
  function problem(): string {
    const { endpoint, auto } = resolveEndpoint()
    if (login?.mismatch) {
      return `连上的是 ${login.uin}，不是机器人号 ${cfg.botQQ}：让网关登录机器人号`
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
   * 这轮不注入任何进程，所以对不上只报警告，不动连接。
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
      if (mismatch) onebotLog.warn(`连上的是 ${uin}${nickname ? `（${nickname}）` : ''}，不是机器人号 ${cfg.botQQ}`)
      else onebotLog.info(`网关登录的号：${uin}${nickname ? `（${nickname}）` : ''}`)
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
     * 插件装载时调用：配置里已有地址就接着连，没有地址就等主人填。
     * @returns 无。
     */
    start(): void {
      const { endpoint } = resolveEndpoint()
      if (endpoint.httpUrl || endpoint.wsUrl) {
        wanted = true
        onebot.start()
      } else {
        log.info('还没有 OneBot 地址，等待在面板里配置')
      }
    },
    stop(): void {
      onebot.stop()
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
  }
}
