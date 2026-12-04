// Luma · 回补 worker：把网关历史补进 feed，并把「补到哪」「补不到哪」记下来
//
// 设计见《QQ 消息接收与存储机制》§四 / §五：
//   - 全局单 worker，FIFO 串行，一个会话拉完再下一个（限速靠注入的 sleep，测试不真等）；
//   - 授权回补从最新往回翻到头或达上限；启动和重连回补也可在命中游标时结束；
//   - 命中游标 → 停止翻页；翻到头未命中 / 超上限 → 记 gaps.json，回答「为什么更早的没有了」；
//   - 拉到的消息统一走 toFeedRecord + feed.appendIfAbsent，与 live 流靠幂等键自然重叠去重；
//   - 某页失败只记日志、不自动重试，继续下一个会话（错误计数与重试留给策略层）。

import type { LogSink } from '../core/logger.js'
import { redact } from '../core/redact.js'
import { toFeedRecord, type HistoryMsg } from './history.js'
import type { Feed } from './feed.js'
import type { CursorStore, GapStore } from './cursors.js'
import type { Cursor, FeedRecord } from './types.js'

/** 回补原因：首次授予 / 开机补齐 / 重连补齐。 */
export type BackfillReason = 'grant' | 'restart' | 'reconnect'

/** 回补进度：面板上的「正在同步历史：done/total」。 */
export interface BackfillProgress {
  /** 会话 id。 */
  chatId: string
  /** 已入库条数。 */
  done: number
  /** 本次上限（总条数）。 */
  total: number
}

/** 回补作业结束的通知：成功与否都发一次，装配层用它清进度。 */
export interface BackfillDone {
  /** 会话 id。 */
  chatId: string
  /** 回补原因。 */
  reason: BackfillReason
  /** 本次作业是否因异常提前结束（翻页失败不算异常，只有意外才为 true）。 */
  error: boolean
}

/** 回补 worker 出口。 */
export interface BackfillWorker {
  /** 入队一次回补；串行执行，调用即返回。 */
  enqueue(job: { chatId: string; reason: BackfillReason }): void
  /** 注册进度回调（可多次注册）。 */
  onProgress(cb: (progress: BackfillProgress) => void): void
  /** 注册作业结束回调（可多次注册），用来把「正在同步」清掉。 */
  onDone(cb: (done: BackfillDone) => void): void
  /** 等队列里所有作业跑完（测试与卸载时用）。 */
  idle(): Promise<void>
}

/** 打开回补 worker 需要的依赖。 */
export interface BackfillOptions {
  /** feed：回补结果落到这里。 */
  feed: Feed
  /** 游标：决定从哪接上、补完写回。 */
  cursors: CursorStore
  /** 缺口：补不到的部分留痕。 */
  gaps: GapStore
  /** 拉一页历史；seq 为 undefined 表示「最新一页」。 */
  fetch: (chatId: string, page: { seq?: number; messageId?: number; count: number }) => Promise<HistoryMsg[]>
  /** 每种原因的次数上限，默认配 500 / 200 / 50。 */
  limits: Record<BackfillReason, number>
  /** 单页条数，默认 50。 */
  pageSize?: number
  /** 相邻两次请求之间的等待，默认 500ms。 */
  requestIntervalMs?: number
  /** 等待实现；测试注入「只推进假时钟」的版本。 */
  sleep?: (ms: number) => Promise<void>
  /** 取当前时刻，默认 Date.now；测试注入假时钟。 */
  now?: () => number
  /** 机器人 QQ 号：归一化时判定 atBot。 */
  selfUin?: string | (() => string)
  /** 日志出口：单页失败、作业失败时告警。 */
  log?: LogSink
}

