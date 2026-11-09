// Luma · SnowLuma 进程管理 + 机器人号接入。
//
// ⚠ SnowLuma 的 EULA 第 5.4 条：把它「并入第三方安装包或通过自动化脚本部署」需要作者书面授权。
//   所以这里不下载、不解压、不替主人同意协议——只管理主人自己装好、并在它自己的界面里同意过协议的那份副本。
// ⚠ 永远不开 hookAutoLoad：只给「机器人号所在的那个 QQ 进程」手动接入，主人的主号碰都不碰。
//   认不出进程登录的是哪个号时宁可不接入：退出登录的 QQ 进程认不出号，接进去只会得到一个连不上的 hook。

import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

import type { LogSink } from '../../core/logger.js'
import type { OneBotEndpoint } from '../types.js'
import { detectInstall, endpointHostPort, gatewayHealthy, portOpen } from './detect.js'
import { createSnowLumaWebUi, SnowLumaWebUiError } from './webui.js'
import type { SnowLumaProcess, SnowLumaWebUi } from './webui.js'

/** 启动 / 接入的结果：给面板的一句话。 */
export interface SnowLumaResult {
  /** 动作是否成功。 */
  ok: boolean
  /** 面向主人的说明。 */
  message: string
}

/** 一次「接入机器人号」的结论（面板展示时间线用）。 */
export interface AttachResult extends SnowLumaResult {
  /** 毫秒时间戳。 */
  at: number
}

/** 挑选机器人号进程的结论。 */
export interface BotProcessPick {
  /** 选中的进程；null = 没法安全地选。 */
  proc: SnowLumaProcess | null
  /** 没选中时的原因（给主人看）。 */
  reason: string
}

/** 管理 SnowLuma 需要的外部输入。 */
export interface SnowLumaManagerOptions {
  /** 主人填的 SnowLuma 目录（现取：面板改配置后不用重建管理器）。 */
  dir: () => string
  /** 控制台端口。 */
  port: () => number
  /** 控制台密码。 */
  password: () => string
  /** 保存（或改掉）控制台密码；auto=true 表示是插件自动生成的。 */
  savePassword: (pw: string, auto: boolean) => void
  /** 机器人 QQ 号（只给它接入）。 */
  botQQ: () => string
  /** 当前生效的 OneBot 地址（判断「已经有实例在跑」用）。 */
  endpoint: () => OneBotEndpoint
  /** 日志出口（snowluma 区域）。 */
  log: LogSink
}

/** 对外暴露的管理器。 */
export interface SnowLumaManager {
  /** 现在有没有在运行（控制台能回话，或端口在监听，或插件启动的进程还活着）。 */
  running(): Promise<boolean>
  /** 启动请求还没结束（面板把按钮显示成「正在启动」）。 */
  isStarting(): boolean
  /** 启动（连点也只会 spawn 一次）。 */
  start(): Promise<SnowLumaResult>
  /** 读 QQ 进程列表（面板「看看有哪些 QQ 进程」）。 */
  processes(): Promise<SnowLumaProcess[]>
  /**
   * 让 SnowLuma 重新探测某个进程登录的账号（强制作废它的账号缓存）。
   * @param pid 进程号。
   * @returns 最新进程信息；控制台没给回来时是 null。
   */
  refreshProcess(pid: number): Promise<SnowLumaProcess | null>
  /** 只给机器人号接入；别的号不碰。传 pid 时只接入这一个进程（向导逐行接入用）。 */
  attachBot(pid?: number): Promise<AttachResult>
  /** 撤销最近一次（或指定 pid）的接入。 */
  unloadLast(pid?: number): Promise<SnowLumaResult>
  /**
   * 后台对账（由 /status 轮询驱动）：让「QQ 已接入」跟上真实状态。
   * SnowLuma 没在跑时注入随之消失，作废旧结论；在跑且手里有有效登录 token 时核对进程列表：
   * 只把「账号确认是机器人号」的进程算作已接入；认出来不是机器人号的立刻撤销注入；
   * 认不出号的绝不升级成已接入。
   * 绝不触发登录：没 token 时只按运行状态对账。
   * @param running 当前探测到的 SnowLuma 运行状态。
   * @returns 无。
   */
  reconcileAttach(running: boolean): Promise<void>
  /** 连上之后核对登录的号：不是机器人号就撤销那次接入。 */
  confirmLogin(uin: string): Promise<boolean>
  /** 最近一次已知的控制台登录结论（只读缓存，不会触发登录）。 */
  loginState(): { ok: boolean; message: string; code: string }
  /** 现在存的控制台密码（面板「显示密码」用，只在本机面板里看得到）。 */
  password(): string
  /** 重置控制台密码：停掉 SnowLuma → 删旧凭据 → 用新密码重启。 */
  resetPassword(): Promise<SnowLumaResult>
  /**
   * 自愈「插件配置里没有控制台密码、但 SnowLuma 还留着旧凭据」：
   * 旧密码已无从得知，只能删掉旧凭据并生成新密码（正在运行时会先停掉它）。
   * @returns 是否做了自愈（true 表示旧凭据已删、新密码已保存，重启 SnowLuma 后生效）。
   */
  healMissingPassword(): Promise<boolean>
  /** 清空本次会话的缓存（接入结论 / 昵称 / 控制台 token），不动正在运行的进程。 */
  reset(): void
  /** 插件卸载时调用：只关掉自己启动的那个进程。 */
  dispose(): void
  /** 插件启动的那个 SnowLuma 进程（面板据此决定要不要显示「停止」）。 */
  readonly ownsProcess: boolean
  /** 最近一次接入的结论。 */
  readonly lastAttach: AttachResult
  /** 最近一次从进程列表里认到的机器人号昵称（还没认到就是空串）。 */
  readonly botNickname: string
  /** 控制台地址（面板「打开控制台」用）。 */
  readonly webuiUrl: string
}

