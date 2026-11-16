// Delivery 统一出口 + Policy 骨架单测（分步实现方案第 2 步）：
//   - masterSwitch 关闭：假网关零请求，审计记 blocked（主人通道也拦）；
//   - access 写权限：无权限的会话被拒并记审计；未注入权限表时记 skip 放行；
//   - capabilities 缺能力：拒绝并记审计；
//   - 限频 3/hour：前 3 条到达假网关，第 4 条被拒；主人通道免限频；
//   - Policy 改文件即热生效，不用重建 Delivery；
//   - 每次尝试都写 delivery.jsonl，能回答谁 / 发到哪 / 内容 / 过了哪道检查；
//   - 旧的 sendPrivateMessage 直发路径已删除。
//
// 跑法：npm run test:delivery（或 npm test）

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'luma-delivery-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { createDelivery } = await loadSource('delivery/delivery')
const action = await loadSource('onebot/action')

/** 固定时刻。 */
const NOW = 1_700_000_000_000
/** 假网关地址：测试里不会真的发 HTTP。 */
const ENDPOINT = { httpUrl: 'http://127.0.0.1:1', wsUrl: '', httpToken: 'tok', wsToken: '' }

/**
 * 建一个临时数据目录，可选写入 policy.json。
 * @param {object | undefined} policy 策略内容；不传表示文件不存在。
 * @returns {string} 数据目录。
 */
function makeDir(policy) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-delivery-'))
  if (policy !== undefined) writeFileSync(join(dir, 'policy.json'), JSON.stringify(policy))
  return dir
}

/**
 * 读 delivery.jsonl。
 * @param {string} dir 数据目录。
 * @returns {object[]} 审计记录。
 */
