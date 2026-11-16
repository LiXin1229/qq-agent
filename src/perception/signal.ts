// Luma · 感知层 · Signal 生成（分步实现方案第 1 步）：feed 记录 → 硬过滤 → 聚合 → Signal
//
// 本层刻意是纯函数：
//   - 不读写磁盘、不起定时器、不调模型；同一份输入（含 options.now）输出逐字节一致；
//   - 只做规则能确定的事：谁在哪个会话、有没有点名、多急、多久过期、来源可不可信；
//   - confidence 表达的是「与订阅相关」，属于第 5 步语义精判，本层一律给 0，不用它做任何决策；
//   - 过期信号在生成时按 options.now 丢弃；下游拿到后还可以用 isExpired 再挡一次。
//
// 分诊优先级（与设计文档一致）：@机器人 / 私聊 / 回复机器人消息 → directed，直接进会话；
// 没有点名的 → 不进 directed，留给订阅漏斗（本层只负责把信号做出来）。

import { createHash } from 'node:crypto'

import type { FeedRecord } from '../store/types.js'

/** 一段对话的默认聚合窗口：10 分钟内连续消息算同一个信号。 */
export const DEFAULT_EPISODE_WINDOW_MS = 10 * 60 * 1000

/** directed 信号的默认有效期：与「积压 directed 超过 10 分钟只进上下文」同一口径。 */
export const DEFAULT_DIRECTED_TTL_MS = 10 * 60 * 1000

/** 普通群消息的默认有效期：一小时内的闲聊还值得看。 */
export const DEFAULT_AMBIENT_TTL_MS = 60 * 60 * 1000

/** request 类（好友 / 入群申请）的默认有效期：一天内处理都算及时。 */
export const DEFAULT_REQUEST_TTL_MS = 24 * 60 * 60 * 1000

/** 无人点名的消息硬过滤长度：少于这个字数视为「嗯 / 好 / 表情」级别的噪音。 */
export const DEFAULT_MIN_LENGTH = 4

/** 聚合后最多带多少条前文进 context，避免信号本身变成一坨日志。 */
export const DEFAULT_CONTEXT_LIMIT = 10

/** 信号种类：本层只会产出 message / request，其余是给后续步骤预留的形状。 */
export type SignalKind = 'message' | 'notice' | 'request' | 'timer' | 'external'

/** directed 的三种来源：@ 点名 / 私聊 / 回复机器人消息。 */
export type DirectedVia = 'at' | 'dm' | 'reply'

/** 点名信息：to 固定是机器人，thread 是同一条对话线的锚点。 */
export interface SignalDirected {
  /** 被点名的对象：当前只有机器人。 */
  to: 'bot'
  /** 怎么点到的。 */
  via: DirectedVia
  /** 对话线：优先用回复目标，其次是本条消息 id。 */
  thread: string
}

/** 来源可信度：谁说的、有没有核实、是陈述还是转述。 */
export interface SignalCredibility {
  /** 说话人身份。 */
  source: 'owner' | 'admin' | 'member' | 'unknown'
  /** 是否已核实；第 1 步没有核实手段，恒为 false。 */
  verified: boolean
  /** 陈述 / 转述（合并转发等）。 */
  claim: '陈述' | '转述'
}

/** 信号来源：从哪条消息、由谁发出。 */
export interface SignalSource {
  /** 会话类型。 */
  kind: 'group' | 'private'
  /** 群号；私聊时没有。 */
  groupId?: string
  /** 触发信号的那条消息 id。 */
  messageId: string | null
  /** 发送者 QQ 号。 */
  sender: string
  /** 发送者昵称。 */
  senderName: string
}

/** 生成依据：规则名、是否用过模型、聚合了多少条、涉及哪些消息 id。 */
export interface SignalEvidence {
  /** 规则标识，如 directed:at / episode:ambient / request:perception。 */
  rule: string
  /** 用过的模型；第 1 步没有模型，恒为 null。 */
  model: null
  /** 聚合进这个信号的消息条数。 */
  count: number
  /** 聚合进这个信号的消息 id（缺 id 的跳过）。 */
  mids: string[]
}

