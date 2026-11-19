// Luma · 「消息调试」模块页：查看每个已开读权限会话的本地聊天记录（开发排查用）。
//
// 左侧列出可读会话（主人私聊 + /access 里 read=true 的群聊 / 私聊），右侧展示该会话最近 200 条 feed 记录；
// 权限列表与消息都每 2 秒轮询一次。字段按调试需要全量展示（来源 / mid / seq / 消息段等），只读不改数据。

import * as React from 'react'

import { fetchAccess, fetchMessages } from '../api'
import type { AccessPayload, FeedMessage } from '../api'
import { Alert } from '../ui'

/** 每次读取的消息条数（与后端默认值一致）。 */
const LIMIT = 200

/** 距离底部多少像素内算「贴在底部」：轮询到新消息时继续跟随。 */
const STICK_PX = 32

/**
 * 把毫秒时间戳格式化成 MM-DD HH:mm:ss（消息时间用）。
 * @param t 毫秒时间戳。
 * @returns 展示文本。
 */
function formatAt(t: number): string {
  const date = new Date(t)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * 会话 id 的类型标签。
 * @param chatId 会话 id。
 * @returns 群聊 / 私聊 / 会话。
 */
function kindLabel(chatId: string): string {
  if (chatId.startsWith('group:')) return '群聊'
  if (chatId.startsWith('private:')) return '私聊'
  return '会话'
}

/**
 * 「消息调试」模块页。
 * @returns 会话列表与当前会话的消息记录。
 */
export function MessagesPanel(): React.ReactElement {
  /** 会话权限快照；还没回来时是 null。 */
  const [access, setAccess] = React.useState<AccessPayload | null>(null)
  /** 读权限列表失败的原因。 */
  const [accessError, setAccessError] = React.useState('')
  /** 当前选中的会话 id；空串表示还没选（或没有可读会话）。 */
  const [selected, setSelected] = React.useState('')
  /** 当前会话的消息（按时间升序）。 */
  const [messages, setMessages] = React.useState<FeedMessage[]>([])
  /** 读消息失败的原因。 */
  const [messageError, setMessageError] = React.useState('')
  /** 消息列表容器，用来跟随滚动到底部。 */
  const listRef = React.useRef<HTMLDivElement | null>(null)
  /** 当前选中的会话：异步结果回来时用来丢弃过期请求。 */
  const activeRef = React.useRef('')
  /** 是否跟随到底部（用户往上翻时不强行滚动）。 */
  const stickRef = React.useRef(true)

  /**
   * 拉一次会话权限（轮询用）。
   * @returns 无。
   */
  const loadAccess = React.useCallback(async (): Promise<void> => {
    const result = await fetchAccess()
    if (!result.ok) {
      setAccessError(result.message || '读取会话权限失败')
      return
    }
    setAccessError('')
    setAccess(result)
  }, [])

  React.useEffect(() => {
    void loadAccess()
    const timer = window.setInterval(() => {
      void loadAccess()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [loadAccess])

  /** 主人私聊 id：恒读写、不在 chats 里，需要单独合并进列表。 */
  const owner = access?.owner ?? ''
  /** 只保留已开读权限的会话（主人私聊 + 群聊 + 私聊）。 */
  const chats = React.useMemo(() => {
    const list = (access?.chats ?? []).filter((entry) => entry.read)
    if (owner === '') return list
    return [
      {
        chatId: owner,
        read: true,
        write: true,
        readGrantedAt: null,
        writeGrantedAt: null,
        revokedReadAt: null,
        revokedWriteAt: null,
      },
      ...list,
    ]
  }, [access, owner])
  /** 会话 id 串：只在集合变化时重新校验选中项，避免每轮轮询都触发。 */
  const chatIds = chats.map((entry) => entry.chatId).join('\n')

  // 授权集合变化（授予 / 撤销读权限）后，保证选中项仍然存在
  React.useEffect(() => {
    const ids = chatIds === '' ? [] : chatIds.split('\n')
    setSelected((prev) => (ids.includes(prev) ? prev : (ids[0] ?? '')))
  }, [chatIds])

  /**
   * 拉一次某个会话的消息。
   * @param chatId 会话 id。
   * @returns 无。
   */
  const loadMessages = React.useCallback(async (chatId: string): Promise<void> => {
    const result = await fetchMessages(chatId, LIMIT)
    // 期间切了会话：这份结果是过期的，丢掉
    if (chatId !== activeRef.current) return
    if (!result.ok) {
      setMessageError(result.message || '读取消息失败')
      return
    }
    setMessageError('')
    setMessages(result.messages ?? [])
  }, [])

  React.useEffect(() => {
    activeRef.current = selected
    stickRef.current = true
    setMessages([])
    setMessageError('')
    if (selected === '') return undefined
    void loadMessages(selected)
    const timer = window.setInterval(() => {
      void loadMessages(selected)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [selected, loadMessages])

  // 新消息进来时，只有原本就贴在底部才跟着滚，用户往上翻时不打扰
  React.useEffect(() => {
    const el = listRef.current
    if (el && stickRef.current) el.scrollTop = el.scrollHeight
  }, [messages])

  /**
   * 记录用户是否滚到了底部附近。
   * @param event 滚动事件。
   * @returns 无。
   */
  const onScroll = (event: React.UIEvent<HTMLDivElement>): void => {
    const el = event.currentTarget
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX
  }

  return (
    <>
      <div className="luma-card">
        <div className="luma-card-head">
          <h2>消息调试</h2>
          <span className="luma-log-count">{chats.length > 0 ? `${chats.length} 个会话` : '无会话'}</span>
        </div>
        <p className="luma-sub">
          展示可读会话（主人私聊 / 群聊 / 私聊）的本地消息记录，每 2 秒刷新；只读，不会改动任何数据。
        </p>
        {accessError ? <Alert tone="warn">{accessError}</Alert> : null}
        {access === null ? <p className="luma-hint">正在读取会话权限…</p> : null}
        {access !== null && chats.length === 0 ? (
          <p className="luma-hint">还没有已开启读权限的会话，先去「会话权限」打开读开关。</p>
        ) : null}
      </div>

      {chats.length > 0 ? (
        <div className="luma-msg-layout">
          <div className="luma-card">
            <h2>会话</h2>
            <ul className="luma-msg-chats">
              {chats.map((entry) => (
                <li key={entry.chatId}>
                  <button
                    type="button"
                    className={`luma-msg-chat${entry.chatId === selected ? ' on' : ''}`}
                    aria-pressed={entry.chatId === selected}
                    onClick={() => setSelected(entry.chatId)}
                  >
                    <span className="luma-msg-chat-id luma-mono">{entry.chatId}</span>
                    <span className="luma-msg-chat-kind">
                      {entry.chatId === owner ? '主人私聊' : kindLabel(entry.chatId)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="luma-card">
            <div className="luma-card-head">
              <h2>{selected || '会话'}</h2>
              <span className="luma-inline">
                <span className="luma-log-count">
                  {messages.length > 0 ? `最近 ${messages.length} 条` : '暂无消息'}
                </span>
                <button className="luma-btn" disabled={selected === ''} onClick={() => void loadMessages(selected)}>
                  刷新
                </button>
              </span>
            </div>
            {messageError ? <Alert tone="warn">{messageError}</Alert> : null}
            <div className="luma-msg-list" ref={listRef} onScroll={onScroll}>
              {messages.length === 0 ? (
                <p className="luma-hint">这个会话还没有入库的消息。</p>
              ) : (
                messages.map((message, index) => (
                  <article
                    key={message.mid ?? `${message.at}-${message.uid}-${index}`}
                    className={`luma-msg${message.recalled ? ' recalled' : ''}`}
                  >
                    <div className="luma-msg-head">
                      <span className="luma-msg-time luma-mono">{formatAt(message.at)}</span>
                      <span className="luma-msg-nick">{message.nick || '(无昵称)'}</span>
                      <span className="luma-msg-uid luma-mono">{message.uid}</span>
                      {message.role ? <span className="luma-msg-tag">{message.role}</span> : null}
                      <span className="luma-msg-tag">
                        {message.src}
                        {message.bf ? ` · ${message.bf}` : ''}
                      </span>
                      {message.atBot ? <span className="luma-msg-tag">@机器人</span> : null}
                      {message.recalled ? <span className="luma-msg-tag recalled">已撤回</span> : null}
                    </div>
                    <div className="luma-msg-text">{message.text || '(空消息)'}</div>
                    <div className="luma-msg-meta luma-mono">
                      {`segs: ${message.segs.length > 0 ? message.segs.join(',') : '-'} · mid: ${message.mid ?? '-'} · seq: ${message.seq ?? '-'}`}
                      {message.replyTo ? ` · reply: ${message.replyTo}` : ''}
                    </div>
                  </article>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
