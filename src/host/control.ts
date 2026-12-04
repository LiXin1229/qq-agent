// Luma · 控制面：配置、SnowLuma 进程与机器人号接入、面板状态。
//
// ⚠ QQ 网关（OneBot）的连接逻辑已移除，等着重写：这里不持有任何连接状态，
//   只保留「读 SnowLuma 配置里的地址」这一个能力（用来判断它有没有在跑、端口在哪）。
// 分层：这里只认「配置 + SnowLuma 管理器 + 落盘」，不认 HTTP（req/res 在 host/routes.ts）、
// 不认面板 UI，所以能脱离 webServer 单独测试。

import { spawn } from 'node:child_process'

import { loadConfig, mergeConfig, saveConfig } from '../core/config.js'
import type { LumaConfig } from '../core/config.js'
import type { Logger, LogEntry } from '../core/logger.js'
import { registerSecret } from '../core/redact.js'
import { configFile, dataDir, ensureDir } from '../core/store.js'
import { callAction, failText } from '../onebot/action.js'
import { detectInstall, DOWNLOAD_PAGE, readOneBotEndpoint } from '../onebot/snowluma/detect.js'
import type { DetectedEndpoint, InstallInfo } from '../onebot/snowluma/detect.js'
import { createSnowLumaManager, describeProcessListError } from '../onebot/snowluma/manager.js'
import type { AttachResult, SnowLumaManager } from '../onebot/snowluma/manager.js'
import type { SnowLumaProcess } from '../onebot/snowluma/webui.js'

