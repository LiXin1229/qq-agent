// Luma · feed / 回补共用的数据形状（本层只有类型，没有逻辑）
//
// 形状定义见《QQ 消息接收与存储机制》§3.2：一行一条 JSON，落盘顺序是到达顺序，
// `at` 才是事件时间——回补会插入更早的消息，读取端一律按 `at` 排序。

/** feed 一行记录：设计文档 §3.2 的 TypeScript 形状。 */
export interface FeedRecord {
  /** 结构版本：将来改字段时用来迁移。 */
  v: 1
  /** 会话 id：'group:123' | 'private:789'。 */
  chatId: string
  /** 会话类型，和 chatId 前缀一致，读的时候不用再拆。 */
  kind: 'group' | 'private'
  /** QQ 消息 ID，幂等主键首选；拿不到时为 null。 */
  mid: string | null
  /** OneBot message_seq，翻页用；拿不到时为 null。 */
  seq: number | null
  /** 事件时间（ms）；落盘顺序 ≠ at 顺序，读取端排序。 */
  at: number
  /** 发送者 QQ 号。 */
  uid: string
  /** 发送者昵称。 */
  nick: string
  /** 群名片角色（owner / admin / member），私聊为空串。 */
  role: string
  /** 归一化纯文字：@ 写「@昵称」，图片写「[图片]」。 */
  text: string
  /** 消息段类型列表，如 ['text', 'image']。 */
  segs: string[]
  /** 是否 @ 了机器人（分诊 directed 判定的原始依据）。 */
  atBot: boolean
  /** 回复的目标消息 id；不是回复时为 null。 */
  replyTo: string | null
  /** 撤回墓碑：true 表示这条已被撤回，原文保留不删。 */
  recalled: boolean
  /** live = 实时收到或确认发送；backfill = 从网关历史回补拿到。 */
  src: 'live' | 'backfill'
  /** 回补原因：grant 首次授予 / restart 开机补齐 / reconnect 重连补齐；live 时为 null。 */
  bf: 'grant' | 'restart' | 'reconnect' | null
}

/** 每会话游标：cursors.json 的一格，回补命中它就知道从哪接上。 */
export interface Cursor {
  /** 最后一条已知消息 id。 */
  lastMid: string | null
  /** 最后一条已知消息 seq。 */
  lastSeq: number | null
  /** 最后一条已知消息的事件时间（ms）。 */
  lastAt: number
}

/** 补不回来的缺口：gaps.json 的一格，回答「为什么更早的没有了」。 */
export interface Gap {
  /** 会话 id。 */
  chatId: string
  /** 记录缺口的时刻（ms）。 */
  at: number
  /** 原因：'grant回补到头' | '回溯不到游标' | '超上限' | '连接中断' 等。 */
  reason: string
  /** 缺口起点消息 id（不知道时为 null）。 */
  fromMid?: string | null
  /** 是哪次回补发现的（连接中断缺口固定记 reconnect）。 */
  bf: 'grant' | 'restart' | 'reconnect'
  /** 断线窗口起点（ms）：「连接中断」类缺口才有，其他缺口为 null。 */
  fromAt?: number | null
  /** 断线窗口终点（ms）：「连接中断」类缺口才有，其他缺口为 null。 */
  toAt?: number | null
}
