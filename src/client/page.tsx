// Luma · 面板容器：持有页面状态，渲染常驻头部（头像 / SnowLuma 状态）、模块导航和当前模块。
// 各模块的界面在 panels/ 下，这里只负责取数、保存和路由。
// 注意：QQ 网关的连接逻辑已移除（等重写），这一层不再有连接状态。

import * as React from 'react'

import {
  attachSnowLuma,
  callApi,
  checkSnowLumaDir,
  EMPTY_DRAFT,
  listSnowLumaProcesses,
  openLogsDir as openLogsDirApi,
  readSnowLumaPassword,
  resetSnowLumaPassword as resetSnowLumaPasswordApi,
  sendTestMessage,
  startSnowLuma,
  unloadSnowLuma,
} from './api'
import type { AttachResult, ConfigDraft, SnowLumaProcess, StatusPayload } from './api'
import { AccessPanel } from './panels/access'
import { AgentDebugPanel } from './panels/agent-debug'
import { AgentManagePanel } from './panels/agent-manage'
import { ChatPanel } from './panels/chat'
import { ConnectPanel } from './panels/connect'
import { MessagesPanel } from './panels/messages'
import { SessionsPanel } from './panels/sessions'
import { WIZARD_STEP_KEY, WizardPanel } from './panels/wizard'
import CSS from './styles.css'
import { ChatGlyph, NavBar, TagGlyph } from './ui'
import type { NavItem } from './ui'
import { useConfirm } from './components/confirm-dialog'
import { ToastView, useToast } from './components/toast'

const devMode = process.env.LUMA_DEV_MODE === '1'

/** 插件版本号，构建时由 build-client.mjs 从 package.json 的 version 注入。 */
const PLUGIN_VERSION = process.env.LUMA_VERSION ?? '0.0.0'

/** 当前选中的模块。 */
type ModuleId = 'wizard' | 'connect' | 'chat' | 'sessions' | 'agent' | 'access' | 'messages' | 'agent-debug'

/** 模块列表：顺序就是导航条上的顺序。 */
const MODULES: readonly (NavItem & { id: ModuleId })[] = [
  { id: 'wizard', label: '向导' },
  { id: 'connect', label: '控制台' },
  // { id: 'chat', label: '聊天' }, 暂时隐藏
  { id: 'sessions', label: '会话管理' },
  { id: 'agent', label: '任务管理' },
  ...(devMode
    ? ([
        { id: 'access', label: '会话权限' },
        { id: 'messages', label: '消息调试' },
        { id: 'agent-debug', label: 'agent 调试' },
      ] as const)
    : []),
]

/** 向导真正点过「完成」后写这个标记；导航栏只在它有值后显示。 */
const ONBOARDED_KEY = 'luma.onboarded'

/**
 * 读「向导已完成」标记。
 * @returns 是否点过完成按钮。
 */
function readOnboarded(): boolean {
  try {
    return localStorage.getItem(ONBOARDED_KEY) === '1'
  } catch {
    return false
  }
}

/** 输入框里这个目录的即时检查结果（还没保存的新值也能判）。 */
interface DirCheck {
  /** 检查的是哪个目录。 */
  dir: string
  /** 目录里有没有 index.mjs。 */
  installed: boolean
}

/** 头部徽标：一句状态 + 配色（只分运行中 / 其他）。 */
interface Badge {
  tone: 'ok' | 'idle'
  label: string
}

/**
 * 把 SnowLuma 的状态翻译成头部徽标（页面里唯一的状态文案出口）。
 * @param status 宿主状态；还没回来时是 null。
 * @param dirCheck 输入框目录的即时检查结果。
 * @param dir 输入框里的目录。
 * @returns 徽标；状态没回来时给 null。
 */
function badgeOf(status: StatusPayload | null, dirCheck: DirCheck | null, dir: string): Badge | null {
  if (!status) return null
  const installed = dirCheck && dirCheck.dir === dir ? dirCheck.installed : status.snowluma.installed
  if (!dir) return { tone: 'idle', label: 'SnowLuma 未配置' }
  if (!installed) return { tone: 'idle', label: 'SnowLuma 未准备' }
  if (status.snowluma.running) return { tone: 'ok', label: 'SnowLuma 运行中' }
  return { tone: 'idle', label: 'SnowLuma 未运行' }
}

/**
 * 把 QQ 进程接入状态翻译成头部徽标（只区分已接入 / 未接入）。
 * SnowLuma 没在运行时，注入一定跟着没了，旧的接入结论不能算数。
 * @param attach 宿主记录的最近一次接入结果。
 * @param running SnowLuma 当前是否在运行。
 * @returns QQ 进程的接入状态徽标。
 */