/** 面板 /status 返回的完整快照（前端 src/client/api.ts 的 StatusPayload 与此对应）。 */
export interface PanelStatus {
  agentEnabled: boolean
  ok: true
  botQQ: string
  /** 机器人号的昵称（从进程列表里认到的；还没认到就是空串）。 */
  botNickname: string
  snowluma: {
    dir: string
    installed: boolean
    reason: string
    version: string
    /** SnowLuma 配置里读到的 OneBot 地址（诊断用：端口配在哪）。 */
    endpointFound: boolean
    httpUrl: string
    wsUrl: string
    /** 现在有没有在运行（控制台能回话，或端口在监听，或插件启动的进程还活着）。 */
    running: boolean
    /** 面板刚点了「启动」，还在等结果。 */
    starting: boolean
    /** 每次启动 DSH 时自动启动（面板开关）。 */
    autoStart: boolean
    /** 是不是插件自己启动的这个进程。 */
    owns: boolean
    /** 控制台（WebUI）这一侧：面板要用它判断「能不能接入机器人号」。 */
    webui: {
      /** 控制台地址。 */
      url: string
      /** 插件最近一次已知的登录结论（不再用轮询触发登录）。 */
      loggedIn: boolean
      /** 登录不上时的一句人话。 */
      message: string
      /** 登录状态分类：unknown / unauthorized / must-change / locked / stale 等。 */
      code: string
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
  /** 插件装载时调用：勾了「自动启动」就把 SnowLuma 拉起来；resolve 时自动启动 / 自动接入已尽力做过。 */
  start(): Promise<void>
  /** 插件卸载时调用：停掉自己启动的 SnowLuma。 */
  stop(): void
  /** 拼一份面板要的完整状态。 */
  setAgentEnabled(enabled: boolean): PanelStatus
  status(): PanelStatus
  /** 读当前配置（面板 GET /config）。 */
  config(): { ok: true; config: LumaConfig; configFile: string }
  /** 合并并保存面板提交的配置（面板 POST /config）。 */
  save(patch: unknown): { ok: true; config: LumaConfig; status: PanelStatus }
  /** 取最近日志（面板 GET /logs）。 */
  logs(limit?: number): { ok: true; logs: LogEntry[] }
  /** 在系统文件管理器里打开日志文件夹（面板「打开日志文件夹」按钮）。 */
  openLogsDir(): Promise<{ ok: boolean; message: string }>
  /** 校验某个目录是不是能用的 SnowLuma（面板输入框边上的即时检查，不动已保存的配置）。 */
  checkDir(dir: string): { ok: true; installed: boolean; reason: string; version: string }
  /** 启动 SnowLuma（面板「启动 SnowLuma」按钮）。 */
  snowlumaStart(): Promise<{ ok: boolean; message: string }>
  /** 只给机器人号注入 hook（面板「接入机器人号」按钮）。传 pid 时只注入这一个进程。 */
  snowlumaAttach(pid?: number): Promise<{ ok: boolean; message: string }>
  /** 撤销注入。 */
  snowlumaUnload(pid?: number): Promise<{ ok: boolean; message: string }>
  /** 读 QQ 进程列表（面板「看看有哪些 QQ 进程」）。 */
  snowlumaProcesses(): Promise<{ ok: boolean; message?: string; list: SnowLumaProcess[] }>
  /** 让机器人号给管理员发一条自测消息（向导第 5 步）。 */
  snowlumaTestSend(): Promise<{ ok: boolean; message: string }>
  /** 重置 SnowLuma 控制台密码（之前手动设过密码、插件登不上时用）。 */
  snowlumaResetPassword(): Promise<{ ok: boolean; message: string }>
  /** 现在存的控制台密码（面板「显示密码」，只在本机面板里看）。 */
  snowlumaPassword(): { ok: true; password: string; auto: boolean }
  /** 现读 OneBot 网关地址（回补每次都取最新配置，改端口后下一轮自动生效）。 */
  endpoint(): DetectedEndpoint
}

/** 自动接入的重试窗口与间隔（毫秒）：QQ 登录慢时多等一会儿，超时就放弃。 */
const AUTO_ATTACH_WINDOW = 60000
const AUTO_ATTACH_INTERVAL = 10000

/** 每个字段在日志里的展示名：键是拍平后的路径，值是给主人看的名字。 */
const CONFIG_LABELS: Record<string, string> = {
  botQQ: '助手 QQ 号',
  userQQ: '管理员 QQ 号',
  autoAttach: '自动接入',
  toolLogMaxChars: '工具日志截断字数',
  'snowluma.dir': 'SnowLuma 目录',
  'snowluma.autoStart': '自动启动',
  'snowluma.webuiPort': '控制台端口',
  'snowluma.webuiPassword': '控制台密码',
  'snowluma.passwordAuto': '密码自动生成标记',
}

/** 配置值在日志里的形态（原始类型即可，比较用严格相等）。 */
type ConfigValue = string | number | boolean

/**
 * 把配置拍平成「字段路径 → 值」，方便逐项比较。
 * @param cfg 完整配置。
 * @returns 字段路径与对应的原始值。
 */
function flattenConfig(cfg: LumaConfig): Array<[string, ConfigValue]> {
  return [
    ['botQQ', cfg.botQQ],
    ['userQQ', cfg.userQQ],
    ['autoAttach', cfg.autoAttach],
    ['toolLogMaxChars', cfg.toolLogMaxChars],
    ['ownerRoundBudget.softRounds', cfg.ownerRoundBudget.softRounds],
    ['ownerRoundBudget.hardRounds', cfg.ownerRoundBudget.hardRounds],
    ['ownerRoundBudget.noProgressRounds', cfg.ownerRoundBudget.noProgressRounds],
    ['snowluma.dir', cfg.snowluma.dir],
    ['snowluma.autoStart', cfg.snowluma.autoStart],
    ['snowluma.webuiPort', cfg.snowluma.webuiPort],
    ['snowluma.webuiPassword', cfg.snowluma.webuiPassword],
    ['snowluma.passwordAuto', cfg.snowluma.passwordAuto],
  ]
}

/**
 * 把配置值转成日志里好读的文本：空串显示 (空)，字符串带引号。
 * @param value 配置值。
 * @returns 展示文本。
 */
function formatConfigValue(value: ConfigValue | undefined): string {
  if (value === undefined) return '(无)'
  if (typeof value === 'string') return value ? JSON.stringify(value) : '(空)'
  return String(value)
}

/**
 * 生成配置变更说明：只列出前后不同的字段，并带上旧值和新值。
 * 控制台密码不打印明文（新旧值都不出现），只说它有没有被改动。
 * @param before 保存前的配置。
 * @param after 保存后的配置。
 * @returns 形如 `助手 QQ 号: "111" → "222"；控制台端口: 5099 → 6000`；无变化时返回空串。
 */
function describeConfigChanges(before: LumaConfig, after: LumaConfig): string {
  const prev = new Map(flattenConfig(before))
  const parts: string[] = []
  for (const [key, value] of flattenConfig(after)) {
    const oldValue = prev.get(key)
    if (oldValue === value) continue
    const label = CONFIG_LABELS[key] ?? key
    if (key === 'snowluma.webuiPassword') {
      parts.push(`${label}: (已改动，不打印)`)
      continue
    }
    parts.push(`${label}: ${formatConfigValue(oldValue)} → ${formatConfigValue(value)}`)
  }
  return parts.join('；')
}

/**
 * 创建控制面。
 * @param logger 插件日志器（内部按区域取 core / snowluma 两个出口）。
 * @returns 控制面实例，状态全部封装在闭包里。
 */
export function createControl(
  logger: Logger,
  onAccountChange?: () => void,
  onAgentEnabled?: (enabled: boolean) => void,
): LumaControl {
  const log = logger.child('core')

  let cfg: LumaConfig = loadConfig()
  let agentPauseGeneration = 0
  /** 缓存上一次探测到的「SnowLuma 在运行」（面板状态是同步拼的，探测在后台刷新）。 */
  let snowlumaRunning = false
  /** 正在探测中：同时来几个 /status 只探一次。 */
  let probingSnowLuma = false

  /**
   * 登记当前配置里的所有敏感值（控制台密码），保证日志里出现就被抹掉。
   * @returns 无。
   */
  function syncSecrets(): void {
    registerSecret(cfg.snowluma.webuiPassword)
  }

  syncSecrets()

  /**
   * 从 SnowLuma 的配置里读 OneBot 地址（只管读，不连接）。
   * @returns 检测结果；没填目录时 found=false。
   */
  function snowlumaEndpoint(): DetectedEndpoint {
    if (!cfg.snowluma.dir) return { httpUrl: '', wsUrl: '', httpToken: '', wsToken: '', found: false }
    return readOneBotEndpoint(cfg.snowluma.dir, cfg.botQQ)
  }

  const snowluma: SnowLumaManager = createSnowLumaManager({
    dir: () => cfg.snowluma.dir,
    port: () => cfg.snowluma.webuiPort,
    password: () => cfg.snowluma.webuiPassword,
    botQQ: () => cfg.botQQ,
    endpoint: () => snowlumaEndpoint(),
    // 控制台密码由插件自动生成并保存，主人不用管
    savePassword: (pw: string, auto: boolean): void => {
      cfg = saveConfig({ ...cfg, snowluma: { ...cfg.snowluma, webuiPassword: pw, passwordAuto: auto } })
      syncSecrets()
    },
    log: logger.child('snowluma'),
  })

  /**
   * 后台刷新「SnowLuma 在运行」的缓存（/status 每 2 秒会调一次，这里不阻塞它）。
   * 顺便让「QQ 已接入」跟上真实状态：SnowLuma 停了、QQ 关了都算未接入。
   * @returns 刷新后的结果。
   */
  async function refreshSnowLumaRunning(): Promise<boolean> {
    if (probingSnowLuma) return snowlumaRunning
    probingSnowLuma = true
    try {
      // 插件数据被清过、SnowLuma 还留着旧凭据时，先把失效的密码自愈掉，否则会一直登录不上
      if (cfg.snowluma.dir) await snowluma.healMissingPassword()
      snowlumaRunning = await snowluma.running()
    } catch {
      snowlumaRunning = false
    } finally {
      probingSnowLuma = false
    }
    try {
      await snowluma.reconcileAttach(snowlumaRunning)
    } catch {
      // 对账失败不影响状态本身，下一轮再对
    }
    return snowlumaRunning
  }

  /**
   * 插件装载时如果勾了「自动启动」：把 SnowLuma 拉起来。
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
      log.info('SnowLuma 已经在运行')
      return
    }
    const result = await snowluma.start()
    snowlumaRunning = result.ok
    log.info(`自动启动 SnowLuma：${result.message}`)
  }

  /**
   * 插件装载时如果勾了「自动接入」：按已保存的助手号注入，限时重试。
   * @returns 无。
   */
  async function autoAttachBot(): Promise<void> {
    if (!cfg.botQQ) {
      log.info('没自动接入：还没填助手 QQ 号')
      return
    }
    if (!(await snowluma.running())) {
      log.info('没自动接入：SnowLuma 没在运行')
      return
    }
    const deadline = Date.now() + AUTO_ATTACH_WINDOW
    for (;;) {
      const result = await snowluma.attachBot()
      if (result.ok) return
      if (Date.now() >= deadline) return
      await new Promise((resolve) => setTimeout(resolve, AUTO_ATTACH_INTERVAL))
    }
  }

  /**
   * 拼一份面板要的完整状态（面板每 2 秒轮询一次）。
   * @returns 状态对象。
   */
  function status(): PanelStatus {
    const inst: InstallInfo = detectInstall(cfg.snowluma.dir)
    const auto = snowlumaEndpoint()
    const webuiState = snowluma.loginState()
    // 只在后台探「SnowLuma 在不在跑」；登录是惰性的，轮询绝不触发 /api/login
    void refreshSnowLumaRunning()
    return {
      ok: true,
      agentEnabled: cfg.agentEnabled,
      botQQ: cfg.botQQ,
      botNickname: snowluma.botNickname,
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
          loggedIn: webuiState.ok,
          message: webuiState.message,
          code: webuiState.code,
          passwordAuto: cfg.snowluma.passwordAuto,
        },
        attach: snowluma.lastAttach,
      },
      configFile: configFile(),
      downloadPage: DOWNLOAD_PAGE,
      logs: logger.recent(200),
    }
  }

