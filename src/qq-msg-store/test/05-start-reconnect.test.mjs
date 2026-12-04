// 行为验证表 · 五、开机 / 重连补齐（S-01 ~ S-04），与《QQ消息接收与存储机制预期行为.md》逐行 1:1。
//
// 跑法：npm run test:behavior（或 npm test）
// S-01 用假 WS（FakeSocket）按 host.ts 的真实装配接线（onReady → runtime.start，
// onReconnect → runtime.noteDisconnect），验证「连接就绪 + 登录号核对通过」的触发时机：
// 配了 expectUin 时以第一条 self_id 对得上的事件为准，登错号绝不拉历史。

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BOT,
  NOW,
  ev,
  fakeSockets,
  historyGateway,
  loadSource,
  msg,
  releaseGates,
  spyLog,
  tempDir,
  waitFor,
  writeAccessFile,
} from './helpers.mjs'

const { createFeedRuntime } = await loadSource('qq-msg-store/runtime')
const { createEventClient } = await loadSource('onebot/gateway')
const { createBackfillWorker } = await loadSource('qq-msg-store/backfill')
const { openFeed } = await loadSource('qq-msg-store/feed')
const { openCursors, openGaps } = await loadSource('qq-msg-store/cursors')

/**
 * 造一套「重启前已授权 group:1」的运行时（预写 access.json，避免授予回补的噪声）。
 * @param {Record<string, number>} totals 假网关里每个会话的历史总数（可变对象，中途可加新消息）。
 * @param {object} [overrides] 覆盖 createFeedRuntime 的选项。
 * @returns {{ dir: string, gw: object, runtime: any }} 运行时与假网关。
 */
function scenario(totals, overrides = {}) {
  const dir = tempDir('s-start')
  writeAccessFile(dir, { 'group:1': { read: true } })
  const gw = historyGateway(totals)
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: '',
    selfUin: BOT,
    now: () => NOW,
    sleep: async () => {},
    ...overrides,
    fetch: overrides.fetch ?? gw.fetch,
  })
  return { dir, gw, runtime }
}

test('S-01 触发时机：连接就绪且登录号核对通过后立即开始；连的不是助手自己的号绝不拉历史；重连触发 reconnect 回补', async () => {
  // ---- 段一：连的是别人的号（第一条事件 self_id 不符）→ 绝不拉历史 ----
  {
    const { gw, runtime } = scenario({ 'group:1': 10 })
    const { sockets, factory } = fakeSockets()
    const client = createEventClient({
      endpoint: () => ({ wsUrl: 'ws://fake', wsToken: '' }),
      expectUin: BOT,
      onEvent: (e) => runtime.ingress.onEvent(e),
      onReady: () => runtime.start(),
      onReconnect: () => {},
      now: () => NOW,
      wait: () => new Promise(() => {}),
      socket: factory,
    })
    try {
      client.start()
      await waitFor(() => sockets.length === 1, '建连')
      sockets[0].emit('open')
      // 登错号的第一条事件：self_id 与期望的机器人号不符
      sockets[0].emit('message', {
        data: JSON.stringify(ev({ self_id: 8888, message_id: 1, message_seq: 1, time: 1_700_000_100 })),
      })
      await runtime.idle()
      assert.equal(gw.calls.length, 0, '连的不是助手自己的号时绝不拉历史')
    } finally {
      await client.stop()
      await runtime.close()
    }
  }

  // ---- 段二：连的是自己的号 → 连接就绪后立即开始补齐（不等空闲） ----
  {
    const totals = { 'group:1': 10 }
    const { gw, runtime } = scenario(totals)
    const { sockets, factory } = fakeSockets()
    const gates = []
    const client = createEventClient({
      endpoint: () => ({ wsUrl: 'ws://fake', wsToken: '' }),
      expectUin: BOT,
      onEvent: (e) => runtime.ingress.onEvent(e),
      onReady: () => runtime.start(),
      onReconnect: ({ from, to }) => runtime.noteDisconnect(from, to),
      now: () => NOW,
      wait: (ms) => new Promise((resolve) => gates.push(resolve)),
      socket: factory,
    })
    try {
      client.start()
      await waitFor(() => sockets.length === 1, '建连')
      sockets[0].emit('open')
      // 核对通过的事件（self_id 正确）：live 消息正常入库
      sockets[0].emit('message', { data: JSON.stringify(ev({ message_id: 1, message_seq: 1, time: 1_700_000_100 })) })
      await runtime.idle()
      assert.equal(gw.calls.length >= 1, true, '连接就绪后立即开始拉历史（不等空闲、不等放行）')
      assert.equal(runtime.feed.read('group:1').length, 10, '开机补齐入库（live mid 1 与回补重叠去重）')

      // ---- 段三：断线重连 → 核对通过后触发 onReconnect / reconnect 回补，断线窗口记缺口 ----
      totals['group:1'] = 11 // 断线期间又来了一条（mid 11）
      sockets[0].emit('close')
      await waitFor(() => gates.length > 0, '退避等待挂起')
      releaseGates(gates)
      await waitFor(() => sockets.length === 2, '重连')
      sockets[1].emit('open')
      // 重连后同样要等登录号核对通过（一条 self_id 对得上的事件，心跳即可）才报恢复
      sockets[1].emit('message', {
        data: JSON.stringify({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: Number(BOT), time: 1 }),
      })
      await runtime.idle()

      const row11 = runtime.feed.read('group:1').find((r) => r.mid === '11')
      assert.equal(row11?.bf, 'reconnect', '重连回补入库且标 bf:"reconnect"')
      const gaps = runtime.gaps.list('group:1')
      const cut = gaps.find((g) => g.reason === '连接中断')
      assert.equal(cut !== undefined, true, '断线窗口记缺口，不假装连续')
      assert.equal(cut?.fromAt !== null && cut?.toAt !== null, true, '缺口带起止时间')
    } finally {
      await client.stop()
      await runtime.close()
    }
  }
})

