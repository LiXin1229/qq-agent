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
  readSnowLumaPassword,
  resetSnowLumaPassword,
  sendTestMessage,
  startSnowLuma,
  unloadSnowLuma,
} from './api'
import type { AttachResult, ConfigDraft, SnowLumaProcess, StatusPayload } from './api'
import { ChatPanel } from './panels/chat'
import { ConnectPanel } from './panels/connect'
import { WizardPanel } from './panels/wizard'
import CSS from './styles.css'
import { ChatGlyph, NavBar } from './ui'
import type { NavItem } from './ui'

/** 模块列表：顺序就是导航条上的顺序。 */
const MODULES: readonly NavItem[] = [
  { id: 'wizard', label: '设置向导' },
  { id: 'connect', label: '连接' },
  { id: 'chat', label: '聊天' },
]

/** 当前选中的模块。 */
type ModuleId = 'wizard' | 'connect' | 'chat'

/** 输入框里这个目录的即时检查结果（还没保存的新值也能判）。 */
interface DirCheck {
  /** 检查的是哪个目录。 */
  dir: string
  /** 目录里有没有 index.mjs。 */
  installed: boolean
}

/** 头部徽标：一句状态 + 配色。 */
interface Badge {
  tone: 'ok' | 'warn' | 'bad' | 'idle'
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
  if (!dir) return { tone: 'idle', label: '未配置' }
  if (!installed) return { tone: 'bad', label: '没找到 SnowLuma' }
  if (status.snowluma.running) return { tone: 'ok', label: 'SnowLuma 运行中' }
  return { tone: 'bad', label: 'SnowLuma 未运行' }
}

/**
 * 把最近一次 QQ 进程接入结果翻译成头部徽标（只区分已接入 / 未接入）。
 * @param attach 宿主记录的最近一次接入结果。
 * @returns QQ 进程的接入状态徽标。
 */
function attachBadgeOf(attach: AttachResult): Badge {
  if (attach.at && attach.ok) return { tone: 'ok', label: 'QQ 已接入' }
  return { tone: 'idle', label: 'QQ 未接入' }
}

/**
 * 状态点配色：正常绿、进行中黄、失败红、未配置灰。
 * @param tone 徽标语气。
 * @returns 状态点的修饰类名。
 */
function toneDot(tone: Badge['tone']): string {
  if (tone === 'ok') return 'ok'
  if (tone === 'warn') return 'warn'
  if (tone === 'bad') return 'err'
  return ''
}

/**
 * 读上次停留的模块；没记录（或记录坏了）就落在「设置向导」。
 * @returns 合法的模块 id。
 */
function readTab(): ModuleId {
  try {
    const saved = localStorage.getItem('luma.tab')
    if (saved === 'wizard' || saved === 'connect' || saved === 'chat') return saved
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
  const [busy, setBusy] = React.useState(false)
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

  // 换了机器人号就重新尝试拉头像
  React.useEffect(() => {
    setAvatarBroken(false)
  }, [botQQ])

  /** 输入框内容是否和已保存的配置不一致。 */
  const dirty = JSON.stringify(draft) !== savedSnapshot

  /**
   * 保存表单里的设置（目录 / 机器人号 / 主人号 / 自动启动）。
   * @returns 是否保存成功。
   */
  const save = async (): Promise<boolean> => {
    setBusy(true)
    const result = await callApi<{ ok: boolean; config?: ConfigDraft; message?: string }>('/config', {
      method: 'POST',
      body: JSON.stringify(draft),
    })
    if (result.config) {
      setDraft(result.config)
      setSavedSnapshot(JSON.stringify(result.config))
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
   * 向导里点某一行的「注入」：先把这一行的 uin 存成助理号，再只注入这个进程。
   * 只提交 botQQ，不会顺手把输入框里没保存的目录写进配置。
   * @param pid 要注入的进程号。
   * @param uin 这个进程登录的 QQ 号。
   * @returns 接入结果与一句话说明。
   */
  const attachProcess = async (pid: number, uin: string): Promise<{ ok: boolean; message: string }> => {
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
    setSavedSnapshot(JSON.stringify(saved.config))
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
    setBusy(true)
    const result = await unloadSnowLuma(pid)
    if (result.ok) {
      const saved = await callApi<{ ok?: boolean; config?: ConfigDraft }>('/config', {
        method: 'POST',
        body: JSON.stringify({ botQQ: '' }),
      })
      if (saved.config) {
        setDraft((prev) => ({ ...prev, botQQ: '' }))
        setSavedSnapshot(JSON.stringify(saved.config))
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
    const result = await listSnowLumaProcesses()
    setProcesses(result.list ?? [])
    setProcessesNote(result.message ?? '')
    return result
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
   * 读一次控制台密码（向导里用来显示 / 复制）。
   * @returns 密码；还没生成时是空串。
   */
  const readPassword = async (): Promise<string> => {
    const result = await readSnowLumaPassword()
    return result.password || ''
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
   * 改「每次启动 DSH 时自动启动 SnowLuma」：开关立即生效，不跟「保存设置」一起提交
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
   * 改主人号。
   * @param value 新值。
   * @returns 无。
   */
  const setUserQQ = (value: string): void => {
    setDraft((prev) => ({ ...prev, userQQ: value }))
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
    const next: ModuleId = id === 'chat' ? 'chat' : id === 'wizard' ? 'wizard' : 'connect'
    setTab(next)
    try {
      localStorage.setItem('luma.tab', next)
    } catch {
      // 隐私模式下写不进去，不影响本次切换
    }
  }

  const badge = badgeOf(status, dirCheck, dir)
  /** 最近一次 QQ 进程接入的状态（未接入 / 已接入 / 接入失败）。 */
  const attachBadge = status ? attachBadgeOf(status.snowluma.attach) : null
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
            </div>
          </div>
          <div className="luma-hero-side">
            <span className="luma-switch-label">总开关</span>
            <button
              type="button"
              className="luma-switch"
              role="switch"
              aria-checked="true"
              disabled
              title="总开关暂未接入"
            />
          </div>
        </div>

        <div className="luma-layout">
          <aside className="luma-side">
            <NavBar items={MODULES} current={tab} onSelect={selectTab} />
          </aside>

          <div className="luma-main">
            {tab === 'chat' ? (
              <ChatPanel snowlumaRunning={snowlumaRunning} />
            ) : tab === 'wizard' ? (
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
                onFinish={() => selectTab('connect')}
              />
            ) : (
              <ConnectPanel
                status={status}
                draft={draft}
                dirty={dirty}
                busy={busy}
                snowlumaRunning={snowlumaRunning}
                snowlumaStarting={snowlumaStarting}
                attaching={attaching}
                processes={processes}
                processesNote={processesNote}
                webuiPassword={webuiPassword}
                onBotQQ={setBotQQ}
                onUserQQ={setUserQQ}
                onDir={setSnowLumaDir}
                onAutoStart={(value) => void setAutoStart(value)}
                onSave={() => void save()}
                onStartSnowLuma={() => void launchSnowLuma()}
                onAttach={() => void attach()}
                onListProcesses={() => void listProcesses()}
                onShowPassword={() => void togglePassword()}
                onResetPassword={() => void resetPassword()}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