/** 等控制台起来的最长时间与轮询间隔（毫秒）。 */
const START_TIMEOUT = 20000
const START_INTERVAL = 500

/** 接入状态对账：进程列表核对的最小间隔（/status 两秒一轮，别每轮都打扰控制台）。 */
const RECONCILE_INTERVAL = 5000
/** 接入状态对账：刚接入成功的宽限期（毫秒），hook 连接还没建好的这几秒内只补不作废。 */
const RECONCILE_GRACE = 15000

/** 转发 SnowLuma 输出时保留的行：告警/错误、接入流程（Hook）、OneBot 状态与启动标记。 */
const RELAY_KEEP = /\b(?:WARN|ERROR|FATAL)\b|\[Hook\]|\[OneBot[.\]]|SnowLuma starting/
/** 群成员预热只在失败时保留：failed=0 是例行统计，没有排障价值。 */
const RELAY_WARMUP_FAILED = /member warmup completed.*failed=[1-9]/

/**
 * 等一下。
 * @param ms 毫秒。
 * @returns 到点后 resolve。
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * SnowLuma 控制台密码的强度要求（和它自己的规则一致）。
 * @param pw 待检查的密码。
 * @returns 没满足的那几条；空数组 = 合格。
 */
export function passwordProblems(pw: string): string[] {
  const text = String(pw || '')
  const rules: Array<[boolean, string]> = [
    [text.length >= 10, '至少 10 位'],
    [/[a-z]/.test(text), '要有小写字母'],
    [/[A-Z]/.test(text), '要有大写字母'],
    [/[^A-Za-z0-9\s]/.test(text), '要有符号（比如 ! @ #）'],
    [!/\s/.test(text), '不能有空格'],
  ]
  return rules.filter(([ok]) => !ok).map(([, why]) => why)
}

/**
 * 生成满足 SnowLuma 规则的强密码：≥10 位、有大小写和符号、无空格。
 * @returns 密码（不要写进日志）。
 */
export function generatePassword(): string {
  const body = randomBytes(18).toString('base64url').replace(/[-_]/g, '')
  return `Ab${body.slice(0, 16)}#9!`
}

/**
 * 只挑机器人号所在的那个 QQ 进程。识别不出来就返回 null（宁可不接入）。
 *
 * 认不出号的进程不接入：QQ 退出登录后进程还在，但 SnowLuma 认不出它登录的是哪个号，
 * 接进去只会得到一个连不上的 hook，还会把「没接上」错报成「已接入」。
 * 已经认出是别的号的进程永远不碰。
 * @param list 控制台给的进程列表。
 * @param botUin 机器人 QQ 号。
 * @returns 选中的进程与说明。
 */
