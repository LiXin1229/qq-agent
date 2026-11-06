// Luma · OneBot v11 协议类型（纯类型，运行时零成本）
//
// 只声明本插件真正会用到的形状。外部数据一律先当 unknown，用 events.ts 里的收窄函数转过来。

/** 消息段：{ type: 'text', data: { text: '你好' } }。 */
export interface OneBotSegment {
  type: string
  data?: Record<string, unknown>
}

/** 消息本体：字符串（CQ 码形式）或消息段数组。SnowLuma 默认给数组。 */
export type OneBotMessage = string | OneBotSegment[]

/** 事件包的公共部分；没有声明的字段也能访问，只是类型是 unknown。 */
export interface OneBotEvent {
  post_type?: string
  message_type?: string
  notice_type?: string
  sub_type?: string
  self_id?: number
  user_id?: number
  group_id?: number
  message_id?: number
  target_id?: number
  message?: OneBotMessage
  raw_message?: string
  time?: number
  sender?: { user_id?: number; nickname?: string; card?: string }
  [key: string]: unknown
}

/** OneBot 接口回包。 */
export interface OneBotApiResponse {
  status?: string
  retcode?: number
  data?: unknown
  message?: string
  wording?: string
}

/** get_login_info 的 data。 */
export interface OneBotLoginInfo {
  user_id?: number
  nickname?: string
}

/** 网关地址：从 SnowLuma 配置读出来，或主人手填。 */
export interface OneBotEndpoint {
  httpUrl: string
  wsUrl: string
  httpToken: string
  wsToken: string
}

/** 网关连接状态。 */
export type OneBotState = 'stopped' | 'connecting' | 'connected' | 'disconnected' | 'unconfigured'