function readAudit(dir) {
  try {
    return readFileSync(join(dir, 'delivery.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

/**
 * 建一个带假传输的 Delivery。
 * @param {string} dir 数据目录。
 * @param {object} over 覆盖项（send / endpoint / access 等）。
 * @returns {{ delivery: object, calls: object[], advance: (ms: number) => void }}
 */
function makeDelivery(dir, over = {}) {
  const calls = []
  let clock = NOW
  const send =
    over.send ??
    (async (endpoint, kind, payload, timeoutMs) => {
      calls.push({ endpoint, action: kind, payload, timeoutMs })
      return { status: 'ok', retcode: 0, data: { message_id: calls.length } }
    })
  const delivery = createDelivery({
    dataDir: dir,
    endpoint: () => ENDPOINT,
    send,
    now: () => clock,
    // 默认注入「全部可写、无主人」的权限表，贴近宿主装配；要测权限行为时用 over.access 覆盖
    access: () => ({ canWrite: () => true, ownerChatId: () => '' }),
    ...over,
  })
  return { delivery, calls, advance: (ms) => (clock += ms) }
}

test('总开关：关闭时假网关零请求，审计记 blocked 并说明卡在哪道检查', async () => {
  const dir = makeDir({ masterSwitch: false, capabilities: ['user.dm', 'group.post'], rateLimit: {} })
  const { delivery, calls } = makeDelivery(dir)
  const result = await delivery.deliver({
    target: { kind: 'private', userId: '10002' },
    text: '总开关关着，这条不该发出去',
    origin: 'session',
    reason: '验证总开关',
  })

  assert.equal(result.ok, false)
  assert.equal(result.status, 'blocked')
  assert.equal(calls.length, 0, '假网关不能收到任何请求')

  const [entry] = readAudit(dir)
  assert.ok(entry, '每次尝试都要写审计')
  assert.equal(entry.who, 'session')
  assert.equal(entry.why, '验证总开关')
  assert.deepEqual(entry.target, { kind: 'private', userId: '10002' })
  assert.equal(entry.action, 'send_private_msg')
  assert.equal(entry.content, '总开关关着，这条不该发出去')
  assert.equal(entry.result, 'blocked')
  const checks = Object.fromEntries(entry.checks.map((item) => [item.name, item.status]))
  assert.equal(checks.target, 'pass')
  assert.equal(checks.masterSwitch, 'fail')
  assert.equal(checks.capability, 'skip')
  assert.equal(checks.endpoint, 'skip')
  assert.equal(checks.rateLimit, 'skip')
  assert.equal(checks.send, 'skip')
})

test('能力检查：Policy 没给 user.dm 时私聊被拒，群消息仍可发', async () => {
  const dir = makeDir({ capabilities: ['group.post'], rateLimit: {} })
  const { delivery, calls } = makeDelivery(dir)

  const denied = await delivery.deliver({
    target: { kind: 'private', userId: '10002' },
    text: '没有私聊能力',
    origin: 'automation',
  })
  assert.equal(denied.status, 'blocked')
  assert.match(denied.message, /缺少投递能力：user\.dm/)
  assert.equal(calls.length, 0)

  const allowed = await delivery.deliver({
    target: { kind: 'group', groupId: '123456' },
    text: '群消息能力还在',
    origin: 'automation',
  })
  assert.equal(allowed.status, 'sent')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].action, 'send_group_msg')
  assert.deepEqual(calls[0].payload, { group_id: 123456, message: '群消息能力还在', auto_escape: true })
})

test('限频：group.post 3/hour，前 3 条到网关，第 4 条被拒且不进窗口', async () => {
  const dir = makeDir({ capabilities: ['group.post'], rateLimit: { 'group.post': '3/hour' } })
  const { delivery, calls, advance } = makeDelivery(dir)

  for (let index = 1; index <= 3; index += 1) {
    const result = await delivery.deliver({
      target: { kind: 'group', groupId: '123456' },
      text: `限频测试第 ${index} 条`,
      origin: 'automation',
      reason: 'P-09',
    })
    assert.equal(result.status, 'sent', `第 ${index} 条应该发出`)
  }
  assert.equal(calls.length, 3)

  const fourth = await delivery.deliver({
    target: { kind: 'group', groupId: '123456' },
    text: '限频测试第 4 条',
    origin: 'automation',
  })
  assert.equal(fourth.status, 'rate-limited')
  assert.match(fourth.message, /触发限频：group\.post 3\/hour/)
  assert.equal(calls.length, 3, '被限频的这条不能到网关')

  const entries = readAudit(dir)
  assert.equal(entries.length, 4)
  assert.equal(entries[0].who, 'automation')
  assert.equal(entries[0].why, 'P-09')
  assert.equal(entries[0].result, 'sent')
  assert.equal(entries[0].retcode, 0)
  assert.ok(
    entries[0].checks.every((item) => item.status === 'pass'),
    '发出去的一律全绿',
  )
  assert.equal(entries[3].result, 'rate-limited')
  assert.equal(entries[3].checks.find((item) => item.name === 'rateLimit').status, 'fail')
  assert.equal(entries[3].checks.find((item) => item.name === 'send').status, 'skip')

  advance(3_600_001)
  const fifth = await delivery.deliver({
    target: { kind: 'group', groupId: '123456' },
    text: '窗口滑过去后可以再发',
    origin: 'automation',
  })
  assert.equal(fifth.status, 'sent')
  assert.equal(calls.length, 4)
})

test('热生效：改 policy.json 后不重建 Delivery，下一条立即按新规则走', async () => {
  const dir = makeDir({ masterSwitch: false })
  const { delivery, calls } = makeDelivery(dir)

  const blocked = await delivery.deliver({
    target: { kind: 'private', userId: '10002' },
    text: '第一次应该被总开关拦住',
    origin: 'self-test',
  })
  assert.equal(blocked.status, 'blocked')
  assert.equal(calls.length, 0)

  writeFileSync(
    join(dir, 'policy.json'),
    JSON.stringify({ masterSwitch: true, capabilities: ['user.dm'], rateLimit: {} }),
  )
  const sent = await delivery.deliver({
    target: { kind: 'private', userId: '10002' },
    text: '改完文件下一条就放行',
    origin: 'self-test',
  })
  assert.equal(sent.status, 'sent')
  assert.equal(calls.length, 1)
})

test('失败路径：网关拒绝 / 连不上 / 目标不合法都记审计且不重试', async () => {
  const refusedDir = makeDir({ capabilities: ['user.dm'], rateLimit: {} })
  const refused = makeDelivery(refusedDir, {
    send: async () => ({ status: 'failed', retcode: 100, message: '号不对' }),
  })
  const gatewayFail = await refused.delivery.deliver({
    target: { kind: 'private', userId: '10002' },
    text: '网关会拒绝这条',
    origin: 'session',
  })
  assert.equal(gatewayFail.status, 'failed')
  assert.equal(gatewayFail.message, '发送失败：号不对')
  assert.equal(gatewayFail.retcode, 100)
  const refusedAudit = readAudit(refusedDir).at(-1)
  assert.equal(refusedAudit.result, 'failed')
  assert.equal(refusedAudit.gatewayMessage, '号不对')

  const offlineDir = makeDir({ capabilities: ['user.dm'], rateLimit: {} })
  let offlineCalls = 0
  const offline = makeDelivery(offlineDir, {
    send: async () => {
      offlineCalls += 1
      throw new Error('connect ECONNREFUSED')
    },
  })
  const offlineResult = await offline.delivery.deliver({
    target: { kind: 'private', userId: '10002' },
    text: '网关没开',
    origin: 'session',
  })
  assert.equal(offlineResult.status, 'failed')
  assert.match(offlineResult.message, /没连上 QQ 网关：connect ECONNREFUSED/)
  assert.equal(offlineCalls, 1, '失败不自动重试，避免重复发送')

  const badDir = makeDir({ rateLimit: {} })
  const bad = makeDelivery(badDir)
  const badTarget = await bad.delivery.deliver({
    target: { kind: 'group', groupId: 'abc' },
    text: '目标不合法',
    origin: 'session',
  })
  assert.equal(badTarget.status, 'blocked')
  assert.match(badTarget.message, /目标不合法/)
  assert.equal(bad.calls.length, 0)
  const badAudit = readAudit(badDir).at(-1)
  assert.equal(badAudit.action, null)
  assert.equal(badAudit.checks.find((item) => item.name === 'target').status, 'fail')
})

test('网关地址缺失：发送前拦下，错误文案和以前一样能指导主人去开 HTTP 服务', async () => {
  const dir = makeDir({ capabilities: ['user.dm'], rateLimit: {} })
  const { delivery, calls } = makeDelivery(dir, {
    endpoint: () => ({ httpUrl: '', wsUrl: '', httpToken: '', wsToken: '' }),
  })
  const result = await delivery.deliver({
    target: { kind: 'private', userId: '10002' },
    text: '没有网关地址',
    origin: 'self-test',
  })
  assert.equal(result.status, 'failed')
  assert.match(result.message, /没读到 OneBot HTTP 地址/)
  assert.equal(calls.length, 0)
  assert.equal(
    readAudit(dir)
      .at(-1)
      .checks.find((item) => item.name === 'endpoint').status,
    'fail',
  )
})

test('会话写权限：无写权限的会话被拒并记审计，主人通道恒可写', async () => {
  const dir = makeDir({ capabilities: ['group.post', 'user.dm'], rateLimit: {} })
  const { delivery, calls } = makeDelivery(dir, {
    access: () => ({
      // 只有群 123 和主人私聊可写
      canWrite: (chatId) => chatId === 'group:123' || chatId === 'private:10001',
      ownerChatId: () => 'private:10001',
    }),
  })

  const denied = await delivery.deliver({
    target: { kind: 'group', groupId: '999' },
    text: '这个群没有写权限',
    origin: 'session',
  })
  assert.equal(denied.status, 'blocked')
  assert.match(denied.message, /会话未授权写入：group:999/)
  assert.equal(calls.length, 0, '无写权限的会话不能到网关')
  const deniedAudit = readAudit(dir).at(-1)
  assert.equal(deniedAudit.checks.find((item) => item.name === 'access').status, 'fail')
  assert.equal(deniedAudit.checks.find((item) => item.name === 'masterSwitch').status, 'skip')

  const ownerOk = await delivery.deliver({
    target: { kind: 'private', userId: '10001' },
    text: '主人通道恒可写',
    origin: 'session',
  })
  assert.equal(ownerOk.status, 'sent')
  assert.equal(calls.length, 1)
  const ownerAudit = readAudit(dir).at(-1)
  const accessCheck = ownerAudit.checks.find((item) => item.name === 'access')
  assert.equal(accessCheck.status, 'pass')
  assert.match(accessCheck.detail, /主人通道/)
})

test('主人免限频：user.dm 额度用光后普通私聊被拒，主人通道照发且不占额度', async () => {
  const dir = makeDir({ capabilities: ['user.dm'], rateLimit: { 'user.dm': '2/hour' } })
  const { delivery, calls } = makeDelivery(dir, {
    access: () => ({ canWrite: () => true, ownerChatId: () => 'private:10001' }),
  })

  for (let index = 1; index <= 2; index += 1) {
    const result = await delivery.deliver({
      target: { kind: 'private', userId: '20002' },
      text: `普通私聊第 ${index} 条`,
      origin: 'automation',
    })
    assert.equal(result.status, 'sent')
  }
  const third = await delivery.deliver({
    target: { kind: 'private', userId: '20002' },
    text: '普通私聊第 3 条，应该吃限频',
    origin: 'automation',
  })
  assert.equal(third.status, 'rate-limited')

  for (let index = 1; index <= 3; index += 1) {
    const result = await delivery.deliver({
      target: { kind: 'private', userId: '10001' },
      text: `主人通道第 ${index} 条，不受额度影响`,
      origin: 'session',
    })
    assert.equal(result.status, 'sent')
  }
  assert.equal(calls.length, 5, '2 条普通 + 3 条主人；主人不占限频窗口')

  const ownerAudit = readAudit(dir).at(-1)
  const rateCheck = ownerAudit.checks.find((item) => item.name === 'rateLimit')
  assert.equal(rateCheck.status, 'pass')
  assert.match(rateCheck.detail, /主人通道免限频/)
})

test('总开关拦主人：masterSwitch 关闭时主人通道也只写审计', async () => {
  const dir = makeDir({ masterSwitch: false, capabilities: ['user.dm'], rateLimit: {} })
  const { delivery, calls } = makeDelivery(dir, {
    access: () => ({ canWrite: () => true, ownerChatId: () => 'private:10001' }),
  })
  const result = await delivery.deliver({
    target: { kind: 'private', userId: '10001' },
    text: '总开关关着，主人也不该收到',
    origin: 'self-test',
  })
  assert.equal(result.status, 'blocked')
  assert.equal(calls.length, 0)
  const audit = readAudit(dir).at(-1)
  assert.equal(audit.checks.find((item) => item.name === 'access').status, 'pass')
  assert.equal(audit.checks.find((item) => item.name === 'masterSwitch').status, 'fail')
})

test('未注入权限表：access 检查记 skip 并放行（单测 / 降级路径）', async () => {
  const dir = makeDir({ capabilities: ['user.dm'], rateLimit: {} })
  const { delivery, calls } = makeDelivery(dir, { access: undefined })
  const result = await delivery.deliver({
    target: { kind: 'private', userId: '20002' },
    text: '没有权限表也能发（降级）',
    origin: 'self-test',
  })
  assert.equal(result.status, 'sent')
  assert.equal(calls.length, 1)
  const accessCheck = readAudit(dir).at(-1).checks.find((item) => item.name === 'access')
  assert.equal(accessCheck.status, 'skip')
  assert.match(accessCheck.detail, /未接入权限表/)
})

test('唯一出口：旧 sendPrivateMessage 已删除，发送只能走 Delivery', () => {
  assert.equal(typeof action.sendPrivateMessage, 'undefined')
  assert.equal(typeof action.callAction, 'function', 'callAction 仍供历史读取等非发送动作使用')
})
