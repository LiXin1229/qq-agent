// Luma · agent-loop 的消息路由（唤醒判定）。
//
// 一条消息进来，按 markdown/qq-agent-loop/方案.md 的顺序判定：
//   ① 主人私聊：必定唤醒（顺带把落在范围里的 reply / semantic 订阅交给 AI 判定）；
//   ② keyword 订阅：程序机械命中，直接触发（改订阅状态 + 记 job 账本）后唤醒；
//   ③ semantic / reply 订阅：唤醒 AI，由 AI 决定是否调用 triggerSubscription。
// 路由本身不做模型调用，只把 WakeCause 交给 dispatch（串行队列）。

import type { FeedRecord } from '../qq-msg-store/index.js'
import type { ChatProvider } from './ports.js'
import type { EntityStore } from './store.js'
import type { AgentEventKind, Subscription, WakeCause } from './types.js'

/** 路由依赖。 */
export interface RouterOptions {
  observe?(chatId: string): void
  /** QQ 抽象（只看 ownerUin / selfUin）。 */
  provider: ChatProvider
  /** 实体仓库（查订阅、改触发状态、记账本）。 */
  store: EntityStore
  /** 时钟。 */
  now: () => number
  /** 把一次唤醒排进队列（由 index 注入，路由不关心并发实现）。 */
  dispatch(wake: WakeCause): void
  queueDshSubscription?(subscription: Subscription, rec: FeedRecord): boolean
  /** 记录一条活动日志。 */
  log(kind: AgentEventKind, text: string): void
}

/** 消息路由器。 */
export interface Router {
  /** 处理一条刚落库的消息。 */
  handle(rec: FeedRecord, dispatch?: RouterOptions['dispatch']): void
}

/**
 * 建一个消息路由器。
 * @param options 见 RouterOptions。
 * @returns 路由器实例。
 */
export function createRouter(options: RouterOptions): Router {
  const { provider, store, now, log } = options

  return {
    handle(rec, dispatch = options.dispatch) {
      if (!shouldHandle(provider, rec)) {
        log('skip', `跳过 ${rec.chatId} 的消息（${rec.nick}）：非实时 / 已撤回 / 机器人自己 / 空内容`)
        return
      }
      log('message', `${rec.nick}(${rec.uid}) @ ${rec.chatId}：${oneLine(rec.text)}`)

      /** 落在本条消息上的活跃订阅（范围匹配）。 */
      if (rec.src !== 'backfill' && store.subscriptions().some(item => item.status === 'active' &&
        !store.jobEnded(item.jobId) && item.scope.some(scope => scope.chatId === rec.chatId))) options.observe?.(rec.chatId)
      const watches = store.subscriptions().filter((item) => item.status === 'active' && (rec.src !== 'backfill' || item.createdAt <= rec.at) && inScope(item, rec))
      // 兜底守卫生效后的订阅（关联任务已结束时直接关掉，不再参与判定）
      const liveWatches: Subscription[] = []
      for (const subscription of watches) {
        if (!store.jobEnded(subscription.jobId)) {
          liveWatches.push(subscription)
          continue
        }
        store.updateSubscription(subscription.id, { status: 'ended' })
        log('skip', `订阅 ${subscription.id} 的关联任务 ${subscription.jobId} 已结束，关闭订阅`)
      }

      const ownerPrivate = rec.src !== 'backfill' && isMasterPrivate(provider, rec)
      const judgeIds = liveWatches.filter((item) => item.trigger.type !== 'keyword').map((item) => item.id)
      // keyword 订阅机械命中；主人私聊中的 DSH 续跑仍由宿主直接排队。
      for (const subscription of liveWatches) {
        if (subscription.trigger.type !== 'keyword') continue
        if (!keywordMatches(subscription, rec.text)) continue
        if (subscription.dshContinue) {
          if (options.queueDshSubscription?.(subscription, rec)) fire(subscription)
          continue
        }
        if (ownerPrivate) {
          // 主人消息只跑一次 master 唤醒。附件订阅在该唤醒内核对并登记真实来源。
          if (subscription.attachmentDelivery) judgeIds.push(subscription.id)
          continue
        }
        fire(subscription)
        log('wake', `订阅 ${subscription.id} 机械命中，唤醒 agent 执行：${subscription.triggerAction}`)
        dispatch({
          kind: 'subscription',
          rec,
          subscriptionId: subscription.id,
          jobId: subscription.jobId,
          triggerAction: subscription.triggerAction,
        })
      }

      // 主人私聊必定唤醒；其余会话需要有待判定的订阅。
      if (ownerPrivate) {
        log('wake', judgeIds.length > 0 ? `主人私聊，唤醒 agent（待判定订阅 ${judgeIds.join('、')}）` : '主人私聊，唤醒 agent')
        dispatch({ kind: 'master', rec, subscriptionIds: judgeIds })
        return
      }
      if (judgeIds.length > 0) {
        log('wake', `唤醒 agent 判定订阅 ${judgeIds.join('、')} 是否命中`)
        dispatch({ kind: 'judge', rec, subscriptionIds: judgeIds })
      }
    },
  }

  /**
   * 把订阅标记为已触发，并把这次触发记进关联 job 的账本。
   * @param subscription 命中的订阅。
   * @returns 无。
   */
  function fire(subscription: Subscription): void {
    const at = now()
    store.updateSubscription(subscription.id, {
      triggeredCount: subscription.triggeredCount + 1,
      lastTriggeredAt: at,
      ...(subscription.once ? { status: 'ended' as const } : {}),
    })
    if (subscription.jobId) {
      store.addToolResult(subscription.jobId, {
        name: 'triggerSubscription',
        params: { id: subscription.id },
        returns: { ok: true, jobId: subscription.jobId,
          ...(subscription.dshContinue ? { dshQueued: true } : { triggerAction: subscription.triggerAction }) },
        at,
      })
    }
  }
}

