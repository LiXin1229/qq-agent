// Luma · 感知层运行时装配：把权限 / feed / 游标 / 缺口 / 回补 / 事件入口串成一个单例
//
// 这是步骤 7 的最小装配层（完整宿主装配在后续步骤）：
//   - 路由层只拿这一个出口，不关心下面各 store 怎么建；
//   - grantRead 返回 changed:true 时立刻把会话排进回补队列（这一步在这里接）；
//   - 回补进度收成一份内存快照，面板轮询 /backfill 就能看到「正在同步：done/total」；
//   - 按会话清除统一走这里：feed 行 + 游标 + 缺口一起删，并写一条 audit 留痕。

import type { LogSink } from '../core/logger.js'
import { redact } from '../core/redact.js'
import { dataDir as lumaDataDir } from '../core/store.js'
import { createAccessStore } from './access.js'
import type { AccessStore, ChatPerms } from './access.js'
import type { HistoryMsg } from './history.js'
import { createAudit } from './audit.js'
import type { AuditStore } from './audit.js'
import { createBackfillWorker } from './backfill.js'
import type { BackfillProgress, BackfillReason, BackfillWorker } from './backfill.js'
import { openCursors, openGaps } from './cursors.js'
import type { CursorStore, GapStore } from './cursors.js'
import { openFeed } from './feed.js'
import type { Feed } from './feed.js'
import { createIngress } from './ingress.js'
import type { Ingress } from './ingress.js'
import type { FeedRecord } from './types.js'

/** 面板上要看的回补进度快照。 */
export interface BackfillView {
  /** 正在回补的会话与进度；空闲时为 null。 */
  current: { chatId: string; done: number; total: number } | null
  /** 已入队但还没跑完的作业数（含正在跑的）。 */
  pending: number
  /** 最近一次回补完成的会话；一次都没跑过时为 null。 */
  last: { chatId: string; at: number } | null
}

/** 改权限的结果（直接给面板接口当响应体）。 */
export interface AccessChange {
  /** 会话 id。 */
  chatId: string
  /** 改完之后的读权限。 */
  read: boolean
  /** 改完之后的写权限。 */
  write: boolean
  /** 本次是否真的改了权限（重复授予为 false）。 */
  changed: boolean
  /** 是否因此启动了历史回补。 */
  backfillStarted: boolean
  /** 完整权限记录（含授予 / 撤销时刻）。 */
  perms: ChatPerms
}

/** 按会话清除的结果。 */
export interface RemoveResult {
  /** 会话 id。 */
  chatId: string
  /** 删掉的消息条数。 */
  removed: number
  /** 游标是否一并删除。 */
  cursors: boolean
  /** 删掉的缺口条数。 */
  gaps: number
}

/** 创建运行时需要的依赖。 */
export interface FeedRuntimeOptions {
  /** 插件数据根目录；不传用 store.ts 的 dataDir()（受 LUMA_DATA_DIR 影响）。 */
  dataDir?: string
  /** 主人 QQ 号：主人私聊恒读写、不落 access.json。
   *  传函数时每次现取（面板改号后立即生效）。 */
  ownerUin: string | (() => string)
  /** 机器人 QQ 号：硬过滤自发消息、判定 atBot。 */
  selfUin: string | (() => string)
  /** 取当前时刻，默认 Date.now；测试注入假时钟。 */
  now?: () => number
  /** 日志出口。 */
  log?: LogSink
  /** 拉一页历史；连接层接好后由装配层注入，不传时回补只记日志。 */
  fetch?: (chatId: string, page: { seq?: number; messageId?: number; count: number }) => Promise<HistoryMsg[]>
  /** 每种回补原因的次数上限，默认 500 / 200 / 50。 */
  limits?: Record<BackfillReason, number>
  /** 单页条数，默认 50。 */
  pageSize?: number
  /** 相邻两次请求之间的等待，默认 500ms。 */
  requestIntervalMs?: number
  /** 等待实现；测试注入「只推进假时钟」的版本。 */
  sleep?: (ms: number) => Promise<void>
  /** 落盘后的分发出口（Signal / 会话路由的挂点）；默认什么都不做。 */
  dispatch?: (rec: FeedRecord) => void
}

