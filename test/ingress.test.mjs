// 事件入口单测：权限闸、硬过滤、request 只落盘、撤回墓碑、混合事件回放对账、重启幂等。
//
// 跑法：npm run test:ingress（或 npm test）
// 全部用假事件对象直接喂 onEvent，不起网关、不真等。

import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

/**
 * 把指定的 TS 模块打成临时 ESM 并载入。
 * @param {string} relativePath 相对 src/ 的路径（不含扩展名）。
 * @returns {Promise<Record<string, any>>} 模块导出。
 */
async function loadSource(relativePath) {
  const source = fileURLToPath(new URL(`../src/${relativePath}.ts`, import.meta.url))
  const result = buildSync({
    entryPoints: [source],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    write: false,
    logLevel: 'silent',
  })
  const dir = mkdtempSync(join(tmpdir(), 'luma-ingress-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { createAccessStore } = await loadSource('core/store/access')
const { openFeed } = await loadSource('store/feed')
const { createIngress } = await loadSource('store/ingress')

/** 机器人号：硬过滤自发消息用。 */
const BOT = '9999'
/** 主人号：access.json 里恒为读写（这里只用来初始化 store）。 */
const OWNER = '8000'
/** 固定时刻：feed 的日分片与保留期都靠它。 */
const NOW = 1_700_000_000_000

/**
 * 造一个临时数据目录（每个用例一份）。
 * @returns {string} 目录绝对路径。
 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'luma-ingress-'))
}

/**
 * 打开一套依赖（access / feed / ingress）并返回分发记录。
 * @param {object} [options] 选项。
 * @param {string[]} [options.grant] 预先授予读权限的会话。
 * @param {string} [options.dir] 复用的数据目录（重启场景）。
 * @returns {object} 依赖。
 */
function setup(options = {}) {
  const dir = options.dir ?? tempDir()
  const access = createAccessStore({ dataDir: dir, ownerUin: OWNER })
  for (const chatId of options.grant ?? []) access.grantRead(chatId)
  const feed = openFeed({ dataDir: dir, now: () => NOW })
  const dispatched = []
  const ingress = createIngress({ access, feed, dispatch: (rec) => dispatched.push(rec), selfUin: BOT })
  return { dir, access, feed, dispatched, ingress }
}

/** 事件序号：保证默认 message_id 不重复。 */
let seq = 0

/**
 * 造一条群消息事件，字段可覆盖。
 * @param {object} over 覆盖字段。
 * @returns {object} OnebotEvent。
 */
function ev(over = {}) {
  seq += 1
  return {
    post_type: 'message',
    message_type: 'group',
    group_id: 123,
    user_id: 789,
    self_id: BOT,
    message_id: 1000 + seq,
    message_seq: 1000 + seq,
    time: 1794298100 + seq,
    raw_message: `第${seq}条`,
    message: [{ type: 'text', data: { text: `第${seq}条` } }],
    sender: { user_id: 789, nickname: '张三', card: '三儿', role: 'member' },
    ...over,
  }
}

test('未授权会话：100 条事件全丢，feed 0 行、dispatch 0 次、磁盘无分片', async () => {
  const { feed, dispatched, ingress } = setup()

  for (let i = 0; i < 80; i += 1) ingress.onEvent(ev())
  for (let i = 0; i < 20; i += 1) ingress.onEvent(ev({ message_type: 'private' }))

  assert.equal(feed.read('group:123').length, 0)
  assert.equal(feed.read('private:789').length, 0)
  assert.equal(dispatched.length, 0)
  assert.equal(feed.stats().files, 0, '不给权限就一个分片都不该出现')
  await feed.close()
})

test('授权会话：正常落盘且逐条 dispatch 一次；自发的、空消息被硬过滤', async () => {
  const { feed, dispatched, ingress } = setup({ grant: ['group:123', 'private:789'] })

  ingress.onEvent(ev({ message_id: 2001, message_seq: 2001 }))
  ingress.onEvent(
    ev({ message_id: 2002, message_seq: 2002, raw_message: '[图片]', message: [{ type: 'image', data: {} }] }),
  )
  ingress.onEvent(ev({ user_id: BOT, sender: { user_id: BOT, nickname: '助手' } }))
  ingress.onEvent(ev({ message: [], raw_message: '' }))
  ingress.onEvent(ev({ message_type: 'private', message_id: 2003, message_seq: 2003 }))

  assert.deepEqual(
    dispatched.map((rec) => rec.chatId),
    ['group:123', 'group:123', 'private:789'],
    '三条有效消息各 dispatch 一次',
  )

  await feed.flush()
  const group = feed.read('group:123')
  assert.deepEqual(
    group.map((rec) => rec.mid),
    ['2001', '2002'],
  )
  assert.equal(group[1].text, '[图片]')
  assert.equal(feed.read('private:789').length, 1)
  await feed.close()
})

test('request 类：落盘但不 dispatch，原文与 flag 都在', async () => {
  const { feed, dispatched, ingress } = setup({ grant: ['private:789', 'group:123'] })

  ingress.onEvent(
    ev({
      post_type: 'request',
      request_type: 'friend',
      message_type: undefined,
      group_id: undefined,
      flag: 'flag-friend-1',
      comment: '我是小明',
      message: undefined,
      raw_message: undefined,
    }),
  )
  ingress.onEvent(
    ev({ post_type: 'request', request_type: 'group', flag: 'flag-group-1', comment: '想进群', message: undefined }),
  )

  assert.equal(dispatched.length, 0, 'request 不允许触发任何自动动作')
  const friend = feed.read('private:789')
  assert.equal(friend.length, 1)
  assert.equal(friend[0].mid, 'flag-friend-1')
  assert.deepEqual(friend[0].segs, ['request'])
  assert.ok(friend[0].text.includes('我是小明'))
  assert.equal(feed.read('group:123').length, 1)
  await feed.close()
})

test('撤回 notice：只改墓碑不加行，未知 notice 直接忽略', async () => {
  const { feed, dispatched, ingress } = setup({ grant: ['group:123', 'private:789'] })

  ingress.onEvent(ev({ message_id: 3001, message_seq: 3001, message: [{ type: 'text', data: { text: '原文' } }] }))
  ingress.onEvent(ev({ message_type: 'private', message_id: 3002, message_seq: 3002 }))
  await feed.flush()

  ingress.onEvent(ev({ post_type: 'notice', notice_type: 'group_recall', message_id: 3001 }))
  ingress.onEvent(ev({ post_type: 'notice', notice_type: 'friend_recall', message_id: 3002 }))
  ingress.onEvent(ev({ post_type: 'notice', notice_type: 'group_upload', file: { name: 'a.pdf' } }))

  const [groupRow] = feed.read('group:123')
  assert.equal(groupRow.recalled, true)
  assert.equal(groupRow.text, '原文', '原文不能删')
  assert.equal(feed.read('group:123').length, 1, '撤回不新增行')
  assert.equal(feed.read('private:789')[0].recalled, true)
  assert.equal(dispatched.length, 2, 'notice 不参与分发')
  await feed.close()
})

test('混合事件回放 100 条：入库结果与输入逐条对账', async () => {
  const { feed, dispatched, ingress } = setup({ grant: ['group:123', 'private:789'] })
  const events = []

  for (let i = 0; i < 60; i += 1) {
    events.push(
      ev({
        message_id: 5000 + i,
        message_seq: 5000 + i,
        raw_message: `群${i}`,
        message: [{ type: 'text', data: { text: `群${i}` } }],
      }),
    )
  }
  for (let i = 0; i < 10; i += 1) {
    events.push(ev({ message_type: 'private', message_id: 6000 + i, message_seq: 6000 + i }))
  }
  for (let i = 0; i < 10; i += 1) {
    events.push(
      ev({ user_id: BOT, sender: { user_id: BOT, nickname: '助手' }, message_id: 7000 + i, message_seq: 7000 + i }),
    )
  }
  for (let i = 0; i < 5; i += 1) events.push(ev({ message: [], raw_message: '' }))
  for (let i = 0; i < 10; i += 1) {
    events.push(ev({ post_type: 'request', request_type: 'friend', flag: `req-${i}`, message: undefined }))
  }
  for (let i = 0; i < 5; i += 1) {
    events.push(ev({ post_type: 'notice', notice_type: 'group_recall', message_id: 5000 + i }))
  }

  assert.equal(events.length, 100)
  for (const event of events) ingress.onEvent(event)
  await feed.flush()

  const groupRows = feed.read('group:123')
  const groupIds = groupRows.map((rec) => rec.mid).sort()
  const expected = [
    ...Array.from({ length: 60 }, (_, i) => String(5000 + i)),
    ...Array.from({ length: 10 }, (_, i) => `req-${i}`),
  ].sort()
  assert.deepEqual(groupIds, expected)

  assert.equal(feed.read('private:789').length, 10)
  assert.equal(dispatched.length, 70, '60 条群消息 + 10 条私聊，request / notice 不分发')
  assert.equal(groupRows.filter((rec) => rec.recalled).length, 5, '5 条撤回应变成墓碑')
  assert.equal(groupRows.length, 70)
  await feed.close()
})

test('重启：同一批事件重放，幂等索引重建后不新增、不重复分发', async () => {
  const first = setup({ grant: ['group:123'] })
  for (let i = 0; i < 50; i += 1) {
    first.ingress.onEvent(ev({ message_id: 9000 + i, message_seq: 9000 + i }))
  }
  await first.feed.close()
  assert.equal(first.dispatched.length, 50)

  const access = createAccessStore({ dataDir: first.dir, ownerUin: OWNER })
  const feed = openFeed({ dataDir: first.dir, now: () => NOW })
  const dispatched = []
  const ingress = createIngress({ access, feed, dispatch: (rec) => dispatched.push(rec), selfUin: BOT })

  assert.equal(access.canRead('group:123'), true, '重启后权限仍在')
  for (let i = 0; i < 50; i += 1) {
    ingress.onEvent(ev({ message_id: 9000 + i, message_seq: 9000 + i }))
  }
  await feed.flush()

  assert.equal(dispatched.length, 0, '重复投递不分发')
  assert.equal(feed.read('group:123').length, 50)
  await feed.close()
})
