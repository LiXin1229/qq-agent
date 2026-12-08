import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const bundle = buildSync({
  stdin: {
    contents: `export { createAgentLoop, createHostLlm } from './qq-agent-loop/index.ts';
      export { createDshSessions } from './host/dsh-sessions.ts';
      export { createLiveChatProvider } from './onebot/chat-provider.ts'`,
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
  },
  bundle: true, platform: 'node', format: 'esm', write: false,
})
const { createAgentLoop, createHostLlm, createDshSessions, createLiveChatProvider } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)

/** Script the model while holding DSH execution open independently. */
function fixture(options = {}) {
  const sent = []
  const created = []
  const submitted = []
  const runs = []
  const replies = [...(options.replies ?? [])]
  const requests = []
  let serial = 0
  let questionHandler
  let approvalHandler
  let approvalRequestHandler
  let ownerTool = false
  const workspaces = options.workspaces ?? [
    { id: 'qq', title: 'QQ Agent', path: tmpdir() },
    { id: 'w1', title: 'default-workspace', path: process.cwd() },
  ]
  const provider = {
    ownerUin: '100', selfUin: '200', listContacts: () => [], readMessages: () => [],
    sendOwnerFile: options.sendOwnerFile,
    ...options.fileProvider,
    async sendMessage(target, text) {
      const mid = `sent-${sent.length + 1}`
      sent.push({ target, text, mid })
      return { ok: true, mid }
    },
  }
  const port = {
    available: () => true,
    workspaces: () => workspaces,
    async create(location) { created.push(location); return `dsh-${++serial}` },
    submit: async (sessionId, requestId, text) => { submitted.push({ sessionId, requestId, text }) },
    result: (sessionId, turn) => new Promise(resolve => runs.push({ sessionId, turn, resolve })),
    stop(sessionId) {
      runs.findLast(run => run.sessionId === sessionId)?.resolve({ state: 'stopped', text: '已停止' })
      return true
    },
    answer: async () => false,
    onQuestion(handler) { questionHandler = handler; return () => { questionHandler = undefined } },
    onApproval(handler) { approvalHandler = handler; return () => { approvalHandler = undefined } },
    onApprovalRequest(handler) { approvalRequestHandler = handler; return () => { approvalRequestHandler = undefined } },
  }
  const model = {
    async chat({ tools, messages }) {
      requests.push(structuredClone(messages))
      ownerTool = tools.some(tool => tool.name === 'dshSession')
      const reply = replies.shift()
      return typeof reply === 'function' ? reply(messages) : reply ?? { text: '', toolCalls: [] }
    },
  }
  const agent = createAgentLoop({ provider, llm: () => model, dshSessions: port, stateFile: options.file, now: options.now })
  let counter = 0
  return {
    agent, created, sent, submitted, runs, requests,
    get hasTool() { return ownerTool },
    question: request => questionHandler(request),
    approval: (sessionId, waiting) => approvalHandler(sessionId, waiting),
    approvalRequest: request => approvalRequestHandler(request),
    async message(text, args, context = {}) {
      if (args) replies.push({ text: '', toolCalls: [{ id: `call-${counter}`, name: 'dshSession', args }] })
      agent.handle({ kind: 'private', chatId: 'private:100', uid: '100', src: 'live', nick: 'master',
        mid: `msg-${++counter}`, at: Date.now(), seq: counter, recalled: false, replyTo: null, text, ...context })
      await agent.idle()
      await setImmediate()
    },
    async group(mid, text, context = {}) {
      agent.handle({ kind: 'group', chatId: 'group:300', uid: '301', src: 'live', nick: '群成员',
        mid, at: Date.now(), seq: ++counter, recalled: false, replyTo: null, text, segs: ['text'], ...context })
      await setImmediate()
      await agent.idle()
      await setImmediate()
    },
    say: text => replies.push({ text, toolCalls: [] }),
    calls: (...toolCalls) => replies.push({ text: '', toolCalls }),
    holdReply() {
      let release
      replies.push(new Promise(resolve => { release = () => resolve({ text: '', toolCalls: [] }) }))
      return release
    },
  }
}

function toolResult(messages, callId) {
  const message = messages.find(message => message.role === 'tool' && message.toolCallId === callId)
  return JSON.parse(message.content[0].text)
}

test('定时到点才执行 DSH，重启后恢复本轮归档并交付指定好友', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-scheduled-dsh-'))
  const cwd = join(dir, 'workspace')
  mkdirSync(cwd)
  const path = join(cwd, '犀浦天气.md')
  const file = join(dir, 'agent.json')
  const friend = { kind: 'private', chatId: 'private:301' }
  const owner = { kind: 'private', chatId: 'private:100' }
  const uploads = []
  let clock = Date.now()
  const options = { file, now: () => clock, workspaces: [{ id: 'w1', title: 'default-workspace', path: cwd }],
    fileProvider: { listContacts: () => [friend, owner], async sendFile(target, file, current) {
      assert.equal(current(), true)
      uploads.push({ target, name: file.name, content: readFileSync(file.path, 'utf8') })
    } } }
  const f = fixture(options)
  let restarted
  t.after(() => { restarted?.agent.close(); f.agent.close(); rmSync(dir, { recursive: true, force: true }) })
  const call = (id, name, args) => ({ id, name, args })
  const at = clock + 120_000
  const schedule = { title: '定时写天气并发送', jobId: 'job-1', trigger: { type: 'once', at },
    attachmentTarget: friend, triggerAction: '将本轮 Markdown 发给指定好友，上传成功后通知主人。' }
  f.calls(call('create', 'job', { name: '天气文档' }))
  f.calls(call('legacy', 'scheduler', { ...schedule, triggerAction: '用 dshSession 写文件' }))
  f.calls(call('schedule', 'scheduler', { ...schedule, dshTask: '查询犀浦天气并写入犀浦天气.md，用 present 声明文件。' }))
  await f.message('两分钟后写一份天气文档发给指定好友')
  assert.equal(toolResult(f.requests.at(-1), 'legacy').ok, false)
  assert.equal(toolResult(f.requests.at(-1), 'schedule').scheduledDsh, true)
  assert.deepEqual(f.submitted, [])
  assert.equal(f.agent.snapshot().schedulers.length, 1)

  clock = at
  f.agent.tickSchedulers()
  await f.agent.idle()
  assert.equal(f.agent.snapshot().schedulers[0].status, 'ended')
  assert.equal(f.submitted.length, 1)
  assert.match(f.submitted[0].text, /查询犀浦天气/)
  assert.doesNotMatch(f.submitted[0].text, /上传成功后通知主人/)
  const { requestId } = f.submitted[0]
  f.agent.close()

  const staleFile = { type: 'file', source: { jobId: 'job-1', artifactId: 'artifacts/0123456789abcdef/旧天气.md' } }
  restarted = fixture({ ...options, replies: [
    messages => {
      const prompt = messages[0].content[0].text
      const line = prompt.split('\n').find(line => line.startsWith('本次 DSH 执行结果'))
      const result = JSON.parse(line.slice(line.indexOf('{')))
      assert.equal(result.ok, true)
      assert.equal(result.artifactIds.length, 1)
      const attachment = { type: 'file', source: { jobId: 'job-1', artifactId: result.artifactIds[0] } }
      return { text: '', toolCalls: [
        call('stale', 'sendMessage', { target: friend, attachments: [staleFile] }),
        call('send', 'sendMessage', { target: friend, attachments: [attachment] }),
      ] }
    },
    messages => {
      assert.match(toolResult(messages, 'stale').attachments[0].error, /未授权/)
      assert.equal(toolResult(messages, 'send').attachments[0].status, 'sent')
      return { text: '', toolCalls: [call('notify', 'sendMessage', { target: owner, text: '天气文档已发给好友' })] }
    },
  ] })
  await restarted.agent.idle()
  assert.equal(restarted.runs[0].turn.requestId, requestId)
  writeFileSync(path, '模拟天气数据')
  restarted.runs[0].resolve({ state: 'done', text: '文档已生成', presentedFiles: [path] })
  const deadline = Date.now() + 3000
  while (!restarted.sent.length && Date.now() < deadline) await setTimeout(5)
  await restarted.agent.idle()
  assert.deepEqual(restarted.submitted, [])
  assert.deepEqual(uploads, [{ target: friend, name: '犀浦天气.md', content: '模拟天气数据' }])
  assert.equal(restarted.sent.at(-1).target.chatId, owner.chatId)
  assert.equal(restarted.hasTool, false)
})