export function pickBotProcess(list: readonly SnowLumaProcess[], botUin: string): BotProcessPick {
  const bot = String(botUin || '').trim()
  const all = [...list]
  const mine = all.filter((item) => item.uin === bot)
  if (mine.length > 1) return { proc: null, reason: '有多个进程声称是机器人号，为安全起见不接入' }
  const only = mine[0]
  if (only) return { proc: only, reason: '' }
  const unknown = all.filter((item) => !item.uin)
  if (unknown.length > 1) {
    return {
      proc: null,
      reason:
        'SnowLuma 认不出这几个 QQ 进程登录的是哪个号，为安全起见不接入。只开着机器人号那个 QQ 再点一次「接入机器人号」',
    }
  }
  const lone = unknown[0]
  if (lone) {
    return {
      proc: null,
      reason: `${lone.pid} 进程的 QQ 未登录，请先登录 ${bot} 的 QQ 客户端`,
    }
  }
  return { proc: null, reason: `没有打开 ${bot} 的 QQ 客户端` }
}

/**
 * 把「读 QQ 进程列表失败」的错误翻成主人能操作的话：
 * 密码对不上（unauthorized）时，引导主人去面板点「重置控制台密码」，而不是只甩一句「密码错误」。
 * @param error 捕获到的错误。
 * @returns 给主人看的说明。
 */
export function describeProcessListError(error: unknown): string {
  const message = (error as Error).message
  if (error instanceof SnowLumaWebUiError && error.code === 'unauthorized') {
    return `${message}：插件保存的密码和当前启动的 SnowLuma 的密码不一致，请点击「重置密码」`
  }
  return message
}

/**
 * 创建 SnowLuma 管理器。
 * @param options 见 SnowLumaManagerOptions。
 * @returns 管理器实例（进程句柄和控制台 token 都封装在闭包里）。
 */
