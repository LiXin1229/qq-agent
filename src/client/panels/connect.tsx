// Luma · 「连接」模块页：改配置、看连接详情和日志。
// 状态与动作都由 page.tsx 通过 props 传进来；这一层只排布界面。

import * as React from 'react'

import type { ConfigDraft, SnowLumaProcess, StatusPayload } from '../api'
import { DOWNLOAD_PAGE, formatClock } from '../api'
import type { Advice } from '../advice'
import { Alert } from '../ui'

/** 「连接」模块需要的全部输入。 */
export interface ConnectPanelProps {
  /** 宿主返回的最新状态；还没回来时是 null。 */
  status: StatusPayload | null
  /** 状态区的一句话说明（已连接时为空）。 */
  advice: Advice | null
  /** 表单当前内容。 */
  draft: ConfigDraft
  /** 表单和已保存的配置不一致：点「连接 / 重新连接」会先保存。 */
  dirty: boolean
  /** 有请求在飞。 */
  busy: boolean
  /** 刚点了「连接」、还没等到宿主状态：按钮立即显示「正在连接」。 */
  awaiting: boolean
  /** 刚点了「断开」：提示条换成「已手动断开连接」。 */
  manualOff: boolean
  /** 网关已连上（决定「断开」能不能点）。 */
  connected: boolean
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
  /** 改 SnowLuma 目录。 */
  onDir: (value: string) => void
  /** 改「每次启动 DSH 时自动启动 SnowLuma」。 */
  onAutoStart: (value: boolean) => void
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
  /** 连接：有未保存的修改就先落盘再连，否则直接按已保存的配置连。 */
  onConnect: () => void
  /** 断开网关。 */
  onDisconnect: () => void
}

/**
 * 「连接」模块页。
 * @param props 见 ConnectPanelProps。
 * @returns 连接设置 / 连接详情 / 日志三张卡。
 */
export function ConnectPanel(props: ConnectPanelProps): React.ReactElement {
  const {
    status, advice, draft, dirty, busy, awaiting, manualOff, connected,
    snowlumaRunning, snowlumaStarting, attaching, processes, processesNote, webuiPassword,
  } = props
  const [showDetails, setShowDetails] = React.useState(false)
  const [showLogs, setShowLogs] = React.useState(false)
  const logs = React.useMemo(() => (status?.logs ? [...status.logs].reverse() : []), [status?.logs])
  /** 正在连接：刚点过按钮（还没等到宿主状态）或宿主报告 connecting。 */
  const connecting = awaiting || status?.state === 'connecting'
  /** 按钮文字只由连接状态决定：连接 → 正在连接 → 已连接，有未保存修改则变「重新连接」。 */
  const connectText = connecting ? '正在连接' : connected ? (dirty ? '重新连接' : '已连接') : '连接'
  /** 能不能点：忙着 / 连接中不行；已连上且没有未保存修改也不行（没有可做的事）。 */
  const canConnect = !busy && !connecting && (!connected || dirty)
  /** 「启动 SnowLuma」按钮文字：启动中 → 已在运行 → 启动（没有「取消」这一步）。 */
  const startText = snowlumaStarting ? '正在启动' : snowlumaRunning ? '已在运行' : '启动 SnowLuma'
  /** 已经在启动 / 已经在跑就不用再点了。 */
  const canStart = !busy && !snowlumaStarting && !snowlumaRunning
  /** 控制台这一侧的登录状态（登不上就没法注入）。 */
  const webui = status?.snowluma.webui
  /** 「接入」要 SnowLuma 在跑、插件登得上控制台、机器人号填了，而且没在忙。 */
  const canAttach = !busy && !attaching && snowlumaRunning && Boolean(webui?.loggedIn) && Boolean(draft.botQQ)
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
            <input className="luma-input luma-mono" placeholder="用来核对连的是不是它" value={draft.botQQ}
              onChange={(event) => props.onBotQQ(event.target.value)} />
          </label>
          <div className="luma-field">
            <span>接入</span>
            <div className="luma-inline">
              <button className="luma-btn primary" disabled={!canAttach}
                title={!snowlumaRunning ? '先启动 SnowLuma' : webui?.loggedIn ? '只给机器人号注入 SnowLuma，别的号不碰' : '插件登不上 SnowLuma 控制台，先处理密码'}
                onClick={() => props.onAttach()}>
                {attaching ? '正在接入' : '接入机器人号'}
              </button>
              <button className="luma-btn" disabled={busy || !snowlumaRunning} onClick={() => props.onListProcesses()}>
                看看有哪些 QQ 进程
              </button>
            </div>
          </div>
        </div>
        <div className="luma-actions">
          <button className="luma-btn primary" disabled={!canConnect}
            title={connected && dirty ? '先保存修改，再按新配置重连' : dirty ? '先保存修改，再连接' : '按已保存的配置连一次'}
            onClick={() => props.onConnect()}>
            {connectText}
          </button>
          <button className="luma-btn" disabled={busy || !connected} onClick={() => props.onDisconnect()}>断开</button>
        </div>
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
        {snowlumaRunning && webui && !webui.loggedIn ? (
          <>
            <Alert tone="warn">
              {`插件登不上 SnowLuma 控制台：${webui.message || '密码对不上'}。多半是之前手动设过密码。`}
            </Alert>
            <div className="luma-inline" style={{ marginTop: 8 }}>
              <button className="luma-btn" onClick={() => props.onShowPassword()}>{webuiPassword ? '收起密码' : '显示密码'}</button>
              <button className="luma-btn" onClick={() => props.onResetPassword()}>重置为自动密码</button>
              {webuiPassword ? <span className="luma-mono">{webuiPassword}</span> : null}
            </div>
          </>
        ) : null}
        {manualOff ? (
          <Alert tone="idle">已手动断开连接</Alert>
        ) : advice && advice.reason ? (
          <Alert tone={advice.tone === 'idle' ? 'idle' : 'warn'}>
            {advice.reason}
            {advice.download ? (
              <a className="luma-link luma-alert-link" href={status?.downloadPage || DOWNLOAD_PAGE} target="_blank" rel="noreferrer">下载 SnowLuma</a>
            ) : null}
          </Alert>
        ) : null}
      </div>

      <div className="luma-card">
        <button className={`luma-toggle${showDetails ? ' open' : ''}`} onClick={() => setShowDetails((prev) => !prev)}>
          连接详情
        </button>
        {showDetails ? (
          <dl className="luma-rows">
            <dt>WS</dt>
            <dd className="luma-mono">{status?.endpoint.wsUrl || '—'}</dd>
            <dt>HTTP</dt>
            <dd className="luma-mono">{status?.endpoint.httpUrl || '—'}</dd>
            <dt>状态</dt>
            <dd className="luma-mono">{`${status?.state || '—'}${status?.stateDetail ? `（${status.stateDetail}）` : ''}`}</dd>
            <dt>登录</dt>
            <dd className="luma-mono">
              {status?.login ? `${status.login.uin}${status.login.nickname ? `（${status.login.nickname}）` : ''}` : '—'}
            </dd>
            <dt>配置</dt>
            <dd className="luma-mono">{status?.configFile || '—'}</dd>
          </dl>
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
