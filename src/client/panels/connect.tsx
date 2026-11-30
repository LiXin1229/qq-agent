// Luma · 「连接」模块页：连接设置的布局。
// 首次配置（SnowLuma 目录 / 助手号 / 进程注入 / 控制台密码）统一交给「设置向导」。
// 「去修改」会进入修改子页（panels/edit.tsx）；其余按钮的交互后续再接。

import * as React from 'react'

import type { ConfigDraft, SnowLumaProcess, StatusPayload } from '../api'
import { Alert, NumberInput, TextInput } from '../ui'
import { useConfirm } from '../components/confirm-dialog'
import { HelpTip } from '../components/help-tip'
import { LogList } from '../components/log-list'
import { PasswordActions } from '../components/password-actions'
import { ToastView, useToast } from '../components/toast'
import { EditPanel } from './edit'
import type { EditMode } from './edit'

/** 「连接」模块需要的全部输入。 */
export interface ConnectPanelProps {
  /** 宿主返回的最新状态；还没回来时是 null。 */
  status: StatusPayload | null
  /** 表单当前内容；这一页只用到 userQQ 和 autoStart。 */
  draft: ConfigDraft
  /** 有请求在飞。 */
  busy: boolean
  /** SnowLuma 现在是否在运行（按钮显示「已在运行」）。 */
  snowlumaRunning: boolean
  /** 刚点了「启动」还没等到宿主状态：按钮立即显示「正在启动」。 */
  snowlumaStarting: boolean
  /** 刚点了「接入」，还没等到结果。 */
  attaching: boolean
  /** 改管理员号。 */
  onUserQQ: (value: string) => void
  /** 管理员号失焦时保存；失败时返回原因。 */
  onUserQQCommit: () => Promise<{ ok: boolean; message?: string }>
  /** 改「每次启动 DSH 时自动启动 SnowLuma」；失败时返回原因。 */
  onAutoStart: (value: boolean) => Promise<{ ok: boolean; message?: string }>
  /** 改「每次启动 DSH 时自动接入助手 QQ 号」；失败时返回原因。 */
  onAutoAttach: (value: boolean) => Promise<{ ok: boolean; message?: string }>
  /** 启动 SnowLuma（后台运行，不弹窗口）；失败时返回原因。 */
  onStartSnowLuma: () => Promise<{ ok: boolean; message: string }>
  /** 用已保存的助手号接入；失败时返回原因。 */
  onAttach: () => Promise<{ ok: boolean; message: string }>
  /** 读一次控制台密码。 */
  onReadPassword: () => Promise<string>
  /** 重置控制台密码（会重启 SnowLuma，助理号需要重新接入）。 */
  onResetPassword: () => Promise<{ ok: boolean; message: string }>
  /** 让助手号给管理员号发一条自测消息；失败时返回原因。 */
  onTestSend: () => Promise<{ ok: boolean; message: string }>
  /** 在系统文件管理器里打开日志文件夹；失败时返回原因。 */
  onOpenLogsDir: () => Promise<{ ok: boolean; message: string }>
  /** 改 SnowLuma 目录（修改子页用）。 */
  onDir: (value: string) => void
  /** 保存当前配置（修改子页用）。 */
  onSave: () => Promise<boolean>
  /** 立刻刷新宿主状态（修改子页用）。 */
  onRefresh: () => void
  /** 读 QQ 进程列表（修改子页用）。 */
  onListProcesses: () => Promise<{ ok: boolean; message?: string; list: SnowLumaProcess[] }>
  /** 把某一行的 uin 存成助手号并注入（修改子页用）。 */
  onAttachProcess: (pid: number, uin: string) => Promise<{ ok: boolean; message: string }>
  /** 撤销某个进程的注入（修改子页用）。 */
  onUnload: (pid?: number) => Promise<{ ok: boolean; message: string }>
}

/**
 * 「连接」模块页。
 * @param props 见 ConnectPanelProps。
 * @returns 连接设置与日志两张卡。
 */