function attachBadgeOf(attach: AttachResult, running: boolean): Badge {
  if (running && attach.at && attach.ok) return { tone: 'ok', label: 'QQ 已接入' }
  return { tone: 'idle', label: 'QQ 未接入' }
}

/**
 * 状态点配色：运行中绿，其余灰。
 * @param tone 徽标语气。
 * @returns 状态点的修饰类名。
 */
function toneDot(tone: Badge['tone']): string {
  return tone === 'ok' ? 'ok' : ''
}

/**
 * 读上次停留的模块；没记录（或记录坏了）就落在「设置向导」。
 * @returns 合法的模块 id。
 */
function readTab(): ModuleId {
  try {
    const saved = localStorage.getItem('luma.tab')
    return MODULES.find((item) => item.id === saved)?.id ?? 'wizard'
  } catch {
    // 隐私模式下读不到 localStorage，按默认模块走
  }
  return 'wizard'
}

/**
 * 面板主体。
 * @returns 头部 + 导航 + 当前模块。
 */
export function LumaPage(): React.ReactElement {
  const [status, setStatus] = React.useState<StatusPayload | null>(null)
  const [draft, setDraft] = React.useState<ConfigDraft>(EMPTY_DRAFT)
  /** 已落盘的配置快照，用来判断输入框里有没有还没保存的修改。 */
  const [savedSnapshot, setSavedSnapshot] = React.useState('')
  /** 已落盘的配置内容：首启判定只看这里，不看输入框里还没保存的草稿。 */
  const [savedConfig, setSavedConfig] = React.useState<ConfigDraft | null>(null)
  /** 向导是否已点过「完成」：自测时也会保存配置，不能让导航栏提前出现。 */
  const [completed, setCompleted] = React.useState<boolean>(readOnboarded)
  const [busy, setBusy] = React.useState(false)
  /** 刚点了「启动 SnowLuma」还没等到宿主返回：按钮立即显示「正在启动」。 */
  const [awaitingSnowLuma, setAwaitingSnowLuma] = React.useState(false)
  /** 刚点了「接入机器人号」，还没等到结果。 */
  const [attaching, setAttaching] = React.useState(false)
  const statusRevision = React.useRef(0)
  const [switching, setSwitching] = React.useState(false)
  const { toast, showToast, dismissToast } = useToast()
  const { confirm, dialog: confirmDialog } = useConfirm()
  const [tab, setTab] = React.useState<ModuleId>(readTab)
  /** QQ 头像拉不到时的兜底：显示占位图标。 */
  const [avatarBroken, setAvatarBroken] = React.useState(false)
  /** 机器人号（头像和标题都要用，提前取出来）。 */
  const botQQ = status?.botQQ || ''
  /** 输入框里的 SnowLuma 目录（已保存的配置可能还是旧值，所以要实时问宿主）。 */
  const dir = draft.snowluma.dir.trim()
  /** 这个目录的检查结果；只认和当前输入一致的那份。 */
  const [dirCheck, setDirCheck] = React.useState<DirCheck | null>(null)

  // 停止输入 300ms 后再查，避免每敲一个字就打一次接口
  React.useEffect(() => {
    if (!dir) {
      setDirCheck({ dir: '', installed: false })
      return undefined
    }
    let alive = true
    const timer = window.setTimeout(() => {
      void checkSnowLumaDir(dir).then((result) => {
        if (alive && result.ok) setDirCheck({ dir, installed: result.installed })
      })
    }, 300)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [dir])

  /**
   * 拉一次状态（轮询用）。
   * @returns 无。
   */
  const refresh = React.useCallback(async (): Promise<void> => {
    const revision = ++statusRevision.current
    const next = await callApi<StatusPayload>('/status')
    if (next.ok && revision === statusRevision.current) setStatus(next)
  }, [])

  /**
   * 记住宿主落盘后的配置：脏检查快照和首启判定共用这一份。
   * @param config 宿主返回的已保存配置。
   * @returns 无。
   */
  const rememberSaved = React.useCallback((config: ConfigDraft): void => {
    setSavedSnapshot(JSON.stringify(config))
    setSavedConfig(config)
  }, [])

  /**
   * 记下「向导已完成」：导航栏从这一刻起才显示。
   * @returns 无。
   */
  const markOnboarded = React.useCallback((): void => {
    setCompleted(true)
    try {
      localStorage.setItem(ONBOARDED_KEY, '1')
    } catch {
      // 隐私模式下写不进去，本次会话仍然生效
    }
  }, [])

  /**
   * 拉一次配置并填进表单。
   * @returns 无。
   */
  const loadConfig = React.useCallback(async (): Promise<void> => {
    const result = await callApi<{ ok: boolean; config?: ConfigDraft; message?: string }>('/config')
    if (result.config) {
      setDraft(result.config)
      rememberSaved(result.config)
      // 兼容升级前已经走完向导的用户：配置齐全且没有向导进度时补上完成标记
      if (result.config.botQQ.trim() && result.config.userQQ.trim() && !readOnboarded()) {
        let midWizard = false
        try {
          midWizard = localStorage.getItem(WIZARD_STEP_KEY) !== null
        } catch {
          // 读不到就按不在向导中处理
        }
        if (!midWizard) markOnboarded()
      }
    }
  }, [markOnboarded, rememberSaved])

  React.useEffect(() => {
    void loadConfig()
    void refresh()
    const timer = window.setInterval(() => {
      void refresh()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [loadConfig, refresh])

  // 换了机器人号就重新尝试拉头像
  React.useEffect(() => {
    setAvatarBroken(false)
  }, [botQQ])

  /**
   * 保存表单里的设置（目录 / 机器人号 / 主人号 / 自动启动）。
   * @returns 是否保存成功。
   */
  const confirmAccountChange = async (patch: Partial<ConfigDraft>): Promise<boolean> => {
    const changed = (['userQQ', 'botQQ'] as const).some(
      (key) => savedConfig?.[key] && patch[key] !== undefined && patch[key]?.trim() !== savedConfig[key],
    )
    if (!changed) return true
    return confirm({
      title: '更换 QQ 号？',
      message: '更换或清空 QQ 号会取消所有未结束的任务，确定继续？',
      confirmText: '继续',
    })
  }

  const toggleAgent = async (): Promise<void> => {
    if (!status || switching) return
    setSwitching(true)
    try {
      const result = await callApi<StatusPayload & { message?: string }>('/agent-enabled', {
        method: 'POST',
        body: JSON.stringify({ enabled: !status.agentEnabled }),
      })
      if (result.ok) {
        statusRevision.current++
        setStatus(result)
      } else showToast(result.message ?? '总开关保存失败', true)
    } catch {
      showToast('无法连接宿主，总开关状态请以刷新结果为准', true)
    } finally {
      setSwitching(false)
    }
  }

  const save = async (): Promise<boolean> => {
    if (!(await confirmAccountChange(draft))) return false
    setBusy(true)
    const result = await callApi<{ ok: boolean; config?: ConfigDraft; message?: string }>('/config', {
      method: 'POST',
      body: JSON.stringify(draft),
    })
    if (result.config) {
      setDraft(result.config)
      rememberSaved(result.config)
    }
    await refresh()
    setBusy(false)
    return result.ok !== false
  }

  /**
   * 有未保存的修改就先落盘（宿主那边用的是已保存的目录 / 机器人号）。
   * @returns 无。
   */
  const saveIfDirty = async (): Promise<void> => {
    if (JSON.stringify(draft) !== savedSnapshot) await save()
  }

  /**
   * 启动 SnowLuma：宿主等到控制台回话才返回，按钮这期间显示「正在启动」。
   * @returns 启动结果与一句话说明。
   */
  const launchSnowLuma = async (): Promise<{ ok: boolean; message: string }> => {
    setAwaitingSnowLuma(true)
    await saveIfDirty()
    const result = await startSnowLuma()
    await refresh()
    setAwaitingSnowLuma(false)
    return result
  }

  /**
   * 只给机器人号注入 SnowLuma。
   * @returns 接入结果与一句话说明。
   */
  const attach = async (): Promise<{ ok: boolean; message: string }> => {
    setAttaching(true)
    await saveIfDirty()
    const result = await attachSnowLuma()
    await refresh()
    setAttaching(false)
    return result
  }

  /**
   * 重置控制台密码：宿主会停掉 SnowLuma、删旧凭据、生成新密码再重启。
   * @returns 结果与一句话说明。
   */
  const resetPassword = async (): Promise<{ ok: boolean; message: string }> => {
    setAwaitingSnowLuma(true)
    await saveIfDirty()
    const result = await resetSnowLumaPasswordApi()
    await refresh()
    setAwaitingSnowLuma(false)
    return result
  }

  /**
   * 向导里点某一行的「注入」：先把这一行的 uin 存成助理号，再只注入这个进程。
   * 只提交 botQQ，不会顺手把输入框里没保存的目录写进配置。
   * @param pid 要注入的进程号。
   * @param uin 这个进程登录的 QQ 号。
   * @returns 接入结果与一句话说明。
   */
  const attachProcess = async (pid: number, uin: string): Promise<{ ok: boolean; message: string }> => {
    if (!(await confirmAccountChange({ botQQ: uin }))) return { ok: false, message: '已取消变更' }
    setAttaching(true)
    const saved = await callApi<{ ok?: boolean; message?: string; config?: ConfigDraft }>('/config', {
      method: 'POST',
      body: JSON.stringify({ botQQ: uin }),
    })
    if (!saved.ok || !saved.config) {
      setAttaching(false)
      return { ok: false, message: saved.message ?? '保存助理号失败' }
    }
    setDraft((prev) => ({ ...prev, botQQ: uin }))
    rememberSaved(saved.config)
    const result = await attachSnowLuma(pid)
    await refresh()
    setAttaching(false)
    return result
  }

  /**
   * 撤销某个进程的注入，并把配置里的助理号清空。
   * @param pid 要撤销的进程号；不传时宿主撤销最近一次注入。
   * @returns 撤销结果与一句话说明。
   */
  const unloadProcess = async (pid?: number): Promise<{ ok: boolean; message: string }> => {
    if (!(await confirmAccountChange({ botQQ: '' }))) return { ok: false, message: '已取消变更' }
    setBusy(true)
    const result = await unloadSnowLuma(pid)
    if (result.ok) {
      const saved = await callApi<{ ok?: boolean; config?: ConfigDraft }>('/config', {
        method: 'POST',
        body: JSON.stringify({ botQQ: '' }),
      })
      if (saved.config) {
        setDraft((prev) => ({ ...prev, botQQ: '' }))
        rememberSaved(saved.config)
      }
    }
    await refresh()
    setBusy(false)
    return result
  }

  /**
   * 看看 SnowLuma 现在能看到哪些 QQ 进程（只读，不注入）。
   * @returns 进程列表与一句话说明。
   */
  const listProcesses = async (): Promise<{ ok: boolean; message?: string; list: SnowLumaProcess[] }> => {
    return listSnowLumaProcesses()
  }

  /**
   * 读一次控制台密码（向导里用来显示 / 复制）。
   * @returns 密码；还没生成时是空串。
   */
  const readPassword = async (): Promise<string> => {
    const result = await readSnowLumaPassword()
    return result.password || ''
  }

  /**
   * 让机器人号给管理员发一条自测消息（先落盘，宿主用的是已保存的配置）。
   * @returns 发送结果与一句话说明。
   */
  const testSend = async (): Promise<{ ok: boolean; message: string }> => {
    await saveIfDirty()
    const result = await sendTestMessage()
    await refresh()
    return result
  }

  /**
   * 在系统文件管理器里打开日志文件夹。
   * @returns 结果与文件夹路径（失败时 message 是原因）。
   */
  const openLogs = async (): Promise<{ ok: boolean; message: string }> => {
    return openLogsDirApi()
  }

  /**
   * 改「每次启动 DSH 时自动启动 SnowLuma」：开关立即生效，不跟「保存设置」一起提交
   * （只提交这两个字段，输入框里还没保存的目录不会被顺手写进配置）。
   * 自动接入依赖 SnowLuma 在运行，所以关掉自动启动时连带关掉自动接入。
   * @param value 勾选后的值。
   * @returns 保存结果与一句话说明。
   */
  const setAutoStart = async (value: boolean): Promise<{ ok: boolean; message?: string }> => {
    const before = draft.snowluma.autoStart
    const beforeAttach = draft.autoAttach
    setDraft((prev) => ({
      ...prev,
      snowluma: { ...prev.snowluma, autoStart: value },
      autoAttach: value ? prev.autoAttach : false,
    }))
    setBusy(true)
    const result = await callApi<{ ok: boolean; config?: ConfigDraft; message?: string }>('/config', {
      method: 'POST',
      body: JSON.stringify(
        value ? { snowluma: { autoStart: true } } : { snowluma: { autoStart: false }, autoAttach: false },
      ),
    })
    if (result.config) rememberSaved(result.config)
    if (!result.ok) {
      setDraft((prev) => ({ ...prev, snowluma: { ...prev.snowluma, autoStart: before }, autoAttach: beforeAttach }))
    }
    await refresh()
    setBusy(false)
    return result
  }

  /**
   * 改「每次启动 DSH 时自动接入助手号」：只提交这一个字段，不碰没保存的目录。
   * @param value 勾选后的值。
   * @returns 保存结果与一句话说明。
   */
  const setAutoAttach = async (value: boolean): Promise<{ ok: boolean; message?: string }> => {
    const before = draft.autoAttach
    setDraft((prev) => ({ ...prev, autoAttach: value }))
    setBusy(true)
    const result = await callApi<{ ok: boolean; config?: ConfigDraft; message?: string }>('/config', {
      method: 'POST',
      body: JSON.stringify({ autoAttach: value }),
    })
    if (result.config) rememberSaved(result.config)
    if (!result.ok) setDraft((prev) => ({ ...prev, autoAttach: before }))
    await refresh()
    setBusy(false)
    return result
  }

  /**
   * 改主人号。
   * @param value 新值。
   * @returns 无。
   */
  const setUserQQ = (value: string): void => {
    setDraft((prev) => ({ ...prev, userQQ: value }))
  }

  /**
   * 管理员号失焦时保存：只提交 userQQ，输入框里没保存的其它草稿不会被顺手写进配置。
   * 空值允许保存（等于清空）；非空时校验 5~11 位且不能和助手号相同。
   * @returns 保存结果与一句话说明。
   */
  const commitUserQQ = async (): Promise<{ ok: boolean; message?: string }> => {
    const value = draft.userQQ.trim()
    if (value && !/^\d{5,11}$/.test(value)) {
      return { ok: false, message: '管理员 QQ 号需为 5~11 位数字' }
    }
    if (value && botQQ && value === botQQ) {
      return { ok: false, message: '管理员 QQ 号不能和助手号相同' }
    }
    if (!(await confirmAccountChange({ userQQ: value }))) {
      setDraft((prev) => ({ ...prev, userQQ: savedConfig?.userQQ ?? '' }))
      return { ok: false, message: '已取消变更' }
    }
    const result = await callApi<{ ok: boolean; config?: ConfigDraft; message?: string }>('/config', {
      method: 'POST',
      body: JSON.stringify({ userQQ: value }),
    })
    if (result.config) {
      // 只把管理员号对齐成去掉空白后的值，保留输入框里其它没保存的草稿
      setDraft((prev) => ({ ...prev, userQQ: value }))
      rememberSaved(result.config)
    }
    await refresh()
    return { ok: result.ok !== false, message: result.message }
  }

  /**
   * 改 SnowLuma 目录。
   * @param value 新值。
   * @returns 无。
   */
  const setSnowLumaDir = (value: string): void => {
    setDraft((prev) => ({ ...prev, snowluma: { ...prev.snowluma, dir: value } }))
  }

  /**
   * 切换模块：校验 id 后记进 localStorage，刷新后回到同一页。
   * @param id 导航项 id。
   * @returns 无。
   */
  const selectTab = (id: string): void => {
    const next = MODULES.find((item) => item.id === id)?.id ?? 'connect'
    setTab(next)
    try {
      localStorage.setItem('luma.tab', next)
    } catch {
      // 隐私模式下写不进去，不影响本次切换
    }
  }

  /**
   * 向导点「完成」：先记下已完成（导航栏这时才出现），再切到控制台。
   * @returns 无。
   */
  const finishWizard = (): void => {
    markOnboarded()
    selectTab('connect')
  }

  /**
   * 点过「完成」、且已保存的配置里助理号和管理员号都有值，才算走完向导。
   * 自测时会顺手保存配置，所以不能只看配置，否则导航栏会提前出现。
   */
  const onboarded = completed && !!savedConfig && savedConfig.botQQ.trim() !== '' && savedConfig.userQQ.trim() !== ''
  /** 没走完向导前只能停在向导，其他模块不放行。 */
  const effectiveTab: ModuleId = onboarded ? tab : 'wizard'

  const badge = badgeOf(status, dirCheck, dir)
  /** QQ 进程接入的真实状态（SnowLuma 停了就不算已接入）。 */
  const attachBadge = status ? attachBadgeOf(status.snowluma.attach, status.snowluma.running) : null
  /** SnowLuma 是否在运行（「启动」按钮显示「已在运行」）。 */
  const snowlumaRunning = status?.snowluma.running === true
  /** 刚点过「启动」或宿主还在拉起：按钮显示「正在启动」。 */
  const snowlumaStarting = awaitingSnowLuma || status?.snowluma.starting === true
  /** 机器人号的 QQ 头像（纯前端取图，不走宿主接口）。 */
  const avatarUrl = botQQ ? `https://q1.qlogo.cn/g?b=qq&nk=${botQQ}&s=100` : ''
  /** 头像是谁：有机器人号就显示它的昵称（认不到昵称时退回显示号），否则显示占位名。 */
  const heroName = botQQ ? status?.botNickname || `QQ ${botQQ}` : 'QQ 助手'

  return (
    <div className="luma-root">
      <style>{CSS}</style>
      <div className="luma-wrap">
        <div className="luma-card luma-hero">
          <div className="luma-avatar">
            {avatarUrl && !avatarBroken ? (
              <img src={avatarUrl} alt="" onError={() => setAvatarBroken(true)} />
            ) : (
              <ChatGlyph size={24} />
            )}
          </div>
          <div className="luma-hero-main">
            <h2>{heroName}</h2>
            <div className="luma-hero-sub">
              {badge ? (
                <span className="luma-state">
                  <i className={`luma-dot ${toneDot(badge.tone)}`} />
                  {badge.label}
                </span>
              ) : (
                <span>正在读取状态…</span>
              )}
              {attachBadge ? (
                <span className="luma-state">
                  <i className={`luma-dot ${toneDot(attachBadge.tone)}`} />
                  {attachBadge.label}
                </span>
              ) : null}
              <span className="luma-state">
                <TagGlyph size={12} />
                <span>v{PLUGIN_VERSION}</span>
              </span>
            </div>
          </div>
          <div className="luma-hero-side">
            <span className="luma-switch-label">总开关</span>
            <button
              type="button"
              className="luma-switch"
              role="switch"
              aria-label="真实 QQ 助手总开关"
              aria-checked={status?.agentEnabled === true}
              disabled={switching || typeof status?.agentEnabled !== 'boolean'}
              onClick={() => void toggleAgent()}
              title="暂停或恢复 Agent 处理和自测发送，QQ 消息继续记录"
            />
          </div>
        </div>

        {/* 向导没走完时不出现导航条，也不留左侧空列。 */}
        <div className={onboarded ? 'luma-layout' : 'luma-layout no-nav'}>
          {onboarded ? (
            <aside className="luma-side">
              <NavBar items={MODULES} current={effectiveTab} onSelect={selectTab} />
            </aside>
          ) : null}

          <div className="luma-main">
            {effectiveTab === 'sessions' ? (
              <SessionsPanel key={botQQ} showToast={showToast} />
            ) : effectiveTab === 'access' ? (
              <AccessPanel />
            ) : effectiveTab === 'messages' ? (
              <MessagesPanel />
            ) : effectiveTab === 'agent-debug' ? (
              <AgentDebugPanel />
            ) : effectiveTab === 'agent' ? (
              <AgentManagePanel />
            ) : effectiveTab === 'chat' ? (
              <ChatPanel snowlumaRunning={snowlumaRunning} />
            ) : effectiveTab === 'wizard' ? (
              <WizardPanel
                status={status}
                draft={draft}
                onOwnerQQ={setUserQQ}
                onDir={setSnowLumaDir}
                onSave={save}
                onStartSnowLuma={launchSnowLuma}
                onAttachProcess={attachProcess}
                onUnload={unloadProcess}
                onListProcesses={listProcesses}
                onTestSend={testSend}
                onReadPassword={readPassword}
                onRefresh={() => void refresh()}
                onFinish={finishWizard}
              />
            ) : (
              <ConnectPanel
                status={status}
                draft={draft}
                busy={busy}
                snowlumaRunning={snowlumaRunning}
                snowlumaStarting={snowlumaStarting}
                attaching={attaching}
                onUserQQ={setUserQQ}
                onUserQQCommit={commitUserQQ}
                onAutoStart={setAutoStart}
                onAutoAttach={setAutoAttach}
                onStartSnowLuma={launchSnowLuma}
                onAttach={attach}
                onReadPassword={readPassword}
                onResetPassword={resetPassword}
                onTestSend={testSend}
                onOpenLogsDir={openLogs}
                onDir={setSnowLumaDir}
                onSave={save}
                onRefresh={() => void refresh()}
                onListProcesses={listProcesses}
                onAttachProcess={attachProcess}
                onUnload={unloadProcess}
              />
            )}
          </div>
        </div>
      </div>
      {confirmDialog}
      <ToastView toast={toast} onDone={dismissToast} />
    </div>
  )
}
