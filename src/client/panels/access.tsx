// Luma · 「会话权限」模块页：读写开关、历史回补进度、缺口查看、按会话清除。
//
// 数据全来自感知层接口（/access、/backfill、/gaps、/feed/:chatId），本页每 2 秒轮询一次；
// 清除属于不可恢复动作：前端做一次输入会话 id 的二次确认，后端仍会独立留痕（audit）。

import * as React from 'react'

import { clearChatFeed, fetchAccess, fetchBackfill, fetchGaps, setChatAccess } from '../api'
import type { AccessEntry, AccessPayload, BackfillPayload, GapItem } from '../api'
import { Alert } from '../ui'
import { ToastView, useToast } from '../components/toast'

/**
 * 把毫秒时间戳格式化成 MM-DD HH:mm（授予 / 撤销 / 缺口时间用）。
 * @param t 毫秒时间戳。
 * @returns 展示文本；没时间返回空串。
 */
function formatMoment(t: number | null | undefined): string {
  if (!t) return ''
  const date = new Date(t)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 把权限记录压成一行「授予 / 撤销」历史，没有记录返回「暂无记录」。
 * @param entry 权限记录。
 * @returns 展示文本。
 */
function describePerms(entry: AccessEntry): string {
  const parts: string[] = []
  if (entry.readGrantedAt) parts.push(`读 ${formatMoment(entry.readGrantedAt)} 授予`)
  if (entry.revokedReadAt) parts.push(`读 ${formatMoment(entry.revokedReadAt)} 撤销`)
  if (entry.writeGrantedAt) parts.push(`写 ${formatMoment(entry.writeGrantedAt)} 授予`)
  if (entry.revokedWriteAt) parts.push(`写 ${formatMoment(entry.revokedWriteAt)} 撤销`)
  return parts.length > 0 ? parts.join(' · ') : '暂无记录'
}

/**
 * 会话 id 的类型标签。
 * @param chatId 会话 id。
 * @returns 群聊 / 私聊 / 会话。
 */
function kindOf(chatId: string): string {
  if (chatId.startsWith('group:')) return '群聊'
  if (chatId.startsWith('private:')) return '私聊'
  return '会话'
}

/**
 * 「会话权限」模块页。
 * @returns 回补进度、权限列表与缺口三张卡。
 */
export function AccessPanel(): React.ReactElement {
  /** 权限列表；还没回来时是 null。 */
  const [access, setAccess] = React.useState<AccessPayload | null>(null)
  /** 回补进度快照。 */
  const [backfill, setBackfill] = React.useState<BackfillPayload | null>(null)
  /** 缺口列表。 */
  const [gaps, setGaps] = React.useState<GapItem[]>([])
  /** 新增会话的输入框。 */
  const [newChat, setNewChat] = React.useState('')
  /** 正在改哪个会话（禁用它那一行的按钮）。 */
  const [busyChat, setBusyChat] = React.useState('')
  const { toast, showToast, dismissToast } = useToast()

  /**
   * 拉一次权限 / 进度 / 缺口（轮询用）。
   * @returns 无。
   */
  const load = React.useCallback(async (): Promise<void> => {
    const [accessResult, backfillResult, gapsResult] = await Promise.all([fetchAccess(), fetchBackfill(), fetchGaps()])
    // 失败也写进去：卡片里能显示「没读到权限」的原因，而不是一直空着
    setAccess(accessResult)
    if (backfillResult.ok) setBackfill(backfillResult)
    if (gapsResult.ok) setGaps(gapsResult.gaps)
  }, [])

  React.useEffect(() => {
    void load()
    const timer = window.setInterval(() => {
      void load()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [load])

  /**
   * 拨某一格的读 / 写开关。
   * @param chatId 会话 id。
   * @param field 改哪个开关。
   * @param value 目标值。
   * @returns 无。
   */
  const toggle = async (chatId: string, field: 'read' | 'write', value: boolean): Promise<void> => {
    setBusyChat(chatId)
    const patch = field === 'read' ? { read: value } : { write: value }
    const result = await setChatAccess(chatId, patch)
    setBusyChat('')
    if (!result.ok) {
      showToast(result.message || '修改会话权限失败', true)
      return
    }
    if (field === 'read' && value && result.backfillStarted) {
      showToast(`已开启 ${chatId} 的读权限，正在回补历史`)
    }
    await load()
  }

  /**
   * 输入会话 id 后开读权限（新会话的第一道门槛）。
   * @returns 无。
   */
  const addChat = async (): Promise<void> => {
    const chatId = newChat.trim()
    if (!/^(group|private):\d{1,12}$/.test(chatId)) {
      showToast('会话 id 形如 group:123456 或 private:10001', true)
      return
    }
    setBusyChat(chatId)
    const result = await setChatAccess(chatId, { read: true })
    setBusyChat('')
    if (!result.ok) {
      showToast(result.message || '开启读权限失败', true)
      return
    }
    setNewChat('')
    showToast(result.backfillStarted ? `已开启 ${chatId} 的读权限，正在回补历史` : `已开启 ${chatId} 的读权限`)
    await load()
  }

  /**
   * 按会话清除：先让主人输入会话 id 确认，再删消息 / 游标 / 缺口。
   * @param chatId 会话 id。
   * @returns 无。
   */
  const removeChat = async (chatId: string): Promise<void> => {
    const answer = window.prompt(`清除会永久删掉 ${chatId} 的消息、游标和缺口，不可恢复。\n请输入会话 id 确认：`)
    if (answer === null) return
    if (answer.trim() !== chatId) {
      showToast('输入的会话 id 不一致，已取消', true)
      return
    }
    setBusyChat(chatId)
    const result = await clearChatFeed(chatId)
    setBusyChat('')
    if (!result.ok) {
      showToast(result.message || '清除会话数据失败', true)
      return
    }
    showToast(`已清除 ${chatId}：消息 ${result.removed} 条`)
    await load()
  }

  const chats = access?.chats ?? []
  const owner = access?.owner ?? ''
  const current = backfill?.current ?? null
  const percent = current && current.total > 0 ? Math.min(100, Math.round((current.done / current.total) * 100)) : 0

  return (
    <>
      <div className="luma-card">
        <div className="luma-card-head">
          <h2>历史回补</h2>
          <span className="luma-log-count">
            {backfill === null ? '读取中' : backfill.current ? '同步中' : backfill.pending > 0 ? '排队中' : '空闲'}
          </span>
        </div>
        {current ? (
          <>
            <p className="luma-sub">
              正在同步历史：{current.done}/{current.total}（{percent}%）· {current.chatId}
            </p>
            <div
              className="luma-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={current.total}
              aria-valuenow={current.done}
            >
              <div className="luma-progress-fill" style={{ width: `${percent}%` }} />
            </div>
          </>
        ) : (
          <p className="luma-sub">没有正在进行的回补。</p>
        )}
        {backfill && backfill.pending > 0 ? (
          <p className="luma-hint">还有 {backfill.pending} 个会话在队列里。</p>
        ) : null}
        {backfill?.last ? (
          <p className="luma-hint">
            上次同步：{backfill.last.chatId} · {formatMoment(backfill.last.at)}
          </p>
        ) : null}
      </div>

      <div className="luma-card">
        <h2>会话权限</h2>
        <p className="luma-sub">
          读权限决定消息能不能入库（打开后会从网关回补历史）；写权限决定助手能不能往这个会话发消息。改开关立即生效。
        </p>
        <div className="luma-inline luma-add-chat">
          <input
            className="luma-input luma-mono"
            placeholder="group:123456 或 private:10001"
            aria-label="要开启读权限的会话 id"
            value={newChat}
            onChange={(event) => setNewChat(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void addChat()
            }}
          />
          <button className="luma-btn primary" disabled={busyChat !== ''} onClick={() => void addChat()}>
            开启读权限
          </button>
        </div>
        {access && access.ok === false ? <Alert tone="warn">{access.message || '读取会话权限失败'}</Alert> : null}
        <ul className="luma-perm-list">
          {owner ? (
            <li className="luma-perm-row">
              <div className="luma-perm-name">
                <span className="luma-perm-id luma-mono">{owner}</span>
                <span className="luma-perm-meta">主人私聊 · 恒为读写，不可关闭</span>
              </div>
              <span className="luma-perm-switch">
                读
                <button type="button" className="luma-switch sm" role="switch" aria-checked="true" disabled />
              </span>
              <span className="luma-perm-switch">
                写
                <button type="button" className="luma-switch sm" role="switch" aria-checked="true" disabled />
              </span>
              <span />
            </li>
          ) : null}
          {chats.map((entry) => (
            <li key={entry.chatId} className="luma-perm-row">
              <div className="luma-perm-name">
                <span className="luma-perm-id luma-mono">{entry.chatId}</span>
                <span className="luma-perm-meta">
                  {kindOf(entry.chatId)} · {describePerms(entry)}
                </span>
              </div>
              <span className="luma-perm-switch">
                读
                <button
                  type="button"
                  className="luma-switch sm"
                  role="switch"
                  aria-checked={entry.read}
                  aria-label={`${entry.chatId} 读权限`}
                  disabled={busyChat === entry.chatId}
                  onClick={() => void toggle(entry.chatId, 'read', !entry.read)}
                />
              </span>
              <span className="luma-perm-switch">
                写
                <button
                  type="button"
                  className="luma-switch sm"
                  role="switch"
                  aria-checked={entry.write}
                  aria-label={`${entry.chatId} 写权限`}
                  disabled={busyChat === entry.chatId}
                  onClick={() => void toggle(entry.chatId, 'write', !entry.write)}
                />
              </span>
              <button
                className="luma-btn"
                disabled={busyChat === entry.chatId}
                onClick={() => void removeChat(entry.chatId)}
              >
                清除
              </button>
            </li>
          ))}
        </ul>
        {access && chats.length === 0 ? <p className="luma-hint">还没有授权任何会话。</p> : null}
      </div>

      <div className="luma-card">
        <div className="luma-card-head">
          <h2>缺口</h2>
          <span className="luma-log-count">{gaps.length > 0 ? `${gaps.length} 条` : '无'}</span>
        </div>
        <p className="luma-sub">回补翻到头或超上限时记在这里，用来回答「为什么更早的消息没有了」。</p>
        {gaps.length > 0 ? (
          <ul className="luma-gaps luma-mono">
            {gaps.map((gap, index) => (
              <li key={`${gap.chatId}-${gap.at}-${index}`}>
                <span className="luma-gap-id">{gap.chatId}</span>
                <span>{gap.reason}</span>
                <span className="luma-gap-at">
                  {formatMoment(gap.at)}
                  {gap.fromMid ? ` · 起点 ${gap.fromMid}` : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="luma-hint">没有缺口。</p>
        )}
      </div>

      <ToastView toast={toast} onDone={dismissToast} />
    </>
  )
}