/** 运行时出口：路由与面板只认这一层。 */
export interface FeedRuntime {
  /** 权限热表。 */
  access: AccessStore
  /** 消息存储。 */
  feed: Feed
  /** 游标。 */
  cursors: CursorStore
  /** 缺口。 */
  gaps: GapStore
  /** 敏感动作留痕。 */
  audit: AuditStore
  /** 回补队列。 */
  backfill: BackfillWorker
  /** 事件入口（连接层接上后由它喂事件）。 */
  ingress: Ingress
  /** 排一次 restart 回补（主人私聊 + 已授权会话），补上 DSH 关闭期间的消息；可重复调用，幂等靠 feed 与游标。 */
  start(): void
  /** 实时连接断线后重新连上（from→to 窗口没在收）：给授权会话记缺口并排 reconnect 回补。 */
  noteDisconnect(from: number, to: number): void
  /** 改读 / 写权限；授予读权限且真的变更时自动排回补。 */
  setAccess(chatId: string, patch: { read?: boolean; write?: boolean }): AccessChange
  /** 取回补进度快照（面板轮询）。 */
  backfillState(): BackfillView
  /** 按会话清除消息、游标、缺口并留痕。 */
  removeChat(chatId: string, via?: string): Promise<RemoveResult>
  /** 等回补队列跑完（测试与卸载时用）。 */
  idle(): Promise<void>
  /** 强制 flush 并停定时器（挂宿主生命周期）。 */
  close(): Promise<void>
}

/** 回补上限默认值：首次授予 / 开机补齐 / 重连补齐。 */
const DEFAULT_LIMITS: Record<BackfillReason, number> = { grant: 500, restart: 200, reconnect: 50 }

/**
 * 构造运行时：所有 store 共用一个数据目录与时钟。
 * @param options 见 FeedRuntimeOptions。
 * @returns 运行时出口。
 */
