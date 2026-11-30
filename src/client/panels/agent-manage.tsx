// Luma · 「agent 管理」模块页：展示真实 QQ 接入的 agent 现场。
// 数据来自宿主 /agent/live（真实 agent 运行时快照），每 2 秒轮询一次。

import * as React from 'react'

import { fetchLiveAgentState } from '../api'
import type { AgentStatePayload } from '../api'
import { AgentStateCard } from './agent-state'

/**
 * 「agent 管理」模块页。
 * @returns 真实 QQ agent 的现场卡片。
 */
export function AgentManagePanel(): React.ReactElement {
  /** 真实 agent 现场快照；还没回来时是 null。 */
  const [agent, setAgent] = React.useState<AgentStatePayload | null>(null)
  /** 读真实 agent 现场失败的原因。 */
  const [agentError, setAgentError] = React.useState('')

  /**
   * 拉一次真实 agent 现场快照（轮询用）。
   * @returns 无。
   */
  const loadAgent = React.useCallback(async (): Promise<void> => {
    const result = await fetchLiveAgentState()
    if (!result.ok) {
      setAgentError(result.message || '读取真实 agent 状态失败')
      return
    }
    setAgentError('')
    setAgent(result)
  }, [])

  React.useEffect(() => {
    void loadAgent()
    const timer = window.setInterval(() => {
      void loadAgent()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [loadAgent])

  return (
    <AgentStateCard
      agent={agent}
      error={agentError}
      onRefresh={() => void loadAgent()}
      description="来自真实 QQ 接入的 agent：任务、订阅与定时由它自己维护；活动日志按时间升序，最多保留最近 200 条。"
    />
  )
}