test('拒绝把明确的 QQ 转发塞进 DSH 订阅，允许同一任务独立创建两条订阅', async t => {
  const f = fixture()
  t.after(() => f.agent.close())
  const common = { jobId: 'job-1', scope: [{ kind: 'private', chatId: 'private:301' }],
    trigger: { type: 'keyword', keywords: [] } }
  f.calls({ id: 'create', name: 'job', args: { name: '记录并转发消息', state: 'running' } })
  f.calls({ id: 'mixed', name: 'subscription', args: { ...common, title: '记录并转发', dshContinue: true,
    triggerAction: '把私聊消息写入记录.md；把原文原封不动发到测试群（group:300），不改写。' } },
  { id: 'mixed-tool', name: 'subscription', args: { ...common, title: '记录并通知', dshContinue: true,
    triggerAction: '写入记录.md，再用 sendMessage 通知目标群。' } })
  await f.message('收到私聊就记录并转发')
  assert.match(toolResult(f.requests.at(-1), 'mixed').error, /拆成两条/)
  assert.match(toolResult(f.requests.at(-1), 'mixed-tool').error, /拆成两条/)
  assert.deepEqual(f.agent.snapshot().subscriptions, [])

  f.calls({ id: 'write', name: 'subscription', args: { ...common, title: '写入记录', dshContinue: true,
    triggerAction: '把 private:301 发来的消息追加到记录.md' } },
  { id: 'forward', name: 'subscription', args: { ...common, title: '发到测试群',
    triggerAction: '用 sendMessage 把原文发到测试群（group:300）' } })
  await f.message('将处理动作拆成两条')
  const [write, forward] = f.agent.snapshot().subscriptions
  assert.equal(write.jobId, forward.jobId)
  assert.notEqual(write.id, forward.id)
  assert.equal(toolResult(f.requests.at(-1), 'write').dshContinue, true)
  assert.equal(toolResult(f.requests.at(-1), 'forward').dshContinue, undefined)
})

test('新 DSH 任务可先订阅，初始化期间命中的私聊在初始化成功后续跑', async t => {
  const f = fixture()
  t.after(() => f.agent.close())
  f.calls({ id: 'new-job', name: 'job', args: { name: '作业清单', state: 'running' } })
  f.calls({ id: 'bind', name: 'subscription', args: { title: '私聊新作业', jobId: 'job-1', dshContinue: true,
    scope: [{ kind: 'private', chatId: 'private:301' }], trigger: { type: 'semantic', instruction: '新作业' },
    triggerAction: '把后续作业写入作业清单.md' } })
  f.calls({ id: 'init', name: 'dshSession', args: { action: 'start', jobId: 'job-1', task: '初始化作业清单.md' } })
  await f.message('从现在开始把私聊作业写进清单')
  assert.deepEqual(toolResult(f.requests.at(-1), 'bind'), { ok: true, id: 'sub-1', dshContinue: true, awaitingDsh: true })
  assert.equal(f.agent.snapshot().subscriptions[0].dshContinue.sessionId, undefined)

  f.calls({ id: 'hit', name: 'triggerSubscription', args: { id: 'sub-1', messageId: '3116' } })
  await f.group('3116', '数据库课后习题 P116', { kind: 'private', chatId: 'private:301' })
  assert.equal(toolResult(f.requests.at(-1), 'hit').dshQueued, true)
  assert.equal(f.submitted.length, 1)
  f.runs[0].resolve({ state: 'failed', text: '初始化失败' })
  await setImmediate()
  await f.agent.idle()
  assert.equal(f.submitted.length, 1)
  assert.equal(f.agent.snapshot().subscriptions[0].dshContinue.sessionId, undefined)

  await f.message('重试初始化', { action: 'continue', jobId: 'job-1', task: '初始化作业清单.md' })
  f.runs[1].resolve({ state: 'done', text: '清单已初始化' })
  await setImmediate()
  await f.agent.idle()
  assert.equal(f.agent.snapshot().subscriptions[0].dshContinue.sessionId, 'dsh-1')
  assert.equal(f.submitted.length, 3)
  assert.equal(f.submitted[2].sessionId, 'dsh-1')
  assert.match(f.submitted[2].text, /数据库课后习题 P116/)
  f.runs[2].resolve({ state: 'done', text: '数据库 · P116 · 截止未注明' })
  await setImmediate()
  await f.agent.idle()
  assert.equal(f.sent.at(-1).text, '数据库 · P116 · 截止未注明')
  assert.equal(f.agent.snapshot().jobs.length, 1)
})

test('群订阅只续跑主人配置的 DSH 会话，串行处理并在重启后取回原结果', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-dsh-subscription-'))
  const file = join(dir, 'agent.json')
  const f = fixture({ file })
  let restored
  t.after(() => { restored?.agent.close(); f.agent.close(); rmSync(dir, { recursive: true, force: true }) })

  await f.message('用 DSH 建一个作业清单', { action: 'start', task: '创建作业清单.md' })
  f.runs[0].resolve({ state: 'done', text: '清单已建好' })
  await setImmediate()
  await f.agent.idle()
  const setup = { title: '群作业', jobId: 'job-1', scope: [{ kind: 'group', chatId: 'group:300' }],
    trigger: { type: 'semantic', instruction: '新作业' }, triggerAction: '只更新作业清单.md', dshContinue: true }
  f.calls({ id: 'setup', name: 'subscription', args: setup })
  await f.message('这个群发布新作业就续跑 DSH 更新清单')
  assert.equal(toolResult(f.requests.at(-1), 'setup').dshContinue, true)
  assert.equal(f.agent.snapshot().subscriptions[0].dshContinue.sessionId, 'dsh-1')

  const hit = (id, messageId, observations) => ({ id, name: 'triggerSubscription',
    args: { id: 'sub-1', messageId, ...(observations ? { observations } : {}) } })
  f.calls(hit('first', '3011', '提交项目报告'), hit('duplicate', '3011'))
  f.calls(
    { id: 'forge', name: 'subscription', args: { ...setup, title: '额外订阅' } },
    { id: 'end', name: 'subscription', args: { id: 'sub-1', status: 'ended' } },
    { id: 'direct', name: 'dshSession', args: { action: 'continue', jobId: 'job-1', task: '覆盖文件' } },
  )
  f.say('')
  await f.group('3011', '[图片]', { segs: ['image'] })
  assert.equal(f.hasTool, false)
  const groupRound = f.requests.at(-1)
  assert.equal(toolResult(groupRound, 'first').dshQueued, true)
  assert.equal(toolResult(groupRound, 'duplicate').duplicate, true)
  assert.equal(toolResult(groupRound, 'forge').ok, false)
  assert.equal(toolResult(groupRound, 'end').ok, false)
  assert.equal(toolResult(groupRound, 'direct').ok, false)
  assert.equal(f.agent.snapshot().subscriptions[0].triggeredCount, 1)
  assert.equal(f.submitted.length, 2)
  assert.match(f.submitted[1].text, /^只更新作业清单\.md/)
  assert.match(f.submitted[1].text, /"observations":"提交项目报告"/)
  assert.equal(f.sent.length, 1)

  await f.group('3011', '[图片]', { segs: ['image'] })
  // 即使命中发生在群分诊的最后一轮，后续 DSH 执行仍通过宿主队列完成。
  for (let round = 1; round < 6; round++) f.calls({ id: `query-${round}`, name: 'queryJobs', args: {} })
  f.calls(hit('next', '3012'))
  await f.group('3012', '补充：周五交')
  assert.equal(f.submitted.length, 2)
  assert.match(f.agent.snapshot().events.at(-1).text, /达到最大轮数 6/)
  f.agent.close()

  restored = fixture({ file })
  await restored.agent.idle()
  assert.equal(restored.submitted.length, 0)
  assert.equal(restored.runs[0].turn.requestId, f.submitted[1].requestId)
  restored.runs[0].resolve({ state: 'done', text: '课程 · 项目报告 · 待定\n清单已更新\n详细内容' })
  await setImmediate()
  await restored.agent.idle()
  assert.deepEqual(restored.sent.map(({ target, text }) => [target.chatId, text]),
    [['private:100', '课程 · 项目报告 · 待定\n清单已更新']])
  assert.equal(restored.submitted.length, 1)
  assert.equal(restored.submitted[0].sessionId, 'dsh-1')
  assert.match(restored.submitted[0].text, /周五交/)
  restored.runs[1].resolve({ state: 'failed', text: '清单写入失败' })
  await setImmediate()
  await restored.agent.idle()
  assert.match(restored.sent.at(-1).text, /未完成.*清单写入失败/)
  assert.equal(restored.agent.snapshot().jobs[0].state, 'running')
  assert.equal(restored.agent.snapshot().jobs[0].toolExecutionResults.filter(result => result.name === 'dshSubscription').length, 2)
})

