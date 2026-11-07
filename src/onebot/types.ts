// Luma · OneBot 相关的类型（纯类型，运行时零成本）
//
// 连接逻辑（客户端、事件解析、状态机）已移除，等着重写；
// 这里只留下 SnowLuma 探测进程/端口时要用的「地址」形状。

/** 网关地址：从 SnowLuma 配置读出来的 OneBot HTTP / WS 地址。 */
export interface OneBotEndpoint {
  httpUrl: string
  wsUrl: string
  httpToken: string
  wsToken: string
}
