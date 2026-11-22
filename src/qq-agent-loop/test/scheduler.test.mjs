// qq-agent-loop 的 Scheduler 测试。
//
// 同样用 mock-qq + 脚本化假模型，但时间由假时钟推进：不 sleep，直接调 agent.tickSchedulers()。
// 覆盖：一次性定时到点触发并自动结束、cron 定时被取消后不再触发、reset 清空定时。

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

/**
 * 把指定的 TS 模块打包成临时 ESM 文件并 import。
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
  const dir = mkdtempSync(join(tmpdir(), 'qq-agent-scheduler-test-'))
  const file = join(dir, 'bundle.mjs')
  writeFileSync(file, result.outputFiles[0].text, 'utf8')
  try {
    return await import(pathToFileURL(file).href)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** 一次工具调用的捷径。 */
function call(name, args, id) {
  return { id: id ?? `call-${name}`, name, args }
}

/** 一次纯文字回复的捷径。 */
function say(text) {
  return { text, toolCalls: [] }
}

/**
 * 建一个按脚本回放的假模型；脚本用完还继续调用就抛错。
 * @param {Array<{text: string, toolCalls: any[]}>} script 回复脚本。
 * @returns {{ client: any, remaining: () => number }} 客户端与剩余条数。
 */
function scriptedLlm(script) {
  let index = 0
  return {
    client: {
      async chat() {
        if (index >= script.length) throw new Error(`脚本已用完，第 ${index + 1} 次调用没有回复`)
        return script[index++]
      },
    },
    remaining: () => script.length - index,
  }
}

test('一次性定时：到点唤醒 agent、自动结束、写入任务账本', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')

  let clock = 1_700_000_000_000
  const mock = createMockQQ(() => clock)
  const due = clock + 60_000

  const llm = scriptedLlm([
    // 唤醒 1：主人要求「到点提醒」
    { text: '', toolCalls: [call('job', { name: '提醒同学去导员办公室', state: 'running' }, 'call-job-1')] },
    {
      text: '',
      toolCalls: [
        call(
          'scheduler',
          {
            title: '提醒同学去导员办公室',
            jobId: 'job-1',
            trigger: { type: 'once', at: due },
            triggerAction: '发消息提醒主人：同学该去导员办公室了',
          },
          'call-scheduler-1',
        ),
      ],
    },
    say(''),

    // 唤醒 2：定时到点
    {
      text: '',
      toolCalls: [
        call(
          'sendMessage',
          { target: { kind: 'private', chatId: 'private:10000' }, text: '提醒：同学该去导员办公室了' },
          'call-send-1',
        ),
      ],
    },
    { text: '', toolCalls: [call('job', { id: 'job-1', abstract: '已到点提醒主人' }, 'call-job-2')] },
    say(''),
  ])

  const agent = createAgentLoop({
    provider: mock.provider,
    llm: () => llm.client,
    now: () => clock,
    log: () => {},
  })
  mock.setAgent((rec) => agent.handle(rec))

  clock += 1_000
  assert.ok(mock.send('private:10000', '10000', '明天下午提醒同学去导员办公室'))
  await agent.idle()

  let snapshot = agent.snapshot()
  assert.equal(snapshot.schedulers.length, 1)
  assert.equal(snapshot.schedulers[0].id, 'sch-1')
  assert.equal(snapshot.schedulers[0].status, 'active')
  assert.equal(snapshot.schedulers[0].nextRunAt, due)

  // 还没到点：tick 不应触发
  clock = due - 1
  agent.tickSchedulers()
  await agent.idle()
  assert.equal(agent.snapshot().schedulers[0].status, 'active')

  // 到点：tick 触发 → agent 发提醒 → 一次性定时自动结束
  clock = due
  agent.tickSchedulers()
  await agent.idle()

  snapshot = agent.snapshot()
  const fired = snapshot.schedulers[0]
  assert.equal(fired.status, 'ended')
  assert.equal(fired.nextRunAt, null)
  assert.equal(fired.runCount, 1)
  assert.equal(fired.lastRunAt, due)

  const ownerFeed = mock.provider.readMessages('private:10000')
  const notice = ownerFeed[ownerFeed.length - 1]
  assert.equal(notice.uid, '88888')
  assert.match(notice.text, /同学该去导员办公室/)

  // 账本：创建定时 1 次 + 到点触发 1 次
  const ledger = snapshot.jobs[0].toolExecutionResults.filter((item) => item.name === 'scheduler')
  assert.equal(ledger.length, 2)
  assert.equal(llm.remaining(), 0)
  assert.ok(snapshot.events.some((event) => event.kind === 'wake' && /定时 sch-1 到点/.test(event.text)))
})

