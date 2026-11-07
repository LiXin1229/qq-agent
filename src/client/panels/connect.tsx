// Luma · 「连接」模块页：SnowLuma 目录、启动、接入机器人号、日志。
// 状态与动作都由 page.tsx 通过 props 传进来；这一层只排布界面。
// 注意：QQ 网关的连接 UI 已移除（等重写这一块之后再放回来）。

import * as React from 'react'

import type { ConfigDraft, SnowLumaProcess, StatusPayload } from '../api'
import { DOWNLOAD_PAGE, formatClock } from '../api'
import { Alert } from '../ui'

/** 「连接」模块需要的全部输入。 */
export interface ConnectPanelProps {
  /** 宿主返回的最新状态；还没回来时是 null。 */
  status: StatusPayload | null
  /** 表单当前内容。 */
  draft: ConfigDraft
  /** 表单和已保存的配置不一致：点「保存设置」才会落盘。 */
  dirty: boolean
  /** 有请求在飞。 */
  busy: boolean
  /** SnowLuma 现在是否在运行（「启动」按钮显示「已在运行」）。 */
  snowlumaRunning: boolean
  /** 刚点了「启动」还没等到宿主状态：按钮立即显示「正在启动」。 */
  snowlumaStarting: boolean
  /** 刚点了「接入机器人号」，还没等到结果。 */
  attaching: boolean
  /** 点「看看有哪些 QQ 进程」拿到的列表（空 = 还没点过）。 */
  processes: SnowLumaProcess[]
  /** 进程列表旁边的一句话（出错原因 / 空列表提示）。 */
  processesNote: string
  /** 点「显示密码」后拿到的控制台密码；空 = 没显示。 */
  webuiPassword: string
  /** 改机器人号。 */
  onBotQQ: (value: string) => void
  /** 改主人号。 */
  onUserQQ: (value: string) => void
  /** 改 SnowLuma 目录。 */
  onDir: (value: string) => void
  /** 改「每次启动 DSH 时自动启动 SnowLuma」。 */
  onAutoStart: (value: boolean) => void
  /** 保存表单里的设置。 */
  onSave: () => void
  /** 启动 SnowLuma（后台运行，不弹窗口）。 */
  onStartSnowLuma: () => void
  /** 只给机器人号注入 SnowLuma。 */
  onAttach: () => void
  /** 读 SnowLuma 看到的 QQ 进程列表。 */
  onListProcesses: () => void
  /** 显示 / 收起控制台密码。 */
  onShowPassword: () => void
  /** 重置控制台密码（之前手动设过、插件登不上时用）。 */
  onResetPassword: () => void
}

/**
 * 「连接」模块页。
 * @param props 见 ConnectPanelProps。
 * @returns 连接设置 / 日志两张卡。
 */
