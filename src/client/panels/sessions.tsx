import * as React from 'react'

import { fetchAccess, fetchMessages, fetchSessionActivity, fetchSessionContacts, setChatAccess } from '../api'
import type { AccessPayload, FeedMessage, SessionContact, SessionContactsPayload } from '../api'
import type { ToastApi } from '../components/toast'
import { Alert, TextInput } from '../ui'

const PERMISSIONS = [
  { field: 'read', label: '读' },
  { field: 'write', label: '写' },
] as const

/** 每次读取的消息条数（与后端默认值一致）。 */
const LIMIT = 200

/** 距离底部多少像素内算「贴在底部」：轮询到新消息时继续跟随。 */
const STICK_PX = 32
const ACTIVITY_REFRESH_MS = 5000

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

export function SessionsPanel({ showToast }: { showToast: ToastApi['showToast'] }): React.ReactElement {
  const [access, setAccess] = React.useState<AccessPayload | null>(null)
  const [groups, setGroups] = React.useState<SessionContactsPayload | null>(null)
  const [friends, setFriends] = React.useState<SessionContactsPayload | null>(null)
  const [lastMessageAt, setLastMessageAt] = React.useState<Record<string, number>>({})
  const [refreshVersion, setRefreshVersion] = React.useState(0)
  const [query, setQuery] = React.useState('')
  const [busy, setBusy] = React.useState(false)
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

  React.useEffect(() => {
    let current = true
    void fetchAccess().then((result) => {
      if (current) setAccess(result)
    })
    void fetchSessionContacts('group').then((result) => {
      if (current) setGroups(result)
    })
    void fetchSessionContacts('private').then((result) => {
      if (current) setFriends(result)
    })
    return () => {
      current = false
    }
  }, [refreshVersion])

  React.useEffect(() => {
    if (!access?.ok) return undefined
    let current = true
    let timer: number | undefined
    const load = async (): Promise<void> => {
      const result = await fetchSessionActivity()
      if (!current) return
      if (result.ok && result.lastMessageAt) setLastMessageAt(result.lastMessageAt)
      timer = window.setTimeout(() => void load(), ACTIVITY_REFRESH_MS)
    }
    void load()
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [access])

  const refresh = (): void => {
    setAccess(null)
    setGroups(null)
    setFriends(null)
    setLastMessageAt({})
    setRefreshVersion((version) => version + 1)
  }

  const toggle = async (chatId: string, field: 'read' | 'write', value: boolean): Promise<void> => {
    setBusy(true)
    try {
      const result = await setChatAccess(chatId, { [field]: value })
      if (!result.ok) {
        showToast(result.message || '保存会话权限失败', true)
        return
      }
      setAccess((current) =>
        current?.ok
          ? {
              ...current,
              chats: [...current.chats.filter((chat) => chat.chatId !== chatId), { chatId, ...result.perms }],
            }
          : current,
      )
      if (result.backfillStarted) showToast('已开启读权限，正在回补历史')
    } finally {
      setBusy(false)
    }
  }

  /** 主人私聊 id：恒读写、不在 chats 里，需要单独合并进列表。 */
  const owner = access?.owner ?? ''
  /** 只保留已开读权限的会话（主人私聊 + 群聊 + 私聊），供消息记录使用。 */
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

  const permissions = new Map(access?.chats?.map((entry) => [entry.chatId, entry]))
  const contacts = new Map<string, SessionContact>()
  for (const contact of [...(groups?.contacts ?? []), ...(friends?.contacts ?? [])]) {
    contacts.set(contact.chatId, contact)
  }
  for (const chatId of [...(owner ? [owner] : []), ...permissions.keys()]) {
    if (!contacts.has(chatId)) contacts.set(chatId, { chatId, name: chatId.split(':')[1] ?? chatId })
  }
  const keyword = query.trim().toLowerCase()
  const hasPermission = (chatId: string): boolean => {
    const permission = permissions.get(chatId)
    return permission?.read === true || permission?.write === true
  }
  const activityAt = (chatId: string): number =>
    permissions.get(chatId)?.read ? (lastMessageAt[chatId] ?? -Infinity) : -Infinity
  const matches = [...contacts.values()]
    .filter(({ chatId, name, nickname }) =>
      [chatId, name, nickname].some((text) => text?.toLowerCase().includes(keyword)),
    )
    .sort(
      (a, b) =>
        Number(b.chatId === owner) - Number(a.chatId === owner) ||
        Number(hasPermission(b.chatId)) - Number(hasPermission(a.chatId)) ||
        activityAt(b.chatId) - activityAt(a.chatId) ||
        a.name.localeCompare(b.name, 'zh-CN'),
    )
  const loading = !access || !groups || !friends

  return (
    <>
      <div className="luma-card">
        <div className="luma-card-head">
          <h2>
            会话
            <span className="luma-log-count">{loading ? '读取中' : `${matches.length} 个会话`}</span>
          </h2>
          <button type="button" className="luma-btn" disabled={loading || busy} onClick={refresh}>
            刷新
          </button>
        </div>
        <p className="luma-sub">开启读权限会同步历史消息。开启写权限后，助手可以向该会话发送消息。</p>
        <div className="luma-form">
          <div className="luma-field auto">
            <span>搜索会话</span>
            <TextInput
              type="search"
              ariaLabel="搜索会话"
              placeholder="搜索群名、好友备注、昵称或QQ号"
              value={query}
              mono={false}
              onChange={setQuery}
            />
          </div>
        </div>
        {access && !access.ok ? <Alert tone="warn">{access.message || '读取权限失败，请刷新重试。'}</Alert> : null}
        {groups && !groups.ok ? <Alert tone="warn">群列表读取失败。{groups.message}</Alert> : null}
        {friends && !friends.ok ? <Alert tone="warn">好友列表读取失败。{friends.message}</Alert> : null}
        {loading ? (
          <p className="luma-hint" role="status">
            正在加载会话…
          </p>
        ) : null}
        {!loading && matches.length === 0 ? (
          <p className="luma-hint">{keyword ? '没有匹配的会话。' : '暂无会话。'}</p>
        ) : null}
        {matches.length > 0 ? (
          <ul className="luma-session-list">
            {matches.map(({ chatId, name }) => {
              const isOwner = chatId === owner
              const kind = chatId.startsWith('group:') ? '群聊' : '私聊'
              const number = chatId.split(':')[1]
              return (
                <li key={chatId}>
                  <div className="luma-session-main">
                    <span className="luma-perm-id" title={name}>
                      {name}
                    </span>
                    <span className="luma-perm-meta">
                      {isOwner ? '管理员私聊 · 始终可读写' : `${kind} · ${number}`}
                    </span>
                  </div>
                  {PERMISSIONS.map(({ field, label }) => {
                    const enabled = isOwner || permissions.get(chatId)?.[field] === true
                    return (
                      <div key={field} className="luma-check">
                        <span>{label}</span>
                        <button
                          type="button"
                          className="luma-switch sm"
                          role="switch"
                          aria-checked={enabled}
                          aria-label={`${name}（${number}）${label}权限`}
                          disabled={!access?.ok || busy || isOwner}
                          onClick={() => void toggle(chatId, field, !enabled)}
                        />
                      </div>
                    )
                  })}
                </li>
              )
            })}
          </ul>
        ) : null}
      </div>

      {chats.length > 0 ? (
        <div className="luma-msg-layout">
          <div className="luma-card">
            <h2>会话</h2>
            <ul className="luma-msg-chats">
              {chats.map((entry) => {
                const isOwner = entry.chatId === owner
                const number = entry.chatId.split(':')[1] ?? ''
                const name = contacts.get(entry.chatId)?.name ?? entry.chatId
                return (
                  <li key={entry.chatId}>
                    <button
                      type="button"
                      className={`luma-msg-chat${entry.chatId === selected ? ' on' : ''}`}
                      aria-pressed={entry.chatId === selected}
                      title={entry.chatId}
                      onClick={() => setSelected(entry.chatId)}
                    >
                      <span className="luma-msg-chat-name">{name}</span>
                      <span className="luma-msg-chat-kind">
                        {isOwner ? '主人私聊' : `${kindLabel(entry.chatId)} · ${number}`}
                      </span>
                    </button>
                  </li>
                )
              })}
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
