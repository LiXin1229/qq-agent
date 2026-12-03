import * as React from 'react'

import {
  fetchAccess,
  fetchMessages,
  fetchMessageWindows,
  fetchSessionActivity,
  fetchSessionContacts,
  setChatAccess,
  setMessageWindow,
} from '../api'
import type { AccessPayload, FeedMessage, MessageWindows, SessionContact, SessionContactsPayload } from '../api'
import type { ToastApi } from '../components/toast'
import { Alert, TextInput } from '../ui'

const PERMISSIONS = [
  { field: 'read', label: '读' },
  { field: 'write', label: '写' },
] as const

/** 消息窗口下拉框的固定选项（秒）；配置里已有的其他值会额外补一个选项。 */
const MINUTE_SECONDS = 60
const HOUR_SECONDS = 60 * MINUTE_SECONDS
const WINDOW_OPTIONS: readonly number[] = [7, 30, 180, 10 * MINUTE_SECONDS, 30 * MINUTE_SECONDS, HOUR_SECONDS]

/**
 * 把消息窗口秒数格式化成下拉框标签。
 * @param seconds 窗口秒数，0 表示逐条处理。
 * @returns 整小时为「N 小时」、整分钟为「N 分」，其余为「N 秒」。
 */
function formatWindowSeconds(seconds: number): string {
  if (seconds > 0 && seconds % HOUR_SECONDS === 0) return `${seconds / HOUR_SECONDS} 小时`
  if (seconds >= MINUTE_SECONDS && seconds % MINUTE_SECONDS === 0) return `${seconds / MINUTE_SECONDS} 分`
  return `${seconds} 秒`
}

/** 每次读取的消息条数（与后端默认值一致）。 */
const LIMIT = 200

/** 距离底部多少像素内算「贴在底部」：轮询到新消息时继续跟随。 */
const STICK_PX = 32
const SESSION_REFRESH_MS = 5000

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
  if (chatId.startsWith('group:')) return '群'
  if (chatId.startsWith('private:')) return '私'
  return '会话'
}

/** 消息窗口的可选值：跟随推荐值，或固定秒数。 */
type WindowChoice = 'auto' | number

/** 自定义下拉里的一项。 */
interface WindowChoiceItem {
  value: WindowChoice
  label: string
}

/** 自定义下拉的菜单项高度（与 CSS 的 min-height 一致），用来估算浮层高度。 */
const MENU_ITEM_HEIGHT = 34
const MENU_PADDING = 8

/**
 * 会话消息窗口选择器：DSH 菜单风格的自定义下拉。
 * 触发按钮沿用输入框样式，浮层用 fixed 定位避免被滚动容器裁切。
 * @param props 见下方解构。
 * @returns 触发按钮与展开后的菜单。
 */