test('S-02 串行 worker：全局一条链一个拉完再下一个，相邻请求间隔 ≥ 500ms；单会话抛错继续下一个，worker 不死', async () => {
  const dir = tempDir('s02')
  const stores = {
    feed: openFeed({ dataDir: dir, now: () => NOW }),
    cursors: openCursors({ dataDir: dir }),
    gaps: openGaps({ dataDir: dir }),
  }
  const { log, lines } = spyLog()
  const sleeps = []
  const calls = []
  const doneEvents = []
  const fetch = async (chatId, page) => {
    calls.push({ chatId, ...page })
    if (chatId === 'group:A') throw new Error('网关炸了')
    const total = 6
    const top = page.seq === undefined ? total : Math.min(page.seq - 1, total)
    if (top <= 0) return []
    const all = Array.from({ length: total }, (_, i) => msg(i + 1))
    return all.filter((item) => item.message_seq <= top).slice(-page.count)
  }
  const worker = createBackfillWorker({
    ...stores,
    fetch,
    limits: { grant: 500, restart: 200, reconnect: 50 },
    pageSize: 3,
    requestIntervalMs: 500,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    now: () => NOW,
    selfUin: BOT,
    log,
  })
  worker.onDone((done) => doneEvents.push(done))

  worker.enqueue({ chatId: 'group:A', reason: 'restart' })
  worker.enqueue({ chatId: 'group:B', reason: 'restart' })
  await worker.idle()

  assert.equal(calls[0].chatId, 'group:A', '先入队的先跑')
  assert.equal(
    calls.slice(1).every((c) => c.chatId === 'group:B'),
    true,
    'A 拉完（失败也算完）才轮到 B：串行',
  )
  assert.equal(stores.feed.read('group:B').length, 6, 'B 正常入库')
  assert.equal(stores.feed.read('group:A').length, 0, 'A 一条没入库')
  assert.deepEqual(lines.info, ['启动回补 group:A：新增 0 条消息', '启动回补 group:B：新增 6 条消息'])
  assert.equal(stores.cursors.get('group:A'), null, '失败不写游标（下次还能从这里重试）')
  assert.equal(sleeps.length >= 1, true, '相邻请求之间有限速等待')
  assert.equal(
    sleeps.every((ms) => ms === 500),
    true,
    '每次等待都是 500ms',
  )
  assert.equal(doneEvents.length, 2, '两个作业都有结束通知：单会话失败不拖垮队列')
  assert.equal(
    lines.warn.some((text) => text.includes('group:A')),
    true,
    '失败只记日志',
  )
  await stores.feed.close()
})

