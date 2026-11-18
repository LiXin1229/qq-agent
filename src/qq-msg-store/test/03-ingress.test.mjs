// 行为验证表 · 三、事件入口（E-01 ~ E-03），与《QQ消息接收与存储机制预期行为.md》逐行 1:1。
//
// 跑法：npm run test:behavior（或 npm test）
// 处理顺序硬约束「解析 chatId → 查读权限 → 硬过滤 → 落盘 → 分发」由各行的断言组合覆盖：
// 未授权在权限闸 return（A-02）、自发/空消息在硬过滤丢弃（E-01）、request 只落盘不分发（E-02）。

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BASE_SEC, BOT, OWNER, ev, historyGateway, loadSource, tempDir } from './helpers.mjs'

const { createFeedRuntime } = await loadSource('qq-msg-store/runtime')

/**
 * 造一套运行时（默认假网关全空、dispatch 收集、不真等）。
 * @param {object} [overrides] 覆盖 createFeedRuntime 的选项。
 * @returns {{ dir: string, runtime: any, dispatched: any[] }} 运行时与收集器。
 */
function makeRuntime(overrides = {}) {
  const dir = tempDir('e-ingress')
  const dispatched = []
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => 1_700_000_000_000,
    dispatch: (r) => dispatched.push(r),
    sleep: async () => {},
    ...overrides,
  })
  return { dir, runtime, dispatched }
}

test('E-01 机器人自己的消息（uid===selfUin / message_sent）与空消息：硬过滤丢弃，不自我循环', async () => {
  const { runtime, dispatched } = makeRuntime()
  try {
    runtime.setAccess('group:1', { read: true })
    await runtime.idle()

    // 自己发的消息（user_id === selfUin）
    runtime.ingress.onEvent(
      ev({ user_id: Number(BOT), sender: { user_id: Number(BOT), nickname: '我自己' }, message_id: 1, message_seq: 1 }),
    )
    // message_sent（自发上报口径）
    runtime.ingress.onEvent(ev({ post_type: 'message_sent', message_id: 2, message_seq: 2 }))
    // 空消息：段数组为空且无原始文本
    runtime.ingress.onEvent(ev({ message_id: 3, message_seq: 3, message: [], raw_message: '' }))

    assert.equal(runtime.feed.read('group:1').length, 0, '三类都被硬过滤，feed 无记录')
    assert.equal(dispatched.length, 0, '不分发')

    // 对照组：普通消息正常入库分发
    runtime.ingress.onEvent(ev({ message_id: 4, message_seq: 4 }))
    assert.equal(runtime.feed.read('group:1').length, 1)
    assert.equal(dispatched.length, 1)
  } finally {
    await runtime.close()
  }
})

test('E-02 request 类事件（好友申请等）：只落盘、不 dispatch', async () => {
  const { runtime, dispatched } = makeRuntime()
  try {
    runtime.setAccess('private:789', { read: true })
    await runtime.idle()

    runtime.ingress.onEvent({
      post_type: 'request',
      request_type: 'friend',
      user_id: 789,
      self_id: Number(BOT),
      flag: 'f1',
      comment: '我是小明',
      time: BASE_SEC + 1,
    })

    const rows = runtime.feed.read('private:789')
    assert.equal(rows.length, 1, 'feed 有记录')
    assert.equal(rows[0].mid, 'f1')
    assert.equal(rows[0].segs.includes('request'), true, '标成 request 类')
    assert.equal(dispatched.length, 0, '下游无感知：不 dispatch，同意/拒绝只能由主人显式指令触发')
  } finally {
    await runtime.close()
  }
})

