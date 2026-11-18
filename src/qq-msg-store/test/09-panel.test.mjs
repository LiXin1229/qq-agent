// 行为验证表 · 九、面板（U-01 ~ U-02），与《QQ消息接收与存储机制预期行为.md》逐行 1:1。
//
// 跑法：npm run test:behavior（或 npm test）
// 不起真 HTTP：只记录注册项的假 webServer 直接调路由处理函数（与 panel.test.mjs 同口径）。
// 「按会话清除带二次确认」是前端体验，后端直调 DELETE 的留痕已在 X-03 验证。
// 表中「十、真机一次性验证（V-01~05）」为真机手动清单，无法单测，本目录未建对应文件。

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BOT, OWNER, NOW, apiCall, loadSource, mountPanel, tempDir, waitFor } from './helpers.mjs'

const { createFeedRuntime } = await loadSource('qq-msg-store/runtime')
const { registerRoutes } = await loadSource('host/routes')

/**
 * 造一套已挂好面板路由的运行时。
 * @param {object} [overrides] 覆盖 createFeedRuntime 的选项。
 * @returns {{ routes: Map<string, object>, runtime: any }} 路由表与运行时。
 */
function makePanel(overrides = {}) {
  const runtime = createFeedRuntime({
    dataDir: tempDir('u-panel'),
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => NOW,
    sleep: async () => {},
    ...overrides,
  })
  const { routes } = mountPanel(runtime, registerRoutes)
  return { routes, runtime }
}

test('U-01 权限配置：GET/PUT /luma/api/access，含授予/撤销时刻，规则表分支都从面板可配', async () => {
  const { routes, runtime } = makePanel()
  try {
    // 初始：只有主人信息，没有任何会话条目
    const initial = await apiCall(routes, '/luma/api/access')
    assert.equal(initial.ok, true)
    assert.equal(initial.owner, `private:${OWNER}`)
    assert.deepEqual(initial.chats, [])

    // 授予读：changed + 授予时刻
    const grantRead = await apiCall(routes, '/luma/api/access/group%3A1', { method: 'PUT', body: { read: true } })
    assert.equal(grantRead.ok, true)
    assert.equal(grantRead.changed, true)
    assert.equal(grantRead.read, true)
    assert.equal(grantRead.write, false)
    assert.equal(grantRead.perms.readGrantedAt, NOW, '授予时刻可查')

    // 撤销读：撤销时刻
    const revokeRead = await apiCall(routes, '/luma/api/access/group%3A1', { method: 'PUT', body: { read: false } })
    assert.equal(revokeRead.changed, true)
    assert.equal(revokeRead.read, false)
    assert.equal(revokeRead.perms.revokedReadAt, NOW, '撤销时刻可查')
    assert.equal(revokeRead.perms.readGrantedAt, NOW, '原授予时刻保留')

    // 授予写 → 撤销写：四个方向的分支都配过一遍
    const grantWrite = await apiCall(routes, '/luma/api/access/group%3A1', { method: 'PUT', body: { write: true } })
    assert.equal(grantWrite.write, true)
    assert.equal(grantWrite.perms.writeGrantedAt, NOW)
    const revokeWrite = await apiCall(routes, '/luma/api/access/group%3A1', { method: 'PUT', body: { write: false } })
    assert.equal(revokeWrite.write, false)
    assert.equal(revokeWrite.perms.revokedWriteAt, NOW)

    // 列表：含授予/撤销时刻的完整记录
    const listed = await apiCall(routes, '/luma/api/access')
    assert.equal(listed.chats.length, 1)
    assert.equal(listed.chats[0].chatId, 'group:1')
    assert.equal(listed.chats[0].read, false)
    assert.equal(listed.chats[0].write, false)
    assert.equal(listed.chats[0].readGrantedAt, NOW)
    assert.equal(listed.chats[0].revokedReadAt, NOW)
    assert.equal(listed.chats[0].writeGrantedAt, NOW)
    assert.equal(listed.chats[0].revokedWriteAt, NOW)
  } finally {
    await runtime.close()
  }
})

test('U-02 进度与缺口：「正在同步历史：x/500」轮询可见；完成后游标写入、gaps 可查', async () => {
  const totals = { 'group:1': 12 }
  const calls = []
  let gate
  let pageIndex = 0
  const runtime = createFeedRuntime({
    dataDir: tempDir('u02'),
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => NOW,
    pageSize: 5,
    sleep: async () => {},
    fetch: async (chatId, page) => {
      calls.push({ chatId, ...page })
      pageIndex += 1
      if (pageIndex === 2) {
        // 第二页挂起：制造「正在同步」的可观测窗口
        await new Promise((resolve) => {
          gate = resolve
        })
      }
      const total = totals[chatId] ?? 0
      const top = page.seq === undefined ? total : Math.min(page.seq - 1, total)
      if (top <= 0) return []
      const all = Array.from({ length: total }, (_, i) => ({
        message_id: i + 1,
        real_id: i + 1,
        message_seq: i + 1,
        time: i + 1,
        user_id: 789,
        message: [{ type: 'text', data: { text: `第${i + 1}条` } }],
        sender: { user_id: 789, nickname: '张三', role: 'member' },
      }))
      return all.filter((item) => item.message_seq <= top).slice(-page.count)
    },
  })
  const { routes } = mountPanel(runtime, registerRoutes)
  try {
    await apiCall(routes, '/luma/api/access/group%3A1', { method: 'PUT', body: { read: true } })

    // 第一页（5 条）入库后、第二页挂起时：进度面板轮询可见
    await waitFor(() => runtime.backfillState().current !== null, '回补进度出现')
    const running = await apiCall(routes, '/luma/api/backfill')
    assert.equal(running.ok, true)
    assert.deepEqual(running.current, { chatId: 'group:1', done: 5, total: 500 }, '「正在同步历史：5/500」')
    assert.equal(running.pending, 1)

    // 放行剩余页：完成后进度清空、游标写入
    gate?.()
    await runtime.idle()
    const done = await apiCall(routes, '/luma/api/backfill')
    assert.equal(done.current, null)
    assert.equal(done.last?.chatId, 'group:1')
    assert.deepEqual(runtime.cursors.get('group:1'), { lastMid: '12', lastSeq: 12, lastAt: 12000 })

    // 缺口可查：是网关翻不到（本例 12 条翻到头），不是一句「不知道」
    const gaps = await apiCall(routes, `/luma/api/gaps?chatId=${encodeURIComponent('group:1')}`)
    assert.equal(gaps.ok, true)
    assert.equal(gaps.gaps.length, 1)
    assert.equal(gaps.gaps[0].reason, 'grant回补到头')
  } finally {
    await runtime.close()
  }
})
