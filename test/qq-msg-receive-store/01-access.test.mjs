// 行为验证表 · 一、权限模型（A-01 ~ A-06），与《QQ消息接收与存储机制预期行为.md》逐行 1:1。
//
// 跑法：npm run test:behavior（或 npm test）
// 说明：「首次收到主人消息视为自动授予」按可观察行为验证：不做任何面板操作，主人私聊消息即可入库并分发。

import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { BOT, OWNER, NOW, dirSize, ev, historyGateway, loadSource, spyLog, tempDir } from './helpers.mjs'

const { createAccessStore } = await loadSource('core/store/access')
const { createFeedRuntime } = await loadSource('store/runtime')
const { createDelivery } = await loadSource('delivery/delivery')

/**
 * 造一套运行时（默认假网关全空、dispatch 收集、不真等）。
 * @param {object} [overrides] 覆盖 createFeedRuntime 的选项。
 * @returns {{ dir: string, runtime: any, dispatched: any[] }} 运行时与收集器。
 */
function makeRuntime(overrides = {}) {
  const dir = tempDir('a-access')
  const dispatched = []
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => NOW,
    dispatch: (r) => dispatched.push(r),
    sleep: async () => {},
    ...overrides,
  })
  return { dir, runtime, dispatched }
}

test('A-01 主人私聊恒为读+写不可关；access.json 查不到主人条目；首次收到主人消息即视为已授予', async () => {
  const { dir, runtime, dispatched } = makeRuntime()
  try {
    // 未做任何授予操作，主人私聊消息直接入库并分发（读权限短路生效，即「自动授予」）
    runtime.ingress.onEvent(
      ev({
        message_type: 'private',
        group_id: undefined,
        user_id: Number(OWNER),
        message_id: 1,
        message_seq: 1,
        raw_message: '在吗',
        message: [{ type: 'text', data: { text: '在吗' } }],
        sender: { user_id: Number(OWNER), nickname: '主人', card: '', role: '' },
      }),
    )
    assert.equal(runtime.feed.read(`private:${OWNER}`).length, 1, '主人私聊消息应入库')
    assert.equal(dispatched.length, 1, '主人私聊消息应分发')

    // 恒读 + 恒写；授予 / 撤销对主人是空操作
    assert.equal(runtime.access.canRead(`private:${OWNER}`), true)
    assert.equal(runtime.access.canWrite(`private:${OWNER}`), true)
    assert.deepEqual(runtime.access.grantRead(`private:${OWNER}`), { changed: false })
    assert.deepEqual(runtime.access.revokeRead(`private:${OWNER}`), { changed: false })
    assert.deepEqual(runtime.access.grantWrite(`private:${OWNER}`), { changed: false })
    assert.deepEqual(runtime.access.revokeWrite(`private:${OWNER}`), { changed: false })
    assert.equal(runtime.access.canRead(`private:${OWNER}`), true)
    assert.equal(runtime.access.canWrite(`private:${OWNER}`), true)

    // access.json 里查不到主人私聊条目（本用例从未授过权，文件压根不该出现）
    assert.equal(existsSync(join(dir, 'access.json')), false, '主人私聊不落 access.json')
    assert.equal(
      runtime.access.list().some((item) => item.chatId === `private:${OWNER}`),
      false,
    )
  } finally {
    await runtime.close()
  }
})

test('A-02 未授权会话（群 / 陌生人私聊）：事件入口直接丢弃，feed 0 行、dispatch 0 次、磁盘体积无增长', async () => {
  const { dir, runtime, dispatched } = makeRuntime()
  try {
    const before = dirSize(dir)

    // 未授权群发 100 条
    for (let i = 1; i <= 100; i += 1) {
      runtime.ingress.onEvent(ev({ group_id: 2, message_id: i, message_seq: i, time: 1_700_000_000 + i }))
    }
    // 陌生人私聊发 10 条
    for (let i = 200; i < 210; i += 1) {
      runtime.ingress.onEvent(
        ev({
          message_type: 'private',
          group_id: undefined,
          user_id: 666,
          message_id: i,
          message_seq: i,
          time: 1_700_000_000 + i,
        }),
      )
    }

    assert.equal(dirSize(dir), before, '磁盘体积无增长（未授权不落盘）')
    assert.equal(runtime.feed.read('group:2').length, 0)
    assert.equal(runtime.feed.read('private:666').length, 0)
    assert.equal(dispatched.length, 0)
    assert.equal(runtime.feed.stats().buffered, 0, '连内存缓冲都不该有')
  } finally {
    await runtime.close()
  }
})