test('普通群订阅可判定绑定 DSH 任务的条件，同时隐藏任务与动作详情', async t => {
  const f = fixture()
  t.after(() => f.agent.close())
  await f.message('用 DSH 创建作业清单', { action: 'start', task: '创建主人工作区文件' })
  f.runs[0].resolve({ state: 'done', text: '已创建' })
  await setImmediate()
  await f.agent.idle()
  f.calls({ id: 'setup', name: 'subscription', args: { title: '作业通知', jobId: 'job-1',
    scope: [{ kind: 'group', chatId: 'group:300' }], trigger: { type: 'semantic', instruction: '新题号算新作业' },
    triggerAction: '发送指定通知' } })
  await f.message('监控新作业')
  assert.equal(toolResult(f.requests.at(-1), 'setup').dshContinue, undefined)

  await f.group('3040', '完成环境化学作业 P40')
  const prompt = f.requests.at(-1)[0].content[0].text
  assert.match(prompt, /触发：.*新题号算新作业/)
  assert.doesNotMatch(prompt, /创建主人工作区文件|发送指定通知|关联任务：job-1/)
  assert.equal(f.hasTool, false)
})

test('关键词命中直接排队，取消后跳过等待中的 DSH 续跑', async t => {
  const f = fixture()
  t.after(() => f.agent.close())
  await f.message('用 DSH 创建清单', { action: 'start', task: '创建清单' })
  f.runs[0].resolve({ state: 'done', text: '已创建' })
  await setImmediate()
  await f.agent.idle()
  f.calls({ id: 'setup', name: 'subscription', args: { title: '群作业', jobId: 'job-1',
    scope: [{ kind: 'group', chatId: 'group:300' }], trigger: { type: 'keyword', keywords: ['作业'] },
    triggerAction: '更新作业清单.md', dshContinue: true } })
  await f.message('收到作业消息就续跑 DSH')
  const requests = f.requests.length
  await f.group('3021', '新作业', { chatId: 'group:400' })
  assert.equal(f.submitted.length, 1)
  await f.group('3022', '第一份作业')
  await f.group('3023', '第二份作业')
  assert.equal(f.requests.length, requests)
  assert.equal(f.submitted.length, 2)
  f.calls({ id: 'end', name: 'subscription', args: { id: 'sub-1', status: 'ended' } })
  await f.message('停用作业订阅')
  f.runs[1].resolve({ state: 'done', text: '第一份作业 · 已更新' })
  await setImmediate()
  await f.agent.idle()
  assert.equal(f.submitted.length, 2)
  assert.equal(f.agent.snapshot().subscriptions[0].status, 'ended')
})

test('主人和指定联系人的私聊可续跑 DSH，结果只发给主人', async t => {
  const f = fixture()
  t.after(() => f.agent.close())
  await f.message('用 DSH 创建登记表', { action: 'start', task: '创建登记表' })
  f.runs[0].resolve({ state: 'done', text: '已创建' })
  await setImmediate()
  await f.agent.idle()

  const setup = { jobId: 'job-1', triggerAction: '只更新登记表', dshContinue: true }
  f.calls(
    { id: 'private-setup', name: 'subscription', args: { ...setup, title: '私聊资料',
      scope: [{ kind: 'private', chatId: 'private:100' }, { kind: 'private', chatId: 'private:301' }],
      trigger: { type: 'semantic', instruction: '收到资料编号' } } },
    { id: 'keyword-setup', name: 'subscription', args: { ...setup, title: '主人私聊关键词',
      scope: [{ kind: 'private', chatId: 'private:100' }],
      trigger: { type: 'keyword', keywords: ['固定登记词'] } } },
  )
  await f.message('保存我的私聊订阅')
  assert.equal(toolResult(f.requests.at(-1), 'private-setup').dshContinue, true)

  const hit = (id, messageId) => ({ id, name: 'triggerSubscription', args: { id: 'sub-1', messageId } })
  await f.group('3041', '资料编号 1', { kind: 'private', chatId: 'private:302', uid: '302' })
  assert.equal(f.submitted.length, 1)
  f.calls(hit('contact-hit', '3042'))
  await f.group('3042', '资料编号 2', { kind: 'private', chatId: 'private:301' })
  assert.equal(toolResult(f.requests.at(-1), 'contact-hit').dshQueued, true)
  assert.equal(f.hasTool, false)
  assert.match(f.submitted[1].text, /"kind":"private","chatId":"private:301"/)

  f.calls(hit('owner-hit', '3043'))
  await f.message('资料编号 3', undefined, { mid: '3043' })
  assert.equal(toolResult(f.requests.at(-1), 'owner-hit').dshQueued, true)
  await f.message('固定登记词', undefined, { mid: '3044' })
  assert.deepEqual(f.agent.snapshot().subscriptions.map(sub => sub.triggeredCount), [2, 1])
  assert.equal(f.submitted.length, 2)

  for (const [index, text] of ['联系人的资料', '主人的资料', '固定登记词'].entries()) {
    f.runs[index + 1].resolve({ state: 'done', text })
    await setImmediate()
    await f.agent.idle()
  }
  assert.equal(f.created.length, 1)
  assert.equal(f.submitted.length, 4)
  assert.deepEqual(f.sent.slice(1).map(({ target, text }) => [target.chatId, text]), [
    ['private:100', '联系人的资料'], ['private:100', '主人的资料'], ['private:100', '固定登记词'],
  ])
})

test('Agent 为主人选择 DSH，暂停原循环，收到结果后用同一 Job 和会话接着跑', async t => {
  const f = fixture()
  t.after(() => f.agent.close())
  // 即便伪造了主人私聊地址，非主人也不能拿到该工具或提交任务。
  await f.message('用 DSH 跑测试', { action: 'start', task: '运行项目测试' }, { uid: '101' })
  assert.equal(f.hasTool, false)
  assert.equal(f.submitted.length, 0)
  f.calls(
    { id: 'new-job', name: 'job', args: { name: '检查项目', description: '跑测试并复核', state: 'running' } },
    { id: 'first-dsh', name: 'dshSession', args: { action: 'start', task: '运行项目测试', startMessage: '已交给 DSH 跑项目测试。' } },
    { id: 'too-early', name: 'sendMessage', args: { target: { kind: 'private', chatId: 'private:100' }, text: '提前汇报' } },
  )
  await f.message('帮我跑一下项目测试，有需要的话再检查类型')
  assert.equal(f.hasTool, true)
  assert.deepEqual(f.created, [{ cwd: process.cwd(), workspaceId: 'w1' }])
  assert.deepEqual(f.sent.map(({ text }) => text), ['已交给 DSH 跑项目测试。'])
  assert.equal(f.agent.snapshot().jobs.length, 1)
  assert.equal(f.agent.snapshot().jobs[0].description, '跑测试并复核')
  assert.equal(f.agent.snapshot().jobs[0].dsh.phase, 'running')
  f.say('我还在。')
  await f.message('在吗？')
  assert.equal(f.sent.at(-1).text, '我还在。')

  f.calls({ id: 'second-dsh', name: 'dshSession', args: { action: 'continue', task: '运行类型检查', startMessage: '接下来让 DSH 检查项目类型。' } })
  f.runs[0].resolve({ state: 'done', text: '测试全部通过' })
  await setImmediate()
  await f.agent.idle()
  const resumed = f.requests.at(-1)
  assert.equal(toolResult(resumed, 'new-job').id, 'job-1')
  assert.deepEqual(toolResult(resumed, 'first-dsh'), {
    ok: true, jobId: 'job-1', sessionId: 'dsh-1', state: 'done', text: '测试全部通过',
  })
  assert.equal(toolResult(resumed, 'too-early').deferred, true)
  assert.equal(f.agent.snapshot().jobs[0].state, 'running')
  assert.equal(f.submitted[0].sessionId, f.submitted[1].sessionId)
  assert.notEqual(f.submitted[0].requestId, f.submitted[1].requestId)
  assert.equal(f.sent.at(-1).text, '接下来让 DSH 检查项目类型。')

  f.calls({ id: 'finish-job', name: 'job', args: { id: 'job-1', state: 'done' } })
  f.say('项目测试和类型检查均通过。')
  f.runs[1].resolve({ state: 'done', text: '类型检查通过' })
  await setImmediate()
  await f.agent.idle()
  assert.equal(toolResult(f.requests.at(-1), 'second-dsh').text, '类型检查通过')
  assert.equal(f.agent.snapshot().jobs[0].state, 'done')
  assert.equal(f.sent.at(-1).text, '项目测试和类型检查均通过。')
  assert.equal(f.sent.filter(message => message.text.includes('通过')).length, 1)
})