export function createFeedRuntime(options: FeedRuntimeOptions): FeedRuntime {
  const now = options.now ?? Date.now
  const log = options.log
  const dir = options.dataDir ?? lumaDataDir()

  const access = createAccessStore({ dataDir: dir, ownerUin: options.ownerUin, now, log })
  const feed = openFeed({ dataDir: dir, now, log })
  const cursors = openCursors({ dataDir: dir, log })
  const gaps = openGaps({ dataDir: dir, log })
  const audit = createAudit({ dataDir: dir, now, log })

  /** 正在跑的会话进度；空闲时为 null。 */
  let current: { chatId: string; done: number; total: number } | null = null
  /** 已入队但还没跑完的作业数。 */
  let pending = 0
  /** 最近一次回补完成的会话。 */
  let last: { chatId: string; at: number } | null = null

  const backfill = createBackfillWorker({
    feed,
    cursors,
    gaps,
    fetch:
      options.fetch ??
      (async () => {
        throw new Error('OneBot 网关还没接入，回补暂不可用')
      }),
    limits: options.limits ?? DEFAULT_LIMITS,
    pageSize: options.pageSize,
    requestIntervalMs: options.requestIntervalMs,
    sleep: options.sleep,
    now,
    selfUin: options.selfUin,
    log,
  })

  backfill.onProgress((progress: BackfillProgress): void => {
    current = { chatId: progress.chatId, done: progress.done, total: progress.total }
  })
  backfill.onDone((done): void => {
    pending = Math.max(0, pending - 1)
    if (current?.chatId === done.chatId) current = null
    last = { chatId: done.chatId, at: now() }
  })

  const ingress = createIngress({
    access,
    feed,
    dispatch: options.dispatch ?? (() => {}),
    selfUin: options.selfUin,
    log,
  })

  /**
   * 把会话排进回补队列，并记账等它结束。
   * @param chatId 会话 id。
   * @param reason 回补原因。
   * @returns 无。
   */
  function enqueueBackfill(chatId: string, reason: BackfillReason): void {
    pending += 1
    backfill.enqueue({ chatId, reason })
  }

  /**
   * 取某会话的完整权限；没有记录时按默认值 + 当下开关拼一格。
   * @param chatId 会话 id。
   * @returns 权限记录。
   */
  function permsOf(chatId: string): ChatPerms {
    const found = access.list().find((item) => item.chatId === chatId)
    if (found) {
      return {
        read: found.read,
        write: found.write,
        readGrantedAt: found.readGrantedAt,
        writeGrantedAt: found.writeGrantedAt,
        revokedReadAt: found.revokedReadAt,
        revokedWriteAt: found.revokedWriteAt,
      }
    }
    return {
      read: access.canRead(chatId),
      write: access.canWrite(chatId),
      readGrantedAt: null,
      writeGrantedAt: null,
      revokedReadAt: null,
      revokedWriteAt: null,
    }
  }

  return {
    access,
    feed,
    cursors,
    gaps,
    audit,
    backfill,
    ingress,

    start(): void {
      // 主人私聊不在 access.list() 里（恒读写、不落盘），要单独加进来
      const chats = new Set<string>()
      const owner = access.ownerChatId()
      if (owner !== '') chats.add(owner)
      for (const item of access.list()) if (item.read) chats.add(item.chatId)
      for (const chatId of chats) enqueueBackfill(chatId, 'restart')
      if (chats.size > 0) log?.info(`启动回补：${chats.size} 个会话（含主人私聊）`)
    },

    noteDisconnect(from: number, to: number): void {
      // 只有授权会话才可能丢实时消息，缺口也就只为它们记
      const chats = new Set<string>()
      const owner = access.ownerChatId()
      if (owner !== '') chats.add(owner)
      for (const item of access.list()) if (item.read) chats.add(item.chatId)
      if (chats.size === 0) return
      for (const chatId of chats) {
        // 先记缺口再排回补：回补补得上的部分会被幂等索引挡住重复入库，补不上的留着缺口可解释
        gaps.record({ chatId, at: to, reason: '连接中断', fromAt: from, toAt: to, bf: 'reconnect' })
        enqueueBackfill(chatId, 'reconnect')
      }
      log?.info(
        redact(`实时连接断线 ${Math.round((to - from) / 1000)} 秒后恢复：${chats.size} 个会话记缺口并排重连回补`),
      )
    },

    setAccess(chatId: string, patch: { read?: boolean; write?: boolean }): AccessChange {
      let changed = false
      let backfillStarted = false
      if (patch.read === true) {
        const result = access.grantRead(chatId)
        changed = changed || result.changed
        if (result.changed) {
          enqueueBackfill(chatId, 'grant')
          backfillStarted = true
        }
      } else if (patch.read === false) {
        changed = access.revokeRead(chatId).changed || changed
      }
      if (patch.write === true) changed = access.grantWrite(chatId).changed || changed
      else if (patch.write === false) changed = access.revokeWrite(chatId).changed || changed

      const perms = permsOf(chatId)
      // 会话 id 不是敏感值，但仍统一过 redact，避免将来日志里混进别的字段
      log?.info(
        redact(
          `会话权限 ${chatId}：读=${perms.read ? '开' : '关'} 写=${perms.write ? '开' : '关'}${changed ? '（已变更）' : '（无变化）'}`,
        ),
      )
      return { chatId, read: perms.read, write: perms.write, changed, backfillStarted, perms }
    },

    backfillState(): BackfillView {
      return { current, pending, last }
    },

    async removeChat(chatId: string, via = 'api'): Promise<RemoveResult> {
      const removed = await feed.removeChat(chatId)
      const cursorsRemoved = cursors.remove(chatId)
      const gapsRemoved = gaps.clear(chatId)
      audit.record({ action: 'feed.remove', chatId, removed, cursors: cursorsRemoved, gaps: gapsRemoved, via })
      log?.info(
        redact(
          `清除会话数据 ${chatId}：消息 ${removed} 条，游标 ${cursorsRemoved ? '已删' : '无'}，缺口 ${gapsRemoved} 条`,
        ),
      )
      return { chatId, removed, cursors: cursorsRemoved, gaps: gapsRemoved }
    },

    async idle(): Promise<void> {
      await backfill.idle()
    },

    async close(): Promise<void> {
      await feed.close()
    },
  }
}