/** Signal：感知层与编排层之间唯一的结构化接口。 */
export interface Signal {
  /** 稳定 id：同一段输入重复生成结果一致。 */
  id: string
  /** 信号时间（聚合窗口内最后一条消息的事件时间）。 */
  at: number
  /** 信号种类。 */
  kind: SignalKind
  /** 来源。 */
  source: SignalSource
  /** 触发内容（聚合时取最后一条消息）。 */
  content: string
  /** 同一段对话里更早的消息（按时间升序，最多 contextLimit 条）。 */
  context: string[]
  /** 规则给出的原因，供通知里回答「为什么提醒我」。 */
  reason: string
  /** 与订阅的相关度；语义精判之前恒为 0。 */
  confidence: number
  /** 紧急度：0 不急，1 立刻说。 */
  urgency: number
  /** 过期时刻（含）；下游消费前用 isExpired 判断。 */
  validUntil: number
  /** 点名信息；没人点名时为 null。 */
  directed: SignalDirected | null
  /** 来源可信度。 */
  credibility: SignalCredibility
  /** 生成依据。 */
  evidence: SignalEvidence
}

/** 生成 Signal 需要的配置。全部可选，默认值见文件顶部常量。 */
export interface SignalOptions {
  /** 机器人 QQ 号：过滤自发消息、判定「回复的是不是机器人」。 */
  selfUin?: string
  /** 主人 QQ 号：判定来源是否 owner、私聊紧急度。 */
  ownerUin?: string
  /** 已知的其他机器人号：硬过滤（头衔过滤之外的兜底）。 */
  botUins?: Iterable<string>
  /** 机器人发过的消息 id：用来判定 replyTo 是不是回复机器人。 */
  botMessageIds?: Iterable<string>
  /** 只在这些会话里生成信号（无关群硬过滤）；不传表示不限制。 */
  chats?: Iterable<string>
  /** 当前时刻（ms）：传了就在生成时丢弃已过期信号；不传则全部返回，交给下游过滤。 */
  now?: number
  /** 聚合窗口（ms），默认 10 分钟。 */
  episodeWindowMs?: number
  /** directed 信号有效期（ms），默认 10 分钟。 */
  directedTtlMs?: number
  /** 普通消息有效期（ms），默认 1 小时。 */
  ambientTtlMs?: number
  /** request 类有效期（ms），默认 24 小时。 */
  requestTtlMs?: number
  /** 无人点名的消息最短长度（字符数），默认 4。 */
  minLength?: number
  /** context 最多保留的条数，默认 10。 */
  contextLimit?: number
}

/** 一个聚合中的对话（内部结构，不对外）。 */
interface Cluster {
  /** 聚合键：会话 + 点名方式 + 对话线；request 按单条独立。 */
  key: string
  /** 聚合进来的记录，按时间升序。 */
  records: FeedRecord[]
  /** 这段对话的点名信息。 */
  directed: SignalDirected | null
  /** 信号种类。 */
  kind: SignalKind
  /** 最后一条记录的时间，用来判断下一条还属不属于同一段。 */
  lastAt: number
}

/**
 * 字符串比较：不用 localeCompare，保证跨环境逐字节一致。
 * @param a 左值。
 * @param b 右值。
 * @returns 负数 / 0 / 正数。
 */
function compareText(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/**
 * 判断是不是 request 类记录（ingress 用 segs=['request'] 标记）。
 * @param rec feed 记录。
 * @returns request 返回 true。
 */
function isRequest(rec: FeedRecord): boolean {
  return rec.segs.includes('request')
}

/**
 * 「纯占位」文本：只有 [图片] [表情] 这类归一化占位，没有实际文字。
 * @param text 归一化文本。
 * @returns 纯占位返回 true。
 */
function placeholderOnly(text: string): boolean {
  return /^(?:\s*\[[^\]]*\])+\s*$/.test(text)
}

/**
 * 对话线锚点：回复目标优先，其次本条消息 id，最后退到 seq / 发送者与时间。
 * @param rec feed 记录。
 * @returns 非空锚点字符串。
 */