  /**
   * 面板点「启动 SnowLuma」：拉起进程。
   * @returns 启动结果与一句话说明。
   */
  async function snowlumaStart(): Promise<{ ok: boolean; message: string }> {
    const result = await snowluma.start()
    snowlumaRunning = result.ok || (await snowluma.running())
    return result
  }

  /**
   * 面板点「接入机器人号」：只给机器人号注入。
   * @param pid 指定要注入的进程号（向导逐行注入时传）。
   * @returns 接入结果与一句话说明。
   */
  async function snowlumaAttach(pid?: number): Promise<{ ok: boolean; message: string }> {
    const result = await snowluma.attachBot(pid)
    return { ok: result.ok, message: result.message }
  }

  /**
   * 撤销某个进程的注入。
   * @param pid 指定进程号；不传时撤销最近一次注入。
   * @returns 撤销结果与一句话说明。
   */
  async function snowlumaUnload(pid?: number): Promise<{ ok: boolean; message: string }> {
    return snowluma.unloadLast(pid)
  }

  /**
   * 读 QQ 进程列表（面板「看看有哪些 QQ 进程」）。
   * 认不出号的进程会让 SnowLuma 重新探测一次账号：它的账号缓存只在「脏」时刷新，
   * 退出再登录后可能一直返回旧的 null，光靠读列表纠正不过来。
   * @returns 进程列表；控制台登不上时 ok=false + 原因。
   */
  async function snowlumaProcesses(): Promise<{ ok: boolean; message?: string; list: SnowLumaProcess[] }> {
    try {
      const list = await snowluma.processes()
      const refreshed = await Promise.all(
        list.map(async (item) => {
          log.info(`进程 ${item.pid} 的账号  uin: ${item.uin}`)
          if (item.uin) return item
          try {
            return (await snowluma.refreshProcess(item.pid)) ?? item
          } catch {
            // 单个进程刷新失败不影响整张列表：保留原样，主人还能看到其他进程
            return item
          }
        }),
      )
      return {
        ok: true,
        list: refreshed,
        message: refreshed.length ? '' : 'SnowLuma 还没看到 QQ 进程：先把机器人号那个 QQ 打开',
      }
    } catch (error) {
      return { ok: false, message: describeProcessListError(error), list: [] }
    }
  }