/**
 * 判断这条消息是否值得唤醒 agent。
 * @param provider QQ 抽象。
 * @param rec 刚落库的消息。
 * @returns 需要处理返回 true。
 */
function shouldHandle(provider: ChatProvider, rec: FeedRecord): boolean {
  if (rec.src === 'backfill' && rec.bf !== 'restart' && rec.bf !== 'reconnect') return false
  if (rec.recalled) return false
  if (rec.uid === provider.selfUin) return false
  return hasRoutableContent(rec)
}

export function hasRoutableContent(rec: FeedRecord): boolean {
  return rec.text.trim() !== '' ||
    rec.atBot || (rec.segs?.some(type => type === 'at' || type === 'image') ?? false)
}

/**
 * 判断是不是主人私聊。
 * @param provider QQ 抽象。
 * @param rec 消息。
 * @returns 是主人私聊返回 true。
 */
function isMasterPrivate(provider: ChatProvider, rec: FeedRecord): boolean {
  return rec.kind === 'private' && rec.chatId === `private:${provider.ownerUin}`
}

/**
 * 判断消息是否落在订阅的监听范围里（多个会话取并集）。
 * @param subscription 订阅。
 * @param rec 消息。
 * @returns 落在范围里返回 true。
 */
export function inScope(subscription: Subscription, rec: FeedRecord): boolean {
  return subscription.scope.some((scope) => {
    if (scope.chatId !== rec.chatId) return false
    // senders 为 null / 空数组都表示不限制发送者
    if (scope.senders === null || scope.senders.length === 0) return true
    return scope.senders.includes(rec.uid)
  })
}

/**
 * keyword 触发条件是否命中（keywords 为空表示任意消息）。
 * @param subscription 订阅。
 * @param text 消息文本。
 * @returns 命中返回 true。
 */
function keywordMatches(subscription: Subscription, text: string): boolean {
  if (subscription.trigger.type !== 'keyword') return false
  const keywords = subscription.trigger.keywords
  if (keywords.length === 0) return true
  const lower = text.toLowerCase()
  return keywords.some((word) => lower.includes(word.toLowerCase()))
}

/**
 * 把多行文本压成一行（日志里用）。
 * @param text 原始文本。
 * @returns 单行文本。
 */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}
