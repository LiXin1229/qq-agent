// 行为验证表 · 四、授予时刻的回补（G-01 ~ G-03），与《QQ消息接收与存储机制预期行为.md》逐行 1:1。
//
// 跑法：npm run test:behavior（或 npm test）
// 「群用 get_group_msg_history、私聊用 get_friend_msg_history」的动作选择在宿主装配层（history 层单测另有覆盖），
// 这里注入 fetch 等价验证数据面：私聊会话与群会话走同一条回补链路。

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { BOT, OWNER, historyGateway, loadSource, msg, spyLog, tempDir } from './helpers.mjs'

const { createFeedRuntime } = await loadSource('qq-msg-store/runtime')

/**
 * 造一套运行时（默认假网关全空、dispatch 收集、不真等）。
 * @param {object} [overrides] 覆盖 createFeedRuntime 的选项。
 * @returns {{ dir: string, runtime: any, dispatched: any[] }} 运行时与收集器。
 */
function makeRuntime(overrides = {}) {
  const dir = tempDir('g-grant')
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

test('G-01 读权限 false→true 瞬间该会话入回补队列；插件在线与否都触发', async () => {
  // 离线（连网关都没接）：授予照样入队并跑完（fetch 抛错也只是记日志，作业正常结束）
  const offline = makeRuntime()
  try {
    const changed = offline.runtime.setAccess('group:1', { read: true })
    assert.equal(changed.backfillStarted, true, '离线（无网关）时授予同样触发回补')
    await offline.runtime.idle()
    const state = offline.runtime.backfillState()
    assert.equal(state.pending, 0, '作业已跑完')
    assert.equal(state.last?.chatId, 'group:1', '回补确实执行过')
  } finally {
    await offline.runtime.close()
  }

  // 在线：授予 → 回补真的把历史拉回来
  const gw = historyGateway({ 'group:1': 3 })
  const online = makeRuntime({ fetch: gw.fetch })
  try {
    online.runtime.setAccess('group:1', { read: true })
    await online.runtime.idle()
    assert.equal(gw.calls.length >= 1, true, '网关收到了历史请求')
    assert.equal(online.runtime.feed.read('group:1').length, 3)
  } finally {
    await online.runtime.close()
  }
})

test('G-02 回补拉取与完成：从最新往回翻页（每页 50）、默认 500 条/会话拉满或到头；完成写游标；翻不到更早记 gaps', async () => {
  const gw = historyGateway({ 'group:1': 12, 'group:2': 520, 'private:789': 3 })
  const { runtime } = makeRuntime({ fetch: gw.fetch, pageSize: 5 })
  try {
    // 12 条的小会话：翻到头为止
    runtime.setAccess('group:1', { read: true })
    await runtime.idle()
    const rows = runtime.feed.read('group:1')
    assert.equal(rows.length, 12, '12 条全部入库')
    assert.equal(
      rows.every((r) => r.src === 'backfill' && r.bf === 'grant'),
      true,
      '记录标 bf:"grant"',
    )
    // 从最新往回翻页：第一页不带 seq，其后以本页最早一条的 seq 为锚点
    const seqs = gw.calls.filter((c) => c.chatId === 'group:1').map((c) => c.seq)
    assert.deepEqual(seqs, [undefined, 8, 3], '翻页锚点从最新往回走')
    // 完成写游标：取本次拉到的最新一条
    assert.deepEqual(runtime.cursors.get('group:1'), { lastMid: '12', lastSeq: 12, lastAt: 12000 })
    // 网关翻不到更早：缺口可解释
    const gaps = runtime.gaps.list('group:1')
    assert.equal(gaps.length, 1)
    assert.equal(gaps[0].reason, 'grant回补到头')
    assert.equal(gaps[0].bf, 'grant')

    // 520 条的大会话：默认 500 条/会话拉满
    runtime.setAccess('group:2', { read: true })
    await runtime.idle()
    assert.equal(runtime.feed.read('group:2').length, 500, '拉满 500 条')
    assert.equal(
      runtime.gaps.list('group:2').some((g) => g.reason === '超上限'),
      true,
      '超上限记缺口',
    )

    // 私聊会话：同样处理（等价注入 fetch 验证数据面）
    runtime.setAccess('private:789', { read: true })
    await runtime.idle()
    assert.equal(runtime.feed.read('private:789').length, 3)
    assert.equal(
      runtime.feed.read('private:789').every((r) => r.bf === 'grant'),
      true,
    )
  } finally {
    await runtime.close()
  }
})

test('重新开启读权限时，继续回补游标之前遗漏的消息', async () => {
  const chatId = 'group:1'
  const gateway = historyGateway({ [chatId]: 4 })
  const { log, lines } = spyLog()
  let fetchPage = async () => [msg(4)]
  const { runtime } = makeRuntime({ pageSize: 2, fetch: (...args) => fetchPage(...args), log })
  try {
    runtime.setAccess(chatId, { read: true })
    await runtime.idle()
    assert.equal(runtime.cursors.get(chatId).lastMid, '4')
    assert.deepEqual(runtime.feed.read(chatId).map((record) => record.mid), ['4'])

    fetchPage = gateway.fetch
    runtime.setAccess(chatId, { read: false })
    runtime.setAccess(chatId, { read: true })
    await runtime.idle()

    assert.deepEqual(runtime.feed.read(chatId).map((record) => record.mid), ['1', '2', '3', '4'])
    assert.equal(runtime.cursors.get(chatId).lastMid, '4')
    assert.deepEqual(lines.info.filter((line) => line.startsWith('授权回补 ')), [
      '授权回补 group:1：新增 1 条消息',
      '授权回补 group:1：新增 3 条消息',
    ])
  } finally {
    await runtime.close()
  }
})

test('G-03 回补不开会话：拉到的历史只进库和消费链，不触发即时回复', async () => {
  const gw = historyGateway({ 'group:1': 8 })
  const { runtime, dispatched } = makeRuntime({ fetch: gw.fetch, pageSize: 4 })
  try {
    runtime.setAccess('group:1', { read: true })
    await runtime.idle()

    assert.equal(runtime.feed.read('group:1').length, 8, '历史全部进库')
    assert.equal(dispatched.length, 0, '积压里没有突然冒出来的自动应答（dispatch 零次）')
  } finally {
    await runtime.close()
  }
})

test('私聊授权与启动回补：漫游历史不足时读当前账号的缓存，分页去重并隔离其他会话', async (t) => {
  const sqlite = await import('node:sqlite').catch(() => null)
  if (!sqlite) return t.skip('当前 Node 需启用 node:sqlite')
  const { fetchSnowLumaPrivateHistory } = await loadSource('onebot/snowluma/private-history')
  const dir = tempDir()
  const accountDir = join(dir, 'data', BOT)
  mkdirSync(accountDir, { recursive: true })
  const db = new sqlite.DatabaseSync(join(accountDir, 'messages.db'))
  db.exec('CREATE TABLE messages (is_group INTEGER, session_id INTEGER, message_hash INTEGER, timestamp INTEGER, data TEXT)')
  const insert = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?)')
  for (let id = 1; id <= 8; id++) {
    const time = 1_700_000_000 + id
    const msg = { message_type: 'private', message_id: id, message_seq: 10, time, user_id: 789, message: '缓存' }
    insert.run(id === 7 ? 1 : 0, id === 8 ? 333 : 789, id, time, JSON.stringify(msg))
  }
  db.close()

  let remote = []
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const request = JSON.parse(body)
    requests.push(request)
    return Response.json({ status: 'ok', retcode: 0, data: { messages: request.message_id ? [] : remote } })
  })
  const chatId = 'private:789'
  const endpoint = { httpUrl: 'http://127.0.0.1:3000', httpToken: '' }
  const { runtime, dispatched } = makeRuntime({
    pageSize: 3,
    fetch: (id, page) => id === chatId ? fetchSnowLumaPrivateHistory(endpoint, {
      ...page, dir, botQQ: BOT, userId: '789', canRead: () => runtime.access.canRead(chatId),
    }) : Promise.resolve([]),
  })
  try {
    runtime.start()
    await runtime.idle()
    assert.equal(requests.length, 0, '未授权会话不拉历史')

    runtime.setAccess(chatId, { read: true })
    await runtime.idle()
    assert.deepEqual(runtime.feed.read(chatId).map(rec => rec.mid), ['1', '2', '3', '4', '5', '6'])
    assert.deepEqual(requests.map(request => request.message_id), [undefined, 4, 2])
    assert.equal(dispatched.length, 0)

    remote = [{ message_type: 'private', message_id: 6, message_seq: 10, time: 1_700_000_006,
      user_id: 789, message: '云端' }]
    const page = await fetchSnowLumaPrivateHistory(endpoint, {
      dir, botQQ: BOT, userId: '789', count: 3, canRead: () => true,
    })
    assert.deepEqual(page.map(msg => msg.message_id), [4, 5, 6])
    assert.equal(page.at(-1).message, '云端')

    runtime.start()
    await runtime.idle()
    assert.equal(runtime.feed.read(chatId).length, 6, '重启回补不会重复入库')
  } finally {
    await runtime.close()
  }
})