test('DSH 读取群文件原件，续跑复用任务存储并重新核对权限', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-dsh-input-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'workspace')
  mkdirSync(cwd)
  const account = { botQQ: '200', userQQ: '100' }
  const chatId = 'group:3001'
  const name = '课程设计报告模板.docx'
  const at = 1795676000000
  const direct = { chatId, mid: '-55', kind: 'group', uid: '301', at, recalled: false, segs: ['file'] }
  const historical = { ...direct, mid: '-56', at: at - 300000 }
  const bytes = Buffer.from('word-document-bytes')
  let canRead = true
  let downloads = 0
  const ok = data => Response.json({ status: 'ok', retcode: 0, data })
  const endpoint = 'https://gateway.test'
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const target = new URL(url)
    if (target.hostname === 'download.ftn.qq.com') {
      downloads += 1
      return new Response(bytes)
    }
    const params = JSON.parse(request.body)
    switch (target.pathname) {
      case '/get_login_info': return ok({ user_id: 200 })
      case '/get_msg':
        if (params.message_id === -56) return Response.json({ retcode: 100 })
        assert.equal(params.message_id, -55)
        return ok({ message_type: 'group', message_id: -55, group_id: 3001, sender: { user_id: 301 },
          message: [{ type: 'file', data: { file_name: name, file_id: '/original', busid: 102, file_size: bytes.length } }] })
      case '/get_group_root_files': return ok({ files: [], folders: [{ folder_id: '/templates' }] })
      case '/get_group_files_by_folder':
        assert.equal(params.folder_id, '/templates')
        return ok({ folders: [], files: [{ file_id: '/old', file_name: name, uploader: 301,
          upload_time: historical.at / 1000, busid: 102, file_size: bytes.length }] })
      case '/get_group_file_url':
        assert.deepEqual(params, { group_id: 3001, file_id: downloads === 0 ? '/original' : '/old', busid: 102 })
        return ok({ url: 'https://download.ftn.qq.com/input' })
      default: assert.fail(`意外请求 ${target.pathname}`)
    }
  })
  const { provider } = createLiveChatProvider({
    account: () => account, active: () => true, endpoint: () => ({ httpUrl: endpoint }),
    runtime: {
      access: { canRead: target => target === chatId && canRead },
      feed: { read: (target, opts = {}) => target === chatId ? [direct, historical].filter(record =>
        (!opts.mids || opts.mids.has(record.mid)) && (opts.fromAt == null || opts.fromAt === record.at)) : [] },
    },
  })
  const f = fixture({ file: join(dir, 'agent.json'), workspaces: [{ id: 'default', title: 'default-workspace', path: cwd }],
    fileProvider: { readMessages: provider.readMessages, readGroupFile: provider.readGroupFile } })
  t.after(() => f.agent.close())
  const submit = (action, mid) => f.message('用 DSH 读取群文件', {
    action, ...(action === 'continue' ? { jobId: 'job-1' } : {}), task: '读取报告模板', sourceFile: { chatId, mid, name },
  })
  async function waitFor(check) {
    for (let attempt = 0; attempt < 200 && !check(); attempt += 1) await setTimeout(5)
    assert.ok(check())
  }
  await submit('start', direct.mid)
  await waitFor(() => f.runs.length === 1)
  const [job] = f.agent.snapshot().jobs
  const [input] = job.dsh.inputFiles
  assert.equal(input.mid, direct.mid)
  const original = join(dir, 'jobs', job.storageId, input.id)
  assert.deepEqual(readFileSync(original), bytes)
  const staged = join(cwd, 'qq-inputs', job.storageId, input.id.slice('inputs/'.length))
  assert.deepEqual(readFileSync(staged), bytes)
  assert.ok(f.submitted[0].text.includes(`qq-inputs/${job.storageId}/${input.id.slice('inputs/'.length)}`))
  writeFileSync(staged, 'DSH 工作区中的副本被修改')
  f.runs[0].resolve({ state: 'done', text: '已读取' })
  await setImmediate()
  await f.agent.idle()

  await submit('continue', direct.mid)
  await waitFor(() => f.runs.length === 2)
  assert.equal(downloads, 1)
  assert.deepEqual(readFileSync(staged), bytes)
  f.runs[1].resolve({ state: 'done', text: '已重新读取' })
  await setImmediate()
  await f.agent.idle()

  await submit('continue', historical.mid)
  await waitFor(() => f.runs.length === 3)
  assert.equal(downloads, 2)
  f.runs[2].resolve({ state: 'done', text: '已读取群目录中的原件' })
  await setImmediate()
  await f.agent.idle()

  canRead = false
  await submit('continue', direct.mid)
  await waitFor(() => f.agent.snapshot().jobs[0].dsh.phase === 'failed')
  assert.match(f.agent.snapshot().jobs[0].dsh.result, /找不到唯一可读的群文件消息/)
  assert.equal(f.submitted.length, 3)
  assert.equal(downloads, 2)
})

test('DSH 读取私聊文件原件，按文件校验值下载并复用任务存储', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-dsh-private-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'workspace')
  mkdirSync(cwd)
  const account = { botQQ: '200', userQQ: '100' }
  const chatId = 'private:301'
  const name = '数字图像处理作业.md'
  const at = 1795676000000
  const direct = { chatId, mid: '-77', kind: 'private', uid: '301', at, recalled: false, segs: ['file'] }
  const bytes = Buffer.from('# 数字图像处理作业\n\n计算 17×23 并写出步骤')
  let canRead = true
  let downloads = 0
  const ok = data => Response.json({ status: 'ok', retcode: 0, data })
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const target = new URL(url)
    if (target.hostname === '27.44.121.237') {
      downloads += 1
      return new Response(bytes)
    }
    const params = JSON.parse(request.body)
    switch (target.pathname) {
      case '/get_login_info': return ok({ user_id: 200 })
      case '/get_msg':
        assert.equal(params.message_id, -77)
        return ok({ message_type: 'private', message_id: -77, target_id: 200, time: Math.floor(at / 1000),
          sender: { user_id: 301 }, message: [{ type: 'file', data: {
            file_name: name, file_id: 'private-file', file_hash: 'abc123', file_size: bytes.length } }] })
      case '/get_private_file_url':
        assert.deepEqual(params, { user_id: 301, file_id: 'private-file', file_hash: 'abc123' })
        return ok({ url: 'http://27.44.121.237/asn.com/qqdownloadftnv5?ver=2&rkey=abc' })
      default: assert.fail(`意外请求 ${target.pathname}`)
    }
  })
  const { provider } = createLiveChatProvider({
    account: () => account, active: () => true, endpoint: () => ({ httpUrl: 'https://gateway.test' }),
    runtime: {
      access: { canRead: target => target === chatId && canRead },
      feed: { read: (target, opts = {}) => target === chatId ? [direct].filter(record =>
        (!opts.mids || opts.mids.has(record.mid)) && (opts.fromAt == null || opts.fromAt === record.at)) : [] },
    },
  })
  const f = fixture({ file: join(dir, 'agent.json'), workspaces: [{ id: 'default', title: 'default-workspace', path: cwd }],
    fileProvider: { readMessages: provider.readMessages, readPrivateFile: provider.readPrivateFile } })
  t.after(() => f.agent.close())
  const submit = action => f.message('用 DSH 读取私聊文件', {
    action, ...(action === 'continue' ? { jobId: 'job-1' } : {}), task: '读取作业内容', sourceFile: { chatId, mid: direct.mid, name },
  })
  async function waitFor(check) {
    for (let attempt = 0; attempt < 200 && !check(); attempt += 1) await setTimeout(5)
    assert.ok(check())
  }
  await submit('start')
  await waitFor(() => f.runs.length === 1)
  const [job] = f.agent.snapshot().jobs
  const [input] = job.dsh.inputFiles
  assert.equal(input.chatId, chatId)
  const original = join(dir, 'jobs', job.storageId, input.id)
  assert.deepEqual(readFileSync(original), bytes)
  assert.ok(f.submitted[0].text.includes(`qq-inputs/${job.storageId}/${input.id.slice('inputs/'.length)}`))
  assert.match(f.submitted[0].text, /QQ 私聊文件已下载/)
  f.runs[0].resolve({ state: 'done', text: '已读取' })
  await setImmediate()
  await f.agent.idle()

  await submit('continue')
  await waitFor(() => f.runs.length === 2)
  assert.equal(downloads, 1)
  f.runs[1].resolve({ state: 'done', text: '已重新读取' })
  await setImmediate()
  await f.agent.idle()

  canRead = false
  await submit('continue')
  await waitFor(() => f.agent.snapshot().jobs[0].dsh.phase === 'failed')
  assert.match(f.agent.snapshot().jobs[0].dsh.result, /找不到唯一可读的私聊文件消息/)
  assert.equal(f.submitted.length, 2)
  assert.equal(downloads, 1)
})

