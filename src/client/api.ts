// Luma · 面板与宿主接口的传输层：fetch、类型、格式化。
// 不含业务判断：页面状态在 page.tsx，界面在 panels/。

/** 宿主半边暴露的接口前缀（与 src/host.ts 的 PREFIX 一致）。 */
export const API = '/luma/api'

/** SnowLuma 下载页兜底地址（后端也会给，接口没回来时用它）。 */
// export const DOWNLOAD_PAGE = 'https://github.com/SnowLuma/SnowLuma/releases/latest' // 已失效
export const DOWNLOAD_PAGE = 'https://github.com/XingYunStar/snowluma/releases'

/** 一条日志（宿主侧 LogEntry 的子集）。 */
export interface LogEntry {
  t: number
  time: string
  level: string
  area: string
  text: string
}

/** SnowLuma 控制台里的一个 QQ 进程。 */
export interface SnowLumaProcess {
  /** 进程号。 */
  pid: number
  /** 进程名（一般是 QQ.exe）。 */
  name: string
  /** 已经注入 hook。 */
  injected: boolean
  /** 注入后的连接正常。 */
  connected: boolean
  /** 这个进程里的 QQ 已登录。 */
  loggedIn: boolean
  /** 控制台给的状态文字。 */
  status: string
  /** 控制台给的错误（没有就是空串）。 */
  error: string
  /** 登录的 QQ 号；认不出来是空串。 */
  uin: string
  /** 昵称。 */
  nickname: string
}

/** 最近一次「接入机器人号」的结论。 */
export interface AttachResult {
  /** 毫秒时间戳；0 = 还没接入过。 */
  at: number
  ok: boolean
  message: string
}

/** /luma/api/status 的响应。 */
export interface StatusPayload {
  agentEnabled: boolean
  ok: boolean
  botQQ: string
  /** 机器人号的昵称（宿主从进程列表里认到的；还没认到就是空串）。 */
  botNickname: string
  snowluma: {
    dir: string
    installed: boolean
    reason: string
    version: string
    endpointFound: boolean
    httpUrl: string
    wsUrl: string
    /** 现在有没有在运行。 */
    running: boolean
    /** 刚点了「启动」，还在等结果。 */
    starting: boolean
    /** 每次启动 DSH 时自动启动（面板开关）。 */
    autoStart: boolean
    /** 是不是插件自己启动的这个进程。 */
    owns: boolean
    /** 控制台（WebUI）这一侧。 */
    webui: {
      url: string
      /** 最近一次已知的登录结论（还没验证过时为 false）。 */
      loggedIn: boolean
      message: string
      /** 登录状态分类：unknown / unauthorized / must-change / locked / stale 等。 */
      code: string
      passwordAuto: boolean
    }
    /** 最近一次接入的结论。 */
    attach: AttachResult
  }
  configFile: string
  downloadPage: string
  logs: LogEntry[]
}

/** 一个会话的读写权限（与宿主 ChatPerms 对应）。 */
export interface ChatPerms {
  read: boolean
  write: boolean
  /** 读权限授予时刻（ms）；从未授予为 null。 */
  readGrantedAt: number | null
  /** 写权限授予时刻（ms）。 */
  writeGrantedAt: number | null
  /** 读权限撤销时刻（ms）。 */
  revokedReadAt: number | null
  /** 写权限撤销时刻（ms）。 */
  revokedWriteAt: number | null
}

/** 带会话 id 的一条权限记录。 */
export interface AccessEntry extends ChatPerms {
  chatId: string
}

/** /luma/api/access 的响应。 */
export interface AccessPayload {
  ok: boolean
  /** 主人私聊的会话 id（恒读写，不在 chats 里）。 */
  owner: string
  chats: AccessEntry[]
  message?: string
}

/** PUT /luma/api/access/:chatId 的响应。 */
export interface AccessChange extends AccessPayload {
  chatId: string
  read: boolean
  write: boolean
  /** 本次是否真的改了权限。 */
  changed: boolean
  /** 是否因此启动了历史回补。 */
  backfillStarted: boolean
  perms: ChatPerms
}

/** /luma/api/backfill 的响应：回补进度快照。 */
export interface BackfillPayload {
  ok: boolean
  /** 正在回补的会话与进度；空闲时为 null。 */
  current: { chatId: string; done: number; total: number } | null
  /** 已入队但还没跑完的作业数。 */
  pending: number
  /** 最近一次回补完成的会话。 */
  last: { chatId: string; at: number } | null
  message?: string
}

