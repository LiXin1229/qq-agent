// 行为验证表 · 二、Feed 存储与幂等（F-01 ~ F-07），与《QQ消息接收与存储机制预期行为.md》逐行 1:1。
//
// 跑法：npm run test:behavior（或 npm test）
// 时间全部注入假时钟；分片文件名用本地日期口径（与实现一致）。

import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { BOT, NOW, clock, localDayKey, loadSource, msg, rec, spyLog, tempDir } from './helpers.mjs'

const { openFeed } = await loadSource('qq-msg-store/feed')
const { toFeedRecord } = await loadSource('qq-msg-store/history')
const { createAccessStore } = await loadSource('qq-msg-store/access')
const { createIngress } = await loadSource('qq-msg-store/ingress')

test('F-01 record 结构与分片：字段齐全；live 为 src:"live",bf:null；回补为 src:"backfill"+三种 bf；按天分片', async () => {
  const dir = tempDir('f01')
  const c = clock()
  const feed = openFeed({ dataDir: dir, now: c.now })
  try {
    // live 记录：经归一化落盘，逐字段对照设计 §3.2
    const live = toFeedRecord(msg(5), 'group:1', null, { selfUin: BOT })
    assert.equal(feed.append([live]), 1)
    await feed.flush()
    const lines = readdirSync(join(dir, 'feed'))
      .filter((name) => name.endsWith('.jsonl'))
      .flatMap((name) => readFileSync(join(dir, 'feed', name), 'utf8').split('\n'))
      .filter((line) => line.trim() !== '')
    assert.equal(lines.length, 1)
    const row = JSON.parse(lines[0])
    assert.deepEqual(Object.keys(row).sort(), [
      'at',
      'atBot',
      'bf',
      'chatId',
      'kind',
      'mid',
      'nick',
      'recalled',
      'replyTo',
      'role',
      'segs',
      'seq',
      'src',
      'text',
      'uid',
      'v',
    ])
    assert.equal(row.v, 1)
    assert.equal(row.chatId, 'group:1')
    assert.equal(row.kind, 'group')
    assert.equal(row.mid, '5')
    assert.equal(row.seq, 5)
    assert.equal(row.at, 5000)
    assert.equal(row.uid, '789')
    assert.equal(row.nick, '张三')
    assert.equal(row.role, 'member')
    assert.equal(row.text, '第5条')
    assert.deepEqual(row.segs, ['text'])
    assert.equal(row.atBot, false)
    assert.equal(row.replyTo, null)
    assert.equal(row.recalled, false)
    assert.equal(row.src, 'live')
    assert.equal(row.bf, null)

    // 回补记录：三种原因各落一条，src/backfill/bf 口径正确
    for (const [i, bf] of ['grant', 'restart', 'reconnect'].entries()) {
      feed.append([toFeedRecord(msg(21 + i), 'group:2', bf, { selfUin: BOT })])
    }
    await feed.flush()
    const backfillRows = feed.read('group:2')
    assert.equal(backfillRows.length, 3)
    assert.deepEqual(backfillRows.map((r) => `${r.src}:${r.bf}`).sort(), [
      'backfill:grant',
      'backfill:reconnect',
      'backfill:restart',
    ])

    // 按天分片：跨天后新记录落到新文件
    c.tick(36 * 3_600_000)
    feed.append([rec({ mid: '99', at: NOW + 36 * 3_600_000 })])
    await feed.flush()
    const shards = readdirSync(join(dir, 'feed'))
      .filter((name) => name.endsWith('.jsonl'))
      .sort()
    assert.equal(shards.length, 2, '两天两个分片')
    assert.equal(shards[0], `${localDayKey(NOW)}.jsonl`)
    assert.equal(shards[1], `${localDayKey(NOW + 36 * 3_600_000)}.jsonl`)
  } finally {
    await feed.close()
  }
})

