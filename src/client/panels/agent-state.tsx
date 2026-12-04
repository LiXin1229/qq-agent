// Luma · agent 现场卡片：任务 / 订阅 / 定时 / 活动日志。
// 「agent 调试」（mock）和「agent 管理」（真实 QQ）共用这一份界面。

import * as React from 'react'

import type { AgentEvent, AgentScheduler, AgentStatePayload, AgentSubscription } from '../api'
import { Alert } from '../ui'

/** 活动日志最多展示多少条。 */
const EVENT_LIMIT = 80

/**
 * 把毫秒时间戳格式化成 HH:mm:ss（消息时间用）。
 * @param t 毫秒时间戳。
 * @returns 时:分:秒。
 */
export function formatAt(t: number): string {
  const date = new Date(t)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * 把毫秒时间戳格式化成 yyyy-MM-dd HH:mm（定时时间用）。
 * @param t 毫秒时间戳。
 * @returns 日期与时间。
 */
function formatDateTime(t: number): string {
  const date = new Date(t)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 定时触发条件的一行描述。
 * @param scheduler 定时。
 * @returns 一次性时间点或 cron 表达式。
 */
function schedulerTriggerLabel(scheduler: AgentScheduler): string {
  if (scheduler.trigger.type === 'once') return `一次性 ${formatDateTime(scheduler.trigger.at)}`
  return `cron ${scheduler.trigger.expression}（${scheduler.trigger.timezone}）`
}

/**
 * 把订阅的触发条件压成一行（面板空间有限）。
 * @param subscription agent 订阅。
 * @returns 一行说明。
 */
function triggerLabel(subscription: AgentSubscription): string {
  const trigger = subscription.trigger
  if (trigger.type === 'keyword') {
    return trigger.keywords.length === 0 ? 'keyword · 任意消息' : `keyword · ${trigger.keywords.join(' / ')}`
  }
  if (trigger.type === 'semantic') return `semantic · ${trigger.instruction}`
  return `reply(mid=${trigger.mid}) · ${trigger.instruction}`
}

/**
 * 活动日志类型的中文短标签。
 * @param kind 事件类型。
 * @returns 标签文字。
 */
function eventLabel(kind: AgentEvent['kind']): string {
  switch (kind) {
    case 'message':
      return '消息'
    case 'skip':
      return '跳过'
    case 'wake':
      return '唤醒'
    case 'round':
      return '轮次'
    case 'tool':
      return '工具'
    case 'error':
      return '错误'
    default:
      return '停止'
  }
}

/** agent 现场卡片的参数。 */
export interface AgentStateCardProps {
  /** agent 现场快照；还没回来时是 null。 */
  agent: AgentStatePayload | null
  /** 读取失败的原因。 */
  error?: string
  /** 点「刷新」时触发。 */
  onRefresh: () => void
  /** 卡片下方的说明文字。 */
  description?: string
}

/**
 * agent 现场卡片（任务 / 订阅 / 定时 / 活动日志）。
 * @param props 见 AgentStateCardProps。
 * @returns 现场卡片。
 */
export function AgentStateCard(props: AgentStateCardProps): React.ReactElement {
  const { agent, error, onRefresh, description } = props
  return (
    <div className="luma-card">
      <div className="luma-card-head">
        <h2>agent 现场</h2>
        <span className="luma-inline">
          <span className="luma-log-count">
            {agent === null
              ? '读取中…'
              : `${agent.busy ? '运行中' : '空闲'} · 队列 ${agent.queue} · 任务 ${agent.jobs.length} · 订阅 ${agent.subscriptions.length} · 定时 ${agent.schedulers.length}`}
          </span>
          <button className="luma-btn" disabled={agent === null} onClick={onRefresh}>
            刷新
          </button>
        </span>
      </div>
      <p className="luma-sub">
        {description ?? '任务、订阅与定时由 agent 自己维护；活动日志按时间升序，最多保留最近 200 条。'}
      </p>
      {error ? <Alert tone="warn">{error}</Alert> : null}

      <div className="luma-agent-board">
        <section className="luma-agent-col">
          <h3 className="luma-agent-col-title">任务</h3>
          {agent === null || agent.jobs.length === 0 ? (
            <p className="luma-hint">（暂无任务）</p>
          ) : (
            <ul className="luma-agent-list">
              {agent.jobs.map((job) => (
                <li key={job.id} className="luma-agent-item">
                  <div className="luma-agent-item-head">
                    <span className="luma-mono">{job.id}</span>
                    <span className="luma-msg-tag">{job.state}</span>
                  </div>
                  <div className="luma-agent-item-title">{job.name}</div>
                  {job.abstract ? <div className="luma-agent-item-text">{job.abstract}</div> : null}
                  <div className="luma-agent-item-meta">工具 {job.toolExecutionResults.length} 次</div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="luma-agent-col">
          <h3 className="luma-agent-col-title">订阅</h3>
          {agent === null || agent.subscriptions.length === 0 ? (
            <p className="luma-hint">（暂无订阅）</p>
          ) : (
            <ul className="luma-agent-list">
              {agent.subscriptions.map((subscription) => (
                <li key={subscription.id} className="luma-agent-item">
                  <div className="luma-agent-item-head">
                    <span className="luma-mono">{subscription.id}</span>
                    <span className="luma-msg-tag">{subscription.status}</span>
                    {subscription.once ? <span className="luma-msg-tag">一次</span> : null}
                    {subscription.dshContinue && !subscription.dshContinue.revoked ? (
                      <span className="luma-msg-tag">{subscription.dshContinue.sessionId ? 'DSH 自动续跑' : '等待 DSH 初始化'}</span>
                    ) : null}
                  </div>
                  <div className="luma-agent-item-title">{subscription.title}</div>
                  <div className="luma-agent-item-text">{triggerLabel(subscription)}</div>
                  <div className="luma-agent-item-text">动作：{subscription.triggerAction}</div>
                  <div className="luma-agent-item-meta">
                    监听 {subscription.scope.map((scope) => scope.chatId).join('、')} · 已触发{' '}
                    {subscription.triggeredCount} 次
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="luma-agent-col">
          <h3 className="luma-agent-col-title">定时</h3>
          {agent === null || agent.schedulers.length === 0 ? (
            <p className="luma-hint">（暂无定时）</p>
          ) : (
            <ul className="luma-agent-list">
              {agent.schedulers.map((scheduler) => (
                <li key={scheduler.id} className="luma-agent-item">
                  <div className="luma-agent-item-head">
                    <span className="luma-mono">{scheduler.id}</span>
                    <span className="luma-msg-tag">{scheduler.status}</span>
                  </div>
                  <div className="luma-agent-item-title">{scheduler.title}</div>
                  <div className="luma-agent-item-text">{schedulerTriggerLabel(scheduler)}</div>
                  {scheduler.status === 'paused' && <div className="luma-agent-item-text">已暂停，等待确认关联任务</div>}
                  <div className="luma-agent-item-text">动作：{scheduler.triggerAction}</div>
                  <div className="luma-agent-item-meta">
                    {scheduler.nextRunAt === null ? '无下次' : `下次 ${formatDateTime(scheduler.nextRunAt)}`} · 已触发{' '}
                    {scheduler.runCount} 次
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="luma-agent-log">
        <h3 className="luma-agent-col-title">活动日志</h3>
        {agent === null || agent.events.length === 0 ? (
          <p className="luma-hint">（暂无活动）</p>
        ) : (
          <ol className="luma-agent-log-list">
            {agent.events.slice(-EVENT_LIMIT).map((event) => (
              <li key={event.seq} className="luma-agent-log-line">
                <span className="luma-mono luma-agent-log-time">{formatAt(event.at)}</span>
                <span className="luma-msg-tag">{eventLabel(event.kind)}</span>
                <span className="luma-agent-log-text">{event.text}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}
