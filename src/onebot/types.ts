// Luma · OneBot 相关的类型（纯类型，运行时零成本）
//
// 事件接入在 onebot/gateway.ts（正向 WS 客户端 + 断线重连）；
// 这里给出「地址形状」与「事件形状」，供探测、网关与 store/ingress.ts 消费。

/** 网关地址：从 SnowLuma 配置读出来的 OneBot HTTP / WS 地址。 */
export interface OneBotEndpoint {
  httpUrl: string
  wsUrl: string
  httpToken: string
  wsToken: string
}

/**
 * OneBot v11 推上来的一个事件（宽进：字段都当可选，用到的才按类型取）。
 * 连接层重写后负责把 WS/HTTP 事件原样回调给 store/ingress.ts。
 */
export interface OnebotEvent {
  /** 事件大类：message / message_sent / notice / request / meta_event。 */
  post_type?: string
  /** 消息类事件的会话类型：group / private。 */
  message_type?: string
  /** 通知类事件的子类型：group_recall / friend_recall / group_upload / notify 等。 */
  notice_type?: string
  /** 请求类事件的子类型：friend / group。 */
  request_type?: string
  /** 事件时间（秒）。 */
  time?: number
  /** 机器人自己的 QQ 号。 */
  self_id?: number | string
  /** QQ 消息 id。 */
  message_id?: number | string
  /** SnowLuma 另给的真实消息 id。 */
  real_id?: number | string
  /** OneBot message_seq。 */
  message_seq?: number | string
  /** 群号。 */
  group_id?: number | string
  /** 发送者 / 触发者 QQ 号（私聊时即会话对象）。 */
  user_id?: number | string
  /** 消息段数组或 CQ 码字符串。 */
  message?: unknown
  /** 原始 CQ 码文本。 */
  raw_message?: string
  /** 发送者信息。 */
  sender?: {
    user_id?: number | string
    nickname?: string
    card?: string
    role?: string
  }
  /** 请求事件的 flag（审批时要带回去）。 */
  flag?: string
  /** 请求事件的附言。 */
  comment?: string
  /** 其余字段原样保留，落盘时可整体序列化。 */
  [key: string]: unknown
}
