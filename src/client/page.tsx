// Luma · 面板容器：持有页面状态，渲染常驻头部（头像 / 状态 / 总开关）、模块导航和当前模块。
// 各模块的界面在 panels/ 下，这里只负责取数、保存和路由。

import * as React from 'react'

import {
  attachSnowLuma,
  callApi,
  checkSnowLumaDir,
  EMPTY_DRAFT,
  formatClock,
  listSnowLumaProcesses,
  readSnowLumaPassword,
  resetSnowLumaPassword,
  startSnowLuma,
} from './api'
import type { ConfigDraft, SnowLumaProcess, StatusPayload } from './api'
import { adviceOf, toneDot } from './advice'
import type { DirCheck } from './advice'
import { ChatPanel } from './panels/chat'
import { ConnectPanel } from './panels/connect'
import CSS from './styles.css'
import { ChatGlyph, NavBar } from './ui'
import type { NavItem } from './ui'

/** 模块列表：顺序就是导航条上的顺序。 */
const MODULES: readonly NavItem[] = [
  { id: 'connect', label: '连接' },
  { id: 'chat', label: '聊天' },
]

/** 当前选中的模块。 */
type ModuleId = 'connect' | 'chat'

/**
 * 面板主体。
 * @returns 头部 + 导航 + 当前模块。
 */
