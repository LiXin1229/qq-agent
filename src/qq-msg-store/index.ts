// Luma · QQ 消息接收与存储机制（L1 感知层）的唯一对外入口
//
// 本目录把《QQ 消息接收与存储机制》涉及的全部代码聚合在一起：
//   权限（access）→ 事件入口（ingress）→ 落盘（feed）→ 回补（backfill / cursors / history）
//   → 消费边界（context）→ 留痕（audit）→ 运行时装配（runtime）。
//
// 目录外部（host.ts、host/routes.ts 以及将来的会话 / 订阅 / 任务 / 投递层）**只允许**
// 从本文件导入，不直接引用目录内的实现文件。这样目录内部可以自由拆分与重构，
// 对外契约只由这里维护。内部单测仍可按文件深引用（测的就是实现本身）。

// ---------- 运行时装配：外部只需要这一个工厂 ----------

/** 创建感知层运行时；权限、落盘、回补、清除、事件入口都挂在返回值上。 */
export { createFeedRuntime } from './runtime.js'
export type { FeedRuntime, FeedRuntimeOptions, BackfillView, AccessChange, RemoveResult } from './runtime.js'

// ---------- 消费边界：下游读数据只走这两个函数 ----------

/** 按会话读上下文（无读权限返回空）；10 分钟新鲜度判定。 */
export { readContext, isFreshDirected, FRESH_DIRECTED_MS } from './context.js'
export type { AccessStore } from './access.js'
export type { Feed, ReadOptions } from './feed.js'

// ---------- 网关历史：装配层注入给运行时的 fetch ----------

/** 拉群聊 / 私聊历史，以及网关原始消息的形状。 */
export { toFeedRecord, fetchGroupHistory, fetchFriendHistory } from './history.js'
export type { HistoryMsg, HistoryOptions } from './history.js'

// ---------- 共享数据形状：下游对账 / 断言用 ----------

/** feed 记录、游标、缺口、权限记录的形状（设计文档 §2.3 / §3.2）。 */
export type { FeedRecord, Cursor, Gap } from './types.js'
export type { ChatPerms } from './access.js'