/** 一个补不回来的缺口。 */
export interface GapItem {
  chatId: string
  /** 记录缺口的时刻（ms）。 */
  at: number
  /** 原因文案：超上限 / 回溯不到游标 / grant回补到头。 */
  reason: string
  /** 缺口起点消息 id。 */
  fromMid?: string | null
  /** 是哪次回补发现的。 */
  bf: string
}

/** feed 里的一条消息（与宿主 FeedRecord 对应）。 */
export interface FeedMessage {
  v: 1
  /** 会话 id：'group:123' | 'private:789'。 */
  chatId: string
  kind: 'group' | 'private'
  /** QQ 消息 id；拿不到时为 null。 */
  mid: string | null
  /** OneBot message_seq；拿不到时为 null。 */
  seq: number | null
  /** 事件时间（ms）。 */
  at: number
  /** 发送者 QQ 号。 */
  uid: string
  /** 发送者昵称。 */
  nick: string
  /** 群名片角色（owner / admin / member），私聊为空串。 */
  role: string
  /** 归一化纯文字。 */
  text: string
  /** 消息段类型列表，如 ['text', 'image']。 */
  segs: string[]
  /** 是否 @ 了机器人。 */
  atBot: boolean
  /** 回复的目标消息 id；不是回复时为 null。 */
  replyTo: string | null
  /** 已撤回（原文保留）。 */
  recalled: boolean
  /** live = 实时收到；backfill = 从网关历史回补。 */
  src: 'live' | 'backfill'
  /** 回补原因；live 时为 null。 */
  bf: 'grant' | 'restart' | 'reconnect' | null
}

/** 面板里可编辑的那几个字段。 */
export interface ConfigDraft {
  botQQ: string
  userQQ: string
  /** 每次启动 DSH 时自动接入助手 QQ 号。 */
  autoAttach: boolean
  snowluma: {
    /** SnowLuma 目录。 */
    dir: string
    /** 每次启动 DSH 时自动启动 SnowLuma。 */
    autoStart: boolean
  }
}

/** /luma/api/snowluma/check 的响应：目录里有没有 index.mjs。 */
export interface SnowLumaDirCheck {
  ok: boolean
  installed: boolean
  reason: string
  version: string
}

/**
 * 校验一个 SnowLuma 目录（输入框边上的即时检查，不动已保存的配置）。
 * @param dir 待检查的目录。
 * @returns 检查结果；接口没响应时按「没装」处理。
 */
export function checkSnowLumaDir(dir: string): Promise<SnowLumaDirCheck> {
  return callApi<SnowLumaDirCheck>(`/snowluma/check?dir=${encodeURIComponent(dir)}`)
}

/**
 * 在系统文件管理器里打开插件的日志文件夹。
 * @returns 结果与文件夹路径（失败时 message 是原因）。
 */
export function openLogsDir(): Promise<{ ok: boolean; message: string }> {
  return callApi<{ ok: boolean; message: string }>('/logs/open', { method: 'POST' })
}

/**
 * 让宿主在后台启动 SnowLuma（不会弹窗口）。
 * @returns 启动结果与一句话说明；宿主等到端口开始监听才回。
 */
export function startSnowLuma(): Promise<{ ok: boolean; message: string }> {
  return callApi<{ ok: boolean; message: string }>('/snowluma/start', { method: 'POST' })
}

/**
 * 只给机器人号注入 SnowLuma（别的号不碰）。注入成功后宿主会顺手重连网关。
 * @param pid 指定要注入的 QQ 进程号（向导逐行注入时传；不传则由宿主按机器人号挑）。
 * @returns 接入结果与一句话说明。
 */
export function attachSnowLuma(pid?: number): Promise<{ ok: boolean; message: string }> {
  return callApi<{ ok: boolean; message: string }>('/snowluma/attach', {
    method: 'POST',
    body: JSON.stringify(pid ? { pid } : {}),
  })
}

/**
 * 撤销某个进程的注入。
 * @param pid 指定进程号；不传时撤销最近一次注入。
 * @returns 撤销结果与一句话说明。
 */
export function unloadSnowLuma(pid?: number): Promise<{ ok: boolean; message: string }> {
  return callApi<{ ok: boolean; message: string }>('/snowluma/unload', {
    method: 'POST',
    body: JSON.stringify(pid ? { pid } : {}),
  })
}