function threadOf(rec: FeedRecord): string {
  if (rec.replyTo !== null && rec.replyTo !== '') return rec.replyTo
  if (rec.mid !== null && rec.mid !== '') return rec.mid
  if (rec.seq !== null) return `seq:${rec.seq}`
  return `${rec.uid}@${rec.at}`
}

/**
 * 记录排序：at 升序，同刻按 mid / seq / uid 兜底，保证乱序输入也得到同一结果。
 * @param a 左记录。
 * @param b 右记录。
 * @returns 比较结果。
 */
function compareRecords(a: FeedRecord, b: FeedRecord): number {
  if (a.at !== b.at) return a.at - b.at
  const byMid = compareText(a.mid ?? '', b.mid ?? '')
  if (byMid !== 0) return byMid
  const bySeq = (a.seq ?? -1) - (b.seq ?? -1)
  if (bySeq !== 0) return bySeq
  return compareText(a.uid, b.uid)
}

/**
 * 判定一条记录是不是点名机器人。
 * 优先级：@机器人 → 私聊 → 回复机器人消息；三者都是纯规则，不依赖语义。
 * @param rec feed 记录。
 * @param selfUin 机器人 QQ 号（空串表示不知道）。
 * @param botMessageIds 机器人发过的消息 id 集合。
 * @param uidByMid 输入里出现过的 mid → uid，用来识别「回复的是机器人自己的消息」。
 * @returns 点名信息；没点名返回 null。
 */
function directedOf(
  rec: FeedRecord,
  selfUin: string,
  botMessageIds: ReadonlySet<string>,
  uidByMid: ReadonlyMap<string, string>,
): SignalDirected | null {
  if (isRequest(rec)) return null
  const thread = threadOf(rec)
  if (rec.atBot) return { to: 'bot', via: 'at', thread }
  if (rec.kind === 'private') return { to: 'bot', via: 'dm', thread }
  if (rec.replyTo !== null && rec.replyTo !== '') {
    if (botMessageIds.has(rec.replyTo)) return { to: 'bot', via: 'reply', thread }
    if (selfUin !== '' && uidByMid.get(rec.replyTo) === selfUin) return { to: 'bot', via: 'reply', thread }
  }
  return null
}

/**
 * 硬过滤：命中任何一条就不生成信号。
 * 顺序上先挡掉身份 / 范围 / 撤回 / 空消息，再按「有没有点名」决定长度与占位过滤。
 * @param rec feed 记录。
 * @param directed 点名信息。
 * @param cfg 归一化后的配置。
 * @returns 该丢弃返回 true。
 */
function filteredOut(
  rec: FeedRecord,
  directed: SignalDirected | null,
  cfg: {
    selfUin: string
    botUins: ReadonlySet<string>
    chats: ReadonlySet<string> | null
    minLength: number
  },
): boolean {
  if (rec.recalled) return true
  if (cfg.chats !== null && !cfg.chats.has(rec.chatId)) return true
  if (rec.uid !== '' && cfg.selfUin !== '' && rec.uid === cfg.selfUin) return true
  if (cfg.botUins.has(rec.uid)) return true

  const text = rec.text.trim()
  if (text === '') return true
  if (isRequest(rec)) return false
  if (directed !== null) return false
  if (placeholderOnly(text)) return true
  return text.length < cfg.minLength
}

/**
 * 把 request 记录的原文（整段事件 JSON）整理成可读内容。
 * @param rec request 记录。
 * @returns 形如「[好友申请]：我是小明」的内容。
 */
function requestContent(rec: FeedRecord): string {
  try {
    const parsed = JSON.parse(rec.text) as { request_type?: unknown; comment?: unknown }
    const type = parsed.request_type === 'group' ? '入群申请' : parsed.request_type === 'friend' ? '好友申请' : '请求'
    const comment = typeof parsed.comment === 'string' ? parsed.comment.trim() : ''
    return comment === '' ? `[${type}]` : `[${type}]：${comment}`
  } catch {
    return '[请求]'
  }
}

/**
 * 单条记录的紧急度。
 * @param rec feed 记录。
 * @param directed 点名信息。
 * @param ownerUin 主人 QQ 号。
 * @returns 0–1 的紧急度。
 */