test('S-03 命中与上限：命中游标即停不多发一页；启动 200 / 重连 50 条上限；翻到头未命中记缺口', async () => {
  // 命中游标：在含 lastMid 的那一页停，不多发一页请求
  {
    const { log, lines } = spyLog()
    const { gw, runtime } = scenario({ 'group:1': 10 }, { pageSize: 5, log })
    try {
      runtime.cursors.set('group:1', { lastMid: '5', lastSeq: 5, lastAt: 5000 })
      runtime.start()
      await runtime.idle()
      assert.equal(gw.calls.length, 2, '命中后不该再翻第三页')
      assert.equal(runtime.feed.read('group:1').length, 10)
      assert.deepEqual(runtime.gaps.list('group:1'), [], '命中游标不算缺口')
      assert.equal(runtime.cursors.get('group:1').lastMid, '10', '游标前移到最新')
      runtime.start()
      await runtime.idle()
      assert.deepEqual(lines.info.filter((line) => line.startsWith('启动回补 group:')), [
        '启动回补 group:1：新增 10 条消息',
        '启动回补 group:1：新增 0 条消息',
      ])
    } finally {
      await runtime.close()
    }
  }

  // 翻到头未命中：缺口可解释
  {
    const { runtime } = scenario({ 'group:1': 10 }, { pageSize: 5 })
    try {
      runtime.cursors.set('group:1', { lastMid: '999', lastSeq: 999, lastAt: 999_000 })
      runtime.start()
      await runtime.idle()
      const gaps = runtime.gaps.list('group:1')
      assert.equal(gaps.length, 1)
      assert.equal(gaps[0].reason, '回溯不到游标')
      assert.equal(gaps[0].fromMid, '999')
    } finally {
      await runtime.close()
    }
  }

  // 启动上限：200 条/会话，超出记缺口不硬拉
  {
    const { runtime } = scenario({ 'group:1': 300 })
    try {
      runtime.start()
      await runtime.idle()
      assert.equal(runtime.feed.read('group:1').length, 200, '启动补齐 200 条封顶')
      const gaps = runtime.gaps.list('group:1')
      assert.equal(
        gaps.some((g) => g.reason === '超上限' && g.bf === 'restart'),
        true,
      )
    } finally {
      await runtime.close()
    }
  }

  // 重连上限：50 条/会话；断线窗口本身也记缺口
  {
    const { runtime } = scenario({ 'group:1': 80 })
    try {
      runtime.noteDisconnect(NOW - 60_000, NOW)
      await runtime.idle()
      assert.equal(runtime.feed.read('group:1').length, 50, '重连补齐 50 条封顶')
      const gaps = runtime.gaps.list('group:1')
      assert.equal(
        gaps.some((g) => g.reason === '超上限' && g.bf === 'reconnect'),
        true,
      )
      assert.equal(
        gaps.some((g) => g.reason === '连接中断'),
        true,
        '断线窗口记缺口',
      )
    } finally {
      await runtime.close()
    }
  }
})

test('S-04 回补期间 live 照常：实时消息正常入库和分发，与回补互不阻塞；重叠被幂等挡掉，不丢不重', async () => {
  const calls = []
  let releaseFirst
  let first = true
  const gate = new Promise((resolve) => {
    releaseFirst = resolve
  })
  const fetch = async (chatId, page) => {
    calls.push({ chatId, ...page })
    if (first) {
      first = false
      await gate // 第一页挂起：制造「回补进行中」的窗口
      return [msg(9), msg(10)]
    }
    return []
  }
  const dir = tempDir('s04')
  const dispatched = []
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: '',
    selfUin: BOT,
    now: () => NOW,
    fetch,
    pageSize: 2,
    sleep: async () => {},
    dispatch: (r) => dispatched.push(r),
  })
  try {
    runtime.setAccess('group:1', { read: true })
    await waitFor(() => calls.length === 1, '回补第一页已发出且挂起')

    // 回补进行中：live 消息照常入库、照常分发
    runtime.ingress.onEvent(ev({ message_id: 10, message_seq: 10, time: 1_700_000_010 }))
    runtime.ingress.onEvent(ev({ message_id: 11, message_seq: 11, time: 1_700_000_011 }))
    assert.equal(dispatched.length, 2, 'live 消息即时分发，没被回补阻塞')

    releaseFirst()
    await runtime.idle()

    const rows = runtime.feed.read('group:1')
    assert.equal(rows.length, 3, '回补 9 + live 10、11，mid 10 与回补重叠只落一行：不丢不重')
    assert.deepEqual(
      rows.map((r) => `${r.mid}:${r.src}`),
      ['9:backfill', '10:live', '11:live'],
    )
    assert.deepEqual(
      dispatched.map((r) => r.mid),
      ['10', '11'],
      '只有 live 进过分发链',
    )
  } finally {
    await runtime.close()
  }
})