  /**
   * 让机器人号给管理员发一条自测消息：先确认配置和 SnowLuma 都在位，再直连 OneBot HTTP 发送。
   * @returns 发送结果与一句话说明。
   */
  async function snowlumaTestSend(): Promise<{ ok: boolean; message: string }> {
    const paused = { ok: false, message: '请开启总开关后重新发送自测' }
    if (!cfg.agentEnabled) return paused
    const generation = agentPauseGeneration
    const bot = cfg.botQQ.trim()
    const owner = cfg.userQQ.trim()
    if (!/^\d{5,11}$/.test(bot)) return { ok: false, message: '机器人 QQ 号要 5~11 位纯数字' }
    if (!/^\d{5,11}$/.test(owner)) return { ok: false, message: '管理员 QQ 号要 5~11 位纯数字' }
    if (bot === owner) return { ok: false, message: '管理员 QQ 号和机器人 QQ 号不能相同' }
    const inst: InstallInfo = detectInstall(cfg.snowluma.dir)
    if (!inst.installed) return { ok: false, message: inst.reason }
    const running = await snowluma.running()
    if (generation !== agentPauseGeneration) return paused
    if (!running) return { ok: false, message: 'SnowLuma 没在运行：先把它启动起来' }
    const endpoint = snowlumaEndpoint()
    if (!endpoint.httpUrl) {
      return {
        ok: false,
        message: 'SnowLuma 配置里没读到 OneBot HTTP 地址：在 SnowLuma 控制台里给它开一个 HTTP 服务',
      }
    }
    let json: Record<string, unknown>
    try {
      json = await callAction(
        endpoint,
        'send_private_msg',
        {
          user_id: Number(owner),
          message: '【QQ助手自测】收到这条消息说明助手已经能正常发消息了',
          auto_escape: true,
        },
        5000,
      )
    } catch (error) {
      const message = `没连上 QQ 网关：${error instanceof Error ? error.message : String(error)}`
      log.warn(`自测消息没发出去：${message}`)
      return { ok: false, message }
    }
    if (json.status !== 'ok' && json.retcode !== 0) {
      const message = `发送失败：${failText(json)}`
      log.warn(`自测消息没发出去：${message}`)
      return { ok: false, message }
    }
    log.info('自测消息已发到管理员 QQ')
    return { ok: true, message: '自测消息已发出' }
  }

