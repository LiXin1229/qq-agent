// 行为验证表 · 七、消费边界（C-01 ~ C-03），与 Signal 层的接口，逐行 1:1。
//
// 跑法：npm run test:behavior（或 npm test）
// C-02 按「Signal 落地前先保证过期记录可识别」的口径：生成时丢弃 + isExpired 下游可判。
// C-03 的「（离线期间发生）」通知措辞属编排层通知文案，当前无实现载体，本行只验数据面新鲜度。

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BOT, OWNER, NOW, loadSource, rec, tempDir } from './helpers.mjs'

const { createFeedRuntime } = await loadSource('store/runtime')
const { readContext, isFreshDirected, FRESH_DIRECTED_MS } = await loadSource('store/context')
const { generateSignals, isExpired } = await loadSource('perception/signal')

test('C-01 上下文组装：backfill 消息正常参与——能答「授权前/停机期间群里聊了什么」', async () => {
  const dir = tempDir('c01')
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => NOW,
    // 假网关：group:1 有 6 条「授权前」的历史，按 seq 往回翻页
    fetch: async (chatId, page) => {
      const total = 6
      const top = page.seq === undefined ? total : Math.min(page.seq - 1, total)
      if (top <= 0) return []
      const all = Array.from({ length: total }, (_, i) => ({
        message_id: i + 1,
        real_id: i + 1,
        message_seq: i + 1,
        time: 100 + i,
        user_id: 789,
        message: [{ type: 'text', data: { text: `授权前第${i + 1}条` } }],
        sender: { user_id: 789, nickname: '张三', role: 'member' },
      }))
      return all.filter((item) => item.message_seq <= top).slice(-page.count)
    },
    pageSize: 3,
    sleep: async () => {},
  })
  try {
    runtime.setAccess('group:1', { read: true })
    await runtime.idle()

    const context = readContext(runtime.feed, runtime.access, 'group:1')
    assert.equal(context.length, 6, '回补的 6 条全部参与上下文')
    assert.equal(
      context.every((r) => r.src === 'backfill' && r.bf === 'grant'),
      true,
    )
    assert.equal(context[0].text, '授权前第1条', '按 at 升序，最早的在前')
    assert.equal(context[5].text, '授权前第6条')
  } finally {
    await runtime.close()
  }
})

test('C-02 Signal / 订阅漏斗：回补消息照常走；validUntil 已过期的一律丢弃、零打扰（过期记录可识别）', () => {
  // 两条回补来的 @机器人 消息（directed，TTL 10 分钟）：一条还新鲜，一条已过期 10 分钟
  const fresh = rec({
    mid: 'a',
    at: NOW - 5 * 60_000,
    atBot: true,
    src: 'backfill',
    bf: 'restart',
    text: '现在来的饭局',
  })
  const expired = rec({
    mid: 'b',
    at: NOW - 20 * 60_000,
    atBot: true,
    src: 'backfill',
    bf: 'restart',
    text: '过期饭局',
  })

  // 不传 now：全部返回，交给下游用 isExpired 挡——「过期记录可识别」
  const all = generateSignals([fresh, expired], { selfUin: BOT })
  assert.equal(all.length, 2, '回补消息照常走信号生成（停机期间的事仍有效就提醒的来源）')
  const expiredSignal = all.find((s) => s.source.messageId === 'b')
  const freshSignal = all.find((s) => s.source.messageId === 'a')
  assert.equal(isExpired(expiredSignal, NOW), true, '过期信号可识别')
  assert.equal(isExpired(freshSignal, NOW), false, '新鲜信号不误伤')

  // 传 now：生成时就把过期的丢掉——零打扰
  const kept = generateSignals([fresh, expired], { now: NOW, selfUin: BOT })
  assert.equal(kept.length, 1, '过期的一律丢弃')
  assert.equal(kept[0].source.messageId, 'a')
  assert.equal(kept[0].content, '现在来的饭局')
})

test('C-03 积压新鲜度：directed 的 at 距今 ≤ 10 分钟按实时处理，超过只进上下文；live 恒实时', () => {
  const live = rec({ mid: 'l', at: NOW - 3_600_000, src: 'live' })
  assert.equal(isFreshDirected(live, NOW), true, 'live 恒为 true（哪怕是一小时前收到的）')

  const justInTime = rec({ mid: 't', at: NOW - FRESH_DIRECTED_MS, src: 'backfill', bf: 'restart' })
  assert.equal(isFreshDirected(justInTime, NOW), true, '10 分钟整：按实时处理（边界含）')

  const fiveMin = rec({ mid: 'f', at: NOW - 5 * 60_000, src: 'backfill', bf: 'restart' })
  assert.equal(isFreshDirected(fiveMin, NOW), true, '5 分钟前：按实时处理')

  const elevenMin = rec({ mid: 'e', at: NOW - 11 * 60_000, src: 'backfill', bf: 'restart' })
  assert.equal(isFreshDirected(elevenMin, NOW), false, '11 分钟前：只进上下文、不开会话')

  const tenMinPlus = rec({ mid: 'e2', at: NOW - FRESH_DIRECTED_MS - 1, src: 'backfill', bf: 'restart' })
  assert.equal(isFreshDirected(tenMinPlus, NOW), false, '超过 10 分钟一毫秒也算不新鲜')
})