export function ConnectPanel(props: ConnectPanelProps): React.ReactElement {
  const {
    status, draft, dirty, busy, snowlumaRunning, snowlumaStarting,
    attaching, processes, processesNote, webuiPassword,
  } = props
  const [showLogs, setShowLogs] = React.useState(false)
  const logs = React.useMemo(() => (status?.logs ? [...status.logs].reverse() : []), [status?.logs])
  /** 「启动 SnowLuma」按钮文字：启动中 → 已在运行 → 启动（没有「取消」这一步）。 */
  const startText = snowlumaStarting ? '正在启动' : snowlumaRunning ? '已在运行' : '启动 SnowLuma'
  /** 已经在启动 / 已经在跑就不用再点了。 */
  const canStart = !busy && !snowlumaStarting && !snowlumaRunning
  /** 控制台这一侧的登录状态（登不上就没法注入）。 */
  const webui = status?.snowluma.webui
  /** 「接入」要 SnowLuma 在跑、机器人号填了，而且没在忙；登录会在点击时按需进行。 */
  const canAttach = !busy && !attaching && snowlumaRunning && Boolean(draft.botQQ)
  /** 只在「确定登不上」时提示；unknown / stale 不算（点一下就会重新登录）。 */
  const webuiBroken = Boolean(webui && (webui.code === 'unauthorized' || webui.code === 'must-change' || webui.code === 'locked'))
  /** 最近一次接入的结论（面板上的一条时间线）。 */
  const attach = status?.snowluma.attach

  return (
    <>
      <div className="luma-card">
        <h2>连接设置</h2>
        <div className="luma-form">
          <label className="luma-field">
            <span>SnowLuma 目录</span>
            <input className="luma-input luma-mono" placeholder="例如 D:\SnowLuma" value={draft.snowluma.dir}
              onChange={(event) => props.onDir(event.target.value)} />
          </label>
          <div className="luma-field">
            <span>自动启动</span>
            <div className="luma-inline">
              <button type="button" className="luma-switch" role="switch"
                aria-checked={draft.snowluma.autoStart} disabled={busy}
                title="勾选后每次启动 DSH 都会自动启动 SnowLuma"
                onClick={() => props.onAutoStart(!draft.snowluma.autoStart)} />
              <span className="luma-hint">
                {draft.snowluma.autoStart ? '每次启动 DSH 时自动启动' : '启动 DSH 时不会自动启动'}
              </span>
            </div>
          </div>
          <div className="luma-field">
            <span>SnowLuma</span>
            <div className="luma-inline">
              <button className="luma-btn primary" disabled={!canStart}
                title={snowlumaRunning ? 'SnowLuma 正在后台运行' : '在后台启动 SnowLuma（不弹窗口）'}
                onClick={() => props.onStartSnowLuma()}>
                {startText}
              </button>
              {snowlumaRunning ? <span className="luma-hint">后台运行，不弹窗口</span> : null}
            </div>
          </div>
          <label className="luma-field">
            <span>机器人 QQ</span>
            <input className="luma-input luma-mono" placeholder="只给这个号注入 SnowLuma" value={draft.botQQ}
              onChange={(event) => props.onBotQQ(event.target.value)} />
          </label>
          <label className="luma-field">
            <span>用户 QQ</span>
            <input className="luma-input luma-mono" placeholder="用户QQ号，机器人只听该用户的" value={draft.userQQ}
              onChange={(event) => props.onUserQQ(event.target.value)} />
          </label>
          <div className="luma-field">
            <span>接入</span>
            <div className="luma-inline">
              <button className="luma-btn primary" disabled={!canAttach}
                title={!snowlumaRunning ? '先启动 SnowLuma' : '只给机器人号注入 SnowLuma，别的号不碰'}
                onClick={() => props.onAttach()}>
                {attaching ? '正在接入' : '接入机器人号'}
              </button>
              <button className="luma-btn" disabled={busy || !snowlumaRunning} onClick={() => props.onListProcesses()}>
                看看有哪些 QQ 进程
              </button>
            </div>
          </div>
        </div>
        {/* <div className="luma-actions">
          <button className="luma-btn primary" disabled={busy || !dirty}
            title={dirty ? '把目录 / 机器人号存到本机配置' : '没有需要保存的修改'}
            onClick={() => props.onSave()}>
            {dirty ? '保存设置' : '已保存'}
          </button>
        </div> */}
        {status && !status.snowluma.installed && status.snowluma.reason ? (
          <p className="luma-hint" style={{ marginTop: 8, color: 'var(--dsw-alias-state-warn-label)' }}>
            {status.snowluma.reason}
            <a className="luma-link luma-alert-link" href={status.downloadPage || DOWNLOAD_PAGE} target="_blank" rel="noreferrer">下载 SnowLuma</a>
          </p>
        ) : null}
        {attach && attach.at ? (
          <p className="luma-hint" style={{ marginTop: 8, color: attach.ok ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-state-warn-label)' }}>
            {`${formatClock(attach.at)} ${attach.message}`}
          </p>
        ) : null}
        {processes.length ? (
          <ul className="luma-processes luma-mono">
            {processes.map((item) => (
              <li key={item.pid} className={item.uin && item.uin === draft.botQQ ? 'bot' : ''}>
                {`pid ${item.pid} · ${item.name || 'QQ'} · ${item.uin ? `${item.uin}${item.nickname ? `（${item.nickname}）` : ''}` : '认不出登录的号'}`}
                {item.injected ? ' · 已注入' : ''}
                {item.error ? ` · ${item.error}` : ''}
              </li>
            ))}
          </ul>
        ) : null}
        {processesNote ? <p className="luma-hint" style={{ marginTop: 6 }}>{processesNote}</p> : null}
        {snowlumaRunning && webuiBroken && webui ? (
          <>
            <Alert tone="warn">
              {webui.code === 'locked'
                ? `${webui.message}。先别再点，等冷却结束；还不行就重置密码。`
                : `插件登不上 SnowLuma 控制台：${webui.message || '密码对不上'}。多半是之前手动设过密码。`}
            </Alert>
            <div className="luma-inline" style={{ marginTop: 8 }}>
              <button className="luma-btn" onClick={() => props.onShowPassword()}>{webuiPassword ? '收起密码' : '显示密码'}</button>
              <button className="luma-btn" onClick={() => props.onResetPassword()}>重置为自动密码</button>
              {webuiPassword ? <span className="luma-mono">{webuiPassword}</span> : null}
            </div>
          </>
        ) : null}
      </div>

      <div className="luma-card">
        <button className={`luma-toggle${showLogs ? ' open' : ''}`} onClick={() => setShowLogs((prev) => !prev)}>
          {logs.length ? `日志（最近 ${logs.length} 条）` : '日志'}
        </button>
        {showLogs ? (
          logs.length === 0 ? <p className="luma-sub">还没有日志。</p> : (
            <ul className="luma-logs luma-mono">
              {logs.map((entry) => (
                <li key={`${entry.t}-${entry.area}-${entry.text}`} className={`lv-${entry.level}`}>
                  {`${entry.time} [${entry.area}] ${entry.text}`}
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>
    </>
  )
}
