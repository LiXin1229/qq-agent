// Luma · 「agent 调试」模块页：在一个模拟 QQ 世界里独立跑通 agent（不连 SnowLuma、不写 feed）。
//
// 左侧列出 mock 世界的 5 个会话（主人私聊 / 他人私聊 / 群聊·主人在 / 群聊·主人不在），
// 右侧展示选中会话的消息；底部可从该会话的成员里挑一个身份发消息，发送后会触发
// host 侧的 agent 接入点（mock.setAgent）；顶部「重置模拟」清空全部消息。
// 会话列表与消息都每 2 秒轮询一次。

import * as React from 'react'

import {
  fetchAgentState,
  fetchMockChats,
  fetchMockFeed,
  resetAgentState,
  resetMockWorld,
  sendMockMessage,
} from '../api'
import type { AgentStatePayload, FeedMessage, MockChat } from '../api'
import { useConfirm } from '../components/confirm-dialog'
import { Alert } from '../ui'
import { AgentStateCard, formatAt } from './agent-state'

/** 每次读取的消息条数（与后端默认值一致）。 */
const LIMIT = 200

/** 距离底部多少像素内算「贴在底部」：轮询到新消息时继续跟随。 */
const STICK_PX = 32

/**
 * 会话在列表里的类型标签。
 * @param chat 会话视图。
 * @returns 标签文字。
 */
function kindLabel(chat: MockChat): string {
  if (chat.chatId === 'private:10000') return '主人私聊'
  return chat.kind === 'group' ? '群聊' : '私聊'
}

/**
 * 「agent 调试」模块页。
 * @returns 会话列表 + 当前会话的聊天窗 + 发送框。
 */
