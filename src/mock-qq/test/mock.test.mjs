// mock-qq 契约测试：模拟世界的行为不回归。
//
// 覆盖：
//   - 世界设定：5 个会话、master 在场标记、可扮演身份
//   - send：合法身份落库并触发 agent 回调；非法会话 / 身份拒绝
//   - provider.sendMessage：bot 视角落库但不触发 agent（与真实网关过滤自发消息同口径）
//   - atBot 判定、read 的 limit、reset 清空、onMessage 订阅退订
//   - listContacts / listMembers / readMessages 的返回形状
//
// 跑法：node --test src/mock-qq/test/*.test.mjs（源码用 esbuild 打成临时 ESM 后 import）

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

/**
 * 把指定的 TS 模块打包成临时 ESM 文件并 import（bundle 后无相对依赖）。
 * @param {string} relativePath 相对 src/ 的路径（不含扩展名）。
 * @returns {Promise<Record<string, any>>} 模块导出。
 */
async function loadModule(relativePath) {
  const source = fileURLToPath(new URL(`../../../src/${relativePath}.ts`, import.meta.url))
  const result = buildSync({
    entryPoints: [source],
    bundle: true,
    format: 'esm',
    write: false,
    platform: 'node',
  })
  const dir = mkdtempSync(join(tmpdir(), 'mock-qq-test-'))
  const file = join(dir, 'bundle.mjs')
  writeFileSync(file, result.outputFiles[0].text, 'utf8')
  try {
    return await import(pathToFileURL(file).href)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('世界设定：5 个会话，master 在场标记正确', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const mock = createMockQQ(() => 1000)
  const views = mock.views()
  assert.equal(views.length, 5)
  const byId = Object.fromEntries(views.map((view) => [view.chatId, view]))
  // 主人私聊与测试群里 master 在场；同学A私聊、同事B私聊、摸鱼群不在场
  assert.equal(byId['private:10000'].ownerIn, true)
  assert.equal(byId['group:30001'].ownerIn, true)
  assert.equal(byId['private:20001'].ownerIn, false)
  assert.equal(byId['private:20002'].ownerIn, false)
  assert.equal(byId['group:30002'].ownerIn, false)
  // 摸鱼群的扮演身份不含 master，测试群含
  assert.deepEqual(byId['group:30002'].senders.map((sender) => sender.uin).sort(), ['20001', '30003'])
  assert.ok(byId['group:30001'].senders.some((sender) => sender.uin === '10000'))
  // 群成员数含机器人
  assert.equal(byId['group:30001'].memberCount, 4)
})

test('send：合法身份落库并触发 agent；非法会话 / 身份拒绝', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  let clock = 1000
  const mock = createMockQQ(() => clock)
  const seen = []
  mock.setAgent((rec) => seen.push(rec))
  const rec = mock.send('private:10000', '10000', '测试群里有新消息就告诉我')
  assert.ok(rec)
  assert.equal(rec.uid, '10000')
  assert.equal(rec.chatId, 'private:10000')
  assert.equal(rec.kind, 'private')
  assert.equal(rec.text, '测试群里有新消息就告诉我')
  assert.equal(rec.src, 'live')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].mid, rec.mid)
  // master 不在摸鱼群：拒绝
  assert.equal(mock.send('group:30002', '10000', 'hello'), null)
  // 不存在的会话：拒绝
  assert.equal(mock.send('group:99999', '10000', 'hello'), null)
  // 不存在的人：拒绝
  assert.equal(mock.send('group:30002', '40000', 'hello'), null)
  assert.equal(seen.length, 1)
  clock = 2000
  // read 默认升序返回全部
  mock.send('group:30001', '20001', '明天下午不上课')
  const messages = mock.provider.readMessages('group:30001')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].at, 2000)
  assert.equal(messages[0].role, 'member')
})

test('provider.sendMessage：bot 视角落库但不触发 agent', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const mock = createMockQQ(() => 1000)
  const seen = []
  mock.setAgent((rec) => seen.push(rec))
  const result = await mock.provider.sendMessage({ kind: 'private', chatId: 'private:10000' }, '好的')
  assert.equal(result.ok, true)
  assert.ok(result.mid)
  const messages = mock.provider.readMessages('private:10000')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].uid, '88888')
  assert.equal(messages[0].nick, 'Luma')
  // 与真实网关同口径：bot 自发消息不唤醒 agent
  assert.equal(seen.length, 0)
})

test('atBot：@Luma 开头才算 @ 了机器人', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const mock = createMockQQ(() => 1000)
  mock.send('group:30001', '20001', '@Luma 在吗')
  mock.send('group:30001', '20001', 'Luma 在吗')
  mock.send('group:30001', '20001', '找一下 @Luma')
  const messages = mock.provider.readMessages('group:30001')
  assert.equal(messages[0].atBot, true)
  assert.equal(messages[1].atBot, false)
  assert.equal(messages[2].atBot, false)
})

test('onMessage：订阅人类消息、退订后不再收到', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const mock = createMockQQ(() => 1000)
  const events = []
  const off = mock.provider.onMessage((rec) => events.push(rec))
  mock.send('private:20001', '20001', '在吗')
  assert.equal(events.length, 1)
  off()
  mock.send('private:20001', '20001', '还在吗')
  assert.equal(events.length, 1)
})

test('read 的 limit 与 reset 清空', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  let clock = 0
  const mock = createMockQQ(() => clock)
  for (let i = 0; i < 5; i += 1) {
    clock = 1000 + i
    mock.send('group:30002', '30003', `消息${i}`)
  }
  assert.equal(mock.provider.readMessages('group:30002', 3).length, 3)
  assert.equal(mock.provider.readMessages('group:30002', 3)[0].text, '消息2')
  mock.reset()
  assert.equal(mock.provider.readMessages('group:30002').length, 0)
  assert.equal(mock.views().find((view) => view.chatId === 'group:30002').count, 0)
})

test('listContacts / listMembers 的形状', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const mock = createMockQQ(() => 1000)
  const contacts = mock.provider.listContacts()
  assert.equal(contacts.length, 5)
  const group = contacts.find((contact) => contact.chatId === 'group:30001')
  assert.equal(group.kind, 'group')
  assert.equal(group.memberCount, 4)
  assert.equal(group.ownerIn, true)
  assert.equal(group.uin, null)
  const priv = contacts.find((contact) => contact.chatId === 'private:20001')
  assert.equal(priv.uin, '20001')
  assert.equal(priv.memberCount, null)
  // 群成员可展开，私聊返回 null
  const members = mock.provider.listMembers('group:30001')
  assert.equal(members.length, 3)
  assert.ok(members.some((member) => member.uin === '10000' && member.ownerIn))
  assert.equal(mock.provider.listMembers('private:20001'), null)
  // provider 暴露的 master / bot 号
  assert.equal(mock.provider.ownerUin, '10000')
  assert.equal(mock.provider.selfUin, '88888')
})