test('F-02 幂等三级回退（mid → seq → 内容哈希）+ 重启重放重建索引：重复只落一行，回放结果一致', async () => {
  const dir = tempDir('f02')
  const first = openFeed({ dataDir: dir, now: () => NOW })
  try {
    // mid 级：同 chatId+mid 只落一行
    assert.equal(first.append([rec({ mid: '5', seq: 5 })]), 1)
    assert.equal(first.append([rec({ mid: '5', seq: 5, text: '内容变了也认 mid' })]), 0)
    // seq 级：mid 缺失退 seq
    assert.equal(first.append([rec({ mid: null, seq: 7 })]), 1)
    assert.equal(first.append([rec({ mid: null, seq: 7 })]), 0)
    assert.equal(first.append([rec({ mid: null, seq: 8 })]), 1)
    // 内容哈希级：mid / seq 都缺失退 sha1(at|uid|text)
    assert.equal(first.append([rec({ mid: null, seq: null, at: 2000, text: '同内容' })]), 1)
    assert.equal(first.append([rec({ mid: null, seq: null, at: 2000, text: '同内容' })]), 0)
    assert.equal(first.append([rec({ mid: null, seq: null, at: 3000, text: '同内容' })]), 1, 'at 不同算新事件')
    assert.equal(first.read('group:1').length, 5)
  } finally {
    await first.close()
  }

  // 重启：重放最近 2 天日分片重建索引，对同一事件流再回放，落盘结果一致
  const second = openFeed({ dataDir: dir, now: () => NOW })
  try {
    assert.equal(
      second.append([
        rec({ mid: '5', seq: 5 }),
        rec({ mid: null, seq: 7 }),
        rec({ mid: null, seq: 8 }),
        rec({ mid: null, seq: null, at: 2000, text: '同内容' }),
        rec({ mid: null, seq: null, at: 3000, text: '同内容' }),
      ]),
      0,
      '重启后重放同一事件流，一条都不该新增',
    )
    assert.equal(second.read('group:1').length, 5)
  } finally {
    await second.close()
  }
})

test('F-03 乱序落盘：落盘顺序 ≠ at 顺序（live/回补混排），read 输出一律按 at 升序', async () => {
  const feed = openFeed({ dataDir: tempDir('f03'), now: () => NOW })
  try {
    feed.append([rec({ mid: '3', at: 300 })])
    feed.append([rec({ mid: '1', at: 100 })])
    feed.appendIfAbsent([rec({ mid: '0', at: 50, src: 'backfill', bf: 'grant' })]) // 回补插入更早消息
    feed.append([rec({ mid: '2', at: 200 })])
    await feed.flush()
    const ats = feed.read('group:1').map((r) => r.at)
    assert.deepEqual(ats, [50, 100, 200, 300], '读取端一律按 at 升序')
  } finally {
    await feed.close()
  }
})

test('F-04 日分片尾部半行 JSON（崩溃残留）：读取跳过该行、badLines 计数、进程不崩', async () => {
  const dir = tempDir('f04')
  const day = localDayKey(NOW)
  const feedDir = join(dir, 'feed')
  mkdirSync(feedDir, { recursive: true })
  // 手工写一个「完整行 + 半行（无换行结尾）」的分片，模拟崩溃残留
  writeFileSync(
    join(feedDir, `${day}.jsonl`),
    `${JSON.stringify(rec({ mid: '1', at: 1000 }))}\n{"v":1,"chatId":"group:1","at":20`,
    'utf8',
  )

  const feed = openFeed({ dataDir: dir, now: () => NOW })
  try {
    assert.equal(feed.read('group:1').length, 1, '半行被跳过，完整行还在')
    assert.equal(feed.stats().badLines, 1, '坏行计数')
    feed.read('group:1')
    assert.equal(feed.stats().badLines, 1, '重复 read 不重复计数')
    // 到这里没抛异常，就是「进程不崩」
  } finally {
    await feed.close()
  }
})

test('F-05 缓冲写：30 条不 flush，满 50 条立即 flush，close() 全部落盘', async () => {
  const dir = tempDir('f05')
  const feed = openFeed({ dataDir: dir, now: () => NOW, flushIntervalMs: 600_000, flushThreshold: 50 })
  try {
    // 写 30 条：不到阈值，定时器也没到点，磁盘不该有文件
    feed.append(Array.from({ length: 30 }, (_, i) => rec({ mid: String(i + 1), seq: i + 1, at: i + 1 })))
    assert.equal(readdirSync(join(dir, 'feed')).length, 0, '30 条不触发落盘')
    assert.equal(feed.stats().buffered, 30)

    // 再写 20 条到 50：立即开批次写盘
    feed.append(Array.from({ length: 20 }, (_, i) => rec({ mid: String(i + 31), seq: i + 31, at: i + 31 })))
    await feed.flush()
    const lines = readdirSync(join(dir, 'feed'))[0]
      ? readFileSync(join(dir, 'feed', readdirSync(join(dir, 'feed'))[0]), 'utf8')
      : ''
    assert.equal(lines.split('\n').filter((l) => l.trim() !== '').length, 50, '满 50 条立即落盘')

    // 又写 5 条：留在缓冲，close() 时全部落盘
    feed.append(Array.from({ length: 5 }, (_, i) => rec({ mid: String(i + 51), seq: i + 51, at: i + 51 })))
    await feed.close()
    const after = readFileSync(join(dir, 'feed', readdirSync(join(dir, 'feed'))[0]), 'utf8')
    assert.equal(after.split('\n').filter((l) => l.trim() !== '').length, 55, 'close() 全部落盘')
    assert.equal(feed.stats().buffered, 0)
    assert.equal(feed.read('group:1').length, 55)
  } catch (error) {
    await feed.close()
    throw error
  }
})