function urgencyOf(rec: FeedRecord, directed: SignalDirected | null, ownerUin: string): number {
  const fromOwner = ownerUin !== '' && rec.uid === ownerUin
  if (directed !== null) {
    if (directed.via === 'dm') return fromOwner ? 0.9 : 0.8
    return 0.7
  }
  if (isRequest(rec)) return 0.1
  if (fromOwner) return 0.4
  return rec.role === 'owner' || rec.role === 'admin' ? 0.4 : 0.2
}

/**
 * 来源可信度：按身份给 source，按消息段判断是不是转述。
 * @param rec feed 记录（取聚合里的最后一条）。
 * @param ownerUin 主人 QQ 号。
 * @returns 可信度。
 */
function credibilityOf(rec: FeedRecord, ownerUin: string): SignalCredibility {
  const source: SignalCredibility['source'] =
    ownerUin !== '' && rec.uid === ownerUin
      ? 'owner'
      : rec.role === 'owner' || rec.role === 'admin'
        ? 'admin'
        : rec.uid === ''
          ? 'unknown'
          : 'member'
  const forwarded = rec.segs.includes('forward') || rec.text.includes('[合并转发]')
  return { source, verified: false, claim: forwarded ? '转述' : '陈述' }
}

/**
 * 规则原因：让通知能直接回答「为什么提醒我」。
 * @param cluster 聚合片段。
 * @returns 中文原因。
 */
function reasonOf(cluster: Cluster): string {
  const count = cluster.records.length
  if (cluster.kind === 'request') return '好友 / 入群申请（只感知，不自动处理）'
  if (cluster.directed !== null) {
    const base =
      cluster.directed.via === 'at' ? '被 @ 点名' : cluster.directed.via === 'dm' ? '私聊消息' : '回复了机器人消息'
    return count > 1 ? `${base}（同段对话 ${count} 条）` : base
  }
  return count > 1 ? `群内连续发言 ${count} 条` : '群内发言'
}

/**
 * 把一段聚合结果落成 Signal；纯计算，不读时钟、不读外部状态。
 * @param cluster 聚合片段。
 * @param cfg 归一化后的配置。
 * @returns 信号；片段为空时返回 null（正常不会发生）。
 */
function buildSignal(
  cluster: Cluster,
  cfg: {
    ownerUin: string
    directedTtlMs: number
    ambientTtlMs: number
    requestTtlMs: number
    contextLimit: number
  },
): Signal | null {
  const first = cluster.records[0]
  const last = cluster.records[cluster.records.length - 1]
  if (first === undefined || last === undefined) return null

  const count = cluster.records.length
  const ttl =
    cluster.kind === 'request' ? cfg.requestTtlMs : cluster.directed !== null ? cfg.directedTtlMs : cfg.ambientTtlMs
  const content = cluster.kind === 'request' ? requestContent(last) : last.text.trim()
  const context = cluster.records
    .slice(0, -1)
    .map((rec) => rec.text.trim())
    .filter((text) => text !== '')
    .slice(-cfg.contextLimit)
  const urgency = Math.max(...cluster.records.map((rec) => urgencyOf(rec, cluster.directed, cfg.ownerUin)))
  const rule =
    cluster.kind === 'request'
      ? 'request:perception'
      : cluster.directed !== null
        ? `directed:${cluster.directed.via}`
        : 'episode:ambient'
  const seed = `${last.chatId}|${last.mid ?? ''}|${last.at}|${count}|${cluster.directed?.via ?? cluster.kind}`
  const groupId = last.kind === 'group' && last.chatId.startsWith('group:') ? last.chatId.slice(6) : undefined

  return {
    id: `sig_${createHash('sha1').update(seed).digest('hex').slice(0, 16)}`,
    at: last.at,
    kind: cluster.kind,
    source: {
      kind: last.kind,
      ...(groupId === undefined ? {} : { groupId }),
      messageId: last.mid,
      sender: last.uid,
      senderName: last.nick,
    },
    content,
    context,
    reason: reasonOf(cluster),
    confidence: 0,
    urgency,
    validUntil: last.at + ttl,
    directed: cluster.directed,
    credibility: credibilityOf(last, cfg.ownerUin),
    evidence: {
      rule,
      model: null,
      count,
      mids: cluster.records.map((rec) => rec.mid).filter((mid): mid is string => mid !== null),
    },
  }
}