function WindowSelect({
  label,
  describedBy,
  value,
  items,
  disabled,
  onChange,
}: {
  /** 无障碍名称。 */
  label: string
  /** 关联的说明气泡 id。 */
  describedBy?: string
  /** 当前值。 */
  value: WindowChoice
  /** 候选项。 */
  items: WindowChoiceItem[]
  /** 是否禁用。 */
  disabled: boolean
  /** 选中回调。 */
  onChange: (value: WindowChoice) => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [position, setPosition] = React.useState<{ left: number; top: number; width: number } | null>(null)
  const triggerRef = React.useRef<HTMLButtonElement | null>(null)
  const menuRef = React.useRef<HTMLDivElement | null>(null)
  const current = items.find((item) => item.value === value) ?? items[0]

  /** 按触发按钮的位置计算浮层坐标；下方空间不足时翻到上方。 */
  const openMenu = (): void => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = Math.max(rect.width, 120)
    const height = items.length * MENU_ITEM_HEIGHT + MENU_PADDING
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8))
    const below = rect.bottom + 4
    const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - 4 - height)
    setPosition({ left, top, width })
    setOpen(true)
  }

  // 点击外部、按 Esc、滚动时关闭浮层
  React.useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setOpen(false)
      triggerRef.current?.focus()
    }
    const onScroll = (): void => setOpen(false)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open])

  // 展开后把焦点放到当前选中项，方便键盘操作
  React.useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus()
  }, [open])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="luma-window-select-trigger"
        aria-label={label}
        aria-describedby={describedBy}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        <span className="luma-window-select-value">{current?.label}</span>
        <svg
          className="luma-window-select-chevron"
          width={14}
          height={14}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && position ? (
        <div
          ref={menuRef}
          className="luma-window-menu"
          role="listbox"
          aria-label={label}
          style={{ left: position.left, top: position.top, width: position.width }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            const options = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('.luma-window-menu-item') ?? [])]
            const index = options.indexOf(document.activeElement as HTMLButtonElement)
            const next = event.key === 'ArrowDown'
              ? Math.min(options.length - 1, index + 1)
              : Math.max(0, index - 1)
            options[next]?.focus()
          }}
        >
          {items.map((item) => (
            <button
              key={String(item.value)}
              type="button"
              role="option"
              aria-selected={item.value === value}
              className="luma-window-menu-item"
              onClick={() => {
                onChange(item.value)
                setOpen(false)
                triggerRef.current?.focus()
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  )
}

export function SessionsPanel({ showToast }: { showToast: ToastApi['showToast'] }): React.ReactElement {
  const [access, setAccess] = React.useState<AccessPayload | null>(null)
  const [groups, setGroups] = React.useState<SessionContactsPayload | null>(null)
  const [friends, setFriends] = React.useState<SessionContactsPayload | null>(null)
  const [lastMessageAt, setLastMessageAt] = React.useState<Record<string, number>>({})
  const [messageWindows, setMessageWindows] = React.useState<MessageWindows>({})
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
  /** 悬停在下拉框上时的气泡位置；fixed 定位，避免被会话列表的滚动容器裁切。 */
  const [windowTip, setWindowTip] = React.useState<{ id: string; left: number; top: number } | null>(null)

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
      await Promise.all([
        fetchSessionActivity().then((result) => {
          if (current && result.ok && result.lastMessageAt) setLastMessageAt(result.lastMessageAt)
        }),
        fetchMessageWindows().then((result) => {
          if (current) setMessageWindows(result.ok ? (result.conversations ?? {}) : {})
        }),
      ])
      if (!current) return
      timer = window.setTimeout(() => void load(), SESSION_REFRESH_MS)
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
    setMessageWindows({})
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

  /**
   * 改某个会话的消息合并窗口。
   * @param chatId 会话 id。
   * @param value 下拉框的值：'auto' 跟随推荐值，其余是秒数。
   * @returns 无。
   */
  const changeWindow = async (chatId: string, value: string): Promise<void> => {
    setBusy(true)
    try {
      const result = await setMessageWindow(chatId, value === 'auto' ? 'auto' : Number(value))
      if (!result.ok) {
        showToast(result.message || '保存消息窗口失败', true)
        return
      }
      const next = await fetchMessageWindows()
      if (next.ok) setMessageWindows(next.conversations ?? {})
    } finally {
      setBusy(false)
    }
  }

  /**
   * 在下拉框上方显示说明气泡。
   * @param id 气泡 id（与 aria-describedby 对应）。
   * @param event 鼠标进入事件。
   * @returns 无。
   */
  const showWindowTip = (id: string, event: React.MouseEvent<HTMLElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    setWindowTip({ id, left: rect.left + rect.width / 2, top: rect.top - 6 })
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
  /** 右侧标题行展示当前选中会话的消息窗口：候选项 = 自动 + 固定秒数 + 可能的自定义值。 */
  const selectedWindow = messageWindows[selected]
  const selectedWindowValue: WindowChoice = selectedWindow?.override === undefined ? 'auto' : selectedWindow.override
  const selectedCustomSeconds = selectedWindow?.override !== undefined && !WINDOW_OPTIONS.includes(selectedWindow.override)
    ? selectedWindow.override : undefined
  const selectedWindowItems: WindowChoiceItem[] = [
    { value: 'auto', label: '自动' },
    ...WINDOW_OPTIONS.map((option) => ({ value: option, label: formatWindowSeconds(option) })),
    ...(selectedCustomSeconds === undefined ? [] : [{ value: selectedCustomSeconds, label: formatWindowSeconds(selectedCustomSeconds) }]),
  ]
  const selectedWindowTipId = `luma-window-tip-${selected.replace(':', '-')}`
  /** 右侧标题：会话名称 + 群号 / QQ 号；没有选中时显示「会话」。 */
  const selectedNumber = selected.split(':')[1] ?? ''
  const selectedName = selected === '' ? '' : (contacts.get(selected)?.name ?? selected)
  const selectedTitle = selected === '' ? '会话' : `${selectedName}${selectedNumber === '' ? '' : ` · ${selectedNumber}`}`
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
            <ul className="luma-msg-chats" onScroll={() => setWindowTip(null)}>
              {chats.map((entry) => {
                const isOwner = entry.chatId === owner
                const number = entry.chatId.split(':')[1] ?? ''
                const name = contacts.get(entry.chatId)?.name ?? entry.chatId
                const window = messageWindows[entry.chatId]
                const seconds = window?.seconds
                return (
                  <li key={entry.chatId}>
                    <div className={`luma-msg-chat-row${entry.chatId === selected ? ' on' : ''}`}>
                      <button
                        type="button"
                        className="luma-msg-chat"
                        aria-pressed={entry.chatId === selected}
                        onClick={() => setSelected(entry.chatId)}
                      >
                        <span className="luma-msg-chat-name">{name}</span>
                        <span className="luma-msg-chat-kind">
                          {isOwner ? '主人私聊' : `${kindLabel(entry.chatId)} · ${number}`}
                          {seconds === undefined ? ' · 窗口 —' : seconds === 0 ? ' · 逐条处理' : ` · ${formatWindowSeconds(seconds)}`}
                        </span>
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>

          <div className="luma-card">
            <div className="luma-card-head">
              <h2>{selectedTitle}</h2>
              <span className="luma-inline">
                {selected === '' || selected === owner ? null : (
                  <span
                    className="luma-window-tip"
                    onMouseEnter={(event) => showWindowTip(selectedWindowTipId, event)}
                    onMouseLeave={() => setWindowTip(null)}
                  >
                    <WindowSelect
                      label="当前会话的消息窗口"
                      describedBy={selectedWindowTipId}
                      value={selectedWindowValue}
                      items={selectedWindowItems}
                      disabled={busy}
                      onChange={(next) => void changeWindow(selected, next === 'auto' ? 'auto' : String(next))}
                    />
                  </span>
                )}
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
      {windowTip === null ? null : (
        <span
          className="luma-tip-bubble luma-tip-bubble-float"
          id={windowTip.id}
          role="tooltip"
          style={{ left: windowTip.left, top: windowTip.top }}
        >
          该会话合并处理频率
        </span>
      )}
    </>
  )
}