test('DSH 普通追问复用 QQ 回复订阅，原生审批可以由主人在 QQ 提交', async t => {
  const f = fixture()
  t.after(() => f.agent.close())
  await f.message('让 DSH 查一下项目文档', { action: 'start', task: '查一下项目文档' })
  assert.equal(f.submitted.length, 1)
  assert.equal(f.agent.snapshot().subscriptions.length, 0)
  const answers = f.question({ sessionId: 'dsh-1', questions: [{ id: 'scope', question: '看哪份文档？' }] })
  await setImmediate()
  const question = f.sent.at(-1)
  assert.match(question.text, /看哪份文档/)
  assert.equal(f.agent.snapshot().jobs[0].dsh.phase, 'question')
  await f.message('让 DSH 在 QQ Agent 检查另一个目录', { action: 'start', task: '检查另一个目录', workspace: 'QQ Agent' })
  assert.deepEqual(f.created[1], { cwd: process.cwd(), workspaceId: 'w1' })
  const second = f.question({ sessionId: 'dsh-2', questions: [{ id: 'folder', question: '检查哪个目录？' }] })
  await setImmediate()
  const answer = { id: 'scope', selected: [], custom: '开发指南' }
  const args = { action: 'answer', jobId: 'job-1', answers: [answer] }
  await f.message('开发指南', args)
  assert.equal(f.agent.snapshot().jobs[0].dsh.phase, 'question')
  await f.message('开发指南', args, { replyTo: 'another-message' })
  assert.equal(f.agent.snapshot().jobs[0].dsh.phase, 'question')
  await f.message('开发指南', args, { replyTo: question.mid })
  assert.deepEqual(await answers, [answer])
  const folder = { id: 'folder', selected: [], custom: 'src' }
  await f.message('job-2 检查 src', { action: 'answer', jobId: 'job-2', answers: [folder] })
  assert.deepEqual(await second, [folder])
  assert.equal(f.submitted.length, 2)
  let fullGrants = 0
  f.approval('dsh-1', true)
  const approve = f.approvalRequest({ sessionId: 'dsh-1', toolName: 'shell', grantFull: () => { fullGrants += 1; return true } })
  await setImmediate()
  const approval = f.sent.at(-1)
  assert.deepEqual(approval.target, { kind: 'private', chatId: 'private:100' })
  assert.match(approval.text, /仅批准本次操作/)
  assert.match(approval.text, /引用本消息回复「允许完整权限」/)
  const subscriptionCount = f.agent.snapshot().subscriptions.length
  const reject = f.approvalRequest({ sessionId: 'dsh-2', toolName: 'shell' })
  await setImmediate()
  const other = f.sent.at(-1)
  assert.doesNotMatch(other.text, /允许完整权限/)
  await f.message('允许')
  assert.match(f.sent.at(-1).text, /引用对应/)
  await f.message('允许完整权限', undefined, { uid: '301', replyTo: approval.mid })
  await f.message('允许完整权限', undefined, { replyTo: 'old-approval' })
  await f.message('允许完整权限')
  assert.equal(fullGrants, 0)
  await f.message('拒绝', undefined, { replyTo: other.mid })
  assert.equal(await reject, 'reject')
  f.approval('dsh-2', false)
  await f.message('允许完整权限', undefined, { replyTo: approval.mid })
  assert.equal(await approve, 'once')
  assert.equal(fullGrants, 1)
  assert.equal(f.agent.snapshot().subscriptions.length, subscriptionCount)
  assert.equal(f.agent.snapshot().jobs[0].dsh.phase, 'approval')
  f.approval('dsh-1', false)
  assert.equal(f.agent.snapshot().jobs[0].dsh.phase, 'running')

  const once = f.approvalRequest({ sessionId: 'dsh-1', toolName: 'shell', grantFull: () => { fullGrants += 1; return true } })
  await setImmediate()
  await f.message('允许')
  assert.equal(await once, 'once')
  assert.equal(fullGrants, 1)
  f.approval('dsh-1', false)

  const controller = new AbortController()
  const aborted = f.approvalRequest({ sessionId: 'dsh-1', toolName: 'shell', signal: controller.signal })
  await setImmediate()
  controller.abort()
  assert.equal(await aborted, 'desktop')
  f.approval('dsh-1', false)

  assert.equal(f.question({ sessionId: 'dsh-2', questions: [{ id: 'review', question: '请审阅', intent: 'review' }] }), undefined)
  await setImmediate()
  assert.match(f.sent.at(-1).text, /桌面端确认/)
  assert.doesNotMatch(f.sent.at(-1).text, /完整权限/)
  f.say('开发指南已核对。')
  f.say('另一个目录已核对。')
  f.runs[0].resolve({ state: 'done', text: '已查看开发指南' })
  f.runs[1].resolve({ state: 'done', text: '已检查目录' })
  await setImmediate()
  await f.agent.idle()
  assert.ok(f.sent.some(message => message.text === '开发指南已核对。'))
  assert.ok(f.requests.some(messages => messages.some(message => message.role === 'tool' &&
    message.content[0].text.includes('已查看开发指南'))))
})

test('默认工作区缺失时返回明确错误，且不会改用唯一的其他工作区', async t => {
  const f = fixture({ workspaces: [{ id: 'qq', title: 'QQ Agent', path: tmpdir() }] })
  t.after(() => f.agent.close())
  await f.message('汇总天气并生成 md', { action: 'start', task: '汇总天气并生成 md' })
  assert.match(toolResult(f.requests.at(-1), 'call-0').error, /默认工作区 default-workspace 不可用/)
  assert.equal(f.created.length, 0)
  assert.equal(f.sent.length, 0)
  assert.equal(f.agent.snapshot().jobs.length, 0)
})

test('历史待选目录任务可用原任务号在默认工作区继续', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-dsh-old-workspace-'))
  const file = join(dir, 'agent.json')
  const oldTasks = ['天气汇总', '项目报告']
  writeFileSync(file, JSON.stringify({ lastOnlineAt: Date.now(), schedulers: [],
    jobs: oldTasks.map((name, index) => ({ id: `job-${index + 1}`, name, description: name, abstract: '',
      state: 'needs_info', toolExecutionResults: [], createdAt: 1, updatedAt: 1,
      dsh: { phase: 'workspace', ownerUin: '100', botUin: '200', pendingTask: name,
        question: { questions: [], subscriptionId: `sub-${index + 1}` } } })),
    subscriptions: oldTasks.map((title, index) => ({ id: `sub-${index + 1}`, title, jobId: `job-${index + 1}`,
      scope: [{ kind: 'private', chatId: 'private:100', senders: ['100'] }], trigger: { type: 'reply', mid: `old-${index}` },
      triggerAction: '', once: true, status: 'active', triggeredCount: 0, createdAt: 1, lastTriggeredAt: null })),
  }))
  const f = fixture({ file })
  t.after(() => { f.agent.close(); rmSync(dir, { recursive: true, force: true }) })
  await f.agent.idle()
  assert.equal(f.created.length, 0)
  await f.message('默认工作区')
  assert.match(f.sent.at(-1).text, /job-1.*job-2/)
  assert.equal(f.submitted.length, 0)
  await f.message('继续 job-1')
  assert.match(f.submitted[0].text, /天气汇总/)
  assert.equal(f.agent.snapshot().jobs[1].dsh.phase, 'workspace')
  await f.message('继续之前的项目报告 job-2', { action: 'continue', jobId: 'job-2' })
  assert.match(f.submitted[1].text, /项目报告/)
  assert.deepEqual(f.created.map(location => location.workspaceId), ['w1', 'w1'])
  assert.equal(f.agent.snapshot().jobs.length, 2)
  assert.deepEqual(f.agent.snapshot().subscriptions.map(sub => sub.status), ['ended', 'ended'])
})

test('重启后用原请求等 DSH 结果，失败也返回原工具调用', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-dsh-resume-'))
  const file = join(dir, 'agent.json')
  const first = fixture({ file })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await first.message('帮我审核项目文档', { action: 'start', task: '审核项目文档' })
  const requestId = first.submitted[0].requestId
  first.agent.close()

  const restored = fixture({ file })
  try {
    await restored.agent.idle()
    assert.equal(restored.requests.length, 0)
    assert.equal(restored.submitted.length, 0)
    assert.deepEqual(restored.runs[0].turn, { requestId })
    const release = restored.holdReply()
    restored.runs[0].resolve({ state: 'failed', text: '找不到文档' })
    await setImmediate()
    const result = toolResult(restored.requests[0], 'call-0')
    assert.equal(result.state, 'failed')
    assert.equal(result.text, '找不到文档')
    assert.equal(restored.agent.snapshot().jobs[0].state, 'running')
    restored.agent.close()
    release()
    await restored.agent.idle()

    const next = fixture({ file, replies: [{ text: '文档审核中断了。', toolCalls: [] }] })
    try {
      await next.agent.idle()
      assert.equal(next.runs.length, 0)
      assert.equal(next.submitted.length, 0)
      assert.deepEqual(toolResult(next.requests[0], 'call-0'), result)
      assert.equal(next.sent.at(-1).text, '文档审核中断了。')
      assert.equal(next.agent.snapshot().jobs[0].toolExecutionResults.length, 1)
    } finally {
      next.agent.close()
    }
  } finally {
    restored.agent.close()
  }
})