export function ConnectPanel(props: ConnectPanelProps): React.ReactElement {
  const { status, draft, onUserQQ } = props
  /** 日志按时间正序展示（老的在上，新的在下）。 */
  const logs = status?.logs ?? []
  /** 已保存的助手号（只读展示）。 */
  const botQQ = status?.botQQ || ''
  /** 正在修改哪一块；null = 显示控制台本体。 */
  const [editing, setEditing] = React.useState<EditMode | null>(null)
  /** 正在重置控制台密码。 */
  const [resetting, setResetting] = React.useState(false)
  /** 正在保存「自动启动」开关。 */
  const [savingAutoStart, setSavingAutoStart] = React.useState(false)
  /** 正在保存「自动接入」开关。 */
  const [savingAutoAttach, setSavingAutoAttach] = React.useState(false)
  /** 管理员号失焦保存失败时的提示；空串 = 没有错误。 */
  const [userQQError, setUserQQError] = React.useState('')
  /** 正在发送自测消息。 */
  const [testing, setTesting] = React.useState(false)
  /** 密码版本：重置后 +1，让正在显示的密码重新读取。 */
  const [passwordVersion, setPasswordVersion] = React.useState(0)
  const { toast, showToast, dismissToast } = useToast()
  const { confirm, dialog: confirmDialog } = useConfirm()
  /** 最近一次接入成功，且 SnowLuma 还在运行（停掉后旧结论不能算数）。 */
  const attached = props.snowlumaRunning && status?.snowluma.attach.ok === true

  /**
   * 管理员号的即时校验：进入页面就算一次，不等失焦。
   * 空值不算错（等于还没配置）；非空时要求 5~11 位数字且不能和助手号相同。
   * @returns 提示文案；空串 = 没问题。
   */
  const userQQWarn = React.useMemo(() => {
    const value = draft.userQQ.trim()
    if (!value) return ''
    if (!/^\d{5,11}$/.test(value)) return '管理员 QQ 号需为 5~11 位数字'
    if (botQQ && value === botQQ) return '管理员 QQ 号不能和助手号相同'
    return ''
  }, [draft.userQQ, botQQ])

  /**
   * 点「启动 SnowLuma」：交给宿主在后台拉起，失败时弹一条提示。
   * @returns 无。
   */
  const doStart = async (): Promise<void> => {
    const result = await props.onStartSnowLuma()
    if (!result.ok) showToast(result.message || '启动 SnowLuma 失败', true)
  }

  /**
   * 点「接入助手 QQ 号」：用已保存的助手号接入，失败时弹一条提示。
   * @returns 无。
   */
  const doAttach = async (): Promise<void> => {
    const result = await props.onAttach()
    if (!result.ok) showToast(result.message || '接入助手 QQ 号失败', true)
  }

  /**
   * 管理员号失焦：交给 page 保存，失败提示留在输入框下方。
   * @returns 无。
   */
  const doCommitUserQQ = async (): Promise<void> => {
    const result = await props.onUserQQCommit()
    setUserQQError(result.ok ? '' : result.message || '保存管理员 QQ 号失败')
  }

  /**
   * 拨「自动启动」开关：page 先乐观更新，失败会回滚，这里只补一条提示。
   * @param value 目标值。
   * @returns 无。
   */
  const doAutoStart = async (value: boolean): Promise<void> => {
    setSavingAutoStart(true)
    const result = await props.onAutoStart(value)
    setSavingAutoStart(false)
    if (!result.ok) showToast(result.message || '保存自动启动设置失败', true)
  }

  /**
   * 拨「自动接入」开关：page 先乐观更新，失败会回滚，这里只补一条提示。
   * @param value 目标值。
   * @returns 无。
   */
  const doAutoAttach = async (value: boolean): Promise<void> => {
    setSavingAutoAttach(true)
    const result = await props.onAutoAttach(value)
    setSavingAutoAttach(false)
    if (!result.ok) showToast(result.message || '保存自动接入设置失败', true)
  }

  /**
   * 点「重置密码」：确认后交给宿主（会重启 SnowLuma），期间按钮显示「正在重置」。
   * @returns 无。
   */
  const doResetPassword = async (): Promise<void> => {
    // 重置会无条件重启 SnowLuma，先让用户确认一次
    const ok = await confirm({
      title: '重置控制台密码？',
      message: '重置会重启 SnowLuma，助理号需要重新接入，确定继续？',
      confirmText: '重置',
    })
    if (!ok) return
    setResetting(true)
    const result = await props.onResetPassword()
    setResetting(false)
    // 重置在失败时也可能已经落盘了新密码，所以不管成败都让密码区重新读一次
    setPasswordVersion((prev) => prev + 1)
    showToast(result.message || (result.ok ? '控制台密码已重置' : '重置密码失败'), !result.ok)
  }

  /**
   * 点「发送自测消息」：先校验两个号，再让助手号给管理员号发一条。
   * @returns 无。
   */
  const doTestSend = async (): Promise<void> => {
    if (!botQQ) {
      showToast('还没接入助手号，先接入再自测', true)
      return
    }
    if (!draft.userQQ.trim()) {
      showToast('先填管理员 QQ 号', true)
      return
    }
    if (userQQWarn) {
      showToast(userQQWarn, true)
      return
    }
    setTesting(true)
    const result = await props.onTestSend()
    setTesting(false)
    showToast(result.message || (result.ok ? '自测消息已发出' : '自测消息没发出去'), !result.ok)
  }

  /**
   * 点「打开日志文件夹」：交给宿主拉起系统文件管理器，成功和失败都弹一条提示（成功时带路径）。
   * @returns 无。
   */
  const doOpenLogsDir = async (): Promise<void> => {
    const result = await props.onOpenLogsDir()
    showToast(result.ok ? result.message || '已打开日志文件夹' : result.message || '打不开日志文件夹', !result.ok)
  }

  // 「去修改」进入后，控制台内容整块换成修改子页
  if (editing) {
    return (
      <EditPanel
        mode={editing}
        status={props.status}
        draft={props.draft}
        onDir={props.onDir}
        onSave={props.onSave}
        onRefresh={props.onRefresh}
        onListProcesses={props.onListProcesses}
        onAttachProcess={props.onAttachProcess}
        onUnload={props.onUnload}
        onBack={() => setEditing(null)}
      />
    )
  }

  return (
    <>
      <div className="luma-card">
        <h2>SnowLuma 管理</h2>
        <div className="luma-form">
          <div className="luma-field">
            <span>SnowLuma 目录</span>
            <div className="luma-inline">
              <TextInput
                readOnly
                value={status?.snowluma.dir || ''}
                placeholder="D:\software\snowluma"
                onClick={() => setEditing('dir')}
              />
            </div>
          </div>
          <div className="luma-inline" style={{ gap: 20 }}>
            <button
              className="luma-btn primary"
              disabled={props.snowlumaRunning || props.snowlumaStarting}
              onClick={() => void doStart()}
            >
              {props.snowlumaRunning ? '已在运行' : props.snowlumaStarting ? '正在启动' : '启动 SnowLuma'}
            </button>
            <div className="luma-check">
              <span>
                自动启动
                <HelpTip style={{ marginLeft: 4 }}>重启 DSH 后，自动尝试启动 SnowLuma</HelpTip>
              </span>
              <button
                type="button"
                className="luma-switch sm"
                role="switch"
                aria-checked={draft.snowluma.autoStart}
                disabled={savingAutoStart || props.busy}
                onClick={() => void doAutoStart(!draft.snowluma.autoStart)}
              />
            </div>
          </div>
          <div className="luma-inline" style={{ gap: 20 }}>
            <button
              className="luma-btn"
              disabled={resetting || props.snowlumaStarting}
              onClick={() => void doResetPassword()}
            >
              {resetting ? '正在重置' : '重置密码'}
              <HelpTip style={{ marginLeft: 4 }}>
                <div>重置 SnowLuma 控制台密码，由插件管理</div>
                <div>启动 SnowLuma 显示密码错误时进行重置</div>
              </HelpTip>
            </button>
            <PasswordActions
              onRead={props.onReadPassword}
              notify={showToast}
              showTip={false}
              refreshKey={passwordVersion}
            />
          </div>
        </div>
      </div>

      <div className="luma-card">
        <h2>QQ 号管理</h2>
        <div className="luma-form">
          <label className="luma-field">
            <span>
              管理员 QQ 号<HelpTip>必须和助手号不同。管理员号是唯一能指挥助手的人。</HelpTip>
            </span>
            <NumberInput
              value={draft.userQQ}
              onChange={(value) => {
                setUserQQError('')
                onUserQQ(value)
              }}
              onBlur={() => void doCommitUserQQ()}
              placeholder="管理员QQ号"
            />
          </label>
          {userQQError || userQQWarn ? <Alert tone="warn">{userQQError || userQQWarn}</Alert> : null}
          <div className="luma-field">
            <span>
              助手 QQ 号<HelpTip>插件可以收到助手 QQ 号的所有消息并且操作部分功能</HelpTip>
            </span>
            <div className="luma-inline">
              <NumberInput readOnly value={botQQ} placeholder="助手QQ号" onClick={() => setEditing('bot')} />
            </div>
          </div>
          <div className="luma-inline" style={{ gap: 20 }}>
            <button
              className="luma-btn primary"
              disabled={props.attaching || attached || props.snowlumaStarting}
              onClick={() => void doAttach()}
            >
              {props.attaching ? '接入中' : attached ? '已接入' : '接入助手 QQ 号'}
            </button>
            <div className="luma-check">
              <span>
                自动接入
                {draft.snowluma.autoStart ? (
                  <HelpTip style={{ marginLeft: 4 }}>
                    重启 DSH 后，自动尝试接入助手 QQ 号
                    <ul className="luma-tip-list">
                      <li>需要手动打开 QQ 客户端</li>
                    </ul>
                  </HelpTip>
                ) : (
                  <HelpTip style={{ marginLeft: 4 }}>需要先开启「自动启动」</HelpTip>
                )}
              </span>
              <button
                type="button"
                className="luma-switch sm"
                role="switch"
                aria-checked={draft.autoAttach}
                disabled={!draft.snowluma.autoStart || savingAutoAttach || props.busy}
                onClick={() => void doAutoAttach(!draft.autoAttach)}
              />
            </div>
          </div>
          <div className="luma-inline">
            <button className="luma-btn" disabled={testing} onClick={() => void doTestSend()}>
              {testing ? '正在发送' : '发送自测消息'}
              <HelpTip style={{ marginLeft: 4 }}>用助手号给管理员号发一条消息，确认消息能正常收到</HelpTip>
            </button>
          </div>
        </div>
      </div>

      <div className="luma-card">
        <div className="luma-card-head">
          <h2>
            日志
            {logs.length ? <span className="luma-log-count">最近 {logs.length} 条</span> : null}
          </h2>
          <button className="luma-btn" onClick={() => void doOpenLogsDir()}>
            打开日志文件夹
          </button>
        </div>
        <LogList logs={logs} />
      </div>

      {confirmDialog}
      <ToastView toast={toast} onDone={dismissToast} />
    </>
  )
}