export function LumaPage(): React.ReactElement {
  const [status, setStatus] = React.useState<StatusPayload | null>(null)
  const [draft, setDraft] = React.useState<ConfigDraft>(EMPTY_DRAFT)
  /** 已落盘的配置快照，用来判断输入框里有没有还没保存的修改。 */
  const [savedSnapshot, setSavedSnapshot] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  /** 刚点了「连接」还没等到宿主状态：按钮立即显示「正在连接」的桥接标记。 */
  const [awaiting, setAwaiting] = React.useState(false)
  /** 刚点了「断开」：连接卡片要给一句「已手动断开连接」（刷新页面就没了）。 */
  const [manualOff, setManualOff] = React.useState(false)
  /** 刚点了「启动 SnowLuma」还没等到宿主返回：按钮立即显示「正在启动」。 */
  const [awaitingSnowLuma, setAwaitingSnowLuma] = React.useState(false)
  /** 刚点了「接入机器人号」，还没等到结果。 */
  const [attaching, setAttaching] = React.useState(false)
  /** 点「看看有哪些 QQ 进程」拿到的列表。 */
  const [processes, setProcesses] = React.useState<SnowLumaProcess[]>([])
  /** 进程列表旁边的一句话（出错原因 / 空列表提示）。 */
  const [processesNote, setProcessesNote] = React.useState('')
  /** 点「显示密码」后拿到的控制台密码（空 = 收起）。 */
  const [webuiPassword, setWebuiPassword] = React.useState('')
  const [tab, setTab] = React.useState<ModuleId>('connect')
  /** 本次页面会话里「最近一次连上」的时刻（0 表示还没连上过）。 */
  const [connectedAt, setConnectedAt] = React.useState(0)
  /** QQ 头像拉不到时的兜底：显示占位图标。 */
  const [avatarBroken, setAvatarBroken] = React.useState(false)
  const previousState = React.useRef('')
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
    const next = await callApi<StatusPayload>('/status')
    if (next.ok) setStatus(next)
  }, [])

  /**
   * 拉一次配置并填进表单。
   * @returns 无。
   */
  const loadConfig = React.useCallback(async (): Promise<void> => {
    const result = await callApi<{ ok: boolean; config?: ConfigDraft; message?: string }>('/config')
    if (result.config) {
      setDraft(result.config)
      setSavedSnapshot(JSON.stringify(result.config))
    }
  }, [])

  React.useEffect(() => {
    void loadConfig()
    void refresh()
    const timer = window.setInterval(() => {
      void refresh()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [loadConfig, refresh])

  // 每次从「非已连接」进入「已连接」时记下时间；连上了就不再算「手动断开」
  React.useEffect(() => {
    const next = status?.state ?? ''
    if (next === 'connected') {
      setManualOff(false)
      if (previousState.current !== 'connected') setConnectedAt(Date.now())
    }
    previousState.current = next
  }, [status?.state])

  // 换了机器人号就重新尝试拉头像
  React.useEffect(() => {
    setAvatarBroken(false)
  }, [botQQ])

  /** 输入框内容是否和已保存的配置不一致：不一致时点「连接 / 重新连接」会先保存。 */
  const dirty = JSON.stringify(draft) !== savedSnapshot

  /**
   * 连接网关：有未保存的修改就先落盘（宿主发现配置变了会自己按新配置重连），
   * 否则直接按已保存的配置连一次。
   * @returns 无。
   */
  const connect = async (): Promise<void> => {
    setBusy(true)
    setAwaiting(true)
    setManualOff(false)
    if (dirty) {
      const before = savedSnapshot
      const saved = await callApi<{ ok: boolean; config?: ConfigDraft }>('/config', {
        method: 'POST',
        body: JSON.stringify(draft),
      })
      if (saved.config) {
        setDraft(saved.config)
        setSavedSnapshot(JSON.stringify(saved.config))
      }
      if (!saved.ok) {
        setAwaiting(false)
        await refresh()
        setBusy(false)
        return
      }
      // 配置真的变了：宿主已经按新地址重连，不用再发一次 /connect
      // 只被规范化掉了（例如多了空格）：宿主不会重连，手动发起
      if (JSON.stringify(saved.config) === before) {
        const result = await callApi<{ ok: boolean }>('/connect', { method: 'POST' })
        if (!result.ok) setAwaiting(false)
      }
    } else {
      const result = await callApi<{ ok: boolean }>('/connect', { method: 'POST' })
      if (!result.ok) setAwaiting(false)
    }
    await refresh()
    // 到这里宿主状态已经是 connecting / connected，按钮文字交给轮询接管
    setAwaiting(false)
    setBusy(false)
  }

  /**
   * 断开网关。
   * @returns 无。
   */
  const disconnect = async (): Promise<void> => {
    setBusy(true)
    setAwaiting(false)
    setManualOff(true)
    const result = await callApi<{ ok: boolean }>('/disconnect', { method: 'POST' })
    if (!result.ok) setManualOff(false)
    await refresh()
    setBusy(false)
  }

  /**
   * 启动 SnowLuma：宿主等到网关端口开始监听才返回，按钮这期间显示「正在启动」。
   * @returns 无。
   */
  const launchSnowLuma = async (): Promise<void> => {
    setAwaitingSnowLuma(true)
    await startSnowLuma()
    await refresh()
    setAwaitingSnowLuma(false)
  }

  /**
   * 只给机器人号注入 SnowLuma；注入成功后宿主会顺手重连网关。
   * @returns 无。
   */
  const attach = async (): Promise<void> => {
    setAttaching(true)
    await attachSnowLuma()
    await refresh()
    setAttaching(false)
  }

  /**
   * 看看 SnowLuma 现在能看到哪些 QQ 进程（只读，不注入）。
   * @returns 无。
   */
  const listProcesses = async (): Promise<void> => {
    const result = await listSnowLumaProcesses()
    setProcesses(result.list ?? [])
    setProcessesNote(result.message ?? '')
  }

  /**
   * 显示 / 收起控制台密码（只在本机面板里看）。
   * @returns 无。
   */
  const togglePassword = async (): Promise<void> => {
    if (webuiPassword) {
      setWebuiPassword('')
      return
    }
    const result = await readSnowLumaPassword()
    setWebuiPassword(result.password || '')
  }

  /**
   * 重置控制台密码：宿主会停掉 SnowLuma、换新密码再启动，所以机器人号得重新接入。
   * @returns 无。
   */
  const resetPassword = async (): Promise<void> => {
    setBusy(true)
    setWebuiPassword('')
    await resetSnowLumaPassword()
    await refresh()
    setBusy(false)
  }

  /**
   * 改「每次启动 DSH 时自动启动 SnowLuma」：开关立即生效，不跟「连接」按钮一起提交
   * （只提交这一个字段，输入框里还没保存的目录不会被顺手写进配置）。
   * @param value 勾选后的值。
   * @returns 无。
   */
  const setAutoStart = async (value: boolean): Promise<void> => {
    const before = draft.snowluma.autoStart
    setDraft((prev) => ({ ...prev, snowluma: { ...prev.snowluma, autoStart: value } }))
    setBusy(true)
    const result = await callApi<{ ok: boolean; config?: ConfigDraft }>('/config', {
      method: 'POST',
      body: JSON.stringify({ snowluma: { autoStart: value } }),
    })
    if (result.config) setSavedSnapshot(JSON.stringify(result.config))
    if (!result.ok) setDraft((prev) => ({ ...prev, snowluma: { ...prev.snowluma, autoStart: before } }))
    await refresh()
    setBusy(false)
  }

  /**
   * 改机器人号。
   * @param value 新值。
   * @returns 无。
   */
  const setBotQQ = (value: string): void => {
    setDraft((prev) => ({ ...prev, botQQ: value }))
  }

  /**
   * 改 SnowLuma 目录。
   * @param value 新值。
   * @returns 无。
   */
  const setSnowLumaDir = (value: string): void => {
    setDraft((prev) => ({ ...prev, snowluma: { ...prev.snowluma, dir: value } }))
  }

  const advice = status ? adviceOf(status, dirty, dirCheck && dirCheck.dir === dir ? dirCheck : null) : null
  const connected = status?.state === 'connected'
  /** SnowLuma 是否在运行（「启动」按钮显示「已在运行」）。 */
  const snowlumaRunning = status?.snowluma.running === true
  /** 刚点过「启动」或宿主还在拉起：按钮显示「正在启动」。 */
  const snowlumaStarting = awaitingSnowLuma || status?.snowluma.starting === true
  /** 机器人号的 QQ 头像（纯前端取图，不走宿主接口）。 */
  const avatarUrl = botQQ ? `https://q1.qlogo.cn/g?b=qq&nk=${botQQ}&s=100` : ''
  /** 头像是谁：有昵称显示昵称，否则显示机器人号。 */
  const heroName = status?.login?.nickname || (botQQ ? `QQ ${botQQ}` : 'QQ 网关')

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
              {advice ? (
                <span className="luma-state">
                  <i className={`luma-dot ${toneDot(advice.tone)}`} />
                  {advice.badge}
                </span>
              ) : (
                <span>正在读取状态…</span>
              )}
              {connected && connectedAt ? <span>{formatClock(connectedAt)} 连上</span> : null}
            </div>
          </div>
          <div className="luma-hero-side">
            <span className="luma-switch-label">总开关</span>
            <button type="button" className="luma-switch" role="switch" aria-checked="true"
              disabled title="总开关暂未接入" />
          </div>
        </div>

        <div className="luma-layout">
          <aside className="luma-side">
            <NavBar items={MODULES} current={tab} onSelect={(id) => setTab(id === 'chat' ? 'chat' : 'connect')} />
          </aside>

          <div className="luma-main">
            {tab === 'chat' ? (
              <ChatPanel connected={connected} />
            ) : (
              <ConnectPanel
                status={status}
                advice={advice}
                draft={draft}
                dirty={dirty}
                busy={busy}
                awaiting={awaiting}
                manualOff={manualOff}
                connected={connected}
                snowlumaRunning={snowlumaRunning}
                snowlumaStarting={snowlumaStarting}
                attaching={attaching}
                processes={processes}
                processesNote={processesNote}
                webuiPassword={webuiPassword}
                onBotQQ={setBotQQ}
                onDir={setSnowLumaDir}
                onAutoStart={(value) => void setAutoStart(value)}
                onStartSnowLuma={() => void launchSnowLuma()}
                onAttach={() => void attach()}
                onListProcesses={() => void listProcesses()}
                onShowPassword={() => void togglePassword()}
                onResetPassword={() => void resetPassword()}
                onConnect={() => void connect()}
                onDisconnect={() => void disconnect()}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