test('E-03 录制事件流回放：100 条混合事件全量入库，与输入逐条对账（幂等、乱序、坏类全覆盖）', async () => {
  const gw = historyGateway({})
  const { runtime, dispatched } = makeRuntime({ fetch: gw.fetch })
  try {
    runtime.setAccess('group:1', { read: true })
    runtime.setAccess('private:789', { read: true })
    await runtime.idle()

    // ---- 录制 100 条混合事件 ----
    const stream = []
    // 1) 49 条授权群消息（group:1，mid 1..49，时间乱序穿插在后面几组之间）
    for (let i = 1; i <= 49; i += 1) {
      stream.push(
        ev({
          message_id: i,
          message_seq: i,
          time: BASE_SEC + i,
          raw_message: `第${i}条`,
          message: [{ type: 'text', data: { text: `第${i}条` } }],
        }),
      )
    }
    // 2) 10 条未授权群消息（group:2）
    for (let i = 100; i <= 109; i += 1) {
      stream.push(ev({ group_id: 2, message_id: i, message_seq: i, time: BASE_SEC + i }))
    }
    // 3) 10 条陌生人私聊（private:666）
    for (let i = 200; i <= 209; i += 1) {
      stream.push(
        ev({
          message_type: 'private',
          group_id: undefined,
          user_id: 666,
          message_id: i,
          message_seq: i,
          time: BASE_SEC + i,
        }),
      )
    }
    // 4) 5 条机器人自发消息（group:1）
    for (let i = 300; i <= 304; i += 1) {
      stream.push(ev({ user_id: Number(BOT), message_id: i, message_seq: i, time: BASE_SEC + i }))
    }
    // 5) 5 条空消息（group:1）
    for (let i = 400; i <= 404; i += 1) {
      stream.push(ev({ message_id: i, message_seq: i, time: BASE_SEC + i, message: [], raw_message: '' }))
    }
    // 6) 3 条重复投递（与 mid 1..3 完全相同）
    stream.push(stream[0], stream[1], stream[2])
    // 7) 5 条无 mid 有 seq（幂等退 seq）
    for (let i = 900; i <= 904; i += 1) {
      stream.push(
        ev({
          message_id: undefined,
          real_id: undefined,
          message_seq: i,
          time: BASE_SEC + 60 + i,
          raw_message: `无mid第${i}条`,
          message: [{ type: 'text', data: { text: `无mid第${i}条` } }],
        }),
      )
    }
    // 8) 5 条无 mid 无 seq、内容互不相同（幂等退内容哈希）；时间倒着给，验证乱序
    for (let i = 4; i >= 0; i -= 1) {
      stream.push(
        ev({
          message_id: undefined,
          real_id: undefined,
          message_seq: undefined,
          time: BASE_SEC + 70 + i,
          raw_message: `内容甲${i}`,
          message: [{ type: 'text', data: { text: `内容甲${i}` } }],
        }),
      )
    }
    // 9) 2 条完全相同的无 mid 无 seq（内容哈希幂等）
    const twin = ev({
      message_id: undefined,
      real_id: undefined,
      message_seq: undefined,
      time: BASE_SEC + 80,
      raw_message: '重复内容',
      message: [{ type: 'text', data: { text: '重复内容' } }],
    })
    stream.push(twin, { ...twin })
    // 10) 1 条好友申请（private:789，已授权）
    stream.push({
      post_type: 'request',
      request_type: 'friend',
      user_id: 789,
      self_id: Number(BOT),
      flag: 'f1',
      comment: '我是小明',
      time: BASE_SEC + 90,
    })
    // 11) 1 条撤回 notice（撤回 group:1 的 mid 10）
    stream.push({
      post_type: 'notice',
      notice_type: 'group_recall',
      group_id: 1,
      user_id: 789,
      self_id: Number(BOT),
      message_id: 10,
      time: BASE_SEC + 95,
    })
    // 12) 4 条心跳（解析不出 chatId）
    for (let i = 0; i < 4; i += 1) {
      stream.push({
        post_type: 'meta_event',
        meta_event_type: 'heartbeat',
        self_id: Number(BOT),
        time: BASE_SEC + 96 + i,
      })
    }

    assert.equal(stream.length, 100, '事件流正好 100 条')

    for (const item of stream) runtime.ingress.onEvent(item)
    await runtime.feed.flush()

    // ---- 逐条对账 ----
    // group:1：49 + 5(退seq) + 5(退哈希，内容互不相同) + 1(双胞胎只落一条) = 60
    const groupRows = runtime.feed.read('group:1')
    assert.equal(groupRows.length, 60, 'group:1 应入库 60 行')
    assert.equal(runtime.feed.read('group:2').length, 0, '未授权群 0 行')
    assert.equal(runtime.feed.read('private:666').length, 0, '陌生人私聊 0 行')
    // private:789：好友申请 1 行
    assert.equal(runtime.feed.read('private:789').length, 1)
    // 分发：只有 group:1 的新消息（request 不分发、去重命中不再分发）
    assert.equal(dispatched.length, 60)
    // 撤回墓碑生效
    const recalled = groupRows.find((r) => r.mid === '10')
    assert.equal(recalled?.recalled, true, 'mid 10 已标撤回')
    // 读取一律按 at 升序（乱序投递也不乱输出）
    for (let i = 1; i < groupRows.length; i += 1) {
      assert.equal(groupRows[i].at >= groupRows[i - 1].at, true, `第 ${i} 行乱序`)
    }
  } finally {
    await runtime.close()
  }
})