/**
 * 读 SnowLuma 看到的 QQ 进程列表（面板「看看有哪些 QQ 进程」）。
 * @returns 进程列表；控制台登不上时 ok=false + 原因。
 */
export function listSnowLumaProcesses(): Promise<{ ok: boolean; message?: string; list: SnowLumaProcess[] }> {
  return callApi<{ ok: boolean; message?: string; list: SnowLumaProcess[] }>('/snowluma/processes')
}

/**
 * 让机器人号给管理员发一条自测消息（向导第 5 步）。
 * @returns 发送结果与一句话说明。
 */
export function sendTestMessage(): Promise<{ ok: boolean; message: string }> {
  return callApi<{ ok: boolean; message: string }>('/snowluma/test-send', { method: 'POST' })
}

/**
 * 重置 SnowLuma 控制台密码（会重启 SnowLuma，机器人号需要重新接入）。
 * @returns 结果与一句话说明。
 */
export function resetSnowLumaPassword(): Promise<{ ok: boolean; message: string }> {
  return callApi<{ ok: boolean; message: string }>('/snowluma/reset-password', { method: 'POST' })
}

/**
 * 看插件现在存的控制台密码（只在本机面板里看得到）。
 * @returns 密码与来源（自动生成 / 主人自己设的）。
 */
export function readSnowLumaPassword(): Promise<{ ok: boolean; password: string; auto: boolean }> {
  return callApi<{ ok: boolean; password: string; auto: boolean }>('/snowluma/password')
}

/**
 * 读全部会话的读写权限。
 * @returns 权限列表与主人私聊 id。
 */
export function fetchAccess(): Promise<AccessPayload> {
  return callApi<AccessPayload>('/access')
}

export interface SessionContact {
  chatId: string
  name: string
  nickname?: string
}

export interface SessionContactsPayload {
  ok: boolean
  contacts?: SessionContact[]
  message?: string
}

export function fetchSessionContacts(kind: 'group' | 'private'): Promise<SessionContactsPayload> {
  return callApi<SessionContactsPayload>(kind === 'group' ? '/sessions/groups' : '/sessions/friends')
}

export function fetchSessionActivity(): Promise<{ ok: boolean; lastMessageAt?: Record<string, number> }> {
  return callApi('/sessions/activity')
}

export type MessageWindows = Record<string, { recommendedSeconds: number; seconds: number; override?: number }>

export function fetchMessageWindows(): Promise<{ ok: boolean; conversations?: MessageWindows }> {
  return callApi('/message-windows')
}

/**
 * 改某个会话的消息窗口。
 * @param chatId 会话 id（group:123 / private:789）。
 * @param seconds 'auto' 表示跟随推荐值，数字表示固定秒数。
 * @returns 保存结果。
 */
export function setMessageWindow(chatId: string, seconds: number | 'auto'): Promise<{ ok: boolean; message?: string }> {
  return callApi('/message-windows', {
    method: 'POST',
    body: JSON.stringify({ chatId, seconds }),
  })
}

/**
 * 改某个会话的读 / 写开关；打开读权限会顺带启动历史回补。
 * @param chatId 会话 id（group:123 / private:789）。
 * @param patch 要改的开关。
 * @returns 改完的权限与是否启动了回补。
 */
