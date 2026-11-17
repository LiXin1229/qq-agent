// 行为验证表 · 六、撤销读与一键清除（X-01 ~ X-03），与《QQ消息接收与存储机制预期行为.md》逐行 1:1。
//
// 跑法：npm run test:behavior（或 npm test）
// X-03 的「绕过前端直调 DELETE 也执行、也留痕」用假面板路由直调 DELETE 验证（curl 等价口径）。

import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { BOT, NOW, apiCall, ev, historyGateway, loadSource, mountPanel, tempDir } from './helpers.mjs'

const { createFeedRuntime } = await loadSource('store/runtime')
const { readContext } = await loadSource('store/context')
const { generateSignals } = await loadSource('perception/signal')
const { registerRoutes } = await loadSource('host/routes')

/**
 * 造一套运行时（默认假网关全空、dispatch 收集、不真等）。
 * @param {object} [overrides] 覆盖 createFeedRuntime 的选项。
 * @returns {{ dir: string, runtime: any, dispatched: any[] }} 运行时与收集器。
 */
function makeRuntime(overrides = {}) {
  const dir = tempDir('x-revoke')
  const dispatched = []
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: '8000',
    selfUin: BOT,
    now: () => NOW,
    dispatch: (r) => dispatched.push(r),
    sleep: async () => {},
    ...overrides,
  })
  return { dir, runtime, dispatched }
}

test('X-01 撤销读：热表立即生效，撤销后新消息不入库（无重启）；记录撤销时刻；已存数据保留', async () => {
  const { runtime } = makeRuntime()
  try {
    runtime.setAccess('group:1', { read: true })
    await runtime.idle()
    runtime.ingress.onEvent(ev({ message_id: 1, message_seq: 1, time: 1_700_000_100 }))
    assert.equal(runtime.feed.read('group:1').length, 1)

    const revoked = runtime.setAccess('group:1', { read: false })
    assert.equal(revoked.changed, true)
    assert.equal(revoked.perms.revokedReadAt, NOW, '记录撤销时刻，缺口可解释')
    assert.equal(runtime.access.canRead('group:1'), false)

    // 同一进程、无重启、无等待：撤销后假网关再推不入库
    runtime.ingress.onEvent(ev({ message_id: 2, message_seq: 2, time: 1_700_000_200 }))
    assert.equal(runtime.feed.read('group:1').length, 1, '撤销后新消息不入库')

    // 已存数据保留在 feed：保留但停用，不是删除
    assert.equal(runtime.feed.read('group:1')[0].mid, '1', '撤销前的行还在')
  } finally {
    await runtime.close()
  }
})

test('X-02 消费链跳过：readContext 返回 []，Signal 生成随之跳过；每次消费现查热表，不缓存', async () => {
  const { runtime } = makeRuntime()
  try {
    runtime.setAccess('group:1', { read: true })
    await runtime.idle()
    runtime.ingress.onEvent(ev({ message_id: 1, message_seq: 1, time: 1_700_000_100 }))
    assert.equal(readContext(runtime.feed, runtime.access, 'group:1').length, 1, '撤销前可消费')

    runtime.setAccess('group:1', { read: false })

    // 同一组 feed / access 实例再查：每次现查热表，不缓存判定结果
    assert.deepEqual(readContext(runtime.feed, runtime.access, 'group:1'), [], '撤销后上下文组装跳过')
    // Signal 生成挂在 readContext 之后，数据面为空即整体跳过（订阅漏斗 / 任务读取同口径）
    const signals = generateSignals(readContext(runtime.feed, runtime.access, 'group:1'), { now: NOW, selfUin: BOT })
    assert.deepEqual(signals, [], 'Signal 生成跳过 read=false 会话')
  } finally {
    await runtime.close()
  }
})

test('X-03 一键清除：重写分片剔除该会话行、游标与缺口一并删、audit 留痕；绕过前端直调 DELETE 也执行', async () => {
  const { dir, runtime } = makeRuntime()
  try {
    runtime.setAccess('group:1', { read: true })
    runtime.setAccess('group:2', { read: true })
    await runtime.idle()

    // 两个会话各存几条已落盘的消息
    for (let i = 1; i <= 3; i += 1) {
      runtime.ingress.onEvent(ev({ message_id: i, message_seq: i, time: 1_700_000_100 + i }))
    }
    for (let i = 11; i <= 12; i += 1) {
      runtime.ingress.onEvent(ev({ group_id: 2, message_id: i, message_seq: i, time: 1_700_000_200 + i }))
    }
    await runtime.feed.flush()
    // 造出游标与一条缺口
    runtime.cursors.set('group:1', { lastMid: '3', lastSeq: 3, lastAt: 1_700_000_103_000 })
    runtime.gaps.record({ chatId: 'group:1', at: NOW, reason: '超上限', bf: 'grant' })
    assert.equal(runtime.gaps.list('group:1').length, 1)

    // 绕过前端二次确认，直接 DELETE 路由（curl 等价）
    const { routes } = mountPanel(runtime, registerRoutes)
    const result = await apiCall(routes, '/luma/api/feed/group%3A1', { method: 'DELETE' })
    assert.equal(result.ok, true, '后端不依赖前端确认：直调也执行')
    assert.equal(result.chatId, 'group:1')
    assert.equal(result.removed, 3, '删掉 3 行')
    assert.equal(result.cursors, true, '游标一并删')
    assert.equal(result.gaps, 1, '缺口一并删')

    assert.deepEqual(runtime.feed.read('group:1'), [], '该会话行全部剔除')
    assert.equal(runtime.feed.read('group:2').length, 2, '别的会话不动')
    assert.equal(runtime.cursors.get('group:1'), null)
    assert.deepEqual(runtime.gaps.list('group:1'), [])

    // 后端留痕是底线：audit 里有一条「清除动作本身」
    const audit = runtime.audit.list()
    assert.equal(audit.length, 1)
    assert.equal(audit[0].action, 'feed.remove')
    assert.equal(audit[0].chatId, 'group:1')
    assert.equal(audit[0].removed, 3)
    assert.equal(audit[0].via, 'api')

    // 原子写收尾干净：不残留临时文件（先写新文件再改名，中断不产生半删状态）
    const leftovers = readdirSync(join(dir, 'feed')).filter((name) => name.includes('.tmp'))
    assert.deepEqual(leftovers, [])
  } finally {
    await runtime.close()
  }
})