test('重启后查原 DSH 会话结果，未提交的旧 QQ 唤醒不会启动 DSH', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-dsh-restart-'))
  const file = join(dir, 'agent.json')
  writeFileSync(file, JSON.stringify({
    jobs: [{ id: 'job-1', name: '审核项目文档', state: 'running', toolExecutionResults: [], createdAt: 1, updatedAt: 1,
      dsh: { ownerUin: '100', botUin: '200', phase: 'running', sessionId: 'persisted', turn: { requestId: 'qq-luma-original' } } }],
    subscriptions: [], schedulers: [], pending: [{ started: false, wake: { kind: 'master', subscriptionIds: [], rec: {
      kind: 'private', chatId: 'private:100', src: 'live', uid: '100', text: '让 DSH 跑测试', at: 1, mid: 'old',
    } } }], seen: [],
  }))
  const f = fixture({ file })
  t.after(() => { f.agent.close(); rmSync(dir, { recursive: true, force: true }) })
  await f.agent.idle()
  assert.equal(f.hasTool, false)
  assert.equal(f.submitted.length, 0)
  assert.equal(f.runs[0].sessionId, 'persisted')
  assert.deepEqual(f.runs[0].turn, { requestId: 'qq-luma-original' })
  f.runs[0].resolve({ state: 'done', text: '恢复原结果' })
  await setImmediate()
  assert.match(f.sent.at(-1).text, /恢复原结果/)
})

test('DSH 明确交付的工作区文件按任务归档，原文件再编辑也能读到归档版本', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-job-files-'))
  const cwd = join(dir, 'workspace')
  mkdirSync(cwd)
  const source = join(cwd, '报告.md')
  const outside = join(dir, '范围之外.txt')
  writeFileSync(source, '本轮已完成的报告')
  writeFileSync(outside, '其他文件')
  const file = join(dir, 'agent.json')
  const f = fixture({ file, workspaces: [{ id: 'w1', title: 'default-workspace', path: cwd }] })
  let restarted
  t.after(() => { restarted?.agent.close(); f.agent.close(); rmSync(dir, { recursive: true, force: true }) })

  await f.message('用 DSH 在 QQ Agent 工作区生成报告', { action: 'start', task: '生成可交付的报告', workspace: 'w1' })
  assert.match(f.submitted[0].text, /present/)
  f.runs[0].resolve({ state: 'done', text: '报告已完成', presentedFiles: [source, source, outside] })
  const deadline = Date.now() + 2000
  while (f.agent.snapshot().jobs[0]?.dsh.phase !== 'done' && Date.now() < deadline) await setTimeout(5)
  await f.agent.idle()

  const [job] = JSON.parse(readFileSync(file, 'utf8')).jobs
  assert.equal(job.dsh.phase, 'done')
  assert.equal(job.dsh.artifacts.length, 1)
  writeFileSync(source, '原文件的后续修改')
  assert.equal(readFileSync(join(dir, 'jobs', job.storageId, job.dsh.artifacts[0]), 'utf8'), '本轮已完成的报告')
  const result = JSON.parse(f.requests.at(-1).find(message => message.role === 'tool').content[0].text)
  assert.deepEqual(result.artifacts, [`jobs/${job.storageId}/${job.dsh.artifacts[0]}`])
  assert.deepEqual(result.skippedArtifacts, ['范围之外.txt'])

  f.calls({ id: 'finish', name: 'job', args: { id: job.id, state: 'done', abstract: '报告已交付' } })
  await f.message('报告任务完成了')
  const endedAt = f.agent.snapshot().jobs[0].endedAt
  f.agent.close()
  const delivered = []
  restarted = fixture({ file, now: () => endedAt + 3 * 86_400_000, async sendOwnerFile(owner, file, alive) {
    assert.equal(alive(), true)
    delivered.push({ owner, text: readFileSync(file.path, 'utf8') })
  } })
  await restarted.agent.idle()
  assert.deepEqual(restarted.agent.snapshot().jobs, [])
  restarted.calls(
    { id: 'find', name: 'queryHistory', args: { keyword: '报告' } },
    { id: 'list', name: 'dshSession', args: { action: 'files', jobId: job.id } },
    { id: 'resend', name: 'dshSession', args: { action: 'sendFile', jobId: job.id } },
  )
  await restarted.message('重发之前的报告', undefined, { mid: 'msg-resend-after-archive' })
  assert.equal(toolResult(restarted.requests.at(-1), 'find').records[0].fileCount, 1)
  assert.equal(toolResult(restarted.requests.at(-1), 'list').files[0].name, '报告.md')
  assert.equal(toolResult(restarted.requests.at(-1), 'resend').sent, true)
  assert.deepEqual(delivered, [{ owner: '100', text: '本轮已完成的报告' }])
})

test('持续交付文件自动发布续跑后的版本，发送最新内容并保留历史归档', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-current-file-'))
  const cwd = join(dir, 'workspace')
  mkdirSync(cwd)
  const source = join(cwd, '作业清单.md')
  const original = '旧'.repeat(73) + 'AB'
  const latest = '新'.repeat(269)
  assert.equal(Buffer.byteLength(original), 221)
  assert.equal(Buffer.byteLength(latest), 807)
  writeFileSync(source, original)
  const uploads = []
  const file = join(dir, 'agent.json')
  const f = fixture({ file, workspaces: [{ id: 'w1', title: 'default-workspace', path: cwd }],
    async sendOwnerFile(owner, file, alive) {
      assert.equal(owner, '100')
      assert.equal(alive(), true)
      uploads.push({ id: file.id, text: readFileSync(file.path, 'utf8') })
    },
  })
  t.after(() => { f.agent.close(); rmSync(dir, { recursive: true, force: true }) })
  const settle = async (index, result) => {
    f.runs[index].resolve(result)
    const deadline = Date.now() + 3000
    while (['running', 'submitting'].includes(f.agent.snapshot().jobs[0].dsh.phase) && Date.now() < deadline) await setTimeout(5)
    await f.agent.idle()
  }
  const tool = async (id, args) => {
    f.calls({ id, name: 'dshSession', args: { jobId: 'job-1', ...args } })
    await f.message(id)
    return toolResult(f.requests.at(-1), id)
  }

  await f.message('创建作业清单', { action: 'start', task: '创建清单' })
  await settle(0, { state: 'done', text: '初版已创建', presentedFiles: [source] })
  const history = f.agent.snapshot().jobs[0].dsh.artifacts[0]
  const binding = await tool('绑定作业清单', { action: 'bindCurrentFile', workspaceFile: '作业清单.md' })
  assert.equal(binding.currentFile.status, 'ready')
  assert.equal((await tool('路径越界', { action: 'bindCurrentFile', workspaceFile: '../agent.json' })).ok, false)

  f.calls({ id: 'setup', name: 'subscription', args: { title: '有作业就更新', jobId: 'job-1', dshContinue: true,
    scope: [{ kind: 'group', chatId: 'group:300' }], trigger: { type: 'keyword', keywords: ['作业'] }, triggerAction: '更新作业清单.md' } })
  await f.message('启用作业续跑')
  await f.group('3001', '新作业 P12')
  assert.equal(f.agent.snapshot().jobs[0].dsh.currentFile.status, 'updating')
  assert.match((await tool('更新中发送', { action: 'sendCurrentFile' })).error, /正在更新/)
  assert.deepEqual(uploads, [])

  writeFileSync(source, latest)
  await settle(1, { state: 'done', text: '已记录 P12' })
  const sent = await tool('发送最新版', { action: 'sendCurrentFile' })
  assert.equal(sent.bytes, 807)
  assert.equal(sent.text, latest)
  assert.notEqual(sent.file.id, binding.currentFile.artifactId)
  assert.deepEqual(uploads.at(-1), { id: sent.file.id, text: latest })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).jobs[0].dsh.currentFile, sent.currentFile)
  const versionCount = f.agent.snapshot().jobs[0].dsh.artifacts.length
  await f.group('3002', '作业重发 P12')
  await settle(2, { state: 'done', text: '文件没有变化' })
  assert.equal(f.agent.snapshot().jobs[0].dsh.currentFile.artifactId, sent.file.id)
  assert.equal(f.agent.snapshot().jobs[0].dsh.artifacts.length, versionCount)

  await f.group('3003', '新作业 P13')
  rmSync(source)
  await settle(3, { state: 'done', text: '已更新清单' })
  assert.equal(f.agent.snapshot().jobs[0].dsh.currentFile.status, 'unpublished')
  assert.match(f.sent.at(-1).text, /最新版发布失败/)
  assert.match((await tool('发布失败后发送', { action: 'sendCurrentFile' })).error, /尚未发布/)
  assert.equal(uploads.length, 1)
  assert.equal((await tool('按原编号重发旧版', { action: 'sendFile', file: history })).sent, true)
  assert.deepEqual(uploads.at(-1), { id: history, text: original })
})