/**
 * 判断信号是否已过期（validUntil 是最后一个有效时刻）。
 * @param signal 信号。
 * @param now 当前时刻（ms）。
 * @returns 已过期返回 true。
 */
export function isExpired(signal: Pick<Signal, 'validUntil'>, now: number): boolean {
  return signal.validUntil < now
}

/**
 * 从一批 feed 记录生成 Signal。
 * 过程：排序 → 逐条硬过滤 → 按「会话 + 点名方式 + 对话线」聚合 10 分钟窗口 → 落成信号；
 * 传了 now 时丢弃已过期信号，未传时全部返回（由下游用 isExpired 消费前再挡）。
 * @param records feed 记录（可乱序、可重复，函数不改动入参）。
 * @param options 生成配置。
 * @returns 按 at 升序的信号数组。
 */
export function generateSignals(records: readonly FeedRecord[], options: SignalOptions = {}): Signal[] {
  const cfg = {
    selfUin: options.selfUin ?? '',
    ownerUin: options.ownerUin ?? '',
    botUins: new Set(options.botUins ?? []),
    chats: options.chats === undefined ? null : new Set(options.chats),
    minLength: Math.max(1, options.minLength ?? DEFAULT_MIN_LENGTH),
    episodeWindowMs: Math.max(0, options.episodeWindowMs ?? DEFAULT_EPISODE_WINDOW_MS),
    directedTtlMs: Math.max(0, options.directedTtlMs ?? DEFAULT_DIRECTED_TTL_MS),
    ambientTtlMs: Math.max(0, options.ambientTtlMs ?? DEFAULT_AMBIENT_TTL_MS),
    requestTtlMs: Math.max(0, options.requestTtlMs ?? DEFAULT_REQUEST_TTL_MS),
    contextLimit: Math.max(0, options.contextLimit ?? DEFAULT_CONTEXT_LIMIT),
  }
  const botMessageIds = new Set(options.botMessageIds ?? [])

  /** mid → uid：先扫全量（含被过滤的自发消息），回复判定才认得出机器人自己。 */
  const uidByMid = new Map<string, string>()
  for (const rec of records) {
    if (rec.mid !== null && rec.mid !== '' && !uidByMid.has(rec.mid)) uidByMid.set(rec.mid, rec.uid)
  }

  const sorted = [...records].sort(compareRecords)
  const clusters: Cluster[] = []
  /** 每个聚合键当前开着的片段；窗口断开后换新片段。 */
  const open = new Map<string, Cluster>()

  for (const rec of sorted) {
    const directed = directedOf(rec, cfg.selfUin, botMessageIds, uidByMid)
    if (filteredOut(rec, directed, cfg)) continue

    const kind: SignalKind = isRequest(rec) ? 'request' : 'message'
    // 回复别人的消息不拆散对话线；只有「回复机器人某条消息」才按根消息分线
    const root = directed === null ? '' : (rec.replyTo ?? '')
    const key =
      kind === 'request'
        ? `${rec.chatId}|request|${threadOf(rec)}`
        : `${rec.chatId}|${directed?.via ?? 'ambient'}|${root}`
    const current = open.get(key)
    if (current !== undefined && rec.at - current.lastAt <= cfg.episodeWindowMs) {
      current.records.push(rec)
      current.lastAt = rec.at
      continue
    }
    const created: Cluster = { key, records: [rec], directed, kind, lastAt: rec.at }
    clusters.push(created)
    open.set(key, created)
  }

  const signals: Signal[] = []
  for (const cluster of clusters) {
    const signal = buildSignal(cluster, cfg)
    if (signal !== null) signals.push(signal)
  }
  signals.sort((a, b) => {
    if (a.at !== b.at) return a.at - b.at
    return compareText(a.id, b.id)
  })
  const now = options.now
  if (now === undefined) return signals
  return signals.filter((signal) => !isExpired(signal, now))
}
