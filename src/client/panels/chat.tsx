// Luma · 「聊天」模块页（占位）。
// 聊天中枢还没实现：这一页只说明消息将来出现在哪，不做任何读写。

import * as React from 'react'

import { Alert } from '../ui'

/** 「聊天」模块需要的输入。 */
export interface ChatPanelProps {
  /** 网关是否已连上（决定提示哪一步没做）。 */
  connected: boolean
}

/**
 * 「聊天」模块页。
 * @param props 见 ChatPanelProps。
 * @returns 占位说明。
 */
export function ChatPanel({ connected }: ChatPanelProps): React.ReactElement {
  return (
    <div className="luma-card">
      <h2>聊天</h2>
      <p className="luma-sub">每个 QQ 会话会对应一个 DSH 会话，聊天记录留在 DSH 侧，可在侧栏直接查看和插话。</p>
      <Alert tone={connected ? 'idle' : 'warn'}>
        {connected ? 'QQ 已连上。聊天中枢还没做完，这里暂时没有会话和消息。' : 'QQ 还没连上，先去「连接」把网关接通。'}
      </Alert>
    </div>
  )
}