test('真实计时器：唤醒中新建的定时会被重新上弦，到点自动触发', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')

  const mock = createMockQQ()
  const due = Date.now() + 100

  const llm = scriptedLlm([
    // 唤醒 1：建一个 100ms 后的一次性定时（agent 已 start 过，必须靠 refresh 重新上弦）
    {
      text: '',
      toolCalls: [
        call(
          'scheduler',
          {
            title: '马上提醒',
            trigger: { type: 'once', at: due },
            triggerAction: '提醒主人',
          },
          'call-scheduler-1',
        ),
      ],
    },
    say(''),
    // 唤醒 2：到点后发提醒
    {
      text: '',
      toolCalls: [
        call(
          'sendMessage',
          { target: { kind: 'private', chatId: 'private:10000' }, text: '到点啦' },
          'call-send-1',
        ),
      ],
    },
    say(''),
  ])

  const agent = createAgentLoop({ provider: mock.provider, llm: () => llm.client, log: () => {} })
  mock.setAgent((rec) => agent.handle(rec))

  assert.ok(mock.send('private:10000', '10000', '马上提醒我'))
  await agent.idle()
  assert.equal(agent.snapshot().schedulers[0].status, 'active')

  // 不手动 tick，等真实计时器到点并跑完唤醒
  await new Promise((resolve) => setTimeout(resolve, 400))
  await agent.idle()

  const snapshot = agent.snapshot()
  assert.equal(snapshot.schedulers[0].status, 'ended')
  assert.equal(snapshot.schedulers[0].runCount, 1)
  const ownerFeed = mock.provider.readMessages('private:10000')
  assert.match(ownerFeed[ownerFeed.length - 1].text, /到点啦/)
})

test('cron 定时：取消后不再触发，reset 清空', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')

  let clock = 1_700_000_000_000
  const mock = createMockQQ(() => clock)

  const llm = scriptedLlm([
    { text: '', toolCalls: [call('job', { name: '每天九点提醒', state: 'running' }, 'call-job-1')] },
    {
      text: '',
      toolCalls: [
        call(
          'scheduler',
          {
            title: '每天九点提醒主人',
            jobId: 'job-1',
            trigger: { type: 'cron', expression: '0 9 * * *' },
            triggerAction: '提醒主人',
          },
          'call-scheduler-1',
        ),
      ],
    },
    say(''),
    // 唤醒 2：主人要求取消
    { text: '', toolCalls: [call('scheduler', { id: 'sch-1', status: 'ended' }, 'call-scheduler-2')] },
    say(''),
  ])

  const agent = createAgentLoop({
    provider: mock.provider,
    llm: () => llm.client,
    now: () => clock,
    log: () => {},
  })
  mock.setAgent((rec) => agent.handle(rec))

  clock += 1_000
  assert.ok(mock.send('private:10000', '10000', '每天早上九点提醒我'))
  await agent.idle()

  let scheduler = agent.snapshot().schedulers[0]
  assert.equal(scheduler.trigger.type, 'cron')
  // 2023-11-15 09:00 上海 = 2023-11-15T01:00:00Z
  assert.equal(new Date(scheduler.nextRunAt).toISOString(), '2023-11-15T01:00:00.000Z')

  clock += 1_000
  assert.ok(mock.send('private:10000', '10000', '取消这个提醒'))
  await agent.idle()

  scheduler = agent.snapshot().schedulers[0]
  assert.equal(scheduler.status, 'ended')
  assert.equal(scheduler.nextRunAt, null)

  // 时间推进一天：已取消的定时不会唤醒 agent（脚本只剩 0 条，触发就会抛错）
  clock += 24 * 60 * 60 * 1000
  agent.tickSchedulers()
  await agent.idle()
  assert.equal(llm.remaining(), 0)

  // reset 清空定时与账本
  agent.reset()
  const snapshot = agent.snapshot()
  assert.equal(snapshot.schedulers.length, 0)
  assert.equal(snapshot.jobs.length, 0)
})
