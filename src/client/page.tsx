// Luma · 面板容器：持有页面状态，渲染常驻头部（头像 / 状态 / 总开关）、模块导航和当前模块。
// 各模块的界面在 panels/ 下，这里只负责取数、保存和路由。

import * as React from 'react'

import { callApi, EMPTY_DRAFT, formatClock } from './api'
import type { ConfigDraft, StatusPayload } from './api'
import { adviceOf, toneDot } from './advice'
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
  /** 已落盘的配置快照，用来判断输入框里有没有未保存的修改。 */
  const [savedSnapshot, setSavedSnapshot] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [tab, setTab] = React.useState<ModuleId>('connect')
  /** 本次页面会话里「最近一次连上」的时刻（0 表示还没连上过）。 */
  const [connectedAt, setConnectedAt] = React.useState(0)
  /** QQ 头像拉不到时的兜底：显示占位图标。 */
  const [avatarBroken, setAvatarBroken] = React.useState(false)
  const previousState = React.useRef('')
  /** 机器人号（头像和标题都要用，提前取出来）。 */
  const botQQ = status?.botQQ || ''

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
    } else if (result.message) {
      setNotice(result.message)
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

  // 每次从「非已连接」进入「已连接」时记下时间
  React.useEffect(() => {
    const next = status?.state ?? ''
    if (next === 'connected' && previousState.current !== 'connected') setConnectedAt(Date.now())
    previousState.current = next
  }, [status?.state])

  // 换了机器人号就重新尝试拉头像
  React.useEffect(() => {
    setAvatarBroken(false)
  }, [botQQ])

  /** 输入框内容是否和已保存的配置不一致。 */
  const dirty = JSON.stringify(draft) !== savedSnapshot

  /**
   * 保存配置；宿主会按需重连。
   * @returns 无。
   */
  const save = async (): Promise<void> => {
    setBusy(true)
    const result = await callApi<{ ok: boolean; config?: ConfigDraft; message?: string }>('/config', {
      method: 'POST',
      body: JSON.stringify(draft),
    })
    if (result.config) {
      setDraft(result.config)
      setSavedSnapshot(JSON.stringify(result.config))
    }
    setNotice(result.ok ? '已保存' : result.message || '保存失败')
    await refresh()
    setBusy(false)
  }

  /**
   * 断开网关。
   * @returns 无。
   */
  const disconnect = async (): Promise<void> => {
    setBusy(true)
    const result = await callApi<{ ok: boolean; message?: string }>('/disconnect', { method: 'POST' })
    setNotice(result.message || (result.ok ? '已断开' : '操作失败'))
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
    setDraft((prev) => ({ ...prev, snowluma: { dir: value } }))
  }

  const advice = status ? adviceOf(status) : null
  const connected = status?.state === 'connected'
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
                notice={notice}
                connected={connected}
                onBotQQ={setBotQQ}
                onDir={setSnowLumaDir}
                onSave={() => void save()}
                onDisconnect={() => void disconnect()}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