export function AgentDebugPanel(): React.ReactElement {
  const { confirm, dialog: confirmDialog } = useConfirm()
  /** 会话列表快照；还没回来时是 null。 */
  const [chats, setChats] = React.useState<MockChat[] | null>(null)
  /** 读会话列表失败的原因。 */
  const [chatsError, setChatsError] = React.useState('')
  /** 当前选中的会话 id；空串表示还没选。 */
  const [selected, setSelected] = React.useState('')
  /** 当前会话的消息（按时间升序）。 */
  const [messages, setMessages] = React.useState<FeedMessage[]>([])
  /** 读消息失败的原因。 */
  const [messageError, setMessageError] = React.useState('')
  /** 发送框里正以哪个身份发消息（uin）；切换会话时重置为第一个身份。 */
  const [senderUin, setSenderUin] = React.useState('')
  /** 发送框的文本。 */
  const [draft, setDraft] = React.useState('')
  /** 刚点了发送，还没等到宿主返回。 */
  const [sending, setSending] = React.useState(false)
  /** 发送失败的提示。 */
  const [sendError, setSendError] = React.useState('')
  /** 刚点了「重置模拟」，还没等到宿主返回。 */
  const [resetting, setResetting] = React.useState(false)
  /** agent 现场快照（任务 / 订阅 / 活动日志）；还没回来时是 null。 */
  const [agent, setAgent] = React.useState<AgentStatePayload | null>(null)
  /** 读 agent 现场失败的原因。 */
  const [agentError, setAgentError] = React.useState('')
  /** 消息列表容器，用来跟随滚动到底部。 */
  const listRef = React.useRef<HTMLDivElement | null>(null)
  /** 当前选中的会话：异步结果回来时用来丢弃过期请求。 */
  const activeRef = React.useRef('')
  /** 是否跟随到底部（用户往上翻时不强行滚动）。 */
  const stickRef = React.useRef(true)

  /**
   * 拉一次会话列表（轮询用）。
   * @returns 无。
   */
  const loadChats = React.useCallback(async (): Promise<void> => {
    const result = await fetchMockChats()
    if (!result.ok) {
      setChatsError(result.message || '读取模拟会话失败')
      return
    }
    setChatsError('')
    setChats(result.chats)
  }, [])

  React.useEffect(() => {
    void loadChats()
    const timer = window.setInterval(() => {
      void loadChats()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [loadChats])

  /**
   * 拉一次 agent 现场快照（轮询用）。
   * @returns 无。
   */
  const loadAgent = React.useCallback(async (): Promise<void> => {
    const result = await fetchAgentState()
    if (!result.ok) {
      setAgentError(result.message || '读取 agent 状态失败')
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

  // 列表回来后保证选中项存在，并同步默认发送身份
  React.useEffect(() => {
    setSelected((prev) => {
      if (chats === null) return prev
      const found = chats.find((chat) => chat.chatId === prev)
      return found ? prev : (chats[0]?.chatId ?? '')
    })
  }, [chats])

  /** 当前选中的会话视图。 */
  const current = chats?.find((chat) => chat.chatId === selected) ?? null

  // 切换会话或其身份列表变化后，保证 senderUin 仍然是该会话的合法身份
  React.useEffect(() => {
    if (!current) return
    setSenderUin((prev) =>
      current.senders.some((sender) => sender.uin === prev) ? prev : (current.senders[0]?.uin ?? ''),
    )
  }, [current])

  /**
   * 拉一次某个会话的消息。
   * @param chatId 会话 id。
   * @returns 无。
   */
  const loadMessages = React.useCallback(async (chatId: string): Promise<void> => {
    const result = await fetchMockFeed(chatId, LIMIT)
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

  /**
   * 以当前身份发送输入框里的消息。
   * @returns 无。
   */
  const doSend = async (): Promise<void> => {
    const text = draft.trim()
    if (selected === '' || senderUin === '' || text === '' || sending) return
    setSending(true)
    setSendError('')
    const result = await sendMockMessage(selected, senderUin, text)
    setSending(false)
    if (!result.ok) {
      setSendError(result.message || '发送失败')
      return
    }
    setDraft('')
    // 立刻刷一次，不用等下一轮轮询
    await loadMessages(selected)
  }

  /**
   * 点「重置模拟」：确认后清空 mock 世界的全部消息和 agent 的任务 / 订阅 / 日志。
   * @returns 无。
   */
  const doReset = async (): Promise<void> => {
    const ok = await confirm({
      title: '重置模拟？',
      message: '清空模拟世界里的全部消息和 agent 状态？不影响配置和真实消息数据。',
      confirmText: '重置',
    })
    if (!ok) return
    setResetting(true)
    const [mockResult, agentResult] = await Promise.all([resetMockWorld(), resetAgentState()])
    setResetting(false)
    if (!mockResult.ok) {
      setChatsError(mockResult.message || '重置模拟失败')
      return
    }
    if (!agentResult.ok) {
      setAgentError(agentResult.message || '重置 agent 状态失败')
    }
    if (selected !== '') await loadMessages(selected)
    await loadAgent()
  }

  return (
    <>
      <div className="luma-card">
        <div className="luma-card-head">
          <h2>agent 调试</h2>
          <span className="luma-inline">
            <span className="luma-log-count">{chats === null ? '读取中…' : `${chats.length} 个模拟会话`}</span>
            <button className="luma-btn" disabled={resetting} onClick={() => void doReset()}>
              {resetting ? '正在重置' : '重置模拟'}
            </button>
          </span>
        </div>
        <p className="luma-sub">
          模拟 QQ 世界（不连 SnowLuma、不写消息库）：1 个主人私聊、2 个他人私聊、2 个群聊（主人在 / 不在）。
          以会话成员的身份发消息即可驱动 agent；消息每 2 秒刷新。
        </p>
        {chatsError ? <Alert tone="warn">{chatsError}</Alert> : null}
      </div>

      {chats !== null && chats.length > 0 ? (
        <div className="luma-msg-layout">
          <div className="luma-card">
            <h2>会话</h2>
            <ul className="luma-msg-chats">
              {chats.map((chat) => (
                <li key={chat.chatId}>
                  <button
                    type="button"
                    className={`luma-msg-chat${chat.chatId === selected ? ' on' : ''}`}
                    aria-pressed={chat.chatId === selected}
                    onClick={() => setSelected(chat.chatId)}
                  >
                    <span className="luma-msg-chat-id">{chat.name}</span>
                    <span className="luma-msg-chat-kind">
                      {kindLabel(chat)}
                      {chat.kind === 'group' ? ` · ${chat.memberCount} 人` : ''}
                    </span>
                    {chat.last ? (
                      <span className="luma-agent-preview">{`${chat.last.nick}：${chat.last.text}`}</span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="luma-card">
            <div className="luma-card-head">
              <h2>{current?.name ?? '会话'}</h2>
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
                <p className="luma-hint">这个会话还没有消息，从下面发一条试试。</p>
              ) : (
                messages.map((message, index) => (
                  <article key={message.mid ?? `${message.at}-${message.uid}-${index}`} className="luma-msg">
                    <div className="luma-msg-head">
                      <span className="luma-msg-time luma-mono">{formatAt(message.at)}</span>
                      <span className="luma-msg-nick">{message.nick || '(无昵称)'}</span>
                      <span className="luma-msg-uid luma-mono">{message.uid}</span>
                      {message.uid === '88888' ? <span className="luma-msg-tag">bot</span> : null}
                      {message.uid === '10000' ? <span className="luma-msg-tag">主人</span> : null}
                      {message.atBot ? <span className="luma-msg-tag">@机器人</span> : null}
                    </div>
                    <div className="luma-msg-text">{message.text || '(空消息)'}</div>
                  </article>
                ))
              )}
            </div>
            <div className="luma-agent-send">
              <select
                className="luma-input"
                aria-label="发送身份"
                value={senderUin}
                disabled={current === null || current.senders.length === 0}
                onChange={(event) => setSenderUin(event.target.value)}
              >
                {(current?.senders ?? []).map((sender) => (
                  <option key={sender.uin} value={sender.uin}>
                    以 {sender.nick} 发送
                  </option>
                ))}
              </select>
              <input
                className="luma-input"
                placeholder={
                  current === null
                    ? '先选一个会话'
                    : `以 ${(current.senders.find((s) => s.uin === senderUin) ?? current.senders[0])?.nick ?? ''} 的身份输入消息…`
                }
                value={draft}
                disabled={current === null}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void doSend()
                }}
              />
              <button
                className="luma-btn"
                disabled={sending || draft.trim() === '' || selected === '' || senderUin === ''}
                onClick={() => void doSend()}
              >
                {sending ? '发送中' : '发送'}
              </button>
            </div>
            {sendError ? <Alert tone="warn">{sendError}</Alert> : null}
          </div>
        </div>
      ) : null}

      <AgentStateCard agent={agent} error={agentError} onRefresh={() => void loadAgent()} />
    </>
  )
}
