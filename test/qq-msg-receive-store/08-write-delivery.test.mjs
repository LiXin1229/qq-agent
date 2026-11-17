// 行为验证表 · 八、写权限与投递（W-01 ~ W-02），与《QQ消息接收与存储机制预期行为.md》逐行 1:1。
//
// 跑法：npm run test:behavior（或 npm test）
// W-02 按行为表字面语义断言「结构化拒绝 {gate:"writePerm", target}」：
// 投递层被写权限拦下时返回可编程判别的 gate 字段与目标，不抛异常、不静默吞。

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NOW, loadSource, tempDir } from './helpers.mjs'

const { createDelivery } = await loadSource('delivery/delivery')
const { createAccessStore } = await loadSource('core/store/access')

/** 投递链的固定检查顺序（顺序即契约，写权限在目标解析之后第一个查）。 */
const CHECK_ORDER = ['target', 'access', 'masterSwitch', 'capability', 'endpoint', 'rateLimit', 'send']

/**
 * 造一个投递出口：假网关（send 全成功）、注入权限热表。
 * @param {object} access 权限热表。
 * @param {Array<{ action: string, payload: object }>} sent 发送记录。
 * @returns {object} Delivery。
 */
function makeDelivery(access, sent) {
  return createDelivery({
    dataDir: tempDir('w-delivery'),
    endpoint: () => ({ httpUrl: 'http://gw', wsUrl: '', httpToken: '', wsToken: '' }),
    send: async (_endpoint, action, payload) => {
      sent.push({ action, payload })
      return { status: 'ok', retcode: 0 }
    },
    access: () => access,
    now: () => NOW,
  })
}

test('W-01 投递链位置与当下值：写权限在目标解析之后第一个查；信封到投递层查当下值，不缓存', async () => {
  const dir = tempDir('w01')
  const access = createAccessStore({ dataDir: dir, ownerUin: '8000', now: () => NOW })
  access.grantWrite('group:1')
  const sent = []
  const delivery = makeDelivery(access, sent)

  // 顺序即契约：target 之后第一个查的就是会话写权限
  const ok = await delivery.deliver({ target: { kind: 'group', groupId: '1' }, text: '你好', origin: 'test' })
  assert.equal(ok.status, 'sent')
  assert.deepEqual(
    ok.checks.map((c) => c.name),
    CHECK_ORDER,
    '检查顺序固定，access 紧跟 target',
  )
  assert.equal(sent.length, 1, '有写权限：真的发出去了')

  // 目标不合法时，写权限检查未执行（skip）——顺序的旁证
  const bad = await delivery.deliver({ target: { kind: 'group', groupId: 'abc' }, text: '你好', origin: 'test' })
  assert.equal(bad.status, 'blocked')
  assert.equal(bad.checks.find((c) => c.name === 'target').status, 'fail')
  assert.equal(bad.checks.find((c) => c.name === 'access').status, 'skip', '前序未通过时后续检查不执行')

  // 当下值：撤销写之后，下一个动作即被拒（不缓存上一次的判定）
  access.revokeWrite('group:1')
  const blocked = await delivery.deliver({ target: { kind: 'group', groupId: '1' }, text: '又想说话', origin: 'test' })
  assert.equal(blocked.ok, false, '撤销后下一个动作即被拒')
  assert.equal(blocked.status, 'blocked')
  assert.equal(sent.length, 1, '没有真的发出去')
})

test('W-02 无写权限的信封：结构化拒绝 {gate:"writePerm", target} 返回编排层，不是抛异常、不是静默吞', async () => {
  const dir = tempDir('w02')
  const access = createAccessStore({ dataDir: dir, ownerUin: '8000', now: () => NOW })
  access.grantRead('group:1') // 只读（观察模式）：能收不能发
  const sent = []
  const delivery = makeDelivery(access, sent)

  // 不抛异常：deliver 正常 resolve（下面每个断言都在它之后）
  const result = await delivery.deliver({ target: { kind: 'group', groupId: '1' }, text: '我想说话', origin: 'task' })
  assert.equal(result.ok, false, '消息没有发出（非静默吞：结果里说得清楚）')
  assert.equal(sent.length, 0)

  // 结构化拒因：编排层拿到 {gate:"writePerm", target} 才能汇报「这个群现在不允许我说话」
  assert.equal(result.gate, 'writePerm', '拒因必须是可编程判别的 gate 字段')
  assert.deepEqual(result.target, { kind: 'group', groupId: '1' }, '拒绝要带上目标，Task 才知道是哪个会话拒的')
})