  /**
   * 重置控制台密码：停 SnowLuma → 删旧凭据 → 用插件生成的新密码重启。
   * 用于「之前手动设过密码，插件登不上」的情况。
   * @returns 结果与一句话说明。
   */
  async function snowlumaResetPassword(): Promise<{ ok: boolean; message: string }> {
    const result = await snowluma.resetPassword()
    snowlumaRunning = result.ok || (await snowluma.running())
    return result
  }

  /**
   * 在系统文件管理器里打开日志文件夹（不存在就先建出来）。
   * 不能带 windowsHide：Node 会把它翻译成 STARTUPINFO 的 SW_HIDE，资源管理器窗口会跟着被隐藏（打开却看不见）。
   * @returns 结果与文件夹路径。
   */
  async function openLogsDir(): Promise<{ ok: boolean; message: string }> {
    const dir = ensureDir(dataDir('logs'))
    return new Promise((resolve) => {
      const child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' })
      child.once('error', (error: Error) => {
        log.warn(`打开日志文件夹失败：${error.message}`)
        resolve({ ok: false, message: `打不开日志文件夹：${error.message}` })
      })
      child.once('spawn', () => {
        child.unref()
        resolve({ ok: true, message: `日志文件夹目录：${dir}` })
      })
    })
  }

  return {
    /**
     * 插件装载时调用：先按需拉起 SnowLuma，再按需自动接入助手号。
     * @returns 两项都尽力做完（或失败记日志）后 resolve。
     */
    start(): Promise<void> {
      return (async () => {
        if (cfg.snowluma.autoStart) await autoStartSnowLuma()
        if (cfg.autoAttach) await autoAttachBot()
      })().catch((error: unknown) => {
        log.warn('自动启动 / 自动接入出错：', (error as Error).message)
      })
    },
    stop(): void {
      snowluma.dispose()
    },
    status,
    setAgentEnabled(enabled) {
      if (enabled !== cfg.agentEnabled) {
        cfg = saveConfig({ ...cfg, agentEnabled: enabled })
        if (!enabled) agentPauseGeneration += 1
        onAgentEnabled?.(enabled)
        log.info(enabled ? '真实 QQ Agent 已开启' : '真实 QQ Agent 已暂停')
      }
      return status()
    },
    config(): { ok: true; config: LumaConfig; configFile: string } {
      return { ok: true, config: cfg, configFile: configFile() }
    },
    save(patch: unknown): { ok: true; config: LumaConfig; status: PanelStatus } {
      const before = cfg
      cfg = saveConfig(mergeConfig(cfg, patch))
      if (before.userQQ !== cfg.userQQ || before.botQQ !== cfg.botQQ) onAccountChange?.()
      syncSecrets()
      const changes = describeConfigChanges(before, cfg)
      log.info(changes ? `配置已保存：${changes}` : '配置已保存：没有变化')
      return { ok: true, config: cfg, status: status() }
    },
    logs(limit = 200): { ok: true; logs: LogEntry[] } {
      return { ok: true, logs: logger.recent(limit) }
    },
    openLogsDir,
    checkDir(dir: string): { ok: true; installed: boolean; reason: string; version: string } {
      const inst: InstallInfo = detectInstall(typeof dir === 'string' ? dir : '')
      return { ok: true, installed: inst.installed, reason: inst.reason, version: inst.version }
    },
    snowlumaStart,
    snowlumaAttach,
    snowlumaUnload,
    snowlumaProcesses,
    snowlumaTestSend,
    snowlumaResetPassword,
    snowlumaPassword(): { ok: true; password: string; auto: boolean } {
      return { ok: true, password: snowluma.password(), auto: cfg.snowluma.passwordAuto }
    },
    endpoint(): DetectedEndpoint {
      return snowlumaEndpoint()
    },
  }
}