test('从群图读取作业、交给 DSH 生成并私聊发送归档 Word，上传失败可重发', async t => {
  // 最小的 Word 文档，包含 [Content_Types].xml、_rels/.rels 和 word/document.xml。
  const word = Buffer.from('UEsDBBQAAAAIAAAAIVx0JJxTuwAAAD4BAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbJWQuQ7CMAyGX6XKiqgRAwNquwArMPACVuq2EbkUuxxvT8o1sDHa//FZrk73SFzcnPVcq0EkrgFYD+SQyxDJZ6ULyaHkMfUQUZ+xJ1guFivQwQt5mcvUoZpqSx2OVordLa/ZBF+rRJZVsXkZJ1atMEZrNErW4eLbH8r8TShz8unhwUSeZYOCpjpcKCXTUnHEJHt0uQ6uIbXQBj26jCgn41+80HVG0zc/tcUUNDEb3ztbfhWHxn/ugOfbmgdQSwMEFAAAAAgAAAAhXGF7L0OJAAAA8gAAAAsAAABfcmVscy8ucmVsc43POw4CIRAG4KsQDrCzWlgYoLLZ1ngBAsMjLo8MGPX2UlisxsJy5p98f0accdU9ltxCrI090pqb5KH3egRoJmDSbSoV80hcoaT7GMlD1eaqPcJ+ng9AW4MrsTXZYiWnxe44uzwr/mMX56LBUzG3hLn/qPi6GLImj13yeyEL9r2eBstBCfh4Ub0AUEsDBBQAAAAIAAAAIVzCgGVReQAAAKEAAAARAAAAd29yZC9kb2N1bWVudC54bWxFzjEOwjAMBdCrVD0ArhgYopCZa4TGtBW1HdlBgduTlIHlWf7Wl+yrSzK/CLkMb9rZXL2OaynZAdi8IkU7SUZut4coxdJWXaCKpqwyo9nGC+1wnqYLUNx4DL66u6RPn7mjnRJuQthqzyGyVVQPPezqYT78FeH/VPgCUEsBAhQAFAAAAAgAAAAhXHQknFO7AAAAPgEAABMAAAAAAAAAAAAAAIABAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAAUAAAACAAAACFcYXsvQ4kAAADyAAAACwAAAAAAAAAAAAAAgAHsAAAAX3JlbHMvLnJlbHNQSwECFAAUAAAACAAAACFcwoBlUXkAAAChAAAAEQAAAAAAAAAAAAAAgAGeAQAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAMAAwC5AAAARgIAAAAA', 'base64')
  for (const scenario of ['sent', 'failed', 'unknown']) {
    const label = { sent: '归档后自动回传', failed: '上传失败后从归档重发', unknown: '上传期间重启时避免自动重复发送' }[scenario]
    await t.test(label, async t => {
      const dir = mkdtempSync(join(tmpdir(), 'luma-homework-word-'))
      const stateFile = join(dir, 'agent.json')
      const account = { botQQ: '200', userQQ: '100' }
      const ownerChatId = 'private:100'
      const chatId = 'group:3001'
      const image = { kind: 'group', chatId, src: 'live', at: 1795581180000, uid: '800', nick: '老师',
        mid: '-53', seq: 1, segs: ['image'], text: '[图片]', recalled: false }
      const uploads = []
      const requests = []
      const events = []
      const script = []
      let cwd
      let reviewText
      let releaseUpload
      const heldUpload = new Promise(resolve => { releaseUpload = resolve })
      const wordName = '课堂作业.docx'

      t.mock.method(globalThis, 'fetch', async (input, options) => {
        const url = new URL(input)
        if (url.hostname === 'multimedia.nt.qq.com.cn') return new Response(Buffer.from([0xff, 0xd8, 0xff, 1]))
        assert.equal(url.hostname, 'gateway.test')
        const params = JSON.parse(options.body)
        const ok = data => Response.json({ status: 'ok', retcode: 0, data })
        switch (url.pathname) {
          case '/get_login_info': return ok({ user_id: 200 })
          case '/get_msg':
            assert.equal(params.message_id, -53)
            return ok({ group_id: 3001, user_id: 800, message_type: 'group', message_id: -53,
              message: [{ type: 'image', data: { url: 'https://multimedia.nt.qq.com.cn/homework' } }] })
          case '/send_private_msg': return ok({ message_id: 1 })
          case '/upload_private_file': {
            uploads.push(params)
            assert.equal(params.user_id, 100)
            assert.equal(params.name, wordName)
            assert.match(new URL(params.file).pathname, /\/jobs\/[^/]+\/artifacts\//)
            assert.deepEqual(readFileSync(new URL(params.file)), word)
            if (scenario === 'failed' && uploads.length === 1) return Response.json({ status: 'failed', retcode: 100 })
            if (scenario === 'unknown' && uploads.length === 1) await heldUpload
            return ok(null)
          }
          default: assert.fail(`意外请求 ${url.pathname}`)
        }
      })
      const { provider } = createLiveChatProvider({
        account: () => account, active: () => true, endpoint: () => ({ httpUrl: 'https://gateway.test' }),
        runtime: {
          access: { ownerChatId: () => ownerChatId, list: () => [{ chatId, read: true }], canRead: () => true,
            canWrite: target => target === ownerChatId },
          feed: { read: target => target === chatId ? [image] : [], append() {} },
        },
      })
      const defaultWorkspace = join(dir, 'default-workspace')
      mkdirSync(defaultWorkspace)
      const registry = { list: () => [
        { id: 'qq', title: 'QQ Agent', path: dir },
        { id: 'default', title: 'default-workspace', path: defaultWorkspace },
      ] }
      const controller = {
        async create(location) {
          assert.deepEqual(location, { workspaceId: 'default' })
          cwd = defaultWorkspace
          return { sessionId: 'dsh-word' }
        },
        async prompt(request) {
          reviewText = request.content[0].text
          const file = join(cwd, wordName)
          writeFileSync(file, word)
          events.push({ type: 'turn/start', data: { turn: 1 } },
            { type: 'user/message', data: { source: { rpcId: request.requestId } } },
            { type: 'deliverables/presented', data: { turn: 1, files: [{ path: file }] } },
            { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '作业完成' }] } } },
            { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
          return { accepted: true }
        },
        async inspect() { return { events } },
      }
      const llm = createHostLlm({
        getModel: () => ({ currentSelection: () => ({ provider: 'test', model: 'test' }) }),
        getAttachments: () => ({ imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 4096 },
          async saveImage({ data, mediaType }) { return { attachmentId: 'photo', mediaType, bytes: data.length, width: 1, height: 1 } } }),
        getLlm: () => ({
          async resolveModelInfo() { return { inputModalities: ['text', 'image'] } },
          async *stream({ system, messages }) {
            if (system.startsWith('你只提取图片')) {
              yield { type: 'text-delta', text: '[{"index":1,"text":"计算 17×23，并写出步骤","description":"课堂作业"}]' }
              return
            }
            requests.push(messages)
            const next = script.shift()
            if (next) yield { type: 'tool-call-delta', index: 0, id: next.id, name: next.name, argumentsDelta: JSON.stringify(next.args) }
          },
        }),
      })
      const open = () => createAgentLoop({ provider, llm: () => llm, stateFile, dshSessions: createDshSessions({
        get: name => ({ sessionController: controller, workspaceRegistry: registry })[name], on: () => () => {},
      }) })
      let agent = open()
      t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }) })
      let seen = 0
      async function ownerSays(text) {
        agent.handle({ kind: 'private', chatId: ownerChatId, src: 'live', uid: '100', nick: '主人',
          mid: `owner-${++seen}`, at: Date.now(), segs: ['text'], recalled: false, text })
        await agent.idle()
      }

      script.push({ id: 'locate', name: 'queryMessages', args: { chatId, imagesOnly: true } },
        { id: 'image', name: 'readMessageImages', args: { chatId, mid: image.mid } },
        { id: 'dsh', name: 'dshSession', args: { action: 'start', deliverWord: true,
          sourceImage: { chatId, mid: image.mid }, task: '完成截图中的课堂作业' } })
      await ownerSays('看课程群刚才的作业，做成 Word 发我')
      const deadline = Date.now() + 2000
      if (scenario === 'unknown') {
        while (uploads.length === 0 && Date.now() < deadline) await setTimeout(5)
        assert.equal(uploads.length, 1)
        assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).jobs[0].dsh.wordDelivery.status, 'sending')
        agent.close()
        agent = open()
        releaseUpload()
      }
      while (agent.snapshot().jobs[0]?.dsh.phase !== 'done' && Date.now() < deadline) await setTimeout(5)
      await agent.idle()
      const [job] = agent.snapshot().jobs
      assert.equal(job.dsh.phase, 'done')
      assert.equal(job.dsh.location.cwd, defaultWorkspace)
      assert.match(reviewText, /计算 17×23，并写出步骤/)
      assert.match(reviewText, /\.docx.*present/)
      assert.equal(job.dsh.wordDelivery.status, scenario)
      assert.equal(job.state, scenario === 'sent' ? 'done' : 'needs_info')
      assert.equal(uploads.length, 1)
      assert.equal(toolResult(requests.at(-1), 'dsh').wordDelivery.status, job.dsh.wordDelivery.status)
      assert.match(readFileSync(join(dir, 'jobs', job.storageId, 'images.json'), 'utf8'), /group:3001/)
      writeFileSync(join(cwd, wordName), '工作区原稿已更改')

      agent.close()
      agent = open()
      await agent.idle()
      assert.equal(uploads.length, 1)
      script.push({ id: 'files', name: 'dshSession', args: { action: 'files', jobId: job.id } })
      await ownerSays('查看这个任务的归档')
      const [file] = toolResult(requests.at(-1), 'files').files
      assert.deepEqual(file, { id: job.dsh.artifacts[0], name: wordName, bytes: word.length })

      script.push({ id: 'invalid', name: 'dshSession', args: { action: 'sendFile', jobId: job.id, file: '../agent.json' } })
      await ownerSays('重发作业文档')
      assert.equal(toolResult(requests.at(-1), 'invalid').ok, false)
      assert.equal(uploads.length, 1)
      script.push({ id: 'resend', name: 'dshSession', args: { action: 'sendFile', jobId: job.id, file: file.id } })
      await ownerSays('把归档的课堂作业发我')
      assert.equal(toolResult(requests.at(-1), 'resend').sent, true)
      assert.equal(uploads.length, 2)
      assert.equal(agent.snapshot().jobs[0].dsh.wordDelivery.status, 'sent')
    })
  }
})

