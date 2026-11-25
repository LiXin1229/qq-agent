// 历史消息封装单测：请求参数 / token / 翻页、响应兼容、失败路径，以及 toFeedRecord 的表驱动归一化。
//
// 跑法：npm run test:history（或 npm test）
// 假网关在仓库 test/helpers/fake-onebot.mjs，可配 handler、断线、原样文本回包。

import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

import { startFakeOneBot } from '../../../test/helpers/fake-onebot.mjs'

/**
 * 把指定的 TS 模块打成临时 ESM 并载入。
 * @param {string} relativePath 相对 src/ 的路径（不含扩展名）。
 * @returns {Promise<Record<string, any>>} 模块导出。
 */
async function loadSource(relativePath) {
  // 本文件位于 src/qq-msg-store/test/，上溯三级到仓库根，再进 src/。
  const source = fileURLToPath(new URL(`../../../src/${relativePath}.ts`, import.meta.url))
  const result = buildSync({
    entryPoints: [source],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    write: false,
    logLevel: 'silent',
  })
  const dir = mkdtempSync(join(tmpdir(), 'luma-history-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { fetchGroupHistory, fetchFriendHistory, toFeedRecord } = await loadSource('qq-msg-store/history')

/** 机器人号：只用来判定 atBot。 */
const BOT = '9999'

/**
 * 造一个指向假网关的 endpoint。
 * @param {number} port 端口。
 * @param {string} [token] HTTP token。
 * @returns {object} OneBotEndpoint。
 */
function endpointOf(port, token = '') {
  return { httpUrl: `http://127.0.0.1:${port}`, wsUrl: '', httpToken: token, wsToken: '' }
}

/**
 * 造一条原始历史消息，字段可覆盖。
 * @param {object} over 覆盖字段。
 * @returns {object} HistoryMsg。
 */
function msg(over = {}) {
  return {
    message_id: 111,
    message_seq: 222,
    time: 1794298101,
    user_id: 789,
    message: [{ type: 'text', data: { text: '第3章作业周五交' } }],
    sender: { user_id: 789, nickname: '张三', card: '三儿', role: 'member' },
    ...over,
  }
}

test('群历史：请求路径、body、翻页参数与 token 都对得上', async () => {
  const gw = await startFakeOneBot({
    handler: () => ({ status: 'ok', retcode: 0, data: { messages: [msg()] } }),
  })
  try {
    const list = await fetchGroupHistory(endpointOf(gw.port, 'ob-token-xyz'), '123456', { messageId: -4567, count: 20 })
    assert.equal(list.length, 1)

    const [call] = gw.state.calls
    assert.equal(call.action, 'get_group_msg_history')
    assert.deepEqual(call.body, { group_id: 123456, count: 20, message_id: -4567 })
    assert.equal(call.headers.authorization, 'Bearer ob-token-xyz')
  } finally {
    gw.close()
  }
})

test('私聊历史：默认一页 50 条，不传 seq 时请求体里没有 message_seq', async () => {
  const gw = await startFakeOneBot({ handler: () => ({ status: 'ok', retcode: 0 }) })
  try {
    const list = await fetchFriendHistory(endpointOf(gw.port), '789')
    assert.deepEqual(list, [])

    const [call] = gw.state.calls
    assert.equal(call.action, 'get_friend_msg_history')
    assert.deepEqual(call.body, { user_id: 789, count: 50 })
    assert.equal('message_seq' in call.body, false)
  } finally {
    gw.close()
  }
})

test('响应兼容：data.messages 与顶层 messages 都能取，非对象条目丢弃', async () => {
  const wrapped = await startFakeOneBot({
    handler: () => ({ status: 'ok', retcode: 0, data: { messages: [msg(), null, 'x'] } }),
  })
  const flat = await startFakeOneBot({
    handler: () => ({ status: 'ok', retcode: 0, messages: [msg({ message_id: 9 })] }),
  })
  try {
    assert.equal((await fetchGroupHistory(endpointOf(wrapped.port), '1')).length, 1)
    const list = await fetchGroupHistory(endpointOf(flat.port), '1')
    assert.equal(list.length, 1)
    assert.equal(list[0].message_id, 9)
  } finally {
    wrapped.close()
    flat.close()
  }
})

test('失败路径：HTTP 500 非 JSON、超时、网关断线都抛错且带原因', async () => {
  const broken = await startFakeOneBot({
    handler: () => ({ __http: 'raw', status: 500, text: '<html>bad gateway</html>' }),
  })
  const slow = await startFakeOneBot({
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      return { status: 'ok', retcode: 0 }
    },
  })
  const offline = await startFakeOneBot({ offline: true })
  try {
    await assert.rejects(fetchGroupHistory(endpointOf(broken.port), '1'), /HTTP 500/)
    await assert.rejects(fetchGroupHistory(endpointOf(slow.port), '1', { timeoutMs: 50 }), /请求失败/)
    await assert.rejects(fetchGroupHistory(endpointOf(offline.port), '1'), /请求失败/)
  } finally {
    broken.close()
    slow.close()
    offline.close()
  }
})

test('失败路径：网关 retcode 非 0 时把它的说明抛出来', async () => {
  const gw = await startFakeOneBot({ handler: () => ({ status: 'failed', retcode: 100, message: '群号不对' }) })
  try {
    await assert.rejects(fetchGroupHistory(endpointOf(gw.port), '1'), /群号不对/)
  } finally {
    gw.close()
  }
})

test('参数校验：没有 HTTP 地址、群号非法时直接抛错，不发请求', async () => {
  const gw = await startFakeOneBot({})
  try {
    await assert.rejects(fetchGroupHistory({ httpUrl: '', wsUrl: '', httpToken: '', wsToken: '' }, '1'), /HTTP 地址/)
    await assert.rejects(fetchGroupHistory(endpointOf(gw.port), '不是号'), /group_id 不合法/)
    assert.equal(gw.state.calls.length, 0)
  } finally {
    gw.close()
  }
})

test('toFeedRecord：消息段归一化表驱动', () => {
  const cases = [
    {
      name: '纯文本',
      message: [{ type: 'text', data: { text: '第3章作业周五交' } }],
      expect: { text: '第3章作业周五交', segs: ['text'], atBot: false, replyTo: null },
    },
    {
      name: '@机器人：不留在正文里',
      message: [
        { type: 'at', data: { qq: BOT, name: '小鱼' } },
        { type: 'text', data: { text: ' 作业交哪' } },
      ],
      expect: { text: '作业交哪', segs: ['at', 'text'], atBot: true, replyTo: null },
    },
    {
      name: '@别人：写成 @昵称',
      message: [
        { type: 'at', data: { qq: '1234', name: '李四' } },
        { type: 'text', data: { text: ' 一起打球吗' } },
      ],
      expect: { text: '@李四 一起打球吗', segs: ['at', 'text'], atBot: false, replyTo: null },
    },
    {
      name: '回复 + 图片',
      message: [
        { type: 'reply', data: { id: '1234560' } },
        { type: 'image', data: { file: 'x.jpg' } },
      ],
      expect: { text: '[图片]', segs: ['reply', 'image'], atBot: false, replyTo: '1234560' },
    },
    {
      name: '多种段混排',
      message: [
        { type: 'face', data: { id: '14' } },
        { type: 'mface', data: { summary: '[动画表情]' } },
        { type: 'video', data: {} },
        { type: 'file', data: { name: 'a.pdf' } },
      ],
      expect: {
        text: '[表情][表情包][视频][文件 a.pdf]',
        segs: ['face', 'mface', 'video', 'file'],
        atBot: false,
        replyTo: null,
      },
    },
    {
      name: 'CQ 码字符串：保留图片占位和纯文字',
      message: '[CQ:image,file=x.jpg]你好',
      expect: { text: '[图片]你好', segs: ['image', 'text'], atBot: false, replyTo: null },
    },
    {
      name: '缺 sender：uid 兜底、昵称用号',
      message: [{ type: 'text', data: { text: '在吗' } }],
      sender: undefined,
      expect: { text: '在吗', segs: ['text'], atBot: false, replyTo: null },
    },
  ]

  for (const item of cases) {
    const rec = toFeedRecord(
      msg({ message: item.message, sender: item.sender === undefined ? {} : msg().sender }),
      'group:123',
      'grant',
      { selfUin: BOT },
    )
    assert.equal(rec.text, item.expect.text, `${item.name}：text`)
    assert.deepEqual(rec.segs, item.expect.segs, `${item.name}：segs`)
    assert.equal(rec.atBot, item.expect.atBot, `${item.name}：atBot`)
    assert.equal(rec.replyTo, item.expect.replyTo, `${item.name}：replyTo`)
  }
})

test('toFeedRecord：字段映射（id / 时间 / 来源 / 角色）', () => {
  const rec = toFeedRecord(msg(), 'group:123', 'restart', { selfUin: BOT })
  assert.equal(rec.chatId, 'group:123')
  assert.equal(rec.kind, 'group')
  assert.equal(rec.mid, '111')
  assert.equal(rec.seq, 222)
  assert.equal(rec.at, 1794298101000, '秒级时间要转成毫秒')
  assert.equal(rec.uid, '789')
  assert.equal(rec.nick, '三儿', '群名片优先于昵称')
  assert.equal(rec.role, 'member')
  assert.equal(rec.src, 'backfill')
  assert.equal(rec.bf, 'restart')
  assert.equal(rec.recalled, false)

  const live = toFeedRecord(msg({ message_seq: undefined, message_id: undefined, real_id: 555 }), 'private:789', null)
  assert.equal(live.kind, 'private')
  assert.equal(live.mid, '555', 'message_id 缺失时退 real_id')
  assert.equal(live.seq, null)
  assert.equal(live.src, 'live')
  assert.equal(live.bf, null)
  assert.equal(live.at, 1794298101000)

  const ms = toFeedRecord(msg({ time: 1794298101874 }), 'group:1', 'grant')
  assert.equal(ms.at, 1794298101874, '已经是毫秒的时间戳不再乘 1000')
})

test('SnowLuma forward history returns offline messages beyond the local group anchor', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    const page = body.message_id === undefined ? [512, 513] :
      body.message_id === -513 ? [513, 514] : [514, 515].filter(seq => seq >= -body.message_id)
    return Response.json({ status: 'ok', data: { messages: page.map(seq => msg({ message_id: -seq, message_seq: seq })) } })
  })
  const page = await fetchGroupHistory(endpointOf(3000), '1034817980', { count: 2 })
  assert.deepEqual(page.map(m => m.message_seq), [514, 515])
  assert.deepEqual(calls.slice(1).map(c => [c.message_id, c.reverse_order]), [[-513, false], [-514, false], [-515, false]])
})