test('F-06 归一化：@别人写「@昵称」、图片写「[图片]」、atBot / replyTo 判定正确（表驱动 ≥ 6 组）', () => {
  const cases = [
    {
      name: '纯文本',
      message: [{ type: 'text', data: { text: '你好' } }],
      text: '你好',
      segs: ['text'],
      atBot: false,
      replyTo: null,
    },
    {
      name: '@别人',
      message: [
        { type: 'at', data: { qq: '111', name: '李四' } },
        { type: 'text', data: { text: ' 一起吗' } },
      ],
      text: '@李四 一起吗',
      segs: ['at', 'text'],
      atBot: false,
      replyTo: null,
    },
    {
      name: '@机器人',
      message: [
        { type: 'at', data: { qq: BOT } },
        { type: 'text', data: { text: '在吗' } },
      ],
      text: '在吗',
      segs: ['at', 'text'],
      atBot: true,
      replyTo: null,
    },
    {
      name: '图片',
      message: [{ type: 'image', data: { file: 'x.jpg' } }],
      text: '[图片]',
      segs: ['image'],
      atBot: false,
      replyTo: null,
    },
    {
      name: '回复',
      message: [
        { type: 'reply', data: { id: '55' } },
        { type: 'text', data: { text: '收到' } },
      ],
      text: '收到',
      segs: ['reply', 'text'],
      atBot: false,
      replyTo: '55',
    },
    {
      name: '表情',
      message: [{ type: 'face', data: { id: 1 } }],
      text: '[表情]',
      segs: ['face'],
      atBot: false,
      replyTo: null,
    },
    {
      name: '混合 @别人 + 文本 + 图片',
      message: [
        { type: 'at', data: { qq: '111', name: '李四' } },
        { type: 'text', data: { text: '看这个' } },
        { type: 'image', data: { file: 'y.png' } },
      ],
      text: '@李四 看这个[图片]',
      segs: ['at', 'text', 'image'],
      atBot: false,
      replyTo: null,
    },
    {
      name: 'CQ 码字符串保留 @ 和文字',
      message: '[CQ:at,qq=123]晚上吃饭',
      text: '@123 晚上吃饭',
      segs: ['at', 'text'],
      atBot: false,
      replyTo: null,
    },
  ]

  for (const [i, item] of cases.entries()) {
    const row = toFeedRecord({ message_id: i + 1, time: 1000 + i, message: item.message }, 'group:1', null, {
      selfUin: BOT,
    })
    assert.equal(row.text, item.text, `${item.name}：text`)
    assert.deepEqual(row.segs, item.segs, `${item.name}：segs`)
    assert.equal(row.atBot, item.atBot, `${item.name}：atBot`)
    assert.equal(row.replyTo, item.replyTo, `${item.name}：replyTo`)
  }
})

test('F-07 撤回墓碑：notice 撤回触发 markRecalled，行 recalled:true，原文不删、read 仍能取出', async () => {
  const dir = tempDir('f07')
  const access = createAccessStore({ dataDir: dir, ownerUin: '8000', now: () => NOW })
  access.grantRead('group:1')
  const feed = openFeed({ dataDir: dir, now: () => NOW })
  const dispatched = []
  const ingress = createIngress({ access, feed, dispatch: (r) => dispatched.push(r), selfUin: BOT })
  try {
    ingress.onEvent(
      msg(10, {
        time: 1_700_000_100,
        message: [{ type: 'text', data: { text: '原文内容' } }],
        raw_message: '原文内容',
        post_type: 'message',
        message_type: 'group',
        group_id: 1,
        self_id: Number(BOT),
        message_id: 10,
        message_seq: 10,
      }),
    )
    await feed.flush()
    assert.equal(dispatched.length, 1)

    ingress.onEvent({
      post_type: 'notice',
      notice_type: 'group_recall',
      group_id: 1,
      user_id: 789,
      self_id: Number(BOT),
      message_id: 10,
      time: 1_700_000_200,
    })

    const rows = feed.read('group:1')
    assert.equal(rows.length, 1, '不新增行')
    assert.equal(rows[0].recalled, true, '墓碑标记')
    assert.equal(rows[0].text, '原文内容', '原文保留不删')
    assert.equal(rows[0].mid, '10', 'read 仍能取出该条')
  } finally {
    await feed.close()
  }
})