export function setChatAccess(chatId: string, patch: { read?: boolean; write?: boolean }): Promise<AccessChange> {
  return callApi<AccessChange>(`/access/${encodeURIComponent(chatId)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

/**
 * 读回补进度快照（面板每 2 秒轮询一次）。
 * @returns 当前会话、排队数与最近一次完成。
 */
export function fetchBackfill(): Promise<BackfillPayload> {
  return callApi<BackfillPayload>('/backfill')
}

/**
 * 读缺口列表。
 * @param chatId 只查某个会话；不传查全部。
 * @returns 缺口数组。
 */
export function fetchGaps(chatId?: string): Promise<{ ok: boolean; gaps: GapItem[]; message?: string }> {
  const query = chatId ? `?chatId=${encodeURIComponent(chatId)}` : ''
  return callApi<{ ok: boolean; gaps: GapItem[]; message?: string }>(`/gaps${query}`)
}

/**
 * 读某个会话最近的消息（消息调试页用）。
 * @param chatId 会话 id。
 * @param limit 最多取多少条（按时间升序返回最后 limit 条）。
 * @returns 消息数组与失败原因。
 */
export function fetchMessages(
  chatId: string,
  limit = 200,
): Promise<{ ok: boolean; chatId?: string; messages: FeedMessage[]; message?: string }> {
  return callApi<{ ok: boolean; chatId?: string; messages: FeedMessage[]; message?: string }>(
    `/feed/${encodeURIComponent(chatId)}?limit=${limit}`,
  )
}

/**
 * 按会话清除消息、游标与缺口（不可恢复，后端会写 audit）。
 * @param chatId 会话 id。
 * @returns 删掉的消息 / 游标 / 缺口数量。
 */
export function clearChatFeed(
  chatId: string,
): Promise<{ ok: boolean; chatId: string; removed: number; cursors: boolean; gaps: number; message?: string }> {
  return callApi<{ ok: boolean; chatId: string; removed: number; cursors: boolean; gaps: number; message?: string }>(
    `/feed/${encodeURIComponent(chatId)}`,
    { method: 'DELETE' },
  )
}

/** 空配置：接口还没回来时先用它占位。 */
export const EMPTY_DRAFT: ConfigDraft = {
  botQQ: '',
  userQQ: '',
  autoAttach: false,
  snowluma: { dir: '', autoStart: false },
}

/** mock 世界里一个可扮演的发送者。 */
export interface MockSender {
  uin: string
  nick: string
}

/** 「agent 调试」面板左侧的一个会话（与宿主 MockChatView 对应）。 */
export interface MockChat {
  chatId: string
  kind: 'group' | 'private'
  name: string
  /** master 是否在这个会话里。 */
  ownerIn: boolean
  /** 群成员数（含机器人）；私聊为 2。 */
  memberCount: number
  /** 面板上可扮演的发送者。 */
  senders: MockSender[]
  /** 已累积的消息条数。 */
  count: number
  /** 最近一条消息；还没消息时为 null。 */
  last: { nick: string; text: string; at: number } | null
}

/** GET /luma/api/mock/chats 的响应。 */
export interface MockChatsPayload {
  ok: boolean
  chats: MockChat[]
  message?: string
}

/**
 * 读 mock 世界的会话列表（agent 调试页左侧）。
 * @returns 会话数组与失败原因。
 */
export function fetchMockChats(): Promise<MockChatsPayload> {
  return callApi<MockChatsPayload>('/mock/chats')
}

/**
 * 读 mock 世界某个会话的消息。
 * @param chatId 会话 id。
 * @param limit 最多取多少条，默认 200。
 * @returns 消息数组与失败原因。
 */
export function fetchMockFeed(
  chatId: string,
  limit = 200,
): Promise<{ ok: boolean; chatId?: string; messages: FeedMessage[]; message?: string }> {
  return callApi<{ ok: boolean; chatId?: string; messages: FeedMessage[]; message?: string }>(
    `/mock/feed/${encodeURIComponent(chatId)}?limit=${limit}`,
  )
}

/**
 * 在 mock 世界里以某个人类身份发消息（落库后会触发 agent 接入点）。
 * @param chatId 会话 id。
 * @param senderUin 发送者 QQ 号（从会话的 senders 里选）。
 * @param text 消息内容。
 * @returns 是否成功与失败原因。
 */
export function sendMockMessage(
  chatId: string,
  senderUin: string,
  text: string,
): Promise<{ ok: boolean; mid?: string; message?: string }> {
  return callApi<{ ok: boolean; mid?: string; message?: string }>('/mock/send', {
    method: 'POST',
    body: JSON.stringify({ chatId, senderUin, text }),
  })
}

/**
 * 清空 mock 世界的全部消息（agent 调试页「重置模拟」）。
 * @returns 是否成功与失败原因。
 */
export function resetMockWorld(): Promise<{ ok: boolean; message?: string }> {
  return callApi<{ ok: boolean; message?: string }>('/mock/reset', { method: 'POST' })
}

/** agent 任务状态（与宿主 JobState 对应）。 */
export type AgentJobState = 'needs_info' | 'running' | 'done' | 'stopped'

/** agent 的任务（与宿主 Job 对应）。 */
export interface AgentJob {
  id: string
  name: string
  description: string
  abstract: string
  state: AgentJobState
  /** 已执行工具次数（面板只展示条数）。 */
  toolExecutionResults: { name: string; at: number }[]
  createdAt: number
  updatedAt: number
}

/** agent 的订阅（与宿主 Subscription 对应）。 */
export interface AgentSubscription {
  id: string
  title: string
  jobId: string | null
  scope: { kind: 'group' | 'private'; chatId: string; senders: string[] | null }[]
  trigger:
    | { type: 'keyword'; keywords: string[] }
    | { type: 'semantic'; instruction: string }
    | { type: 'reply'; mid: string; instruction: string }
  once: boolean
  triggerAction: string
  dshContinue?: { sessionId?: string; revoked?: boolean }
  status: 'active' | 'ended'
  triggeredCount: number
  lastTriggeredAt: number | null
  createdAt: number
}

/** agent 的定时（与宿主 Scheduler 对应）。 */
export interface AgentScheduler {
  id: string
  title: string
  jobId: string | null
  trigger: { type: 'once'; at: number } | { type: 'cron'; expression: string; timezone: string }
  triggerAction: string
  status: 'active' | 'paused' | 'ended'
  /** 程序维护的下一次触发时间；暂停或结束时为 null。 */
  nextRunAt: number | null
  lastRunAt: number | null
  runCount: number
  createdAt: number
}

/** agent 的一条活动日志。 */
export interface AgentEvent {
  seq: number
  at: number
  kind: 'message' | 'skip' | 'wake' | 'round' | 'tool' | 'error' | 'stop'
  text: string
}

/** GET /luma/api/agent/state 的响应。 */
export interface AgentStatePayload {
  ok: boolean
  busy: boolean
  queue: number
  jobs: AgentJob[]
  subscriptions: AgentSubscription[]
  schedulers: AgentScheduler[]
  events: AgentEvent[]
  message?: string
}

/**
 * 读 agent 现场快照（任务 / 订阅 / 活动日志），agent 调试页每 2 秒轮询。
 * @returns 快照与失败原因。
 */
export function fetchAgentState(): Promise<AgentStatePayload> {
  return callApi<AgentStatePayload>('/agent/state')
}

/**
 * 读真实 QQ 接入的 agent 现场快照（agent 管理页每 2 秒轮询）。
 * @returns 快照与失败原因；真实 agent 还没启动时 ok=false。
 */
export function fetchLiveAgentState(): Promise<AgentStatePayload> {
  return callApi<AgentStatePayload>('/agent/live')
}

/**
 * 清空 agent 的任务 / 订阅 / 日志（与「重置模拟」一起用）。
 * @returns 是否成功与失败原因。
 */
export function resetAgentState(): Promise<{ ok: boolean; message?: string }> {
  return callApi<{ ok: boolean; message?: string }>('/agent/reset', { method: 'POST' })
}

/**
 * 调一次宿主接口；网络或 JSON 出错都包成同一形状，面板只判断 ok。
 * @param path 相对 /luma/api 的路径。
 * @param init fetch 参数（method / body 等）。
 * @returns 解析后的响应体。
 */
export async function callApi<T extends { ok?: boolean; message?: string }>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  let response: Response
  try {
    response = await fetch(API + path, {
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      ...init,
    })
  } catch (error) {
    return { ok: false, message: `宿主接口 ${path} 没响应：${(error as Error).message}` } as T
  }
  let text = ''
  try {
    text = await response.text()
  } catch (error) {
    return { ok: false, message: `宿主接口 ${path} 的响应读不出来：${(error as Error).message}` } as T
  }
  // 空响应基本只有一个原因：宿主里跑的还是旧版插件，这个路径根本没注册（404 没有 body）
  if (!text) {
    return {
      ok: false,
      message:
        response.status === 404
          ? `宿主没有 ${path} 这个接口（HTTP 404）：插件还是旧版本，重启一下 DSH 再试`
          : `宿主接口 ${path} 返回了空响应（HTTP ${response.status}）`,
    } as T
  }
  try {
    return JSON.parse(text) as T
  } catch {
    return { ok: false, message: `宿主接口 ${path} 返回的不是 JSON（HTTP ${response.status}）` } as T
  }
}

/**
 * 把时间戳格式化成 HH:mm（连接时间的展示用）。
 * @param t 毫秒时间戳。
 * @returns 时:分。
 */
export function formatClock(t: number): string {
  const date = new Date(t)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}
