// Luma · 消费边界：给下游（Signal / 会话 / 任务）读数据的一层薄封装
//
// 设计见《QQ 消息接收与存储机制》§4.4 / §六：
//   - 撤销读后消费链必须整体跳过：readContext 每次现查权限热表，不缓存结果；
//   - 回补积压里的 directed 信号只有「新鲜」的才允许开/续会话，超过 10 分钟的只进上下文。
// validUntil / 语义订不订阅不在这层，那是 Signal 生成的事；这层只保证数据面干净。

import type { AccessStore } from '../core/store/access.js'
import type { Feed, ReadOptions } from './feed.js'
import type { FeedRecord } from './types.js'

/** 「新鲜」阈值：回补来的 directed 记录与现在的距离超过 10 分钟就只进上下文、不打扰。 */
export const FRESH_DIRECTED_MS = 10 * 60 * 1000

/**
 * 按会话读上下文：没有读权限直接返回空数组（撤销读后上下文/订阅/任务全部跳过）。
 * @param feed feed 实例。
 * @param access 权限热表。
 * @param chatId 会话 id。
 * @param opts 透传给 feed.read 的时间窗口与条数限制。
 * @returns 按 at 升序的记录；无权时为空数组。
 */
export function readContext(feed: Feed, access: AccessStore, chatId: string, opts: ReadOptions = {}): FeedRecord[] {
  if (!access.canRead(chatId)) return []
  return feed.read(chatId, opts)
}

/**
 * 判断一条 directed 记录是否足够新鲜、可以据此开或续会话。
 * live 收到的恒为 true；回补来的按「at 距现在 ≤ 10 分钟」判定（未来时间也算新鲜）。
 * @param rec feed 记录（调用方只对 directed 记录调用）。
 * @param now 当前时刻（ms），由调用方注入。
 * @returns 新鲜返回 true。
 */
export function isFreshDirected(rec: FeedRecord, now: number): boolean {
  if (rec.src === 'live') return true
  return now - rec.at <= FRESH_DIRECTED_MS
}