test('DSH 宿主适配器只读取当前委派轮次，别的桌面轮次不被取消或桥接', async () => {
  const listeners = new Map()
  const events = []
  let stops = 0
  const agent = {
    id: 'session-1', status: 'running', inbox: { nextStep: [], nextTurn: [] },
    session: { snapshotEvents: () => events }, whenIdle: async () => {}, cancel: () => { stops += 1 },
  }
  const req = { requestId: 'qq-luma-test' }
  const presetChanges = []
  const services = { agents: { get: () => agent }, sessionController: {
    create: async () => ({ sessionId: agent.id }), inspect: async () => ({ events }),
    prompt: async () => ({ accepted: true }),
  }, permissionPresets: {
    resolve: name => ({ sandbox: name, approval: 'never' }),
    set: (session, name) => presetChanges.push({ session, name }),
  } }
  const port = createDshSessions({ get: key => services[key], on(name, callback) {
    listeners.set(name, callback)
    return () => listeners.delete(name)
  } })
  let approvals = 0
  assert.equal(port.available(), true)
  const offEvent = port.onApproval(() => { approvals += 1 })
  const offQuestion = port.onQuestion(async () => [{ id: 'x', selected: [] }])
  agent.status = 'idle'
  await port.submit(agent.id, req.requestId, 'task', new AbortController().signal)
  agent.status = 'running'
  events.push({ type: 'turn/start', data: { turn: 1 } })
  const source = { kind: 'user', rpcId: req.requestId }
  listeners.get('agent/inbox/claimed')({ agent, message: { source }, turn: 1 })
  events.push({ type: 'user/message', data: { source } })
  listeners.get('session/event')({ id: agent.id, ...agent.session }, { type: 'approval/asked', data: {} })
  assert.equal(approvals, 1)
  let grantFull
  let full = false
  const nativeApproval = { agent, toolName: 'shell' }
  const offApprovalRequest = port.onApprovalRequest(async request => {
    grantFull = request.grantFull
    if (full) assert.equal(grantFull(), true)
    return 'once'
  })
  assert.equal(await listeners.get('approval/request')(nativeApproval, () => 'desktop'), 'allowed-once')
  assert.deepEqual(presetChanges, [])
  assert.equal(grantFull(), false)
  full = true
  assert.equal(await listeners.get('approval/request')(nativeApproval, () => 'desktop'), 'allowed-once')
  assert.deepEqual(presetChanges, [{ session: agent.session, name: 'danger-full-access' }])
  const nativeQuestion = { agent, questions: [{ id: 'x', question: 'hello' }] }
  assert.deepEqual(await listeners.get('user-questions/request')(nativeQuestion, () => 'desktop'), { answers: [{ id: 'x', selected: [] }] })
  assert.equal(port.stop(agent.id, req), true)
  events.push({ type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '已完成委派任务' }] } } })
  events.push({ type: 'deliverables/presented', data: { turn: 1, files: [{ path: 'this-turn.md' }] } })
  events.push({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  events.push({ type: 'turn/start', data: { turn: 2 } })
  const desktop = { kind: 'user', rpcId: 'desktop' }
  listeners.get('agent/inbox/claimed')({ agent, message: { source: desktop }, turn: 2 })
  events.push({ type: 'user/message', data: { source: desktop } })
  events.push({ type: 'deliverables/presented', data: { turn: 2, files: [{ path: 'desktop.md' }] } })
  assert.equal(port.stop(agent.id, req), false)
  assert.equal(stops, 1)
  assert.equal(listeners.get('user-questions/request')(nativeQuestion, () => 'desktop'), 'desktop')
  assert.equal(listeners.get('approval/request')(nativeApproval, () => 'desktop'), 'desktop')
  assert.equal(grantFull(), false)
  assert.deepEqual(await port.result(agent.id, req), { state: 'done', text: '已完成委派任务', presentedFiles: ['this-turn.md'] })
  offQuestion()
  offApprovalRequest()
  offEvent()
  assert.equal(listeners.size, 0)
})

test('新版 DSH 宿主创建会话并通过 sessionQuery 回读指定轮次', async () => {
  const sessionId = 'new-session'
  const requestId = 'qq-luma-new'
  const signal = new AbortController().signal
  let disposed = false
  const services = { sessionController: {
    async create(location) {
      assert.deepEqual(location, { workspaceId: 'workspace-1' })
      return { sessionId }
    },
    async prompt(request, abortSignal) {
      assert.equal(abortSignal, signal)
      assert.deepEqual(request, { sessionId, requestId, mode: 'followup', content: [{ type: 'text', text: '测试' }] })
      return { accepted: true }
    },
  } }
  const port = createDshSessions({ get: key => services[key] })
  assert.equal(port.available(), false)
  services.sessionQuery = {
    async observeSession(id, options) {
      assert.equal(id, sessionId)
      assert.deepEqual(options, { projectionMode: 'none' })
      return {
        get events() {
          assert.equal(disposed, false)
          return [
            { type: 'turn/start', data: { turn: 1 } },
            { type: 'user/message', data: { source: { rpcId: requestId } } },
            { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '测试完成' }] } } },
            { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
          ]
        },
        [Symbol.dispose]() { disposed = true },
      }
    },
  }
  assert.equal(port.available(), true)
  assert.equal(await port.create({ workspaceId: 'workspace-1' }), sessionId)
  await port.submit(sessionId, requestId, '测试', signal)
  assert.deepEqual(await port.result(sessionId, { requestId }), { state: 'done', text: '测试完成' })
  assert.equal(disposed, true)
})

test('暂停保留 DSH 正在等待的原问题，恢复后用同一任务回答', async t => {
  const f = fixture()
  t.after(() => f.agent.close())
  await f.message('查项目文档', { action: 'start', task: '查项目文档' })
  const answers = f.question({ sessionId: 'dsh-1', questions: [{ id: 'doc', question: '看哪份？' }] })
  await setImmediate()
  const question = f.sent.at(-1)
  const job = structuredClone(f.agent.snapshot().jobs[0])
  const answer = { id: 'doc', selected: [], custom: '开发指南' }
  f.agent.setEnabled(false)
  await f.message('开发指南', { action: 'answer', jobId: job.id, answers: [answer] }, { replyTo: question.mid })
  assert.deepEqual(f.agent.snapshot().jobs[0], job)
  f.agent.setEnabled(true)
  await f.agent.idle()
  assert.deepEqual(await answers, [answer])
  assert.equal(f.submitted.length, 1)
})
