// Signal 生成单测（分步实现方案第 1 步）：
//   - directed 三类纯规则零误判（@ / 私聊 / 回复机器人）；
//   - 硬过滤（自发 / 其他 bot / 空消息 / 纯占位 / 过短 / 撤回 / 无关群）；
//   - 10 分钟窗口聚合；
//   - 过期信号在生成时丢弃；
//   - 纯函数：同一输入两次、乱序输入，输出逐字节一致且不改动入参。
//
// 跑法：npm run test:signal（或 npm test）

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
  const dir = mkdtempSync(join(tmpdir(), 'luma-signal-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { generateSignals, isExpired, DEFAULT_EPISODE_WINDOW_MS } = await loadSource('perception/signal')

/** 机器人号：硬过滤自发消息、判定回复对象。 */
const BOT = '9999'
/** 主人号：来源可信度与私聊紧急度。 */
const OWNER = '8000'
/** 固定时刻：所有 at 都相对它算。 */
const NOW = 1_700_000_000_000
/** 一分钟。 */
const MIN = 60_000

/**
 * 造一条 feed 记录，字段可覆盖。
 * @param {object} over 覆盖字段。
 * @returns {object} FeedRecord。
 */
function rec(over = {}) {
  return {
    v: 1,
    chatId: 'group:123',
    kind: 'group',
    mid: 'm1',
    seq: 1,
    at: NOW,
    uid: '789',
    nick: '张三',
    role: 'member',
    text: '作业要交了吗',
    segs: ['text'],
    atBot: false,
    replyTo: null,
    recalled: false,
    src: 'live',
    bf: null,
    ...over,
  }
}

test('directed：@机器人 / 私聊 / 回复机器人百分百判定，优先级与误判边界', () => {
  const records = [
    rec({ chatId: 'group:123', mid: 'g-at', at: NOW, atBot: true, text: '@机器人 作业交哪' }),
    rec({ chatId: 'private:777', kind: 'private', mid: 'p-dm', at: NOW, text: '在吗，帮我看下作业' }),
    rec({ chatId: 'group:456', mid: 'g-reply', at: NOW, replyTo: 'bot-msg-1', text: '那这个呢' }),
    // 回复机器人自己留在 feed 里的消息：不用额外传 botMessageIds 也认得出
    rec({ chatId: 'group:459', mid: 'bot-in-feed', at: NOW - 1000, uid: BOT, nick: '助手', text: '我发的问题' }),
    rec({ chatId: 'group:459', mid: 'g-reply2', at: NOW, replyTo: 'bot-in-feed', text: '再补一句' }),
    rec({ chatId: 'group:457', mid: 'g-reply-other', at: NOW, replyTo: 'other-msg', text: '回复别人' }),
    rec({ chatId: 'group:458', mid: 'g-plain', at: NOW, text: '普通群聊消息' }),
    // 同时 @ 和回复机器人：@ 更直接，via 记 at
    rec({ chatId: 'group:460', mid: 'g-at-reply', at: NOW, atBot: true, replyTo: 'bot-msg-1', text: '@机器人 看上面' }),
  ]

  const signals = generateSignals(records, { selfUin: BOT, ownerUin: OWNER, botMessageIds: ['bot-msg-1'] })
  const byMid = new Map(signals.map((signal) => [signal.source.messageId, signal.directed]))

  assert.deepEqual(byMid.get('g-at'), { to: 'bot', via: 'at', thread: 'g-at' })
  assert.deepEqual(byMid.get('p-dm'), { to: 'bot', via: 'dm', thread: 'p-dm' })
  assert.deepEqual(byMid.get('g-reply'), { to: 'bot', via: 'reply', thread: 'bot-msg-1' })
  assert.deepEqual(byMid.get('g-reply2'), { to: 'bot', via: 'reply', thread: 'bot-in-feed' })
  assert.deepEqual(byMid.get('g-at-reply'), { to: 'bot', via: 'at', thread: 'bot-msg-1' })
  assert.equal(byMid.get('g-reply-other'), null, '回复普通人不是 directed')
  assert.equal(byMid.get('g-plain'), null, '普通群消息不是 directed')
  assert.equal(byMid.has('bot-in-feed'), false, '机器人自己的消息不生成信号')
})

test('硬过滤：自发 / 其他 bot / 空 / 纯占位 / 过短 / 撤回 / 无关群都不生成信号', () => {
  const dropped = [
    rec({ mid: 'self', uid: BOT }),
    rec({ mid: 'other-bot', uid: '5555' }),
    rec({ mid: 'empty', text: '' }),
    rec({ mid: 'image', text: '[图片]', segs: ['image'] }),
    rec({ mid: 'short', text: '嗯' }),
    rec({ mid: 'recalled', text: '这条已经撤回', recalled: true }),
    rec({ mid: 'out-of-scope', chatId: 'group:999' }),
  ]
  assert.deepEqual(generateSignals(dropped, { selfUin: BOT, botUins: ['5555'], chats: ['group:123'] }), [])

  const directed = generateSignals(
    [
      rec({ mid: 'at-short', at: NOW, atBot: true, text: '在?' }),
      rec({ mid: 'at-image', chatId: 'group:124', at: NOW + 1000, atBot: true, text: '[图片]', segs: ['image'] }),
    ],
    { selfUin: BOT },
  )
  assert.equal(directed.length, 2, '点名消息不受长度 / 纯占位过滤')
  assert.equal(directed[0].directed.via, 'at')

  const [request] = generateSignals(
    [
      rec({
        mid: 'flag-1',
        at: NOW,
        segs: ['request'],
        text: JSON.stringify({ post_type: 'request', request_type: 'friend', comment: '我是小明' }),
      }),
    ],
    { selfUin: BOT },
  )
  assert.equal(request.kind, 'request')
  assert.equal(request.content, '[好友申请]：我是小明')
  assert.equal(request.directed, null, 'request 只感知，不进会话分诊')
  assert.equal(request.evidence.rule, 'request:perception')
})

test('聚合：同一会话 10 分钟窗口只出一个信号，窗口断开另起一个', () => {
  const burst = [
    rec({ mid: 'e1', at: NOW - 8 * MIN, text: '作业要交了吗' }),
    rec({ mid: 'e2', at: NOW - 6 * MIN, text: '好像改到周三' }),
    rec({ mid: 'e3', at: NOW - 4 * MIN, text: '老师说延期了' }),
    rec({ mid: 'e4', at: NOW - 2 * MIN, text: '我们一起交吧' }),
    rec({ mid: 'e5', at: NOW - 1 * MIN, text: '好的知道了' }),
  ]
  const [signal] = generateSignals(burst)
  assert.equal(signal.content, '好的知道了', 'content 取聚合里最后一条')
  assert.deepEqual(signal.context, ['作业要交了吗', '好像改到周三', '老师说延期了', '我们一起交吧'])
  assert.equal(signal.evidence.count, 5)
  assert.equal(signal.evidence.mids.length, 5)
  assert.ok(signal.reason.includes('5 条'))
  assert.equal(signal.at, NOW - MIN)
  assert.equal(signal.directed, null)

  const split = generateSignals([
    ...burst,
    rec({ mid: 'e6', at: NOW - MIN + DEFAULT_EPISODE_WINDOW_MS + 1, text: '新的对话开始了' }),
  ])
  assert.equal(split.length, 2, '间隔超过 10 分钟另起一个信号')

  const twoGroups = generateSignals([
    rec({ chatId: 'group:123', mid: 'a1', at: NOW - 3 * MIN, text: '第一个群的消息' }),
    rec({ chatId: 'group:456', mid: 'b1', at: NOW - 3 * MIN, text: '第二个群的消息' }),
    rec({ chatId: 'group:123', mid: 'a2', at: NOW - 2 * MIN, text: '第一个群又一句' }),
    rec({ chatId: 'group:456', mid: 'b2', at: NOW - 2 * MIN, text: '第二个群又一句' }),
  ])
  assert.equal(twoGroups.length, 2, '不同群不合并')

  const [privateSignal] = generateSignals([
    rec({ chatId: 'private:777', kind: 'private', mid: 'p1', at: NOW - 5 * MIN, text: '帮我看个东西' }),
    rec({ chatId: 'private:777', kind: 'private', mid: 'p2', at: NOW - 4 * MIN, text: '就是这份作业' }),
    rec({ chatId: 'private:777', kind: 'private', mid: 'p3', at: NOW - 3 * MIN, text: '谢谢' }),
  ])
  assert.equal(privateSignal.directed.via, 'dm')
  assert.equal(privateSignal.evidence.count, 3)
  assert.deepEqual(privateSignal.context, ['帮我看个东西', '就是这份作业'])
})

test('过期：生成时按 now 丢弃，validUntil 边界与三类 TTL 正确', () => {
  const oldDirected = rec({ mid: 'old-at', at: NOW - 30 * MIN, atBot: true, text: '在吗' })
  assert.deepEqual(generateSignals([oldDirected], { now: NOW }), [], 'directed 超过 10 分钟不再打扰')

  const edge = rec({ mid: 'edge-at', at: NOW - 10 * MIN, atBot: true, text: '在吗' })
  const [edgeSignal] = generateSignals([edge], { now: NOW })
  assert.equal(edgeSignal.validUntil, NOW)
  assert.equal(isExpired(edgeSignal, NOW), false, 'validUntil 是最后一个有效时刻')

  const oldAmbient = rec({ mid: 'old-ambient', at: NOW - 30 * MIN, text: '群里的旧消息' })
  const [ambientSignal] = generateSignals([oldAmbient], { now: NOW })
  assert.ok(ambientSignal.validUntil > NOW, '普通消息一小时有效期')

  const expiredAmbient = rec({ mid: 'expired-ambient', at: NOW - 2 * 60 * MIN, text: '两小时前的群消息' })
  assert.deepEqual(generateSignals([expiredAmbient], { now: NOW }), [])

  const oldRequest = rec({
    mid: 'old-request',
    at: NOW - 2 * 60 * MIN,
    segs: ['request'],
    text: JSON.stringify({ post_type: 'request', request_type: 'group', comment: '想进群' }),
  })
  const [requestSignal] = generateSignals([oldRequest], { now: NOW })
  assert.equal(requestSignal.kind, 'request')
  assert.ok(requestSignal.validUntil > NOW, 'request 一天内都算有效')

  assert.equal(isExpired({ validUntil: NOW }, NOW), false)
  assert.equal(isExpired({ validUntil: NOW - 1 }, NOW), true)
})

test('纯函数：同一输入两次、乱序输入输出逐字节一致，且不改动入参', () => {
  const records = []
  for (let i = 0; i < 20; i += 1) {
    records.push(
      rec({
        mid: `pure-${i}`,
        chatId: i % 3 === 0 ? 'group:123' : i % 3 === 1 ? 'group:456' : 'private:777',
        kind: i % 3 === 2 ? 'private' : 'group',
        at: NOW - (20 - i) * MIN,
        atBot: i % 5 === 0,
        text: `第${i}条消息内容`,
      }),
    )
  }
  const snapshot = JSON.stringify(records)
  const options = { selfUin: BOT, ownerUin: OWNER, now: NOW }

  const first = JSON.stringify(generateSignals(records, options))
  const second = JSON.stringify(generateSignals(records, options))
  assert.equal(first, second, '同一输入两次输出逐字节一致')
  assert.equal(JSON.stringify(records), snapshot, '生成过程不能改动入参')

  const reversed = JSON.stringify(generateSignals([...records].reverse(), options))
  assert.equal(reversed, first, '乱序输入也得到同一结果')

  const ids = JSON.parse(first).map((signal) => signal.id)
  assert.equal(new Set(ids).size, ids.length, '信号 id 不重复')
})

test('字段：紧急度、来源可信度按规则给出，转述标记正确', () => {
  const signals = generateSignals(
    [
      rec({ chatId: 'private:8000', kind: 'private', mid: 'u1', uid: OWNER, nick: '主人', text: '帮我看下这个' }),
      rec({ chatId: 'group:123', mid: 'u2', role: 'admin', text: '公告：周五交作业' }),
      rec({
        chatId: 'group:456',
        mid: 'u3',
        segs: ['forward'],
        text: '[合并转发] 作业要求',
        at: NOW - 20 * MIN,
      }),
    ],
    { selfUin: BOT, ownerUin: OWNER },
  )
  const byMid = new Map(signals.map((signal) => [signal.source.messageId, signal]))

  assert.equal(byMid.get('u1').urgency, 0.9)
  assert.equal(byMid.get('u1').credibility.source, 'owner')
  assert.equal(byMid.get('u2').credibility.source, 'admin')
  assert.equal(byMid.get('u2').urgency, 0.4)
  assert.equal(byMid.get('u3').credibility.claim, '转述')
  assert.equal(byMid.get('u3').confidence, 0, '语义相关度留给第 5 步')
  assert.deepEqual(byMid.get('u3').source, {
    kind: 'group',
    groupId: '456',
    messageId: 'u3',
    sender: '789',
    senderName: '张三',
  })
})