/** 缺口原因文案（面板与测试都按这三个字符串断言）。 */
const GAP_REASON = {
  /** 达到次数上限，更早的没拉。 */
  limit: '超上限',
  /** 有游标但翻到头也没命中，说明中间有断层。 */
  cursorMiss: '回溯不到游标',
  /** 首次授予没有游标，翻到网关尽头为止。 */
  grantEnd: 'grant回补到头',
  /** 开机 / 重连时没有游标，翻到网关尽头为止。 */
  startEnd: '启动回补到头',
}

/**
 * 真等待：生产环境用，测试一律注入假的。
 * @param ms 毫秒。
 * @returns 到点后 resolve。
 */
function realSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 从一页原始消息里取翻页锚点（本页最早一条的 message_seq）。
 * @param page 本页消息（网关一般按时间升序）。
 * @returns 锚点 seq；拿不到返回 null。
 */
function oldestSeq(page: HistoryMsg[]): number | null {
  const first = page[0]
  const value = first?.message_seq
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' && value !== '' ? Number(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * 创建回补 worker：只有一条执行链，入队即排队。
 * @param options 见 BackfillOptions。
 * @returns 回补 worker。
 */
export function createBackfillWorker(options: BackfillOptions): BackfillWorker {
  const {
    feed,
    cursors,
    gaps,
    fetch: fetchPage,
    limits,
    pageSize = 50,
    requestIntervalMs = 500,
    sleep = realSleep,
    now = Date.now,
    selfUin = '',
    log,
  } = options

  /** 串行执行链：所有作业排在这一条链上。 */
  let tail: Promise<void> = Promise.resolve()
  /** 全局已发出的请求数：只有它为 0 时第一页立刻发，之后每页先等一次。 */
  let requests = 0
  /** 进度回调列表。 */
  const progressCbs: Array<(progress: BackfillProgress) => void> = []
  /** 作业结束回调列表。 */
  const doneCbs: Array<(done: BackfillDone) => void> = []

  /**
   * 广播进度给所有注册方；回调用它自己出错也不能带崩 worker。
   * @param progress 进度。
   * @returns 无。
   */
  function emit(progress: BackfillProgress): void {
    for (const cb of progressCbs) {
      try {
        cb(progress)
      } catch (error) {
        log?.warn(`回补进度回调异常：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /**
   * 广播作业结束；同样不允许回调异常影响队列。
   * @param done 结束信息。
   * @returns 无。
   */
  function emitDone(done: BackfillDone): void {
    for (const cb of doneCbs) {
      try {
        cb(done)
      } catch (error) {
        log?.warn(`回补结束回调异常：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /**
   * 跑一个会话的回补：翻页 → 入库 → 命中/到头/超限 → 写游标与缺口。
   * @param job 会话与原因。
   * @param stats 去重后新增的消息计数。
   * @returns 无。
   */
  async function backfillChat(job: { chatId: string; reason: BackfillReason }, stats: { added: number }): Promise<void> {
    const cap = Math.max(0, limits[job.reason])
    const chatLabel = redact(job.chatId)
    const cursor = cursors.get(job.chatId)
    /** 授权回补需要覆盖游标之前遗漏的历史；游标只作为启动和重连补齐的终点。 */
    const hitMid = job.reason === 'grant' ? null : cursor?.lastMid ?? null
    const collected: FeedRecord[] = []
    let messageId: number | undefined
    let seq: number | undefined
    let fetched = 0
    let hit = false
    let endReason: '空页' | '不足一页' | '分页未前进' | null = null

    // log?.debug(`回补 ${chatLabel} 开始 reason=${job.reason} limit=${cap} cursor=${redact(hitMid ?? '无')}`)
    while (fetched < cap) {
      if (requests > 0) await sleep(requestIntervalMs)
      const count = Math.min(pageSize, cap - fetched)
      let page: HistoryMsg[]
      try {
        page = await fetchPage(job.chatId, { seq, count, ...(messageId ? { messageId } : {}) })
        requests += 1
      } catch (error) {
        log?.warn(
          redact(`回补 ${chatLabel} 第 ${requests + 1} 次请求失败：${error instanceof Error ? error.message : String(error)}`),
          // redact(`回补 ${chatLabel} 停止 reason=${job.reason} fetched=${fetched}/${cap} seq=${seq ?? '无'} anchor=${messageId ?? '无'}：${error instanceof Error ? error.message : String(error)}`),
        )
        return
      }

      if (page.length === 0) {
        endReason = '空页'
        break
      }

      const botUin = typeof selfUin === 'function' ? selfUin() : selfUin
      const records = page.map((msg) => toFeedRecord(msg, job.chatId, job.reason, { selfUin: botUin }))
      stats.added += feed.appendIfAbsent(records)
      collected.push(...records)
      fetched += page.length
      emit({ chatId: job.chatId, done: fetched, total: cap })

      if (hitMid !== null && page.some((msg) => String(msg.message_id ?? msg.real_id ?? '') === hitMid)) {
        hit = true
        break
      }

      const nextSeq = oldestSeq(page)
      const oldest = page[0]
      const oldestId = Number(oldest?.message_id ?? oldest?.real_id)
      const nextId = Number.isSafeInteger(oldestId) && oldestId !== 0 ? oldestId : undefined
      const stalled = nextId === undefined ? nextSeq === null || nextSeq === seq : nextId === messageId
      if (page.length < count || stalled) {
        endReason = stalled ? '分页未前进' : '不足一页'
        break
      }
      messageId = nextId
      seq = nextSeq ?? undefined
    }

    // 没命中游标：要么超了上限，要么网关就这么多，两种都要留痕
    if (!hit) {
      if (fetched >= cap) {
        gaps.record({ chatId: job.chatId, at: now(), reason: GAP_REASON.limit, bf: job.reason })
      } else if (endReason) {
        gaps.record({
          chatId: job.chatId,
          at: now(),
          reason:
            hitMid === null
              ? job.reason === 'grant'
                ? GAP_REASON.grantEnd
                : GAP_REASON.startEnd
              : GAP_REASON.cursorMiss,
          fromMid: hitMid,
          bf: job.reason,
        })
      }
    }

    // 游标取「本次拉到的最新一条」：下次开机/重连从这里往上接
    if (collected.length > 0) {
      let newest = collected[0] as FeedRecord
      for (const rec of collected) if (rec.at >= newest.at) newest = rec
      if (!cursor || newest.at >= cursor.lastAt) {
        cursors.set(job.chatId, { lastMid: newest.mid, lastSeq: newest.seq, lastAt: newest.at } satisfies Cursor)
      }
    }
    // const outcome = hit ? '命中游标' : fetched >= cap ? '达到上限' : endReason
    // log?.debug(`回补 ${chatLabel} 完成 reason=${job.reason} fetched=${fetched}/${cap} outcome=${outcome}`)
  }

  /**
   * 跑一个作业：任何异常都只记日志，保证队列不断。
   * @param job 作业。
   * @returns 无。
   */
  async function run(job: { chatId: string; reason: BackfillReason }): Promise<void> {
    let error = false
    const stats = { added: 0 }
    try {
      await backfillChat(job, stats)
    } catch (err) {
      error = true
      log?.warn(`回补 ${job.chatId} 异常：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      if (job.reason === 'grant' || (job.reason === 'restart' && job.chatId.startsWith('group:'))) {
        const label = job.reason === 'grant' ? '授权回补' : '启动回补'
        log?.info(`${label} ${redact(job.chatId)}：新增 ${stats.added} 条消息`)
      }
      emitDone({ chatId: job.chatId, reason: job.reason, error })
    }
  }

  return {
    enqueue(job: { chatId: string; reason: BackfillReason }): void {
      tail = tail.then(() => run(job))
    },

    onProgress(cb: (progress: BackfillProgress) => void): void {
      progressCbs.push(cb)
    },

    onDone(cb: (done: BackfillDone) => void): void {
      doneCbs.push(cb)
    },

    async idle(): Promise<void> {
      await tail
    },
  }
}