test('A-03 只读（观察模式）：消息进库、可被消费，但任何对外发送被投递层拦截', async () => {
  const { runtime, dispatched } = makeRuntime()
  const delivery = createDelivery({
    dataDir: tempDir('a03-delivery'),
    endpoint: () => ({ httpUrl: 'http://gw', wsUrl: '', httpToken: '', wsToken: '' }),
    send: async () => ({ status: 'ok', retcode: 0 }),
    access: () => runtime.access,
    now: () => NOW,
  })
  try {
    runtime.setAccess('group:1', { read: true })
    await runtime.idle()

    runtime.ingress.onEvent(ev({ message_id: 1, message_seq: 1, time: 1_700_000_100 }))
    assert.equal(runtime.feed.read('group:1').length, 1, '消息进库')
    assert.equal(dispatched.length, 1, '可被消费（dispatch 正常）')

    // 观察模式：只授予了读，投递层必须拦下对外发送
    const result = await delivery.deliver({ target: { kind: 'group', groupId: '1' }, text: '我想说话', origin: 'test' })
    assert.equal(result.ok, false, '发送被拦截')
    assert.equal(result.status, 'blocked')
  } finally {
    await runtime.close()
  }
})

test('A-04 只写不读：可以发，但收不到该会话消息（不落盘）', async () => {
  const { runtime } = makeRuntime()
  try {
    const changed = runtime.setAccess('group:5', { write: true })
    assert.equal(changed.write, true)
    assert.equal(runtime.access.canWrite('group:5'), true, '可以发')
    assert.equal(runtime.access.canRead('group:5'), false)

    runtime.ingress.onEvent(ev({ group_id: 5, message_id: 1, message_seq: 1, time: 1_700_000_100 }))
    assert.equal(runtime.feed.read('group:5').length, 0, '群内发言 feed 无记录（不落盘）')
  } finally {
    await runtime.close()
  }
})

test('A-05 授予读（false→true）：changed:true 并触发回补；重复授予不重复入队、不重写 access.json；同进程热生效', async () => {
  const gw = historyGateway({ 'group:1': 0 })
  const { dir, runtime } = makeRuntime({ fetch: gw.fetch })
  try {
    const first = runtime.setAccess('group:1', { read: true })
    assert.equal(first.changed, true)
    assert.equal(first.backfillStarted, true, '首次授予应触发回补')
    assert.equal(runtime.access.canRead('group:1'), true, '授予后立即生效，无重启、无异步等待')

    await runtime.idle()
    assert.equal(gw.calls.length, 1, '回补跑了一次（网关为空，一页到头）')

    const file = join(dir, 'access.json')
    const content = readFileSync(file, 'utf8')
    const mtime = statSync(file).mtimeMs

    const again = runtime.setAccess('group:1', { read: true })
    assert.equal(again.changed, false, '重复授予 changed:false')
    assert.equal(again.backfillStarted, false, '不重复入队')
    await runtime.idle()
    assert.equal(gw.calls.length, 1, '没有多发一次回补请求')
    assert.equal(readFileSync(file, 'utf8'), content, 'access.json 不被重写')
    assert.equal(statSync(file).mtimeMs, mtime, '文件未被重写（mtime 不变）')
  } finally {
    await runtime.close()
  }
})

test('A-06 access.json 写坏：重启回退默认值，进程不崩，日志有告警', () => {
  const dir = tempDir('a06')
  writeFileSync(join(dir, 'access.json'), '{"chats": {"group:123": {"read": tr', 'utf8')
  const { log, lines } = spyLog()

  // 重启 = 新建实例；构造不抛异常即「进程不崩」
  const access = createAccessStore({ dataDir: dir, ownerUin: OWNER, now: () => NOW, log })
  assert.equal(access.canRead('group:123'), false, '已授权群回到未授权态（预期内）')
  assert.equal(access.canWrite('group:123'), false)
  assert.deepEqual(access.list(), [])
  assert.equal(lines.warn.length >= 1, true, '日志有告警')
  assert.match(lines.warn[0], /access\.json/)
})
