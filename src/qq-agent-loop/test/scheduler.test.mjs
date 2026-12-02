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
        call('scheduler', { title: '漏填任务', trigger: { type: 'once', at: due }, triggerAction: '提醒' }, 'missing-job'),
        call('scheduler', { title: '虚构任务', jobId: 'job-99', trigger: { type: 'once', at: due },
          triggerAction: '提醒' }, 'unknown-job'),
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
  assert.ok(snapshot.events.some(event => /scheduler 失败.*jobId/.test(event.text)))
  assert.ok(snapshot.events.some(event => /scheduler 失败.*关联任务不存在/.test(event.text)))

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
    // 唤醒 1：建提醒任务和一次性定时（agent 已 start 过，必须靠 refresh 重新上弦）
    {
      text: '',
      toolCalls: [
        call('job', { name: '马上提醒', state: 'running' }),
        call(
          'scheduler',
          {
            title: '马上提醒',
            jobId: 'job-1',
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

test('任务结束：级联关闭关联订阅与定时，且不再触发、拒绝新建', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')

  let clock = 1_700_000_000_000
  const mock = createMockQQ(() => clock)
  const due = clock + 60_000

  const llm = scriptedLlm([
    // 唤醒 1：建任务 + 订阅 + 定时
    {
      text: '',
      toolCalls: [
        call('job', { name: '盯群并提醒', state: 'running' }, 'call-job-1'),
        call(
          'subscription',
          {
            title: '群里提到上课',
            jobId: 'job-1',
            scope: [{ kind: 'group', chatId: 'group:30001', senders: [] }],
            trigger: { type: 'keyword', keywords: ['上课'] },
            once: false,
            triggerAction: '通知主人',
          },
          'call-sub-1',
        ),
        call(
          'scheduler',
          { title: '到点提醒', jobId: 'job-1', trigger: { type: 'once', at: due }, triggerAction: '提醒主人' },
          'call-scheduler-1',
        ),
      ],
    },
    say(''),
    // 唤醒 2：任务完成 + 尝试给已结束任务再建定时（应被拒绝）
    {
      text: '',
      toolCalls: [
        call('job', { id: 'job-1', state: 'done', abstract: '已完成' }, 'call-job-2'),
        call(
          'scheduler',
          { title: '多余的定时', jobId: 'job-1', trigger: { type: 'once', at: due + 60_000 }, triggerAction: '提醒' },
          'call-scheduler-2',
        ),
      ],
    },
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
  assert.ok(mock.send('private:10000', '10000', '盯着群，到点提醒我'))
  await agent.idle()
  assert.equal(agent.snapshot().jobs.length, 1)
  assert.equal(agent.snapshot().subscriptions[0].status, 'active')
  assert.equal(agent.snapshot().schedulers[0].status, 'active')

  // 任务完成：关联订阅与定时被级联关闭
  clock += 1_000
  assert.ok(mock.send('private:10000', '10000', '这件事做完了'))
  await agent.idle()

  const snapshot = agent.snapshot()
  assert.equal(snapshot.jobs[0].state, 'done')
  assert.equal(snapshot.subscriptions[0].status, 'ended')
  assert.equal(snapshot.schedulers.length, 1) // 给已结束任务新建的定时被拒绝
  assert.equal(snapshot.schedulers[0].status, 'ended')
  assert.equal(snapshot.schedulers[0].nextRunAt, null)
  // 级联结果回显在 job 工具返回值里
  const jobResults = snapshot.jobs[0].toolExecutionResults.filter((item) => item.name === 'job')
  assert.deepEqual(jobResults[jobResults.length - 1].returns.closed, { subscriptions: ['sub-1'], schedulers: ['sch-1'] })
  // 给已结束任务建定时被拒绝
  assert.ok(snapshot.events.some((event) => event.kind === 'tool' && /scheduler 失败/.test(event.text)))

  // 到点不触发；群消息也不再命中已关闭的订阅（脚本已用完，再唤醒就会抛错）
  clock = due + 120_000
  agent.tickSchedulers()
  assert.ok(mock.send('group:30001', '20001', '明天还上课吗'))
  await agent.idle()
  assert.equal(llm.remaining(), 0)
})

test('兜底守卫：关联任务不存在的定时到点直接关闭，不唤醒', async () => {
  const { createStore } = await loadModule('qq-agent-loop/store')
  const { createSchedulerRunner } = await loadModule('qq-agent-loop/scheduler')

  let clock = 1_000
  const legacy = { id: 'sch-1', title: '孤儿定时', jobId: 'job-999', status: 'active',
    trigger: { type: 'once', at: clock + 1_000 }, triggerAction: '提醒主人',
    nextRunAt: clock + 1_000, runCount: 0, lastRunAt: null, createdAt: clock }
  const store = createStore(() => clock, { jobs: [], subscriptions: [], schedulers: [legacy] })
  assert.throws(() => store.createScheduler(legacy), /定时必须关联/)
  assert.throws(() => store.createScheduler({ ...legacy, jobId: null }), /定时必须关联/)

  const wakes = []
  const runner = createSchedulerRunner({
    store,
    now: () => clock,
    dispatch: (wake) => wakes.push(wake),
    log: () => {},
  })
  runner.start()

  clock = 3_000
  runner.tick()
  runner.stop()

  assert.equal(wakes.length, 0)
  assert.equal(store.scheduler('sch-1').status, 'ended')
  assert.equal(store.scheduler('sch-1').nextRunAt, null)
})

test('启动迁移只补绑有唯一创建记录的旧定时，其余暂停并通知主人', async t => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const { createStore } = await loadModule('qq-agent-loop/store')
  const dir = mkdtempSync(join(tmpdir(), 'qq-scheduler-migration-'))
  const stateFile = join(dir, 'agent.json')
  const now = () => 1_700_000_000_000
  const mock = createMockQQ(now)
  const seed = createStore(now)
  const first = seed.createJob({ name: '提醒任务', state: 'running' })
  const second = seed.createJob({ name: '另一任务', state: 'running' })
  const legacy = (id, jobId, title) => ({ id, title, jobId, status: 'active', runCount: 0, lastRunAt: null,
    trigger: { type: 'once', at: now() + 60_000 }, nextRunAt: now() + 60_000,
    triggerAction: '提醒主人', createdAt: now() })
  const record = (job, id) => seed.addToolResult(job.id, { name: 'scheduler', params: {}, returns: { ok: true, id }, at: now() })
  record(first, 'sch-1')
  record(first, 'sch-2')
  record(second, 'sch-2')
  writeFileSync(stateFile, JSON.stringify({ ...seed.entities(), schedulers: [
    legacy('sch-1', null, '能确认归属'), legacy('sch-2', null, '归属有歧义'),
    legacy('sch-3', 'job-99', '原任务找不到'),
    { ...legacy('sch-4', null, '历史提醒'), status: 'ended', nextRunAt: null, endedAt: now() },
  ] }))
  const llm = scriptedLlm([])
  const open = () => createAgentLoop({ provider: mock.provider, stateFile, now, llm: () => llm.client })
  let agent = open()
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }) })
  const ownerFeed = () => mock.provider.readMessages('private:10000').filter(item => item.uid === mock.provider.selfUin)

  await agent.idle()
  const [linked, ambiguous, missing, history] = agent.snapshot().schedulers
  assert.equal(linked.jobId, first.id)
  assert.equal(linked.status, 'active')
  assert.equal(linked.nextRunAt, now() + 60_000)
  assert.equal(ambiguous.status, 'paused')
  assert.equal(ambiguous.nextRunAt, null)
  assert.equal(missing.status, 'paused')
  assert.equal(history.status, 'ended')
  assert.equal(history.jobId, null)
  assert.match(ownerFeed().at(-1).text, /2 项旧定时因无法确认关联任务已暂停/)
  agent.close()
  agent = open()
  await agent.idle()
  assert.equal(ownerFeed().length, 1)
  assert.deepEqual(agent.snapshot().schedulers.map(item => item.status), ['active', 'paused', 'paused', 'ended'])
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
