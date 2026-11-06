// Luma · 「连接」模块页：改配置、看连接详情和日志。
// 状态与动作都由 page.tsx 通过 props 传进来；这一层只排布界面。

import * as React from 'react'

import type { ConfigDraft, StatusPayload } from '../api'
import { DOWNLOAD_PAGE } from '../api'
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
  /** 表单和已保存的配置不一致。 */
  dirty: boolean
  /** 有请求在飞。 */
  busy: boolean
  /** 保存 / 操作后的短提示。 */
  notice: string
  /** 网关已连上（决定「断开」能不能点）。 */
  connected: boolean
  /** 改机器人号。 */
  onBotQQ: (value: string) => void
  /** 改 SnowLuma 目录。 */
  onDir: (value: string) => void
  /** 保存并连接。 */
  onSave: () => void
  /** 断开网关。 */
  onDisconnect: () => void
}

/**
 * 「连接」模块页。
 * @param props 见 ConnectPanelProps。
 * @returns 连接设置 / 连接详情 / 日志三张卡。
 */
export function ConnectPanel(props: ConnectPanelProps): React.ReactElement {
  const { status, advice, draft, dirty, busy, notice, connected } = props
  const [showDetails, setShowDetails] = React.useState(false)
  const [showLogs, setShowLogs] = React.useState(false)
  const logs = React.useMemo(() => (status?.logs ? [...status.logs].reverse() : []), [status?.logs])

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
          <label className="luma-field">
            <span>机器人 QQ</span>
            <input className="luma-input luma-mono" placeholder="用来核对连的是不是它" value={draft.botQQ}
              onChange={(event) => props.onBotQQ(event.target.value)} />
          </label>
        </div>
        <div className="luma-actions">
          <button className="luma-btn primary" disabled={busy || !dirty} onClick={() => props.onSave()}>保存并连接</button>
          {dirty ? <span className="luma-dirty">有未保存的修改</span> : null}
          {notice ? <span className="luma-stamp">{notice}</span> : null}
        </div>
        {advice && advice.reason ? <Alert tone={advice.tone === 'idle' ? 'idle' : 'warn'}>{advice.reason}</Alert> : null}
        <div className="luma-foot">
          <a className="luma-link" href={status?.downloadPage || DOWNLOAD_PAGE} target="_blank" rel="noreferrer">下载 SnowLuma</a>
        </div>
      </div>

      <div className="luma-card">
        <button className={`luma-toggle${showDetails ? ' open' : ''}`} onClick={() => setShowDetails((prev) => !prev)}>
          连接详情
        </button>
        {showDetails ? (
          <>
            <dl className="luma-rows">
              <dt>WS</dt>
              <dd className="luma-mono">{status?.endpoint.wsUrl || '—'}</dd>
              <dt>HTTP</dt>
              <dd className="luma-mono">{status?.endpoint.httpUrl || '—'}</dd>
              <dt>配置</dt>
              <dd className="luma-mono">{status?.configFile || '—'}</dd>
            </dl>
            <div className="luma-actions">
              <button className="luma-btn" disabled={busy || !connected} onClick={() => props.onDisconnect()}>断开</button>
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