export function createSnowLumaManager(options: SnowLumaManagerOptions): SnowLumaManager {
  const { dir, port, botQQ, endpoint, log } = options
  const webui: SnowLumaWebUi = createSnowLumaWebUi({ port, password: options.password })
  /** 插件自己启动的进程；null = 不是我们启动的，或者已经退出了。 */
  let child: ChildProcess | null = null
  /** 正在启动中的那一次调用（连点按钮时复用它，不重复 spawn）。 */
  let pending: Promise<SnowLumaResult> | null = null
  /** 最近一次接入的结论。 */
  let lastAttach: AttachResult = { at: 0, ok: false, message: '' }
  /** 认不出号、靠事后核对才接入的进程（当前接入流程不会产生，留给 OneBot 连接层接上后的核对）。 */
  let pendingVerify: number | null = null
  /** 本次由我们接入的那个进程号（切换助理号、撤销接入时用）。 */
  let lastInjectedPid: number | null = null
  /** 缓存里的机器人号昵称（/status 是同步拼的，只能读缓存）。 */
  let botNickname = ''
  /** 这个昵称对应的是哪个机器人号；换了号就作废旧昵称。 */
  let botNicknameFor = ''
  /** 上一次核对进程列表的时间（对账节流用）。 */
  let lastReconcileAt = 0

  /**
   * 从进程列表里认一遍机器人号的昵称，写进缓存。
   * @param list SnowLuma 看到的 QQ 进程列表。
   * @returns 无。
   */
  function rememberBotNickname(list: SnowLumaProcess[]): void {
    const bot = botQQ()
    if (botNicknameFor !== bot) {
      botNickname = ''
      botNicknameFor = bot
    }
    const found = list.find((item) => item.uin === bot && item.nickname)
    if (found) botNickname = found.nickname
  }

  /**
   * 插件启动的那个进程还活着吗。
   * @returns 进程存在且没退出。
   */
  function alive(): boolean {
    return Boolean(child && child.exitCode === null && !child.killed)
  }

  /**
   * 网关端口/接口有没有响应（能响应 = 已经有实例在跑，别起第二个）。
   * @returns 是否已在运行。
   */
  async function probeListening(): Promise<boolean> {
    if (await gatewayHealthy(endpoint())) return true
    const target = endpointHostPort(endpoint().httpUrl) ?? endpointHostPort(endpoint().wsUrl)
    return target ? portOpen(target) : false
  }

  /**
   * 找出占着控制台端口、且确实是配置目录里那份 SnowLuma 的进程（重置密码时要先停掉它）。
   * 只认路径在 SnowLuma 目录下的进程：别的程序占着这个端口就不动。
   * @returns 进程号；找不到给 0。
   */
  async function findRunningPid(): Promise<number> {
    const inst = detectInstall(dir())
    if (!inst.installed) return 0
    const out = await new Promise<string>((resolve) => {
      execFile('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true }, (error, stdout) =>
        resolve(String(stdout || '')),
      )
    })
    const line = out
      .split(/\r?\n/)
      .find((item) => new RegExp(`127\\.0\\.0\\.1:${port()}\\s+\\S+\\s+LISTENING`).test(item))
    const pid = Number(line ? line.trim().split(/\s+/).pop() : 0)
    if (!pid) return 0
    const exePath = await new Promise<string>((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).Path`],
        { windowsHide: true },
        (error, stdout) => resolve(String(stdout || '').trim()),
      )
    })
    return exePath.toLowerCase().startsWith(inst.dir.toLowerCase()) ? pid : 0
  }

  /**
   * 自愈「插件配置里没有控制台密码、但 SnowLuma 还留着旧凭据」。
   * 典型场景：插件数据目录被清空 / 重装，但 SnowLuma 没重装，它的 config/webui.json 还在。
   * 旧密码没地方找回来，只能停掉正在运行的实例、删掉凭据，再生成一个新密码存进配置。
   * @returns 是否做了自愈。
   */
  async function healMissingPassword(): Promise<boolean> {
    if (options.password()) return false
    const inst = detectInstall(dir())
    if (!inst.installed) return false
    const credentialFile = join(inst.dir, 'config', 'webui.json')
    if (!existsSync(credentialFile)) return false
    // 凭据只在启动时读取：不重启就换不掉密码，所以先把正在运行的实例停掉
    if (child) {
      try {
        child.kill()
      } catch {
        // 已经退了
      }
    } else if (await webui.running()) {
      const pid = await findRunningPid()
      if (!pid) return false // 端口被别的程序占着，别乱动
      try {
        process.kill(pid)
      } catch (error) {
        log.warn(`自愈控制台密码失败：停不掉 SnowLuma（${(error as Error).message}）`)
        return false
      }
    }
    for (let i = 0; i < 20 && (await webui.running()); i += 1) await sleep(500)
    try {
      unlinkSync(credentialFile)
    } catch {
      // 删不掉就继续生成密码，下次启动可能仍然登录不上
    }
    options.savePassword(generatePassword(), true)
    webui.resetToken()
    log.info('配置里没有控制台密码：已删除 SnowLuma 旧凭据并生成新密码，重启 SnowLuma 后生效')
    return true
  }

  /**
   * 记一条接入结论。
   * @param ok 成功与否。
   * @param message 说明。
   * @returns 结论（同时写进 lastAttach）。
   */
  function record(ok: boolean, message: string): AttachResult {
    lastAttach = { at: Date.now(), ok, message }
    if (ok) log.info(message)
    else log.warn(message)
    return lastAttach
  }

  /**
   * 真正拉起进程：检测目录 → 避开已有实例 → spawn → 等控制台回话。
   * @returns 启动结果。
   */
  async function launch(): Promise<SnowLumaResult> {
    const inst = detectInstall(dir())
    if (!inst.installed) {
      log.warn(`不能启动 SnowLuma：${inst.reason}`)
      return { ok: false, message: inst.reason }
    }
    // 插件数据被清过、SnowLuma 还留着旧凭据：先用新密码替掉，否则拿空密码登录不上
    await healMissingPassword()
    // 控制台在、或者 OneBot 端口在，都说明已经有一个实例：绝不再起第二个（会抢端口）
    if ((await webui.running()) || (await probeListening())) {
      log.info('SnowLuma 已经在运行，不再启动第二个实例')
      return { ok: true, message: 'SnowLuma 已经在运行' }
    }
    // 新进程起来后旧的接入都不在了，接入结论作废；已经在跑的情况不动
    lastAttach = { at: 0, ok: false, message: '' }
    lastInjectedPid = null
    pendingVerify = null
    const exe = inst.nodeExe || process.execPath
    const env: NodeJS.ProcessEnv = { ...process.env, SNOWLUMA_HOOK_AUTOLOAD: '0', SNOWLUMA_UPDATE_CHECK: '0' }
    delete env.SNOWLUMA_HOOK_AUTOLOAD_ALL
    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    delete env.SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD
    // 没带自己的 node.exe：用宿主进程的 Node 起来（Electron 宿主要靠这个开关当普通 Node 跑）
    if (!inst.nodeExe) env.ELECTRON_RUN_AS_NODE = '1'
    // 控制台密码全自动：还没有凭据文件（第一次启动 / 刚重置）时，由插件生成强密码交给 SnowLuma 当初始密码
    if (!existsSync(join(inst.dir, 'config', 'webui.json'))) {
      let pw = options.password()
      if (!pw) {
        pw = generatePassword()
        options.savePassword(pw, true)
        log.info('已为 SnowLuma 控制台自动生成密码')
      }
      env.SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD = pw
    }
    let proc: ChildProcess
    try {
      proc = spawn(exe, ['./index.mjs'], {
        cwd: inst.dir,
        env,
        windowsHide: true,
        detached: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      return { ok: false, message: `启动失败：${(error as Error).message}` }
    }
    child = proc
    // 换进程了，旧 token 一律作废
    webui.resetToken()
    /**
     * 转发子进程输出：只留排障需要的告警与关键状态；凭据、聊天明细和例行统计不进日志。
     * @param chunk 一段输出。
     * @returns 无。
     */
    const relay = (chunk: Buffer): void => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        const text = line.trim()
        if (!text) continue
        if (/密码|password|credential|凭据|token/i.test(text)) continue
        if (text.includes('[Event]') || text.includes('[Bridge.Action]')) continue
        // 白名单：告警/错误、接入流程、OneBot 状态与启动标记；联系人缓存等例行统计直接丢掉。
        if (text.includes('rkeys loaded')) continue
        const important = RELAY_KEEP.test(text) || RELAY_WARMUP_FAILED.test(text)
        if (!important) continue
        const cut = text.slice(0, 400)
        // 把 SnowLuma 自带的级别带过来，面板按级别过滤时告警不会被 debug 淹没。
        if (/\b(ERROR|FATAL)\b/.test(text)) log.error(cut)
        else if (/\bWARN\b/.test(text)) log.warn(cut)
        else log.debug(cut)
      }
    }
    proc.stdout?.on('data', relay)
    proc.stderr?.on('data', relay)
    proc.on('exit', (code) => {
      log.warn(`SnowLuma 退出了（code ${code}）`)
      if (child === proc) child = null
    })
    proc.on('error', (error) => {
      log.warn('启动 SnowLuma 出错：', error.message)
      if (child === proc) child = null
    })
    log.info(`已在后台启动 SnowLuma（pid ${proc.pid ?? '?'}）`)

    for (let waited = 0; waited < START_TIMEOUT; waited += START_INTERVAL) {
      await sleep(START_INTERVAL)
      if (await webui.running()) {
        log.info(`SnowLuma 控制台已启动（${webui.base()}）`)
        // 刚启动时密码是插件自己交过去的，登录一次必成；之后面板就能显示准确状态
        void webui.login().catch(() => {})
        return { ok: true, message: '已启动' }
      }
      if (!alive()) return { ok: false, message: 'SnowLuma 启动后马上退出了（看日志里的 snowluma 段）' }
    }
    return { ok: false, message: '等了 20 秒控制台还没起来（看日志里的 snowluma 段）' }
  }

  /**
   * 启动一次（连点复用同一个 Promise）。
   * @returns 启动结果。
   */
  function startOnce(): Promise<SnowLumaResult> {
    if (!pending) {
      pending = launch().finally(() => {
        pending = null
      })
    }
    return pending
  }

  /**
   * 这个进程还在不在（判断 QQ 是否被关掉；不依赖 SnowLuma 控制台登录）。
   * @param pid 进程号。
   * @returns 进程存在（含无权限查询，那也说明它还活着）。
   */
  function pidAlive(pid: number): boolean {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      // ESRCH = 进程不存在；EPERM = 进程在但没权限，仍然算活着
      return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
  }

  /**
   * 后台对账：让「QQ 已接入」跟上真实状态（只记状态翻转，不刷时间线）。
   * @param running 当前探测到的 SnowLuma 运行状态。
   * @returns 无。
   */
  async function reconcileAttach(running: boolean): Promise<void> {
    if (!running) {
      // SnowLuma 没了，注入随它一起没：旧结论、进程号、待核对一律作废
      if (lastAttach.ok) {
        lastAttach = { at: 0, ok: false, message: '' }
        log.info('SnowLuma 已停止，机器人号的接入一并失效')
      }
      lastInjectedPid = null
      pendingVerify = null
      return
    }
    // 第一道（不需要控制台登录）：我们注入过的那个 QQ 进程没了，注入一定跟着没了
    if (lastInjectedPid !== null && !pidAlive(lastInjectedPid)) {
      const pid = lastInjectedPid
      lastAttach = { at: 0, ok: false, message: '' }
      lastInjectedPid = null
      if (pendingVerify === pid) pendingVerify = null
      log.info(`机器人号的 QQ 进程（pid ${pid}）已退出，接入状态已更正为未接入`)
      return
    }
    // 待核对的进程也没了：没有 hook 可核对，手柄一起作废
    if (pendingVerify !== null && !pidAlive(pendingVerify)) pendingVerify = null
    // 第二道需要登录：没 token 时跳过进程核对，绝不为了对账去打 /api/login
    if (!webui.hasToken()) return
    if (Date.now() - lastReconcileAt < RECONCILE_INTERVAL) return
    lastReconcileAt = Date.now()
    // 刚接入成功的几秒内 hook 连接可能还没建好，这期间只补不作废
    const inGrace = lastAttach.ok && Date.now() - lastAttach.at < RECONCILE_GRACE
    let list: SnowLumaProcess[]
    try {
      list = await webui.processes()
    } catch {
      // 控制台这轮没回话：保持现状，下一轮再对
      return
    }
    rememberBotNickname(list)
    const bot = botQQ()
    /**
     * 这个进程是不是我们注入的（本次记录或待核对的）。别人手动接入的进程一律不碰。
     * @param item 进程。
     * @returns 是 = 可以按对账结论处理。
     */
    const ours = (item: SnowLumaProcess): boolean => item.pid === lastInjectedPid || item.pid === pendingVerify
    // 身份已确认且不是机器人号：立刻撤销。主人的主号绝不能留在 hook 上（见文件头的硬约束）
    const impostor = list.find(
      (item) => ours(item) && item.injected && bot !== '' && item.uin !== '' && item.uin !== bot,
    )
    if (impostor) {
      const pid = impostor.pid
      let undone = false
      try {
        undone = (await webui.unload(pid)).ok
      } catch (error) {
        log.warn(`撤销 pid ${pid} 的注入出错：${(error as Error).message}`)
      }
      if (undone) {
        lastAttach = {
          at: Date.now(),
          ok: false,
          message: `pid ${pid} 登录的是 ${impostor.uin}，不是机器人号 ${bot}，已撤销接入`,
        }
        lastInjectedPid = null
        pendingVerify = null
        log.warn(lastAttach.message)
      } else {
        // 撤不掉就按未接入处理，下一轮接着撤：别让错误账号一直挂在 hook 上
        lastAttach = { at: 0, ok: false, message: '' }
        log.warn(`pid ${pid} 登录的是 ${impostor.uin}，不是机器人号 ${bot}，但撤销注入失败，下一轮重试`)
      }
      return
    }
    // 只认「账号确认是机器人号」的进程；认不出号的绝不升级成已接入
    const mine = list.find((item) => item.injected && item.connected && bot !== '' && item.uin === bot)
    // 我们注入的进程还在、连接也正常，只是 SnowLuma 还没报出账号：保持待核对，既不升级也不作废
    const unresolved =
      pendingVerify !== null &&
      list.some((item) => item.pid === pendingVerify && item.injected && item.connected && item.uin === '')
    if (mine) {
      lastInjectedPid = mine.pid
      if (!lastAttach.ok) {
        lastAttach = { at: Date.now(), ok: true, message: `机器人号（pid ${mine.pid}）已接入` }
        log.info(`发现机器人号已接入（pid ${mine.pid}），接入状态已更正`)
      }
    } else if (lastAttach.ok && !inGrace && !unresolved) {
      lastAttach = { at: 0, ok: false, message: '' }
      // hook 还在的保留进程号（撤销时用），hook 没了的丢掉；核对手柄只在 hook 没了时作废
      const hooked = lastInjectedPid !== null && list.some((item) => item.pid === lastInjectedPid && item.injected)
      if (!hooked) lastInjectedPid = null
      if (pendingVerify !== null && !list.some((item) => item.pid === pendingVerify && item.injected)) {
        pendingVerify = null
      }
      log.info('机器人号的接入已失效（进程不在或 hook 被撤销），接入状态已更正为未接入')
    }
  }

  return {
    async running(): Promise<boolean> {
      return alive() || (await webui.running()) || (await probeListening())
    },
    isStarting(): boolean {
      return pending !== null
    },
    start: startOnce,
    processes(): Promise<SnowLumaProcess[]> {
      return webui.processes().then((list) => {
        rememberBotNickname(list)
        return list
      })
    },
    refreshProcess(pid: number): Promise<SnowLumaProcess | null> {
      return webui.refreshProcess(pid).then((proc) => {
        if (proc) rememberBotNickname([proc])
        return proc
      })
    },
    async attachBot(pid?: number): Promise<AttachResult> {
      const bot = botQQ()
      if (!bot) return record(false, '还没填机器人 QQ 号')
      // 读进程列表必须靠控制台：它没在跑时先给出明确原因，别把 fetch 的底层报错直接甩给主人
      if (!(await webui.running())) {
        return record(
          false,
          pending ? 'SnowLuma 正在启动：等控制台起来再接入' : 'SnowLuma 未启动：先启动 SnowLuma 再接入',
        )
      }
      let list: SnowLumaProcess[]
      try {
        list = await webui.processes()
      } catch (error) {
        return record(false, `读不到 QQ 进程列表：${describeProcessListError(error)}`)
      }
      // SnowLuma 的账号缓存只在它自己觉得「脏」时才刷新：QQ 退出再登录后可能一直给旧的 null。
      // 没认出机器人号、又有认不出号的进程时，先让控制台逐个重新探测，再挑。
      if (!list.some((item) => item.uin === bot) && list.some((item) => !item.uin)) {
        list = await Promise.all(
          list.map(async (item) => {
            if (item.uin) return item
            try {
              return (await webui.refreshProcess(item.pid)) ?? item
            } catch {
              return item
            }
          }),
        )
      }
      let proc: SnowLumaProcess | null = null
      let reason = ''
      if (typeof pid === 'number' && pid > 0) {
        // 向导逐行接入：只认用户点的那一个进程，不再按号重新挑
        const found = list.find((item) => item.pid === pid)
        if (!found) return record(false, `进程 ${pid} 已经不在了，刷新列表再试`)
        if (!found.uin) return record(false, '这个进程认不出登录的号；先登录助理号，等 SnowLuma 识别后再试')
        if (found.uin !== bot) return record(false, `这个进程登录的是 ${found.uin}，不是助理号 ${bot}`)
        proc = found
      } else {
        const pick = pickBotProcess(list, bot)
        proc = pick.proc
        reason = pick.reason
      }
      if (!proc) return record(false, reason)
      rememberBotNickname([proc])
      // 同一时间只保留一个接入：接入前先撤销除目标进程外所有已接入的进程
      const stale = new Set<number>()
      for (const item of list) {
        if ((item.injected || item.connected) && item.pid !== proc.pid) stale.add(item.pid)
      }
      for (const oldPid of stale) {
        try {
          const undone = await webui.unload(oldPid)
          if (!undone.ok) {
            return record(
              false,
              `切换助理号失败：撤销 pid ${oldPid} 的接入没成功（${undone.message}），本次没有接入新号`,
            )
          }
          if (pendingVerify === oldPid) pendingVerify = null
          if (lastInjectedPid === oldPid) lastInjectedPid = null
          log.info(`切换助理号：已撤销 pid ${oldPid} 的接入`)
        } catch (error) {
          return record(
            false,
            `切换助理号失败：撤销 pid ${oldPid} 的接入出错（${(error as Error).message}），本次没有接入新号`,
          )
        }
      }
      if (proc.injected && proc.connected) {
        lastInjectedPid = proc.pid
        lastAttach = { at: Date.now(), ok: true, message: `机器人号（pid ${proc.pid}）已接入` }
        return lastAttach
      }
      try {
        const result = await webui.load(proc.pid)
        if (result.ok) lastInjectedPid = proc.pid
        return record(result.ok, result.ok ? `已接入 QQ 进程（pid ${proc.pid}）` : `接入失败：${result.message}`)
      } catch (error) {
        return record(false, `接入失败：${(error as Error).message}`)
      }
    },
    async unloadLast(pid?: number): Promise<SnowLumaResult> {
      let target = typeof pid === 'number' && pid > 0 ? pid : lastInjectedPid
      if (!target) {
        // 没有本次记录（比如是上次会话接入的）：按机器人号找那个已接入的进程
        try {
          const list = await webui.processes()
          const bot = botQQ()
          const found = list.find((item) => item.uin === bot && (item.injected || item.connected))
          target = found?.pid ?? 0
        } catch (error) {
          return { ok: false, message: `读不到 QQ 进程列表：${describeProcessListError(error)}` }
        }
      }
      if (!target) return { ok: false, message: '没有可撤销的接入：先在第 3 步接入助理号' }
      try {
        const result = await webui.unload(target)
        if (result.ok) {
          pendingVerify = null
          if (lastInjectedPid === target) lastInjectedPid = null
          lastAttach = { at: Date.now(), ok: false, message: `已撤销 pid ${target} 的接入` }
          log.info(lastAttach.message)
        } else {
          log.warn(`撤销 pid ${target} 的接入失败：${result.message || '撤销失败'}`)
        }
        return result
      } catch (error) {
        return { ok: false, message: `撤销接入失败：${(error as Error).message}` }
      }
    },
    reconcileAttach,
    async confirmLogin(uin: string): Promise<boolean> {
      const bot = botQQ()
      const pend = pendingVerify
      if (String(uin) === bot) {
        if (pend !== null) {
          pendingVerify = null
          lastAttach = { at: Date.now(), ok: true, message: `已核对：pid ${pend} 登录的就是机器人号 ${bot}` }
          log.info(lastAttach.message)
        }
        return true
      }
      pendingVerify = null
      let undone = false
      if (pend !== null) {
        if (lastInjectedPid === pend) lastInjectedPid = null
        try {
          undone = (await webui.unload(pend)).ok
        } catch (error) {
          log.warn('撤销接入失败：', (error as Error).message)
        }
      }
      const tail = pend === null ? '' : undone ? '，并撤销了接入' : `；pid ${pend} 的接入撤不掉，重启那个 QQ 就没了`
      return record(false, `连上的是 ${uin || '未知号'}，不是机器人号 ${bot}，已断开不用${tail}`).ok
    },
    loginState(): { ok: boolean; message: string; code: string } {
      return webui.loginState()
    },
    password(): string {
      return options.password()
    },
    async resetPassword(): Promise<SnowLumaResult> {
      const inst = detectInstall(dir())
      if (!inst.installed) return { ok: false, message: inst.reason }
      if (child) {
        try {
          child.kill()
        } catch {
          // 已经退了
        }
      } else if (await webui.running()) {
        // 不是插件启动的：确认占着控制台端口的就是配置目录里那份，才敢停它
        const pid = await findRunningPid()
        if (!pid) return { ok: false, message: '有一个 SnowLuma 在运行，但不是配置目录里那份，没法替你重置' }
        try {
          process.kill(pid)
        } catch (error) {
          return { ok: false, message: `停不掉正在运行的 SnowLuma：${(error as Error).message}` }
        }
      }
      for (let i = 0; i < 20 && (await webui.running()); i += 1) await sleep(500)
      try {
        unlinkSync(join(inst.dir, 'config', 'webui.json'))
      } catch {
        // 本来就没有
      }
      webui.resetToken()
      options.savePassword(generatePassword(), true)
      return startOnce()
    },
    healMissingPassword,
    reset(): void {
      lastAttach = { at: 0, ok: false, message: '' }
      pendingVerify = null
      lastInjectedPid = null
      botNickname = ''
      botNicknameFor = ''
      lastReconcileAt = 0
      webui.resetToken()
      log.info('已清空 SnowLuma 会话缓存')
    },
    dispose(): void {
      const proc = child
      child = null
      if (!proc || proc.exitCode !== null) return
      try {
        proc.kill()
        log.info('插件收尾：已停掉自己启动的 SnowLuma')
      } catch {
        // 进程已经自己退出了
      }
    },
    get ownsProcess(): boolean {
      return Boolean(child)
    },
    get lastAttach(): AttachResult {
      return lastAttach
    },
    get botNickname(): string {
      return botNickname
    },
    get webuiUrl(): string {
      return `${webui.base()}/`
    },
  }
}
