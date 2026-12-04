// qq-agent-loop 的 S1 回放测试。
//
// 用 mock-qq 当 QQ 世界、用脚本化假 LlmClient 当模型，逐条回放 S1.md 的三段：
//   1. 主人说「测试群里有新消息就告诉我」→ 建 job(needs_info) + ask 提问 + 更新摘要
//   2. 主人回「是」→ AI 判定 reply 订阅命中 → triggerSubscription → 建 keyword 订阅 → job 转 running
//   3. 群成员说「明天下午不上课」→ 程序机械命中 keyword 订阅 → 发消息通知主人 → 更新摘要
//
// 跑法：node --test src/qq-agent-loop/test/*.test.mjs（源码用 esbuild 打成临时 ESM 后 import）

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'qq-agent-loop-test-'))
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

function reminderJob(id, at) {
  return { id, name: '提醒', state: 'running', description: '', abstract: '', toolExecutionResults: [], createdAt: at, updatedAt: at }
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

test('单条和合并唤醒按会话读取超出最近消息窗口的引用原文', async () => {
  const [{ runWake }, { createStore }, { createFeedRuntime }, { createLiveChatProvider }] = await Promise.all([
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'),
    loadModule('qq-msg-store/runtime'), loadModule('onebot/chat-provider'),
  ])
  const account = { botQQ: '9999', userQQ: '10000' }
  const now = () => 1795677796000
  const dataDir = mkdtempSync(join(tmpdir(), 'qq-agent-quote-test-'))
  const runtime = createFeedRuntime({ dataDir, ownerUin: account.userQQ, selfUin: account.botQQ, now, fetch: async () => [] })
  try {
    const { provider } = createLiveChatProvider({ runtime, account: () => account, active: () => true, endpoint: () => ({}) })
    const chatId = `private:${account.userQQ}`
    const rec = { v: 1, chatId, kind: 'private', mid: '151169165', seq: 26843, at: now(),
      uid: account.userQQ, nick: '主人', role: '', text: '写一个md文档', segs: ['reply', 'text'],
      atBot: false, replyTo: '604108342', recalled: false, src: 'live', bf: null }
    const quoted = { ...rec, mid: rec.replyTo, seq: 49170, at: now() - 90000,
      uid: account.botQQ, nick: '蓝色大肥鱼', text: '【悬赏群近 7 天清单】\n第一条悬赏', segs: ['text'], replyTo: null }
    const missing = { ...rec, mid: '151169166', text: '另一个也整理一下', replyTo: '999' }
    runtime.feed.append([quoted, { ...quoted, chatId: 'private:8000', mid: '999', text: '其他会话内容' },
      ...Array.from({ length: 8 }, (_, i) => ({ ...rec, mid: `filler-${i}`, text: '后续消息', at: quoted.at + i + 1 })),
      rec, missing])
    await runtime.feed.flush()

    let prompt
    const options = { provider, store: createStore(now), now, alive: () => true, log() {},
      llm: () => ({ async chat({ messages }) {
        prompt = messages[0].content[0].text
        return say('')
      } }),
    }
    const master = { kind: 'master', rec, subscriptionIds: [] }
    await runWake(options, master)
    const quote = { mid: quoted.mid, nick: quoted.nick, uid: quoted.uid, text: quoted.text }
    assert.ok(prompt.includes(`引用消息：${JSON.stringify(quote)}`))
    assert.doesNotMatch(prompt.split('# 本次待处理消息')[0], /悬赏群近 7 天清单/)

    const judge = message => ({ kind: 'judge', rec: message, subscriptionIds: ['sub-1'] })
    for (const wake of [
      { ...master, followups: [{ rec: missing, subscriptionIds: [] }] },
      { kind: 'batch', rec, items: [judge(rec), judge(missing)] },
    ]) {
      await runWake(options, wake)
      const items = prompt.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
      assert.deepEqual(items.map(item => [item.rec.mid, item.quotedMessage]), [
        [rec.mid, quote], [missing.mid, { mid: missing.replyTo, status: '原文未找到' }],
      ])
      assert.doesNotMatch(prompt, /其他会话内容/)
    }

    assert.equal(runtime.feed.markRecalled(chatId, quoted.mid), true)
    await runWake(options, master)
    assert.match(prompt, /原消息已撤回/)
    assert.doesNotMatch(prompt, /第一条悬赏/)
  } finally {
    await runtime.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('复杂任务先发方案并等待主人确认，改方案后旧回复不能启动任务', async () => {
  const [{ runWake }, { createStore }, { createMockQQ }] = await Promise.all([
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'), loadModule('mock-qq/index'),
  ])
  const now = () => 1795677796000
  const { provider } = createMockQQ(now)
  const store = createStore(now)
  const ownerChatId = `private:${provider.ownerUin}`
  const target = { kind: 'private', chatId: ownerChatId }
  const group = { kind: 'group', chatId: 'group:30001' }
  const rec = { chatId: ownerChatId, kind: 'private', uid: provider.ownerUin, src: 'live',
    nick: '主人', at: now(), mid: 'request', recalled: false }
  const plan = (text) => call('ask', { jobId: 'job-1', target, text, confirmPlan: true })
  const decide = (id, planDecision) => call('triggerSubscription', { id, planDecision })
  const send = call('sendMessage', { target: group, text: '群公告已发布' })
  const reply = (...toolCalls) => ({ text: '', toolCalls })
  let submitted = 0
  const dsh = call('dshSession', { action: 'start', task: '处理项目资料', jobId: 'job-1' })
  async function run(text, script, subscriptionIds = [], replyTo = null) {
    const llm = scriptedLlm(script)
    assert.equal(await runWake({ provider, store, now, alive: () => true, log() {}, llm: () => llm.client,
      dshTool: async () => { submitted += 1; return { jobId: 'job-1', returns: { ok: true } } },
    }, { kind: 'master', rec: { ...rec, text, replyTo }, subscriptionIds }), true)
    assert.equal(llm.remaining(), 0)
  }
  const ownerTexts = () => provider.readMessages(ownerChatId).map(message => message.text)
  const groupTexts = () => provider.readMessages(group.chatId).map(message => message.text)
  const first = '我先核对各群，再逐个发送公告。按这个方案开始吗？'
  const revised = '先整理三份草稿给你审核。按这个方案开始吗？'

  await run('帮我给多个群分发公告', [reply(call('job', { name: '分发公告', description: '给多个群分发公告', state: 'needs_info' }),
    send, dsh, plan(first), send)])
  const job = store.job('job-1')
  const [original] = store.subscriptions()
  assert.equal(job.state, 'needs_info')
  assert.equal(original.trigger.planConfirmation, 'pending')
  assert.equal(ownerTexts().at(-1), first)
  assert.equal(groupTexts().includes('群公告已发布'), false)
  assert.equal(submitted, 0)

  await run('收到', [say('')], [original.id])
  await run('开始吧', [reply(decide(original.id, 'approve'), dsh), say('')], [original.id], 'other-message')
  assert.equal(job.state, 'needs_info')
  assert.equal(submitted, 0)

  const description = '给多个群分发公告，先写草稿，发群前由主人审核'
  await run('先写草稿，发群前我看一下', [reply(decide(original.id, 'revise'),
    call('job', { id: job.id, description }), dsh, plan(revised))], [original.id])
  assert.equal(job.description, description)
  const replacement = store.subscriptions().at(-1)
  assert.equal(original.status, 'ended')
  assert.equal(replacement.trigger.planConfirmation, 'pending')
  assert.equal(ownerTexts().at(-1), revised)
  assert.equal(submitted, 0)
  await run('开始吧', [reply(decide(replacement.id, 'approve'), dsh), say('')], [replacement.id], original.trigger.mid)
  assert.equal(submitted, 0)

  await run('按新方案开始', [reply(decide(replacement.id, 'approve'), dsh), say('')], [replacement.id])
  assert.equal(job.state, 'running')
  assert.equal(job.description, description)
  assert.equal(replacement.status, 'ended')
  assert.equal(submitted, 1)

  await run('还有一处需要调整', [reply(plan('核对附件和发送范围。按这个方案开始吗？'))])
  const final = store.subscriptions().at(-1)
  await run('取消这次任务', [reply(decide(final.id, 'cancel'), dsh), say('')], [final.id])
  assert.equal(job.state, 'stopped')
  assert.equal(final.status, 'ended')
  assert.equal(submitted, 1)
})

test('订阅判定按需查消息，当前订阅命中前无法重复发送旧交付物或修改任务', async () => {
  const [{ runWake }, { createStore }, { createMockQQ }] = await Promise.all([
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'), loadModule('mock-qq/index'),
  ])
  const now = () => 1795677796000
  const mock = createMockQQ(now)
  const store = createStore(now)
  const ownerChatId = 'private:10000'
  const chatId = 'group:30001'
  const target = { kind: 'private', chatId: ownerChatId }
  const job = store.createJob({ name: '悬赏提醒' })
  const watch = (chatId, kind) => store.createSubscription({
    title: '留意代课需求', jobId: job.id, scope: [{ kind, chatId, senders: null }],
    trigger: { type: 'semantic', instruction: '有人求代课时命中' }, once: false, triggerAction: '通知主人',
  })
  const sub = watch(chatId, 'group')
  const otherSub = watch(ownerChatId, 'private')
  const ownerRequest = mock.send(ownerChatId, '10000', '写一个md文档')
  for (let i = 0; i < 10; i++) mock.send(ownerChatId, '10000', '别的消息')
  const rec = mock.send(chatId, '20001', '可代ppt')
  const judge = { kind: 'judge', rec, subscriptionIds: [sub.id] }
  const sendOld = call('sendMessage', { target, text: '悬赏群近7天清单.md 的文字版' }, 'duplicate')
  const changeJob = call('job', { id: job.id, abstract: '旧文档已重发' })
  const trigger = id => call('triggerSubscription', { id })
  const options = { provider: mock.provider, store, now, alive: () => true, log() {} }
  const sends = () => mock.provider.readMessages(ownerChatId).filter(row => row.uid === mock.provider.selfUin)

  for (const wake of [judge, { kind: 'batch', rec, items: [judge] }]) {
    let round = 0
    await runWake({ ...options, llm: () => ({ async chat({ messages, tools }) {
      assert.match(messages[0].content[0].text, /可代ppt/)
      assert.doesNotMatch(messages[0].content[0].text, /写一个md文档|别的消息/)
      assert.deepEqual(tools.map(tool => tool.name), ['queryContacts', 'queryMessages', 'queryJobs', 'triggerSubscription'])
      if (++round === 1) return { text: '', toolCalls: [
        trigger(otherSub.id), sendOld, changeJob,
        call('queryMessages', { chatId: ownerChatId, keyword: ownerRequest.text, limit: 1 }),
      ] }
      const results = messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content[0].text))
      assert.deepEqual(results.map(result => result.ok), [false, false, false, true])
      assert.equal(results[3].messages[0].text, ownerRequest.text)
      return say('')
    } }) }, wake)
    assert.equal(round, 2)
  }
  assert.equal(sends().length, 0)
  assert.equal(store.job(job.id).abstract, '')
  assert.equal(store.subscription(otherSub.id).triggeredCount, 0)

  const hit = mock.send(chatId, '20001', '求代周五下午体育课')
  const notice = '悬赏提醒已命中'
  let resume
  await runWake({ ...options, maxRounds: 1, afterTools: saved => { resume = saved },
    llm: () => scriptedLlm([{ text: '', toolCalls: [trigger(sub.id)] }]).client,
  }, { ...judge, rec: hit })
  assert.equal(store.subscription(sub.id).triggeredCount, 1)
  assert.deepEqual(resume.matchedSubscriptionIds, [sub.id])
  const { matchedSubscriptionIds: _, ...legacyResume } = resume
  for (const saved of [resume, legacyResume]) await runWake({ ...options, resume: saved, llm: () => ({ async chat({ messages, tools }) {
    assert.ok(tools.some(tool => tool.name === 'sendMessage'))
    return messages.some(message => message.role === 'tool' && message.toolCallId === 'notify') ? say('') :
      { text: '', toolCalls: [call('sendMessage', { target, text: notice }, 'notify')] }
  } }) }, { ...judge, rec: hit })
  assert.deepEqual(sends().map(row => row.text), [notice, notice])

  const { buildUserPrompt } = await loadModule('qq-agent-loop/prompt')
  const prompt = wake => buildUserPrompt({ ...options, now: now(), wake })
  const privatePrompt = prompt({ kind: 'master', rec: ownerRequest, subscriptionIds: [] })
  assert.match(privatePrompt, /别的消息/)
  assert.doesNotMatch(privatePrompt, /可代ppt|求代周五下午体育课/)
  const scheduledPrompt = prompt({ kind: 'scheduler', schedulerId: 'sch-1', jobId: null, triggerAction: '按时检查' })
  assert.doesNotMatch(scheduledPrompt, /当前会话的最近消息|可代ppt|别的消息/)
})

test('buildUserPrompt 独立标注会话的读权限和写权限', async () => {
  const [{ buildUserPrompt }, { createStore }] = await Promise.all([
    loadModule('qq-agent-loop/prompt'), loadModule('qq-agent-loop/store'),
  ])
  const now = () => 1795677796000
  const provider = {
    ownerUin: '100', selfUin: '200',
    listContacts: () => [
      { kind: 'group', chatId: 'group:1', name: '通知群', uin: null, memberCount: 40, ownerIn: true },
      { kind: 'group', chatId: 'group:2', name: '闲聊群', uin: null, memberCount: 8, ownerIn: false },
    ],
    readMessages: () => [],
  }
  const wake = { kind: 'scheduler', schedulerId: 'sch-1', jobId: null, triggerAction: '检查群消息' }
  const build = (permissions = {}) => buildUserPrompt({ provider, store: createStore(now), wake, now: now(), ...permissions })
  const canRead = chatId => chatId === 'group:1'
  const canWrite = chatId => chatId === 'group:2'
  const prompt = build({ canRead, canWrite })
  assert.match(prompt, /group:1 · 群聊 · 40 人 · 主人在群 · 可读 · 不可发：通知群/)
  assert.match(prompt, /group:2 · 群聊 · 8 人 · 不可读 · 可发：闲聊群/)
  assert.doesNotMatch(build({ canRead }), /可发/)
  assert.doesNotMatch(build({ canWrite }), /可读/)
  assert.doesNotMatch(build(), /可读|可发/)
})

test('会话列表在每次唤醒时把最新读写权限传给模型', async (t) => {
  const [{ createAgentLoop }, { createMockQQ }] = await Promise.all([
    loadModule('qq-agent-loop/index'), loadModule('mock-qq/index'),
  ])
  let clock = 1_700_000_000_000
  const now = () => clock
  const mock = createMockQQ(now)
  const prompts = []
  let readableGroup = 'group:30001'
  let writableGroup = 'group:30001'
  const agent = createAgentLoop({
    provider: mock.provider,
    now,
    log() {},
    canRead: chatId => chatId === 'private:10000' || chatId === readableGroup,
    canWrite: chatId => chatId === 'private:10000' || chatId === writableGroup,
    llm: () => ({ async chat({ messages }) {
      prompts.push(messages[0].content[0].text)
      return say('')
    } }),
  })
  t.after(() => agent.close())
  mock.setAgent(rec => agent.handle(rec))

  assert.ok(mock.send('private:10000', '10000', '哪些群可以发消息？'))
  await agent.idle()
  assert.match(prompts[0], /group:30001 · 群聊[^\n]* · 可读 · 可发：/)
  assert.match(prompts[0], /group:30002 · 群聊[^\n]* · 不可读 · 不可发：/)

  readableGroup = 'group:30002'
  writableGroup = 'group:30002'
  clock += 1_000
  assert.ok(mock.send('private:10000', '10000', '现在呢？'))
  await agent.idle()
  assert.match(prompts[1], /group:30001 · 群聊[^\n]* · 不可读 · 不可发：/)
  assert.match(prompts[1], /group:30002 · 群聊[^\n]* · 可读 · 可发：/)
})

test('同一次唤醒里重复发送相同内容只发一次', async () => {
  const [{ runWake }, { createStore }] = await Promise.all([loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store')])
  const now = () => 1795677796000
  const store = createStore(now)
  const job = store.createJob({ name: '每2分钟提醒，共三次' })
  const target = { kind: 'private', chatId: 'private:100' }
  const notice = '第1/3次提醒（每2分钟一次）'
  const sent = []
  const provider = { ownerUin: '100', selfUin: '200', listContacts: () => [], readMessages: () => [],
    async sendMessage(address, text) {
      sent.push({ address, text })
      return { ok: true, mid: `mid-${sent.length}` }
    },
  }
  // 复现线上：先发提醒，再更新任务进展，然后又发一遍同样的提醒
  const llm = scriptedLlm([
    { text: '', toolCalls: [call('sendMessage', { target, text: notice }, 'first')] },
    { text: '', toolCalls: [call('job', { id: job.id, abstract: '第1次已发出' })] },
    { text: '', toolCalls: [call('sendMessage', { target, text: notice }, 'repeat')] },
    { text: '', toolCalls: [call('sendMessage', { target, text: `${notice}（补充）` }, 'different')] },
    say(''),
  ])
  const completed = await runWake({ provider, store, now, maxRounds: 6, llm: () => llm.client, alive: () => true, log() {} },
    { kind: 'scheduler', schedulerId: 'sch-1', jobId: job.id,
      triggerAction: `给主人私聊 ${target.chatId} 发一条简短提醒：${notice}` })
  assert.equal(completed, true)
  assert.equal(llm.remaining(), 0)
  // 相同的第二条被跳过，不同内容仍然照常发送
  assert.deepEqual(sent, [{ address: target, text: notice }, { address: target, text: `${notice}（补充）` }])
  const repeats = job.toolExecutionResults.filter(result => result.name === 'sendMessage')
  assert.equal(repeats[1].returns.duplicate, true)
  assert.equal(repeats[1].returns.mid, 'mid-1')
})

test('批量取图合并上下文，达到工具预算后用最新结果作答', async () => {
  const [{ runWake }, { createStore }] = await Promise.all([loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store')])
  const now = () => 1795677796000
  const ownerChatId = 'private:100'
  const first = { chatId: 'group:30001', kind: 'group', uid: '301', mid: 'first', at: now(),
    recalled: false, segs: ['image'], text: '[图片]' }
  const second = { ...first, chatId: 'group:30002', mid: 'second' }
  const sent = []
  const requests = []
  let checkpoint = 0
  let firstVersion = 0
  const provider = { ownerUin: '100', selfUin: '200', listContacts: () => [],
    readMessages: chatId => [first, second, { ...first, mid: 'report', text: '课程设计报告模板' }]
      .filter(message => message.chatId === chatId),
    async sendMessage(target, text) { sent.push({ target, text }); return { ok: true, mid: 'sent' } },
    async readImages() { return [] },
  }
  const read = (record, refresh = false) => call('readMessageImages', { chatId: record.chatId, mid: record.mid, refresh },
    `read-${record.mid}-${refresh}`)
  const ids = blocks => blocks?.filter(block => block.type === 'image').map(block => block.attachment.attachmentId)
  const llm = {
    async prepareImages(sources) {
      return sources.map(({ record }) => ({ type: 'image', sourceIndex: 0, imageIndex: 1,
        attachment: { attachmentId: record === first ? `first-${++firstVersion}` : 'second' } }))
    },
    async chat(input) {
      requests.push(structuredClone({ tools: input.tools, messages: input.messages, imageContext: input.imageContext }))
      if (requests.length === 1) return { text: '', toolCalls: [read(first), read(second)] }
      if (requests.length === 2) return { text: '', toolCalls: [read(first, true),
        call('queryMessages', { chatId: first.chatId, keyword: '课程设计' })] }
      return say('找到了老师发的课程设计报告模板，还未读取正文。')
    },
  }
  const rec = { chatId: ownerChatId, kind: 'private', src: 'live', uid: '100', mid: 'owner', at: now(),
    text: '那个作业怎么做？', recalled: false, segs: ['text'] }
  const completed = await runWake({ provider, store: createStore(now), now, maxRounds: 2, llm: () => llm,
    alive: () => true, log() {}, checkpoint() { if (++checkpoint === 4) second.recalled = true },
  }, { kind: 'master', rec, subscriptionIds: [] })
  assert.equal(completed, false)
  assert.equal(requests.length, 3)
  assert.deepEqual(ids(requests[1].imageContext), ['first-1', 'second'])
  assert.deepEqual(ids(requests[2].imageContext), ['first-2'])
  assert.deepEqual(requests[2].tools, [])
  assert.match(requests[2].messages.at(-1).content[0].text, /课程设计报告模板/)
  assert.deepEqual(sent.map(item => item.text), ['找到了老师发的课程设计报告模板，还未读取正文。'])
})

test('主人私聊按进展延长轮数、提前收尾，恢复时沿用预算', async () => {
  const [{ runWake }, { createStore }] = await Promise.all([loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store')])
  const now = () => 1795677796000
  const rec = { chatId: 'private:100', kind: 'private', src: 'live', uid: '100', mid: 'owner', at: now(),
    text: '查一下课程设计的资料', recalled: false, segs: ['text'] }
  const wake = { kind: 'master', rec, subscriptionIds: [] }
  const budget = { softRounds: 6, hardRounds: 10, noProgressRounds: 2 }
  const chatId = 'group:30001'
  const history = ['课程设计报告模板', '专题地图作业要求', '成绩评分标准', '数据下载说明'].map((text, index) => ({
    chatId, mid: String(index + 1), at: now(), uid: '301', text, segs: ['text'], recalled: false,
  }))
  async function run(keywords, ownerRoundBudget, resume) {
    const stops = []
    const sent = []
    const remaining = [...keywords]
    let saved
    let finalCalls = 0
    const provider = { ownerUin: '100', selfUin: '200', listContacts: () => [],
      readMessages: target => target === chatId ? history : [],
      async sendMessage(target, text) {
        sent.push({ target, text })
        return { ok: true, mid: 'sent' }
      },
    }
    const result = await runWake({ provider, store: createStore(now), now, ownerRoundBudget, resume, alive: () => true,
      log(kind, text) { if (kind === 'stop') stops.push(text) },
      afterTools(state) { saved = state },
      llm: () => ({ async chat({ tools, messages }) {
        if (!tools.length) {
          finalCalls += 1
          assert.equal(messages.at(-1).role, 'tool')
          return say('这是目前找到的资料。')
        }
        assert.ok(remaining.length, '超出预期的工具预算')
        return { text: '', toolCalls: [call('queryMessages', { chatId, keyword: remaining.shift() }, `query-${remaining.length}`)] }
      } }),
    }, wake)
    assert.equal(result, false)
    assert.equal(remaining.length, 0)
    assert.equal(finalCalls, 1)
    assert.equal(sent.at(-1).text, '这是目前找到的资料。')
    return { stop: stops.at(-1), saved }
  }

  const hard = await run(['模板', '作业', '标准', '下载'], { ...budget, softRounds: 2, hardRounds: 4 })
  assert.match(hard.stop, /4 轮硬上限/)
  const soft = await run(['课程设计', '模板'], { ...budget, softRounds: 2 })
  assert.match(soft.stop, /2 轮软上限/)
  const stalled = await run(['课程设计', '报告', '不存在'], budget)
  assert.match(stalled.stop, /连续 2 轮没有新进展/)
  const restored = await run(['模板'], { ...budget, softRounds: 3, hardRounds: 3 }, soft.saved)
  assert.match(restored.stop, /3 轮硬上限/)
  const restoredStall = await run(['模板'], budget, soft.saved)
  assert.match(restoredStall.stop, /连续 2 轮没有新进展/)
})

test('工具参数错误反馈字段路径，允许一次预算内纠错并自动填写确认目标', async () => {
  const [{ runWake }, { createStore }] = await Promise.all([loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store')])
  const now = () => 1795677796000
  const target = { kind: 'private', chatId: 'private:100' }
  const wake = { kind: 'master', rec: { ...target, src: 'live', uid: '100', mid: 'owner', at: now(),
    text: '处理课程资料', recalled: false, segs: ['text'] }, subscriptionIds: [] }
  const store = createStore(now)
  const job = store.createJob({ name: '课程资料' })
  const sent = []
  const logs = []
  const results = []
  const provider = { ownerUin: '100', selfUin: '200', listContacts: () => [], readMessages: () => [],
    async sendMessage(address, text) { sent.push({ address, text }); return { ok: true, mid: 'sent' } },
  }
  const args = { confirmPlan: true, jobId: job.id, text: '先整理资料，再生成清单。'.repeat(30) }
  const options = { provider, store, now, alive: () => true,
    ownerRoundBudget: { softRounds: 1, hardRounds: 3, noProgressRounds: 1 },
    log: (kind, text) => logs.push({ kind, text }),
  }
  const invalid = [call('ask', { ...args, target: { ...target, chatId: '100' } }, 'bad-target'),
    call('subscription', { scope: [{ kind: 'private', chatId: 'private:200', senders: [200] }] }, 'bad-scope'),
    { ...call('queryJobs', {}, 'bad-json'), argsError: '不是有效的 JSON' }]
  const llm = { async chat({ messages }) {
    if (!results.length && messages.length === 1) return { text: '', toolCalls: invalid }
    results.push(...messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content[0].text)))
    return { text: '', toolCalls: [call('ask', args)] }
  } }
  assert.equal(await runWake({ ...options, llm: () => llm }, wake), true)
  assert.deepEqual(results.map(result => [result.code, result.field]), [
    ['INVALID_TOOL_ARGUMENTS', 'target.chatId'], ['INVALID_TOOL_ARGUMENTS', 'args.scope[0].senders[0]'],
    ['INVALID_TOOL_ARGUMENTS', 'args'],
  ])
  assert.match(results[0].error, /private:100/)
  assert.ok(logs.some(log => log.kind === 'tool' && log.text.startsWith('ask 失败：target.chatId')))
  assert.deepEqual(sent, [{ address: target, text: args.text }])
  assert.equal(store.subscriptions().length, 1)
  assert.equal(store.subscriptions()[0].trigger.planConfirmation, 'pending')

  const repeated = scriptedLlm([{ text: '', toolCalls: [invalid[0]] }, { text: '', toolCalls: [invalid[0]] }, say('无法确认。')])
  assert.equal(await runWake({ ...options, llm: () => repeated.client }, wake), false)
  assert.equal(repeated.remaining(), 0)
  const capped = scriptedLlm([{ text: '', toolCalls: [invalid[0]] }, say('无法确认。')])
  assert.equal(await runWake({ ...options, ownerRoundBudget: { ...options.ownerRoundBudget, hardRounds: 1 },
    llm: () => capped.client }, wake), false)
  assert.equal(capped.remaining(), 0)
})

test('工具日志按配置截断摘要，关闭截断后保留参数末尾', async () => {
  const [{ runWake }, { createStore }] = await Promise.all([loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store')])
  const now = () => 1795677796000
  const target = { kind: 'private', chatId: 'private:100' }
  const wake = { kind: 'master', rec: { ...target, src: 'live', uid: '100', mid: 'owner', at: now(),
    text: '检查日志', recalled: false, segs: ['text'] }, subscriptionIds: [] }
  const provider = { ownerUin: '100', selfUin: '200', listContacts: () => [], readMessages: () => [],
    async sendMessage() { return { ok: true, mid: 'sent' } },
  }
  const args = { text: '日志内容'.repeat(75), target }
  const invalid = { ...args, chatId: target.chatId }

  for (const toolLogMaxChars of [undefined, 250, 0]) {
    const logs = []
    const llm = scriptedLlm([{ text: '', toolCalls: [
      call('sendMessage', invalid, 'invalid'), call('sendMessage', args, 'valid'),
    ] }, say('')])
    await runWake({ provider, store: createStore(now), now, toolLogMaxChars, llm: () => llm.client,
      alive: () => true, log: (kind, text) => { if (kind === 'tool') logs.push(text) } }, wake)

    const maxChars = toolLogMaxChars ?? 200
    const serialized = JSON.stringify(invalid)
    const expected = maxChars ? `${serialized.slice(0, maxChars)}…` : serialized
    assert.equal(logs[0].split(' | 参数 ')[1], expected)
    assert.equal(logs[1].endsWith('…'), maxChars > 0)
    if (maxChars === 0) assert.match(logs[1], / → .*"ok":true/)
  }
})

test('主人私聊达到轮数上限时收到任务和最近的工具失败原因', async () => {
  const [{ runWake }, { createStore }] = await Promise.all([loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store')])
  const now = () => 1700000000000
  const store = createStore(now)
  const job = store.createJob({ name: '天气汇总' })
  const sent = []
  const logs = []
  const target = { kind: 'private', chatId: 'private:100' }
  const provider = { ownerUin: '100', selfUin: '200', listContacts: () => [], readMessages: () => [],
    async sendMessage(address, text) {
      sent.push({ address, text })
      return { ok: true, mid: 'ok' }
    },
  }
  const llm = scriptedLlm([
    { text: '', toolCalls: [call('dshSession', { action: 'start', jobId: job.id, task: '汇总天气' })] },
    { text: '', toolCalls: [call('dshSession', { action: 'list' })] },
  ])
  const options = { provider, store, now, maxRounds: 2, llm: () => llm.client, alive: () => true,
    log: (kind, message) => logs.push({ kind, message }),
    async dshTool({ action }) {
      const returns = action === 'start'
        ? { ok: false, error: '请引用对应的工作区问题或指定任务编号 token=secret-value' }
        : { ok: true, jobs: [] }
      return { returns, jobId: null }
    },
  }
  const owner = { ...target, src: 'live', at: now(), nick: '主人', uid: '100', mid: '1', segs: ['text'], recalled: false,
    text: '默认工作区' }
  assert.equal(await runWake(options, { kind: 'master', rec: owner, subscriptionIds: [] }), false)
  assert.equal(llm.remaining(), 0)
  assert.deepEqual(sent, [{ address: target,
    text: '这次处理已达到 2 轮上限，后续步骤已暂停。\n关联任务「天气汇总」。\n最近一次工具失败：请引用对应的工作区问题或指定任务编号 token=***' }])
  assert.ok(logs.some(({ kind, message }) => kind === 'tool' &&
    message.includes('dshSession 失败：start job-1 请引用对应的工作区问题或指定任务编号 token=***')))

  const backgroundLlm = scriptedLlm([{ text: '', toolCalls: [call('queryJobs', {})] }])
  assert.equal(await runWake({ ...options, maxRounds: 1, llm: () => backgroundLlm.client },
    { kind: 'scheduler', schedulerId: 'sch-1', triggerAction: '后台检查', jobId: job.id }), false)
  assert.equal(sent.length, 1)
})

test('模型正文里的 DSML 工具调用不会作为普通回复或上限总结发出', async () => {
  const [{ runWake }, { createStore }, { createHostLlm }] = await Promise.all([
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'), loadModule('qq-agent-loop/llm'),
  ])
  const now = () => 1700000000000
  const chatId = 'private:100'
  const wake = { kind: 'master', rec: { chatId, kind: 'private', src: 'live', uid: '100', mid: '1', at: now(),
    text: '最早能查到哪天？', recalled: false, segs: ['text'] }, subscriptionIds: [] }
  const sent = []
  const requests = []
  let reads = 0
  const provider = { ownerUin: '100', selfUin: '200', listContacts: () => [],
    readMessages(target, limit) { if (limit === Infinity) reads += 1; return [] },
    async sendMessage(target, text) { sent.push(text); return { ok: true, mid: 'sent' } },
  }
  const llm = createHostLlm({
    getModel: () => ({ currentSelection: () => ({ provider: 'test', model: 'test' }) }),
    getLlm: () => ({ async *stream({ tools }) {
      requests.push(tools.length > 0)
      if (requests.length === 2) {
        yield { type: 'tool-call-delta', index: 0, id: 'lookup', name: 'queryMessages',
          argumentsDelta: JSON.stringify({ chatId, order: 'oldest', limit: 1 }) }
        return
      }
      yield { type: 'text-delta', text: '<｜｜DS' }
      yield { type: 'text-delta', text: `ML｜｜ calls>\n<｜｜DSML｜｜ invoke name="queryMessages">\n${chatId}` }
    } }),
  })
  const options = { provider, store: createStore(now), now, maxRounds: 1, llm: () => llm, alive: () => true, log() {} }
  await runWake(options, wake)
  await runWake(options, wake)
  assert.deepEqual(requests, [true, true, false])
  assert.equal(reads, 1)
  assert.deepEqual(sent, ['这次没有生成可用的答复，请再试一次。', '这次处理已达到 1 轮上限，后续步骤已暂停。'])
})

test('queryMessages 可直接查询最早一条已保存的私聊，默认仍取最近的记录', async () => {
  const [{ runWake }, { createStore }, { createMockQQ }] = await Promise.all([
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'), loadModule('mock-qq/index'),
  ])
  let at = Date.parse('2026-11-24T12:00:00+08:00')
  const now = () => at
  const mock = createMockQQ(now)
  const chatId = `private:${mock.provider.ownerUin}`
  const send = text => mock.send(chatId, mock.provider.ownerUin, text)
  const first = send('较早的消息')
  at += 60_000
  const second = send('测试关键词')
  at += 60_000
  const third = send('测试关键词')
  for (let i = 0; i < 205; i += 1) {
    at += 60_000
    send('近期消息')
  }
  at += 60_000
  const rec = send('我的私聊最早能查到哪天？')
  const queries = [
    { chatId, order: 'oldest', limit: 1 },
    { chatId, limit: 1 },
    { chatId, order: 'oldest', limit: 2, keyword: '测试关键词',
      fromTime: new Date(second.at).toISOString(), beforeTime: new Date(third.at).toISOString() },
  ]
  let results
  let rounds = 0
  const llm = { async chat({ system, messages }) {
    if (rounds++ === 0) {
      assert.match(system, /order: oldest、limit: 1/)
      return { text: '', toolCalls: queries.map((args, i) => call('queryMessages', args, `query-${i}`)) }
    }
    results = messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content[0].text))
    return say(`最早可查的记录是 ${results[0].messages[0].atLocal}。`)
  } }
  const options = { provider: mock.provider, store: createStore(now), now, llm: () => llm, alive: () => true, log() {} }
  assert.equal(await runWake(options, { kind: 'master', rec, subscriptionIds: [] }), true)
  assert.equal(rounds, 2)
  assert.deepEqual(results.map(result => result.messages.map(message => message.mid)), [[first.mid], [rec.mid], [second.mid]])
  assert.deepEqual(results.map(result => result.truncated), [true, true, undefined])
  assert.equal(mock.provider.readMessages(chatId, 1)[0].text, '最早可查的记录是 2026-11-24 12:00。')
})

test('S1 回放：建任务 → 等主人确认 → 订阅测试群 → 群里新消息通知主人', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')

  let clock = 1_700_000_000_000
  const mock = createMockQQ(() => clock)

  // 脚本按 S1 的三个唤醒顺序排好：每个唤醒以「没有工具调用」的那一轮收尾。
  const llm = scriptedLlm([
    // ── 唤醒 1：主人私聊 ──
    {
      text: '',
      toolCalls: [
        call(
          'job',
          {
            name: '盯测试群新消息',
            description: '主人要求：测试群里有新消息就告诉我',
            state: 'needs_info',
          },
          'call-job-1',
        ),
      ],
    },
    {
      text: '',
      toolCalls: [
        call(
          'ask',
          {
            jobId: 'job-1',
            target: { kind: 'private', chatId: 'private:10000' },
            text: '要通知您测试群的所有新消息吗？',
          },
          'call-ask-1',
        ),
      ],
    },
    {
      text: '',
      toolCalls: [
        call('job', { id: 'job-1', abstract: '已向主人确认是否通知全部新消息', state: 'needs_info' }, 'call-job-2'),
      ],
    },
    say('好的，等您确认。'),

    // ── 唤醒 2：主人回「是」（reply 订阅命中） ──
    { text: '', toolCalls: [call('triggerSubscription', { id: 'sub-1' }, 'call-trigger-1')] },
    {
      text: '',
      toolCalls: [
        call(
          'subscription',
          {
            title: '测试群任意新消息',
            jobId: 'job-1',
            scope: [{ kind: 'group', chatId: 'group:30001', senders: [] }],
            trigger: { type: 'keyword', keywords: [] },
            once: false,
            triggerAction: '把测试群的新消息通知主人',
          },
          'call-sub-2',
        ),
      ],
    },
    {
      text: '',
      toolCalls: [call('job', { id: 'job-1', abstract: '已订阅测试群任意消息', state: 'running' }, 'call-job-3')],
    },
    say('已经盯上了。'),

    // ── 唤醒 3：群成员发消息（keyword 机械命中） ──
    {
      text: '',
      toolCalls: [
        call(
          'sendMessage',
          { target: { kind: 'private', chatId: 'private:10000' }, text: '测试群有新消息：明天下午不上课' },
          'call-send-1',
        ),
      ],
    },
    {
      text: '',
      toolCalls: [call('job', { id: 'job-1', abstract: '已通知主人：明天下午不上课' }, 'call-job-4')],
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

  // ── 第一步：主人说需求 ──
  clock += 1_000
  assert.ok(mock.send('private:10000', '10000', '测试群里有新消息就告诉我'))
  await agent.idle()

  let snapshot = agent.snapshot()
  assert.equal(snapshot.jobs.length, 1)
  const job = snapshot.jobs[0]
  assert.equal(job.id, 'job-1')
  assert.equal(job.state, 'needs_info')
  assert.equal(snapshot.subscriptions.length, 1)
  const replySub = snapshot.subscriptions[0]
  assert.equal(replySub.id, 'sub-1')
  assert.equal(replySub.trigger.type, 'reply')
  assert.equal(replySub.status, 'active')
  assert.equal(replySub.once, true)
  // 提问落到了主人私聊（主人原话 + 机器人问题）；最后一轮的文字与 ask 重复，不再二次发送
  let ownerFeed = mock.provider.readMessages('private:10000')
  assert.equal(ownerFeed.length, 2)
  assert.equal(ownerFeed[1].uid, '88888')
  assert.match(ownerFeed[1].text, /要通知您测试群的所有新消息吗/)

  // ── 第二步：主人回「是」 ──
  clock += 1_000
  assert.ok(mock.send('private:10000', '10000', '是'))
  await agent.idle()

  snapshot = agent.snapshot()
  assert.equal(snapshot.jobs[0].state, 'running')
  assert.equal(snapshot.subscriptions.length, 2)
  const ended = snapshot.subscriptions.find((item) => item.id === 'sub-1')
  assert.equal(ended.status, 'ended')
  assert.equal(ended.triggeredCount, 1)
  const keywordSub = snapshot.subscriptions.find((item) => item.id === 'sub-2')
  assert.equal(keywordSub.status, 'active')
  assert.equal(keywordSub.trigger.type, 'keyword')
  assert.deepEqual(keywordSub.trigger.keywords, [])
  assert.equal(keywordSub.scope[0].chatId, 'group:30001')
  assert.equal(keywordSub.once, false)
  // 这一步没给主人发过工具消息，最后一轮的文字照常送达
  ownerFeed = mock.provider.readMessages('private:10000')
  assert.match(ownerFeed[ownerFeed.length - 1].text, /已经盯上了/)

  // ── 第三步：群成员发消息 ──
  clock += 1_000
  assert.ok(mock.send('group:30001', '20001', '明天下午不上课'))
  await agent.idle()

  snapshot = agent.snapshot()
  const firedSub = snapshot.subscriptions.find((item) => item.id === 'sub-2')
  assert.equal(firedSub.triggeredCount, 1)
  assert.equal(firedSub.status, 'active') // 长期订阅，触发后仍保留
  assert.match(snapshot.jobs[0].abstract, /明天下午不上课/)
  ownerFeed = mock.provider.readMessages('private:10000')
  const notice = ownerFeed[ownerFeed.length - 1]
  assert.equal(notice.uid, '88888')
  assert.match(notice.text, /明天下午不上课/)

  // 三个唤醒都跑完，脚本刚好用完
  assert.equal(llm.remaining(), 0)
  // 活动日志覆盖了三条主线的关键节点
  const kinds = snapshot.events.map((event) => event.kind)
  assert.ok(kinds.includes('wake'))
  assert.ok(kinds.includes('tool'))
  assert.ok(kinds.includes('stop'))
  agent.cancelForAccountChange()
  const cancelled = agent.snapshot()
  assert.equal(cancelled.jobs[0].state, 'stopped')
  assert.ok(cancelled.subscriptions.every((sub) => sub.status !== 'active'))
  assert.deepEqual(cancelled.jobs[0].toolExecutionResults, snapshot.jobs[0].toolExecutionResults)

})

test('订阅工具：按 id 查询、取消；取消后不再命中', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')

  let clock = 1_700_000_000_000
  const mock = createMockQQ(() => clock)
  const llm = scriptedLlm([
    {
      text: '',
      toolCalls: [
        call('job', { name: '盯群', state: 'running' }, 'call-job-1'),
        call(
          'subscription',
          {
            title: '群里提到上课',
            jobId: 'job-1',
            scope: [{ kind: 'group', chatId: 'group:30001', senders: [] }],
            trigger: { type: 'keyword', keywords: ['上课'] },
            triggerAction: '通知主人',
          },
          'call-sub-1',
        ),
        call('subscription', { id: 'sub-1' }, 'call-sub-2'),
        call('subscription', { id: 'sub-1', status: 'ended' }, 'call-sub-3'),
      ],
    },
    say(''),
  ])
  const agent = createAgentLoop({ provider: mock.provider, llm: () => llm.client, now: () => clock, log: () => {} })
  mock.setAgent((rec) => agent.handle(rec))

  clock += 1_000
  assert.ok(mock.send('private:10000', '10000', '盯着群'))
  await agent.idle()

  const snapshot = agent.snapshot()
  assert.equal(snapshot.subscriptions[0].status, 'ended')
  const results = snapshot.jobs[0].toolExecutionResults.filter((item) => item.name === 'subscription')
  assert.equal(results.length, 3)
  assert.equal(results[1].returns.subscription.id, 'sub-1')
  assert.deepEqual(results[2].returns, { ok: true, id: 'sub-1', status: 'ended' })

  // 取消后群消息不再唤醒（脚本已用完，真唤醒会抛错并留下 error 事件）
  const wakesBefore = agent.snapshot().events.filter((event) => event.kind === 'wake').length
  clock += 1_000
  assert.ok(mock.send('group:30001', '20001', '明天上课吗'))
  await agent.idle()
  assert.equal(agent.snapshot().events.filter((event) => event.kind === 'wake').length, wakesBefore)
  assert.equal(llm.remaining(), 0)
})

test('路由：机器人自己发的消息不唤醒；非主人私聊的无关消息也不唤醒', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')

  const mock = createMockQQ(() => 1_000)
  const llm = scriptedLlm([])
  const agent = createAgentLoop({ provider: mock.provider, llm: () => llm.client, now: () => 1_000, log: () => {} })
  mock.setAgent((rec) => agent.handle(rec))

  // 机器人自己发消息：mock 不回调 agent（与真实网关同口径）
  await mock.provider.sendMessage({ kind: 'private', chatId: 'private:10000' }, '我是机器人')
  await agent.idle()
  assert.equal(agent.snapshot().events.length, 0)

  // 没有订阅时，同学私聊不唤醒
  mock.send('private:20001', '20001', '在吗')
  await agent.idle()
  assert.equal(agent.snapshot().events.length, 1)
  assert.equal(agent.snapshot().events[0].kind, 'message')
  assert.equal(agent.snapshot().busy, false)
})

test('reset：清空任务 / 订阅 / 日志，旧唤醒不影响新状态', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')

  const mock = createMockQQ(() => 1_000)
  const llm = scriptedLlm([
    { text: '', toolCalls: [call('job', { name: '临时任务' }, 'call-job-1')] },
    say(''),
  ])
  const agent = createAgentLoop({ provider: mock.provider, llm: () => llm.client, now: () => 1_000, log: () => {} })
  mock.setAgent((rec) => agent.handle(rec))

  mock.send('private:10000', '10000', '建个任务')
  await agent.idle()
  assert.equal(agent.snapshot().jobs.length, 1)

  agent.reset()
  const snapshot = agent.snapshot()
  assert.equal(snapshot.jobs.length, 0)
  assert.equal(snapshot.subscriptions.length, 0)
  assert.equal(snapshot.busy, false)
})

test('createHostLlm：聚合流式文字与工具调用，finish 出错时抛错', async () => {
  const { createHostLlm } = await loadModule('qq-agent-loop/index')

  /** 造一个按脚本吐 chunk 的宿主 llm 服务。 */
  function hostService(chunks) {
    return {
      async *stream() {
        for (const chunk of chunks) yield chunk
      },
    }
  }

  /** 固定的默认模型选择。 */
  const model = { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) }

  // 正常：文字增量 + 两段工具调用增量（第二段缺 name 前的 id 由首段给出）
  let sent
  const client = createHostLlm({
    getLlm: () => ({
      async *stream(options) {
        sent = options
        const chunks = [
          { type: 'block-start' },
          { type: 'text-delta', index: 0, text: '我先' },
          { type: 'text-delta', index: 0, text: '看看。' },
          { type: 'tool-call-delta', index: 0, id: 'call-a', name: 'queryMessages', argumentsDelta: '{"chatId"' },
          { type: 'tool-call-delta', index: 0, argumentsDelta: ':"group:30001"}' },
          { type: 'finish', reason: { kind: 'tool-calls' } },
        ]
        for (const chunk of chunks) yield chunk
      },
    }),
    getModel: () => model,
  })
  const reply = await client.chat({
    system: 'sys',
    messages: [
      { role: 'user', content: [{ type: 'text', text: '看看测试群' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'call-a', name: 'queryMessages', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call-a', content: [{ type: 'text', text: '{"ok":true}' }] },
    ],
    tools: [],
  })
  assert.equal(reply.text, '我先看看。')
  assert.equal(reply.toolCalls.length, 1)
  assert.equal(reply.toolCalls[0].id, 'call-a')
  assert.equal(reply.toolCalls[0].name, 'queryMessages')
  assert.deepEqual(reply.toolCalls[0].args, { chatId: 'group:30001' })
  // 每条消息都必须带 id 与 source（宿主会读 assistant 的 source.replayState）
  for (const message of sent.messages) {
    assert.equal(typeof message.id, 'string')
    assert.ok(message.source)
  }
  assert.deepEqual(sent.messages[1].source, { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' })
  assert.deepEqual(sent.messages[2].source, { kind: 'tool', callId: 'call-a' })

  // 失败：宿主把 finish.reason 给成 { kind, failure }
  const failing = createHostLlm({
    getLlm: () =>
      hostService([{ type: 'finish', reason: { kind: 'error', failure: { code: 'HTTP', message: '网关 502' } } }]),
    getModel: () => model,
  })
  await assert.rejects(() => failing.chat({ system: 'sys', messages: [], tools: [] }), /网关 502/)
})

test('真实 QQ 提示词和联系人查询显示全部授权会话的名称，群成员查询仍要求读权限', async (t) => {
  const [{ createLiveChatProvider }, { runWake }, { createStore }] = await Promise.all([
    loadModule('onebot/chat-provider'), loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'),
  ])
  const ownerChat = 'private:8000'
  const entries = [
    { chatId: 'group:30001', read: true, write: false },
    { chatId: 'group:30002', read: true, write: true },
    { chatId: 'group:30003', read: false, write: true },
    { chatId: 'private:8001', read: false, write: true },
    { chatId: 'group:30004', read: false, write: false },
  ]
  const access = {
    ownerChatId: () => ownerChat,
    list: () => entries,
    canRead: chatId => chatId === ownerChat || entries.some(entry => entry.chatId === chatId && entry.read),
    canWrite: chatId => chatId === ownerChat || entries.some(entry => entry.chatId === chatId && entry.write),
  }
  const now = () => 1795677796000
  const account = { botQQ: '9999', userQQ: '8000' }
  const requests = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const path = new URL(input).pathname
    requests.push(path)
    const ok = data => Response.json({ status: 'ok', data })
    switch (path) {
      case '/get_login_info': return ok({ user_id: 9999 })
      case '/get_group_list': return ok([
        { group_id: 30001, group_name: '课程群' },
        { group_id: 30002, group_name: '讨论群' },
        { group_id: 30003, group_name: '通知群' },
        { group_id: 30004, group_name: '未授权群' },
      ])
      case '/get_friend_list': return ok([{ user_id: 8000, remark: '', nickname: '' }])
      case '/get_stranger_info':
        assert.equal(JSON.parse(options.body).user_id, 8001)
        return ok({ user_id: 8001, nickname: '私聊联系人' })
      default: assert.fail(path)
    }
  })
  const { provider } = createLiveChatProvider({
    runtime: { access, feed: { read(chatId) {
      assert.equal(chatId, ownerChat, '只允许从历史中读取主人的昵称')
      return [{ nick: '主人昵称' }]
    } } },
    account: () => account,
    active: () => true,
    endpoint: () => ({ httpUrl: 'https://gateway.test' }),
  })
  let prompt
  let results
  const llm = { async chat({ messages }) {
    if (messages.length === 1) {
      prompt = messages[0].content[0].text
      return { text: '', toolCalls: [
        call('queryContacts', {}, 'contacts-all'),
        call('queryContacts', { keyword: 'group:30003' }, 'contacts-id'),
        call('queryContacts', { chatId: 'group:30003' }, 'contacts-members'),
        call('queryContacts', { keyword: '通知群' }, 'contacts-name'),
      ] }
    }
    results = messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content[0].text))
    return say('')
  } }
  assert.equal(await runWake({ provider, store: createStore(now), now, alive: () => true, log() {}, llm: () => llm },
    { kind: 'scheduler', schedulerId: 'sch-1', jobId: null, triggerAction: '检查会话权限' }), true)
  assert.match(prompt, /private:8000 · 私聊 · 主人 · 可读 · 可发：主人昵称/)
  assert.match(prompt, /group:30001 · 群聊 · 可读 · 不可发：课程群/)
  assert.match(prompt, /group:30002 · 群聊 · 可读 · 可发：讨论群/)
  assert.match(prompt, /group:30003 · 群聊 · 不可读 · 可发：通知群/)
  assert.match(prompt, /private:8001 · 私聊 · 不可读 · 可发：私聊联系人/)
  assert.doesNotMatch(prompt, /group:30004|未授权群/)
  assert.deepEqual(results[0].chats.map(({ chatId, name, canRead, canWrite }) => [chatId, name, canRead, canWrite]), [
    [ownerChat, '主人昵称', true, true], ['group:30001', '课程群', true, false], ['group:30002', '讨论群', true, true],
    ['group:30003', '通知群', false, true], ['private:8001', '私聊联系人', false, true],
  ])
  assert.deepEqual(results[1].chats, [results[0].chats.find(contact => contact.chatId === 'group:30003')])
  assert.deepEqual(results[2], { ok: false, error: '会话未开启读权限，无法查看群成员：group:30003' })
  assert.deepEqual(results[3], results[1])
  assert.equal(requests.filter(path => path === '/get_group_list').length, 1)
  assert.deepEqual(provider.readMessages('private:8001'), [])
})

test('真实 QQ 网关的私聊和仅写群聊都收到转换后的纯文本', async (t) => {
  const { createLiveChatProvider } = await loadModule('onebot/chat-provider')
  const account = { botQQ: '9999', userQQ: '8000' }
  const sent = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const { pathname } = new URL(input)
    if (pathname === '/get_login_info') return Response.json({ status: 'ok', data: { user_id: 9999 } })
    sent.push([pathname, JSON.parse(options.body)])
    return Response.json({ status: 'ok', data: { message_id: 42 } })
  })
  const { provider } = createLiveChatProvider({
    account: () => account,
    endpoint: () => ({ httpUrl: 'https://gateway.test', httpToken: 'test-token' }),
    active: () => true,
    runtime: { access: { canRead: chatId => chatId === 'private:8000', canWrite: chatId => chatId !== 'group:30002' },
      feed: { append() {} } },
  })
  const markdown = [
    '## 任务进展', '', '- **已完成**，请看[详情](https://example.com/report_(v2))',
    '- `send_private_msg` 已验证', '1. 查看 file_name_v2.md',
    '> 原文', '```js', '  const value = "**原样**"', '```',
    '已有排版【提醒】 2 * 3 [CQ:at,qq=123]',
  ].join('\r\n')
  const plain = [
    '【任务进展】', '', '• 「已完成」，请看详情（https://example.com/report_(v2)）',
    '• send_private_msg 已验证', '1. 查看 file_name_v2.md',
    '│ 原文', '  const value = "**原样**"',
    '已有排版【提醒】 2 * 3 [CQ:at,qq=123]',
  ].join('\n')

  assert.deepEqual(await provider.sendMessage({ kind: 'private', chatId: 'private:8000' }, markdown), { ok: true, mid: '42' })
  await provider.sendMessage({ kind: 'group', chatId: 'group:30001' }, markdown)
  await assert.rejects(provider.sendMessage({ kind: 'group', chatId: 'group:30002' }, markdown), /未开启写权限/)
  assert.deepEqual(sent, [
    ['/send_private_msg', { user_id: 8000, message: plain, auto_escape: true }],
    ['/send_group_msg', { group_id: 30001, message: plain, auto_escape: true }],
  ])
})

test('QQ 私聊的已发送回复进入下一次唤醒历史，自发消息不唤醒', async (t) => {
  const [{ createLiveChatProvider }, { createFeedRuntime }, { runWake }, { createStore }] = await Promise.all([
    loadModule('onebot/chat-provider'), loadModule('qq-msg-store/runtime'),
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'),
  ])
  const account = { botQQ: '9999', userQQ: '8000' }
  const chatId = 'private:8000'
  const now = () => Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: 1795677796000 })
  const dataDir = mkdtempSync(join(tmpdir(), 'qq-agent-outgoing-'))
  let live
  const runtime = createFeedRuntime({ dataDir, ownerUin: account.userQQ, selfUin: account.botQQ,
    now, fetch: async () => [], dispatch: record => live.dispatch(record) })
  t.after(async () => {
    await runtime.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  let accepted = true
  let mid = 41
  t.mock.method(globalThis, 'fetch', async input => {
    const path = new URL(input).pathname
    if (path === '/get_login_info') return Response.json({ status: 'ok', data: { user_id: 9999 } })
    if (path === '/get_friend_list') return Response.json({ status: 'ok', data: [] })
    assert.equal(path, '/send_private_msg')
    return accepted ? Response.json({ status: 'ok', data: { message_id: ++mid } }) :
      Response.json({ status: 'failed', retcode: 100, message: '发送失败' })
  })
  live = createLiveChatProvider({ runtime, account: () => account, active: () => true,
    endpoint: () => ({ httpUrl: 'https://gateway.test' }) })
  const { provider } = live
  const incoming = []
  provider.onMessage(record => incoming.push(record))
  const event = (message_id, text) => ({ post_type: 'message', message_type: 'private', user_id: 8000,
    sender: { user_id: 8000, nickname: '主人昵称' }, message_id, time: now() / 1000, message: text })
  const store = createStore(now)
  const run = (rec, llm) => runWake({ provider, store, now, alive: () => true, log() {}, llm: () => llm },
    { kind: 'master', rec, subscriptionIds: [] })

  runtime.ingress.onEvent(event(1, '目前任务有哪些'))
  t.mock.timers.tick(1000)
  assert.equal(await run(incoming[0], scriptedLlm([say('## 目前任务\n- 悬赏群订阅')]).client), true)
  const [outgoing] = provider.readMessages(chatId).filter(record => record.uid === account.botQQ)
  assert.equal(outgoing.mid, '42')
  assert.equal(outgoing.text, '【目前任务】\n• 悬赏群订阅')
  runtime.ingress.onEvent({ ...event(42, outgoing.text), post_type: 'message_sent' })
  assert.equal(runtime.feed.appendIfAbsent([{ ...outgoing, src: 'backfill', bf: 'restart' }]), 0)
  assert.equal(incoming.length, 1)
  assert.equal(provider.listContacts()[0].name, '主人昵称')

  t.mock.timers.tick(1000)
  const request = '悬赏群的订阅不用告诉我详情'
  runtime.ingress.onEvent(event(2, request))
  let prompt
  assert.equal(await run(incoming[1], { async chat({ messages }) {
    prompt = messages[0].content[0].text
    return say('已调整悬赏群订阅。')
  } }), true)
  const [history, current] = prompt.split('# 本次待处理消息')
  assert.match(history, /目前任务有哪些[\s\S]+助手已发送: 【目前任务】/)
  assert.doesNotMatch(history, new RegExp(request))
  assert.ok(current.includes(`内容：${request}`))
  assert.equal(incoming.length, 2)

  accepted = false
  await assert.rejects(provider.sendMessage({ kind: 'private', chatId }, '未发送的内容'))
  assert.deepEqual(provider.readMessages(chatId).filter(record => record.uid === account.botQQ).map(record => record.mid), ['42', '43'])
})

test('合并的主人私聊通过真实 QQ 适配层取图，留住正文并降级失败的图片', async (t) => {
  const [{ createLiveChatProvider }, { toFeedRecord }, { createHostLlm }, { runWake }, { createStore }] = await Promise.all([
    loadModule('onebot/chat-provider'), loadModule('qq-msg-store/history'), loadModule('qq-agent-loop/llm'),
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'),
  ])
  const account = { botQQ: '9999', userQQ: '8000' }
  const chatId = `private:${account.userQQ}`
  const base = { message_type: 'private', user_id: 8000, time: 1700000000 }
  const photoMessage = { ...base, message_id: -53, message: [
    { type: 'image', data: { url: 'https://multimedia.nt.qq.com.cn/expired', file: 'a.jpg' } },
    { type: 'image', data: { url: 'https://127.0.0.1/private' } },
  ] }
  const records = [photoMessage, { ...base, message_id: -52, message: '图上写了什么？' }]
    .map(message => toFeedRecord(message, chatId, null))
  const fetches = []
  const replies = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    fetches.push(`${url.hostname}${url.pathname}`)
    const reply = data => Response.json({ status: 'ok', data })
    if (url.hostname === 'gateway.test') {
      assert.equal(options.headers.authorization, 'Bearer test-token')
      switch (url.pathname) {
        case '/get_login_info': return reply({ user_id: 9999 })
        case '/get_msg':
          assert.equal(JSON.parse(options.body).message_id, -53)
          return reply(photoMessage)
        case '/get_image':
          assert.equal(JSON.parse(options.body).file, 'a.jpg')
          return reply({ url: 'https://multimedia.nt.qq.com.cn/fresh' })
        case '/send_private_msg':
          replies.push(JSON.parse(options.body).message)
          return reply({ message_id: -51 })
      }
    }
    assert.equal(url.hostname, 'multimedia.nt.qq.com.cn')
    assert.equal(options.headers.authorization, undefined)
    assert.equal(options.redirect, 'error')
    if (url.pathname === '/expired') return new Response('', { status: 403 })
    return new Response(Buffer.from([0xff, 0xd8, 0xff, 1]))
  })
  const { provider } = createLiveChatProvider({
    account: () => account,
    endpoint: () => ({ httpUrl: 'https://gateway.test', httpToken: 'test-token' }),
    active: () => true,
    runtime: {
      access: { ownerChatId: () => chatId, list: () => [], canRead: () => true, canWrite: () => true },
      feed: { read: () => records, append() {} },
    },
  })
  const prompts = []
  let supportsImages = true
  let rejectsImages = false
  let saves = 0
  const llm = createHostLlm({
    getModel: () => ({ currentSelection: () => ({ provider: 'test', model: 'test' }) }),
    getLlm: () => ({
      async resolveModelInfo() { return { inputModalities: supportsImages ? ['text', 'image'] : ['text'] } },
      async *stream({ messages }) {
        prompts.push(messages[0].content)
        if (rejectsImages && messages[0].content.some(block => block.type === 'image')) {
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_CONTENT' } } }
        } else {
          yield { type: 'text-delta', text: '识图答复' }
        }
      },
    }),
    getAttachments: () => ({
      imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 4096 },
      async saveImage({ data, mediaType }) {
        saves++
        assert.equal(mediaType, 'image/jpeg')
        return { attachmentId: 'test-attachment', mediaType, bytes: data.length, width: 1, height: 1 }
      },
    }),
  })
  const options = { provider, llm: () => llm, store: createStore(Date.now), now: Date.now, alive: () => true, log() {} }
  const wake = { kind: 'master', rec: records[0], subscriptionIds: [], followups: [{ rec: records[1], subscriptionIds: [] }] }
  assert.equal(await runWake(options, wake), true)
  assert.match(prompts[0][0].text, /图上写了什么/)
  assert.match(prompts[0][1].text, /QQ 消息 -53的第 1 张图片/)
  assert.equal(prompts[0][2].attachment.attachmentId, 'test-attachment')
  assert.match(prompts[0][3].text, /第 2 张图片未能读取/)
  assert.ok(fetches.includes('gateway.test/get_image'))
  assert.ok(!fetches.some(url => url.startsWith('127.0.0.1')))

  supportsImages = false
  fetches.length = 0
  assert.equal(await runWake(options, wake), true)
  assert.match(prompts[1][1].text, /未启用图片输入/)
  assert.ok(!fetches.includes('gateway.test/get_msg'))
  assert.equal(saves, 1)

  supportsImages = true
  rejectsImages = true
  assert.equal(await runWake(options, wake), true)
  assert.equal(prompts[2][2].type, 'image')
  assert.match(prompts[3][1].text, /拒绝接收图片附件/)
  assert.equal(replies.length, 3)
})

test('主人可按群名和北京时间查询群图，原图进入工具调用后的模型请求', async (t) => {
  const [{ createLiveChatProvider }, { toFeedRecord }, { createHostLlm }, { runWake }, { createStore }] = await Promise.all([
    loadModule('onebot/chat-provider'), loadModule('qq-msg-store/history'), loadModule('qq-agent-loop/llm'),
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'),
  ])
  const account = { botQQ: '9999', userQQ: '8000' }
  const chatId = 'group:30001'
  const ownerChat = 'private:8000'
  const at = Date.parse('2026-11-25T12:33:15+08:00')
  const now = () => at + 3600_000
  const rawPhoto = { message_type: 'group', group_id: 30001, user_id: 20001, time: at / 1000, message_id: -53,
    message: [{ type: 'image', data: { url: 'https://multimedia.nt.qq.com.cn/homework' } }] }
  const photo = toFeedRecord(rawPhoto, chatId, null)
  const next = { ...photo, mid: '-54', at: at + 45_000 }
  const ownerRec = toFeedRecord({ message_id: 21, user_id: 8000, time: now() / 1000,
    message: '看一下测试群 12:33 那张图' }, ownerChat, null)
  const history = [photo, next, ...Array.from({ length: 55 }, (_, i) =>
    ({ ...next, mid: String(i + 100), at: next.at + i + 1, text: '后续讨论', segs: ['text'] })), ownerRec]
  const downloads = []
  const sent = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    const ok = data => Response.json({ status: 'ok', data })
    if (url.hostname === 'multimedia.nt.qq.com.cn') {
      downloads.push(url.pathname)
      return new Response(Buffer.from([0xff, 0xd8, 0xff, 1]))
    }
    assert.equal(url.hostname, 'gateway.test')
    switch (url.pathname) {
      case '/get_login_info': return ok({ user_id: 9999 })
      case '/get_group_list': return ok([{ group_id: 30001, group_name: '测试群' }, { group_id: 30002, group_name: '测试群' }])
      case '/get_msg':
        assert.equal(JSON.parse(options.body).message_id, -53)
        return ok({ ...rawPhoto, group_id: undefined })
      case '/send_private_msg':
        sent.push(JSON.parse(options.body).message)
        return ok({ message_id: 22 })
      default: assert.fail(url.pathname)
    }
  })
  let groupReadable = true
  const { provider } = createLiveChatProvider({
    account: () => account, endpoint: () => ({ httpUrl: 'https://gateway.test' }), active: () => true,
    runtime: {
      access: { ownerChatId: () => ownerChat, list: () => [{ chatId, read: groupReadable }],
        canRead: id => id === ownerChat || (id === chatId && groupReadable), canWrite: id => id === ownerChat },
      feed: {
        append() {},
        read(id, { fromAt = 0, toAt = Infinity, limit = Infinity } = {}) {
          return history.filter(row => row.chatId === id && row.at >= fromAt && row.at <= toAt).slice(-limit)
        },
      },
    },
  })
  const calls = [call('queryContacts', { keyword: '测试群' }),
    call('queryMessages', { chatId, fromTime: '2026-11-25T12:33:00+08:00', beforeTime: '2026-11-25T12:34:00+08:00', imagesOnly: true }),
    call('readMessageImages', { chatId, mid: '-53' })]
  const modelRequests = []
  const llm = createHostLlm({
    getModel: () => ({ currentSelection: () => ({ provider: 'test', model: 'test' }) }),
    getLlm: () => ({
      async resolveModelInfo() { return { inputModalities: ['text', 'image'] } },
      async *stream(input) {
        const step = modelRequests.push(input) - 1
        const request = calls[step]
        if (request) {
          yield { type: 'tool-call-delta', index: 0, id: request.id, name: request.name, argumentsDelta: JSON.stringify(request.args) }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        } else yield { type: 'text-delta', text: '图上是作业要求。' }
      },
    }),
    getAttachments: () => ({
      imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 4096 },
      async saveImage({ data, mediaType }) {
        return { attachmentId: 'homework', mediaType, bytes: data.length, width: 1, height: 1 }
      },
    }),
  })
  const options = { provider, llm: () => llm, store: createStore(now), now, alive: () => true, log() {} }
  const wake = { kind: 'master', rec: ownerRec, subscriptionIds: [] }
  assert.equal(await runWake(options, wake), true)
  const result = i => JSON.parse(modelRequests[i].messages.at(-1).content[0].text)
  assert.deepEqual(result(1).chats.map(row => [row.name, row.chatId]), [['测试群', chatId]])
  assert.deepEqual(result(2).messages.map(row => [row.mid, row.atLocal, row.imageCount]), [['-53', '2026-11-25 12:33', 1]])
  assert.equal(result(3).attached, 1)
  assert.equal(modelRequests[3].messages[0].content[2].attachment.attachmentId, 'homework')
  assert.deepEqual(downloads, ['/homework'])
  assert.deepEqual(sent, ['图上是作业要求。'])

  history[0] = { ...photo, src: 'backfill', bf: 'grant' }
  assert.equal((await provider.readImages(history[0], 1, 1024, 'ownerQuery')).length, 1)
  history[0] = { ...history[0], recalled: true }
  assert.deepEqual(await provider.readImages(history[0], 1, 1024, 'ownerQuery'), [])
  history[0] = photo
  groupReadable = false
  assert.deepEqual(await provider.readImages(photo, 1, 1024, 'ownerQuery'), [])

  let forbiddenResult
  const unsolicited = {
    async chat({ messages, tools, imageContext }) {
      assert.ok(!tools.some(tool => tool.name === 'readMessageImages'))
      assert.equal(imageContext, undefined)
      const prompt = messages[0].content[0].text
      assert.match(prompt, /本轮按消息记录执行订阅/)
      assert.match(prompt, /如果你需要，我可以查看图片内容。/)
      if (messages.length === 1) return { text: '', toolCalls: [calls[2]] }
      forbiddenResult = JSON.parse(messages.at(-1).content[0].text)
      return say('')
    },
  }
  groupReadable = true
  assert.equal(await runWake({ ...options, llm: () => unsolicited }, { kind: 'judge', rec: photo, subscriptionIds: [] }), true)
  assert.equal(forbiddenResult.ok, false)
  assert.deepEqual(downloads, ['/homework', '/homework'])
})

test('主人可读取他人私聊消息里的图片，原图进入模型请求', async (t) => {
  const [{ createLiveChatProvider }, { toFeedRecord }, { createHostLlm }, { runWake }, { createStore }] = await Promise.all([
    loadModule('onebot/chat-provider'), loadModule('qq-msg-store/history'), loadModule('qq-agent-loop/llm'),
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'),
  ])
  const account = { botQQ: '9999', userQQ: '8000' }
  const chatId = 'private:8100'
  const ownerChat = 'private:8000'
  const at = Date.parse('2026-11-27T15:40:00+08:00')
  const now = () => at + 60_000
  const rawPhoto = { message_type: 'private', user_id: 8100, time: at / 1000, message_id: -61,
    message: [{ type: 'image', data: { url: 'https://multimedia.nt.qq.com.cn/lx-photo' } }] }
  const photo = toFeedRecord(rawPhoto, chatId, null)
  const ownerRec = toFeedRecord({ message_id: 31, user_id: 8000, time: now() / 1000,
    message: 'lx 那张图是什么' }, ownerChat, null)
  const history = [photo, ownerRec]
  const downloads = []
  const sent = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    const ok = data => Response.json({ status: 'ok', data })
    if (url.hostname === 'multimedia.nt.qq.com.cn') {
      downloads.push(url.pathname)
      return new Response(Buffer.from([0xff, 0xd8, 0xff, 1]))
    }
    assert.equal(url.hostname, 'gateway.test')
    switch (url.pathname) {
      case '/get_login_info': return ok({ user_id: 9999 })
      case '/get_msg':
        assert.equal(JSON.parse(options.body).message_id, -61)
        return ok(rawPhoto)
      case '/send_private_msg':
        sent.push(JSON.parse(options.body).message)
        return ok({ message_id: 32 })
      default: assert.fail(url.pathname)
    }
  })
  let canRead = true
  const { provider } = createLiveChatProvider({
    account: () => account, endpoint: () => ({ httpUrl: 'https://gateway.test' }), active: () => true,
    runtime: {
      access: { ownerChatId: () => ownerChat, list: () => [{ chatId, read: canRead }],
        canRead: id => id === ownerChat || (id === chatId && canRead), canWrite: id => id === ownerChat },
      feed: {
        append() {},
        read(id, { fromAt = 0, toAt = Infinity, limit = Infinity } = {}) {
          return history.filter(row => row.chatId === id && row.at >= fromAt && row.at <= toAt).slice(-limit)
        },
      },
    },
  })
  let queue = [call('queryMessages', { chatId }), call('readMessageImages', { chatId, mid: '-61' })]
  const modelRequests = []
  const llm = createHostLlm({
    getModel: () => ({ currentSelection: () => ({ provider: 'test', model: 'test' }) }),
    getLlm: () => ({
      async resolveModelInfo() { return { inputModalities: ['text', 'image'] } },
      async *stream(input) {
        const step = modelRequests.push(input) - 1
        const request = queue[step]
        if (request) {
          yield { type: 'tool-call-delta', index: 0, id: request.id, name: request.name, argumentsDelta: JSON.stringify(request.args) }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        } else yield { type: 'text-delta', text: '截图是题目。' }
      },
    }),
    getAttachments: () => ({
      imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 4096 },
      async saveImage({ data, mediaType }) {
        return { attachmentId: 'private-photo', mediaType, bytes: data.length, width: 1, height: 1 }
      },
    }),
  })
  const options = { provider, llm: () => llm, store: createStore(now), now, alive: () => true, log() {} }
  assert.equal(await runWake(options, { kind: 'master', rec: ownerRec, subscriptionIds: [] }), true)
  const result = index => JSON.parse(modelRequests[index].messages.at(-1).content[0].text)
  assert.deepEqual(result(1).messages.map(row => [row.mid, row.imageCount]), [['-61', 1]])
  assert.equal(result(2).attached, 1)
  assert.ok(modelRequests[2].messages[0].content.some(block => block.attachment?.attachmentId === 'private-photo'))
  assert.deepEqual(downloads, ['/lx-photo'])
  assert.deepEqual(sent, ['截图是题目。'])

  // 私聊单发一张图片同样进入语义订阅判定，judge 轮自动附图。
  const job = options.store.createJob({ name: '聊作业相关' })
  const sub = options.store.createSubscription({ title: '聊作业相关', jobId: job.id,
    scope: [{ kind: 'private', chatId, senders: null }],
    trigger: { type: 'semantic', instruction: '在聊作业相关话题' }, once: false, triggerAction: '通知主人' })
  modelRequests.length = 0
  queue = [call('triggerSubscription', { id: sub.id })]
  assert.equal(await runWake(options, { kind: 'judge', rec: photo, subscriptionIds: [sub.id] }), true)
  assert.match(modelRequests[0].messages.at(-1).content[0].text, /# 实时订阅的图片/)
  assert.ok(modelRequests[0].messages[0].content.some(block => block.attachment?.attachmentId === 'private-photo'))
  assert.equal(options.store.subscription(sub.id).triggeredCount, 1)

  // 发送者与会话对不上、或会话不可读时都不提供原图。
  assert.deepEqual(await provider.readImages({ ...photo, uid: '8200' }, 1, 1024, 'ownerQuery'), [])
  canRead = false
  assert.deepEqual(await provider.readImages(photo, 1, 1024, 'ownerQuery'), [])
})

test('sendMessage 跨会话投递原图和归档文件，并逐项回报及去重', async (t) => {
  const [{ runWake }, { createStore }, { createLiveChatProvider }, { toFeedRecord }, { createSchedulerRunner }, { createRouter }] = await Promise.all([
    loadModule('qq-agent-loop/loop'), loadModule('qq-agent-loop/store'),
    loadModule('onebot/chat-provider'), loadModule('qq-msg-store/history'),
    loadModule('qq-agent-loop/scheduler'), loadModule('qq-agent-loop/router'),
  ])
  const now = () => 1795581180000
  const ownerChat = 'private:8000'
  const group = 'group:30001'
  const friend = 'private:8100'
  const account = { botQQ: '9999', userQQ: '8000' }
  const ownerRec = toFeedRecord({ user_id: 8000, message_id: 31, time: now() / 1000, message: '请发到指定会话' }, ownerChat, null)
  const rawImage = { message_type: 'private', user_id: 8000, message_id: 32, time: now() / 1000,
    message: [{ type: 'image', data: {} }, { type: 'image', data: { url: 'https://multimedia.nt.qq.com.cn/original' } }] }
  const image = toFeedRecord(rawImage, ownerChat, null)
  const document = Buffer.from('QQ 原始文档')
  const rawDocument = { ...rawImage, message_id: 34, message: [{ type: 'file', data: {
    file_name: '附件.txt', file_id: 'private-file', file_hash: 'abc', file_size: document.length,
  } }] }
  const history = [ownerRec, image, toFeedRecord(rawDocument, ownerChat, null)]
  const published = []
  const outgoing = []
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 1])
  let writable = true
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    if (url.hostname === 'multimedia.nt.qq.com.cn') {
      if (url.pathname === '/document') return new Response(document)
      assert.equal(url.pathname, '/original')
      return new Response(jpeg)
    }
    const params = JSON.parse(options.body)
    const ok = data => Response.json({ retcode: 0, data })
    switch (url.pathname) {
      case '/get_login_info': return ok({ user_id: 9999 })
      case '/get_msg':
        if (params.message_id === 32) return ok(rawImage)
        if (params.message_id === 34) return ok(rawDocument)
        assert.equal(params.message_id, 33)
        return ok({ ...rawImage, message_type: 'group', message_id: 33, group_id: 30002, user_id: 9000 })
      case '/get_private_file_url':
        assert.deepEqual(params, { user_id: 8000, file_id: 'private-file', file_hash: 'abc' })
        return ok({ url: 'https://multimedia.nt.qq.com.cn/document' })
      case '/send_group_msg':
        outgoing.push([url.pathname, params])
        return ok({ message_id: 99 })
      case '/upload_group_file':
        outgoing.push([url.pathname, params])
        if (params.name === '附件.txt') {
          assert.deepEqual(readFileSync(new URL(params.file)), document)
          return ok({ file_id: 'uploaded-document' })
        }
        return Response.json({ retcode: 100, wording: '群文件上传失败' })
      case '/upload_private_file':
        outgoing.push([url.pathname, params])
        return ok({ file_id: 'qq-file' })
      default: assert.fail(url.pathname)
    }
  })
  const canWrite = id => id === ownerChat || id === friend || (id === group && writable)
  const access = { ownerChatId: () => ownerChat, list: () => [], canRead: id => id !== friend, canWrite }
  const { provider } = createLiveChatProvider({
    account: () => account, endpoint: () => ({ httpUrl: 'https://gateway.test' }), active: () => true,
    runtime: { access, feed: {
      read(id, { mids } = {}) { return history.filter(row => id === row.chatId && (!mids || mids.has(row.mid))) },
      append(rows) { published.push(...rows) },
    } },
  })
  const store = createStore(now)
  const job = store.createJob({ name: '报告' })
  const artifactId = 'artifacts/1234567890abcdef/report.pdf'
  job.dsh = { ownerUin: '8000', botUin: '9999', phase: 'done', artifacts: [artifactId],
    currentFile: { path: 'report.pdf', status: 'ready', artifactId } }
  const file = { id: artifactId, path: fileURLToPath(import.meta.url), name: 'report.pdf', bytes: 100 }
  const options = { provider, store, now, alive: () => true, log() {}, canRead: access.canRead, canWrite,
    files: { artifact: async (selectedJob, id) => selectedJob === job && id === artifactId ? file : null } }
  const target = { kind: 'group', chatId: group }
  const attachments = [
    { type: 'image', source: { chatId: ownerChat, messageId: '32', index: 1 } },
    { type: 'file', source: { jobId: job.id, artifactId } },
  ]
  const mixed = { target, text: '请查收', attachments }
  const ownerWake = { kind: 'master', rec: ownerRec, subscriptionIds: [] }
  const run = async (steps, wake = ownerWake, overrides = {}) => {
    const results = []
    let step = 0
    const llm = { async chat({ messages }) {
      if (step > 0) results.push(JSON.parse(messages.at(-1).content[0].text))
      const next = steps[step++]
      if (!next) return say('')
      return { text: '', toolCalls: [call(next.name ?? 'sendMessage', next.args ?? next, `delivery-${step}`)] }
    } }
    assert.equal(await runWake({ ...options, ...overrides, llm: () => llm }, wake), true)
    return results
  }

  let checkpoint
  const [partial, repeated, delivered] = await run([
    mixed, mixed, { target: { kind: 'private', chatId: friend }, attachments: [{ type: 'file', source: { jobId: job.id } }] },
  ], ownerWake, { afterTools: state => { checkpoint ??= state } })
  assert.equal(partial.ok, false)
  assert.equal(partial.text.status, 'sent')
  assert.deepEqual(partial.attachments.map(item => item.status), ['sent', 'unconfirmed'])
  assert.ok(repeated.text.duplicate)
  assert.ok(repeated.attachments.every(item => item.duplicate))
  assert.equal(delivered.ok, true)
  assert.deepEqual(outgoing.map(item => item[0]), ['/send_group_msg', '/upload_group_file', '/upload_private_file'])
  assert.deepEqual(outgoing[0][1], { group_id: 30001, message: [
    { type: 'text', data: { text: '请查收' } }, { type: 'image', data: { file: `base64://${jpeg.toString('base64')}` } },
  ] })
  assert.equal(outgoing[1][1].group_id, 30001)
  assert.equal(outgoing[2][1].user_id, 8100)
  assert.deepEqual(published[0].segs, ['text', 'image'])
  const [resumed] = await run([mixed], ownerWake, { resume: JSON.parse(JSON.stringify(checkpoint)) })
  assert.ok(resumed.text.duplicate)
  assert.ok(resumed.attachments.every(item => item.duplicate))
  assert.equal(outgoing.length, 3)

  writable = false
  const [noWrite] = await run([{ target, attachments: [attachments[0]] }])
  assert.match(noWrite.attachments[0].error, /写权限/)
  writable = true
  history[1] = { ...image, recalled: true }
  const [recalled] = await run([{ target, attachments: [attachments[0]] }])
  assert.match(recalled.attachments[0].error, /撤回/)
  assert.equal(outgoing.length, 3)

  const groupPhoto = { ...image, chatId: 'group:30002', kind: 'group', uid: '9000', mid: '33' }
  const scope = [{ kind: 'group', chatId: groupPhoto.chatId }]
  const trigger = { type: 'semantic', instruction: '测试投递' }
  const [configured] = await run([{ name: 'subscription', args: { title: '转发附件', scope, trigger,
    triggerAction: '转发本条消息的图片', attachmentTarget: target } }])
  assert.equal(configured.ok, true, configured.error)
  history.push(groupPhoto)
  const permitted = { type: 'image', source: { chatId: groupPhoto.chatId, messageId: '33', index: 1 } }
  const attempts = [
    { name: 'triggerSubscription', args: { id: configured.id, messageId: '33' } },
    { target, attachments: [attachments[0]] },
    { target: { kind: 'private', chatId: friend }, attachments: [permitted] },
    { target, attachments: [permitted] },
  ]
  const [matched, anotherSource, anotherTarget, authorized] = await run(attempts, { kind: 'judge', rec: groupPhoto, subscriptionIds: [configured.id] })
  assert.equal(matched.ok, true)
  assert.match(anotherSource.attachments[0].error, /未授权/)
  assert.match(anotherTarget.attachments[0].error, /未授权/)
  assert.equal(authorized.ok, true)
  assert.equal(outgoing.length, 4)
  assert.deepEqual(outgoing[3][1].message.map(segment => segment.type), ['image'])

  const [forwardedFile] = await run([{ target, attachments: [
    { type: 'file', source: { chatId: ownerChat, messageId: '34', name: '附件.txt' } },
  ] }])
  assert.equal(forwardedFile.ok, true, JSON.stringify(forwardedFile))
  assert.equal(outgoing.at(-1)[0], '/upload_group_file')
  assert.throws(() => readFileSync(new URL(outgoing.at(-1)[1].file)), { code: 'ENOENT' })

  const recipient = { kind: 'private', chatId: friend }
  const [configuredDelivery] = await run([{ name: 'subscription', args: { title: '延后交付报告', scope, trigger,
    jobId: job.id, triggerAction: '安排一次定时交付', attachmentTarget: recipient } }])
  assert.equal(configuredDelivery.ok, true)
  const timing = { title: '确认报告并发送', jobId: job.id, triggerAction: '把归档报告发给好友',
    trigger: { type: 'once', at: now() + 1000 }, attachmentTarget: recipient }
  const normalWake = { kind: 'judge', rec: groupPhoto, subscriptionIds: [configuredDelivery.id] }
  const [deliveryMatch, rejectedDelegation, scheduled] = await run([
    { name: 'triggerSubscription', args: { id: configuredDelivery.id, messageId: '33' } },
    { name: 'scheduler', args: { ...timing, attachmentTarget: target } },
    { name: 'scheduler', args: timing },
  ], normalWake)
  assert.equal(deliveryMatch.ok, true)
  assert.equal(rejectedDelegation.ok, false)
  assert.equal(scheduled.ok, true, scheduled.error)

  let clock = timing.trigger.at
  const wakes = []
  const runner = createSchedulerRunner({ store, now: () => clock, dispatch: wake => wakes.push(wake), log() {} })
  runner.tick()
  assert.equal(store.scheduler(scheduled.id).status, 'ended')
  const [scheduledWake] = wakes
  const fileSend = { target: recipient, attachments: [attachments[1]] }
  const [visible, ledger, wrongRecipient, result] = await run([
    { name: 'queryJobs', args: { id: job.id } },
    { name: 'queryJobs', args: { id: job.id, toolResultOffset: 0 } },
    { ...fileSend, target },
    fileSend,
  ], scheduledWake)
  assert.deepEqual(visible.job.dsh.artifacts, [artifactId])
  assert.equal(ledger.ok, false)
  assert.match(wrongRecipient.attachments[0].error, /未授权/)
  assert.equal(result.attachments[0].status, 'sent')
  assert.equal(outgoing.at(-1)[1].user_id, 8100)

  const retry = { ...timing, trigger: { type: 'once', at: clock + 1000 } }
  const [rescheduled] = await run([{ name: 'scheduler', args: retry }], scheduledWake, { now: () => clock })
  assert.equal(rescheduled.ok, true, rescheduled.error)
  clock = retry.trigger.at
  runner.tick()
  await run([{ name: 'subscription', args: { id: configuredDelivery.id, status: 'ended' } }])
  const [revoked] = await run([fileSend], wakes[1])
  assert.match(revoked.attachments[0].error, /未授权/)

  const ownerTarget = { kind: 'private', chatId: ownerChat }
  const [ownerDelivery] = await run([{ name: 'subscription', args: { title: '说天气时发最新版',
    scope: [{ ...ownerTarget, senders: ['8000'] }], jobId: job.id,
    trigger: { type: 'keyword', keywords: ['天气'] }, triggerAction: '把最新版发给主人', attachmentTarget: ownerTarget } }])
  assert.equal(ownerDelivery.ok, true)
  const ownerWakes = []
  const router = createRouter({ provider, store, now, dispatch: wake => ownerWakes.push(wake), log() {} })
  const message = { ...ownerRec, mid: '35', text: '天气' }
  history.push(message)
  router.handle(ownerRec)
  router.handle(message)
  assert.deepEqual(ownerWakes.map(wake => [wake.kind, wake.subscriptionIds]), [
    ['master', []], ['master', [ownerDelivery.id]],
  ])
  const [wrongSource, matchedOwner, uploaded] = await run([
    { name: 'triggerSubscription', args: { id: ownerDelivery.id, messageId: ownerRec.mid } },
    { name: 'triggerSubscription', args: { id: ownerDelivery.id, messageId: message.mid } },
    { target: ownerTarget, attachments: [{ type: 'file', source: { jobId: job.id } }] },
  ], ownerWakes[1])
  assert.equal(wrongSource.ok, false)
  assert.equal(matchedOwner.ok, true)
  assert.equal(store.subscription(ownerDelivery.id).triggeredCount, 1)
  assert.equal(uploaded.attachments[0].status, 'sent')
  assert.equal(outgoing.at(-1)[1].user_id, 8000)
})

test('实时和离线的纯图片、纯 @ 消息进入订阅，只有归属正确的图片会交给模型', async (t) => {
  const [{ createLiveChatProvider }, { createAgentLoop }, { createHostLlm }] = await Promise.all([
    loadModule('onebot/chat-provider'), loadModule('qq-agent-loop/index'), loadModule('qq-agent-loop/llm'),
  ])
  const dir = mkdtempSync(join(tmpdir(), 'offline-images-'))
  const now = () => 1700000000000
  const account = { botQQ: '9999', userQQ: '8000' }
  const stateFile = join(dir, 'agent.json')
  const chatId = 'group:30001'
  const base = { message_type: 'group', group_id: 30001, user_id: 20001 }
  const raw = [
    '[CQ:image,file=homework.jpg,url=https://multimedia.nt.qq.com.cn/homework]',
    '[CQ:at,qq=9999]',
    [{ type: 'at', data: { qq: '9999' } }],
    [{ type: 'image', data: { url: 'https://multimedia.nt.qq.com.cn/other-group' } }],
  ].map((message, i) => ({ ...base, message, message_id: 51 + i, message_seq: 101 + i, time: now() / 1000 - 10 + i }))
  const realtime = [
    { ...raw[0], message_id: 55, message_seq: 105, time: now() / 1000, post_type: 'message' },
    { ...raw[2], message_id: 56, message_seq: 106, time: now() / 1000, post_type: 'message' },
    { ...raw[2], message: [{ type: 'at', data: { qq: '20002' } }], message_id: 57, message_seq: 107,
      time: now() / 1000, post_type: 'message' },
  ]
  const stored = []
  const sub = { id: 'sub-1', title: '作业或有人 @ 机器人', jobId: null, scope: [{ kind: 'group', chatId, senders: ['20001'] }],
    trigger: { type: 'semantic', instruction: '有作业图或有消息 @ 机器人' }, once: false,
    triggerAction: '记下这条消息', status: 'active', triggeredCount: 0, createdAt: 0, lastTriggeredAt: null }
  writeFileSync(stateFile, JSON.stringify({ lastOnlineAt: now() - 60_000, jobs: [], subscriptions: [
    sub, { ...sub, id: 'sub-2', trigger: { type: 'keyword', keywords: ['作业'] } },
    { ...sub, id: 'sub-3', createdAt: now(), trigger: { type: 'keyword', keywords: [] } },
  ], schedulers: [] }))
  const downloads = []
  const detailRequests = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    const ok = data => Response.json({ status: 'ok', data })
    if (url.hostname === 'multimedia.nt.qq.com.cn') {
      downloads.push(url.pathname)
      return new Response(Buffer.from([0xff, 0xd8, 0xff, 1]))
    }
    assert.equal(url.hostname, 'gateway.test')
    const payload = JSON.parse(options.body)
    if (url.pathname === '/get_login_info') return ok({ user_id: 9999 })
    if (url.pathname === '/get_group_msg_history') {
      assert.equal(payload.group_id, 30001)
      return ok({ messages: payload.message_id ? [] : raw })
    }
    assert.equal(url.pathname, '/get_msg')
    detailRequests.push(payload.message_id)
    const message = [...raw, ...realtime].find(row => row.message_id === payload.message_id)
    return ok(payload.message_id === 54 ? { ...message, group_id: 30002 } : message)
  })
  const live = createLiveChatProvider({
    account: () => account, endpoint: () => ({ httpUrl: 'https://gateway.test' }), active: () => true,
    runtime: {
      access: { ownerChatId: () => 'private:8000', list: () => [], canRead: () => true },
      feed: { read: () => stored },
    },
  })
  const prompts = []
  let offlineExtractions = 0
  const llm = createHostLlm({
    getModel: () => ({ currentSelection: () => ({ provider: 'test', model: 'test' }) }),
    getLlm: () => ({
      async resolveModelInfo() { return { inputModalities: ['text', 'image'] } },
      async *stream({ system, messages }) {
        if (system.startsWith('你只提取图片')) {
          offlineExtractions++
          yield { type: 'text-delta', text: '[{"index":1,"text":"作业","description":"作业通知"}]' }
          return
        }
        if (messages.length > 1) return
        const content = messages[0].content
        prompts.push(content)
        if (content.some(block => block.type === 'image') || content[0].text.includes('@我：是')) {
          const hits = 1 + content[0].text.split('\n').filter(line =>
            line.startsWith('{') && line.includes('"src":"backfill"') && line.includes('"atBot":true')).length
          for (let index = 0; index < hits; index++) {
            yield { type: 'tool-call-delta', index, id: 'trigger-' + index, name: 'triggerSubscription', argumentsDelta: '{"id":"sub-1"}' }
          }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        }
      },
    }),
    getAttachments: () => ({
      imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 4, maxMessageImageBytes: 4096 },
      async saveImage({ data, mediaType }) {
        return { attachmentId: 'homework', mediaType, bytes: data.length, width: 1, height: 1 }
      },
    }),
  })
  const windowFile = join(dir, 'windows.json')
  writeFileSync(windowFile, JSON.stringify({ conversations: { [chatId]: 1 } }))
  const loop = createAgentLoop({ ...live, offlinePage: live.historyPage, stateFile, windowFile, now, llm: () => llm })
  try {
    await loop.idle()
    assert.deepEqual(detailRequests, [51, 54])
    assert.deepEqual(downloads, ['/homework'])
    assert.equal(offlineExtractions, 1)
    assert.equal(prompts.length, 1)
    assert.equal(prompts[0][2].attachment.attachmentId, 'homework')
    const offlineItems = prompts[0][0].text.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
    assert.deepEqual(offlineItems.map(item => item.rec.mid), ['51', '52', '53', '54'])
    assert.ok(offlineItems.slice(1, 3).every(item => item.rec.atBot && item.rec.segs.includes('at')))
    assert.ok(prompts[0].some(block => block.text?.includes('图片未能读取')))
    assert.deepEqual(loop.snapshot().subscriptions.map(item => item.triggeredCount), [3, 0, 0])
    assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).offline, undefined)

    const { createIngress } = await loadModule('qq-msg-store/ingress')
    const ingress = createIngress({
      access: { canRead: () => true },
      feed: { append(records) { return stored.push(...records) } },
      dispatch: live.dispatch, selfUin: '9999',
    })
    const unsubscribe = live.provider.onMessage(rec => loop.handle(rec))
    t.mock.timers.enable({ apis: ['setTimeout'] })
    for (const message of realtime) ingress.onEvent(message)
    assert.equal(prompts.length, 1)
    t.mock.timers.tick(1000)
    await loop.idle()
    unsubscribe()
    assert.deepEqual(detailRequests, [51, 54, 55])
    assert.deepEqual(downloads, ['/homework', '/homework'])
    assert.equal(prompts.length, 2)
    const [prompt, label, image] = prompts[1]
    assert.match(prompt.text, /"mid":"56"[^\n]*"atBot":true/)
    assert.match(prompt.text, /"mid":"57"[^\n]*@20002/)
    assert.match(label.text, /QQ 消息 55/)
    assert.equal(image.attachment.attachmentId, 'homework')
    assert.deepEqual(loop.snapshot().subscriptions.map(item => item.triggeredCount), [4, 0, 3])
  } finally {
    loop.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('识图文字跨重启复用，任务记录来源，撤销读权限后停止复用', async () => {
  const { createAgentLoop, createHostLlm } = await loadModule('qq-agent-loop/index')
  const dir = mkdtempSync(join(tmpdir(), 'luma-image-results-'))
  const stateFile = join(dir, 'agent.json')
  const photo = {
    chatId: 'group:3001', kind: 'group', src: 'live', mid: '53', uid: '999', at: 1700000000000,
    nick: '同学', segs: ['image'], text: '[图片]', recalled: false,
  }
  let readable = true
  let downloads = 0
  let extractions = 0
  const provider = {
    ownerUin: '100', selfUin: '200', listContacts: () => [],
    readMessages: chatId => readable && chatId === photo.chatId ? [photo] : [],
    async readImages() {
      downloads++
      return [{ mediaType: 'image/png', data: new Uint8Array([1]) }]
    },
    async sendMessage() { return { ok: true, mid: 'sent' } },
  }
  const requests = []
  const script = []
  const service = {
    async resolveModelInfo() { return { inputModalities: ['text', 'image'] } },
    async *stream({ system, messages }) {
      if (system.startsWith('你只提取图片')) {
        extractions++
        yield { type: 'text-delta', text: '[{"index":1,"text":"下周三交作业","description":"课程群公告截图"}]' }
        return
      }
      requests.push(messages)
      const calls = script.shift() ?? []
      for (const [index, tool] of calls.entries()) yield {
        type: 'tool-call-delta', index, id: `${requests.length}-${index}`, name: tool.name, argumentsDelta: JSON.stringify(tool.args),
      }
    },
  }
  const llm = createHostLlm({
    getLlm: () => service,
    getModel: () => ({ currentSelection: () => ({ provider: 'test', model: 'test' }) }),
    getAttachments: () => ({
      imageLimits: { maxImageBytes: 100, maxImagesPerMessage: 4, maxMessageImageBytes: 400 },
      async saveImage({ mediaType }) { return { attachmentId: 'test', mediaType, bytes: 1, width: 1, height: 1 } },
    }),
  })
  const open = () => createAgentLoop({ provider, llm: () => llm, stateFile })
  const readImage = call('readMessageImages', { chatId: photo.chatId, mid: photo.mid })
  let agent = open()
  async function send(mid, text) {
    agent.handle({ kind: 'private', chatId: 'private:100', src: 'live', uid: '100', nick: '主人', mid,
      at: Date.now(), recalled: false, text, segs: ['text'] })
    await agent.idle()
  }
  try {
    script.push([call('job', { name: '课程作业', state: 'running' }), readImage])
    await send('first', '看一下课程群这张截图，建立任务')
    assert.equal(downloads, 1)
    assert.equal(extractions, 1)
    assert.ok(requests.at(-1)[0].content.some(block => block.type === 'image'))
    const [job] = JSON.parse(readFileSync(stateFile, 'utf8')).jobs
    const [ref] = JSON.parse(readFileSync(join(dir, 'jobs', job.storageId, 'images.json'), 'utf8'))
    const cached = JSON.parse(readFileSync(join(dir, 'image-results', ref.key.slice(0, 2), `${ref.key}.json`), 'utf8'))
    assert.deepEqual(cached.images, [{ index: 1, text: '下周三交作业', description: '课程群公告截图' }])

    agent.close()
    agent = open()
    script.push([call('queryJobs', { id: job.id })], [readImage])
    await send('second', '课程作业任务那张图写的什么')
    assert.equal(downloads, 1)
    assert.equal(extractions, 1)
    assert.match(requests.at(-2).find(item => item.role === 'tool').content[0].text, /imageSources/)
    assert.match(requests.at(-1)[0].content.at(-1).text, /下周三交作业/)
    assert.ok(requests.at(-1)[0].content.every(block => block.type === 'text'))

    readable = false
    script.push([call('queryJobs', { id: job.id }), readImage])
    await send('third', '再看看群里的截图')
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /下周三交作业|imageSources/)
    assert.equal(downloads, 1)
  } finally {
    agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('restart consumes an offline reply before the overdue reminder, once across two restarts', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const dir = mkdtempSync(join(tmpdir(), 'agent-recovery-'))
  let now = 1700000000000
  const mock = createMockQQ(() => now, join(dir, 'history.json'))
  const script = scriptedLlm([
    { text: '', toolCalls: [call('job', { name: 'Check attendance', state: 'running' })] },
    { text: '', toolCalls: [
      call('subscription', { jobId: 'job-1', title: 'Reply', scope: [{ kind: 'private', chatId: 'private:20001' }],
        trigger: { type: 'keyword', keywords: ['yes'] }, once: true, triggerAction: 'Finish' }),
      call('scheduler', { jobId: 'job-1', title: 'Reminder', trigger: { type: 'once', at: now + 60000 },
        triggerAction: 'Remind' }),
    ] },
    say(''),
    { text: '', toolCalls: [call('job', { id: 'job-1', state: 'done' })] },
    say(''),
  ])
  function open() {
    return createAgentLoop({ provider: mock.provider, now: () => now, llm: () => script.client,
      stateFile: join(dir, 'agent.json'), recoveryMessages: () => mock.provider.listContacts()
        .flatMap(chat => mock.provider.readMessages(chat.chatId, Infinity)) })
  }
  let agent = open()
  try {
    agent.handle(mock.send('private:10000', '10000', 'Check attendance'))
    await agent.idle()
    assert.equal(agent.snapshot().schedulers[0].status, 'active')
    agent.close()
    mock.send('private:20001', '20001', 'yes')
    now += 120000
    agent = open()
    await agent.idle()
    agent.tickSchedulers()
    assert.equal(agent.snapshot().jobs[0].state, 'done')
    assert.equal(agent.snapshot().schedulers[0].runCount, 0)
    assert.equal(mock.provider.readMessages('private:10000', Infinity).some(rec => rec.uid === mock.provider.selfUin), false)
    agent.close()
    agent = open()
    await agent.idle()
    assert.equal(agent.snapshot().subscriptions[0].triggeredCount, 1)
    assert.equal(agent.snapshot().events.filter(event => event.kind === 'wake').length, 0)
  } finally {
    agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('重启后的逾期定时默认等待主人私聊决定，选择可跨重启且只执行一次', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const dir = mkdtempSync(join(tmpdir(), 'offline-scheduler-notice-'))
  const stateFile = join(dir, 'agent.json')
  const now = () => Date.parse('2026-11-24T23:00:00+08:00')
  const missedAt = now() - 3600000
  const tomorrowAt = Date.parse('2026-11-25T22:00:00+08:00')
  const mock = createMockQQ(now)
  const script = scriptedLlm([say(''), say('')])
  const schedule = (id, title, trigger, nextRunAt) => ({
    id, title, trigger, nextRunAt, jobId: `job-${id.slice(4)}`, triggerAction: title,
    status: 'active', lastRunAt: null, runCount: 0, createdAt: now() - 7200000,
  })
  writeFileSync(stateFile, JSON.stringify({
    lastOnlineAt: now() - 5400000,
    jobs: [1, 2, 3, 4].map(id => reminderJob(`job-${id}`, now() - 7200000)),
    schedulers: [
      schedule('sch-1', '取快递', { type: 'once', at: missedAt }, missedAt),
      schedule('sch-2', '查询次日天气', { type: 'cron', expression: '0 22 * * *', timezone: 'Asia/Shanghai' }, missedAt),
      schedule('sch-3', '明天提醒', { type: 'once', at: tomorrowAt }, tomorrowAt),
      schedule('sch-4', '开会提醒', { type: 'once', at: missedAt }, missedAt),
    ],
  }))
  const open = () => createAgentLoop({ provider: mock.provider, stateFile, now, llm: () => script.client })
  const ownerChat = `private:${mock.provider.ownerUin}`
  const notifications = () => mock.provider.readMessages(ownerChat, Infinity).filter(rec => rec.uid === mock.provider.selfUin)
  const decide = text => agent.handle(mock.send(ownerChat, mock.provider.ownerUin, text))
  let agent = open()
  try {
    await agent.idle()
    agent.tickSchedulers()
    await agent.idle()
    assert.equal(notifications().length, 1)
    assert.match(notifications()[0].text, /3 项离线定时等待决定，默认不补执行/)
    assert.match(notifications()[0].text, /sch-1 取快递/)
    assert.match(notifications()[0].text, /sch-2 查询次日天气/)
    assert.doesNotMatch(notifications()[0].text, /明天提醒/)
    const [once, cron, future] = agent.snapshot().schedulers
    assert.equal(once.status, 'active')
    assert.equal(once.nextRunAt, null)
    assert.equal(once.missedRunAt, missedAt)
    assert.equal(once.runCount, 0)
    assert.equal(script.remaining(), 2)
    assert.equal(cron.runCount, 0)
    assert.equal(cron.nextRunAt, tomorrowAt)
    assert.equal(future.nextRunAt, tomorrowAt)
    agent.close()
    agent = open()
    await agent.idle()
    agent.tickSchedulers()
    await agent.idle()
    assert.equal(notifications().length, 1)

    agent.handle(mock.send('group:30001', mock.provider.ownerUin, '补执行全部'))
    agent.handle(mock.send('private:20001', '20001', '补执行全部'))
    const historical = { ...mock.send(ownerChat, mock.provider.ownerUin, '补执行全部'), src: 'backfill', bf: 'restart' }
    agent.handle(historical)
    await agent.idle()
    assert.equal(script.remaining(), 2)
    assert.equal(agent.snapshot().schedulers[0].missedRunAt, missedAt)

    decide('查看待补定时')
    await agent.idle()
    assert.match(notifications().at(-1).text, /sch-4 开会提醒/)
    decide('补执行 sch-1')
    decide('补执行 sch-1')
    decide('补执行 sch-2')
    decide('跳过全部')
    await agent.idle()
    const [approvedOnce, approvedCron, untouched, skipped] = agent.snapshot().schedulers
    assert.equal(script.remaining(), 0)
    assert.equal(approvedOnce.status, 'ended')
    assert.equal(approvedOnce.runCount, 1)
    assert.equal(approvedOnce.missedRunAt, undefined)
    assert.equal(approvedCron.runCount, 1)
    assert.equal(approvedCron.nextRunAt, tomorrowAt)
    assert.equal(approvedCron.missedRunAt, undefined)
    assert.equal(untouched.nextRunAt, tomorrowAt)
    assert.equal(skipped.status, 'ended')
    assert.equal(skipped.runCount, 0)
  } finally {
    agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('离线定时支持主人自然语言确认，范围不清时追问并跨重启继续', async () => {
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const dir = mkdtempSync(join(tmpdir(), 'missed-schedule-replies-'))
  const stateFile = join(dir, 'agent.json')
  const now = () => Date.parse('2026-11-24T23:00:00+08:00')
  const missedAt = now() - 3600000
  const mock = createMockQQ(now)
  const ownerChat = `private:${mock.provider.ownerUin}`
  const wakePrompts = []
  const llm = {
    async chat({ messages, tools }) {
      if (tools.length === 1 && tools[0].name === 'interpretMissedScheduleReply') {
        const input = JSON.parse(messages[0].content[0].text)
        if (input.currentReply === '你还在线吗') {
          return { text: '', toolCalls: [call(tools[0].name, { decision: 'unrelated' })] }
        }
        if (input.currentReply === '就那条吧') {
          return { text: '', toolCalls: [call(tools[0].name, { decision: 'clarify_target' })] }
        }
        if (input.currentReply === '快递那项') {
          assert.deepEqual(input.clarification.map(turn => turn.reply), ['执行吧', '就那条吧'])
          assert.match(input.clarification[0].question, /哪项离线定时/)
          return { text: '', toolCalls: [call(tools[0].name, { decision: 'run', ids: ['sch-1'] })] }
        }
        assert.equal(input.currentReply, '执行吧')
        assert.deepEqual(input.pending.map(scheduler => scheduler.id), ['sch-2'])
        return { text: '', toolCalls: [call(tools[0].name, { decision: 'run', ids: ['sch-2'] })] }
      }
      const text = messages[0].content[0].text
      if (text.includes('主人私聊消息（必定唤醒）。')) return say('我在线。')
      wakePrompts.push(text)
      return say('')
    },
  }
  writeFileSync(stateFile, JSON.stringify({
    jobs: [1, 2].map(id => reminderJob(`job-${id}`, missedAt - 3600000)),
    schedulers: ['提醒取快递', '查询天气'].map((title, index) => ({
      id: `sch-${index + 1}`, title, jobId: `job-${index + 1}`, triggerAction: title,
      trigger: { type: 'once', at: missedAt }, status: 'active', nextRunAt: missedAt, lastRunAt: null, runCount: 0,
      createdAt: missedAt - 3600000,
    })),
  }))
  const open = () => createAgentLoop({ provider: mock.provider, stateFile, now, llm: () => llm })
  const lastReply = () => mock.provider.readMessages(ownerChat, Infinity).filter(rec => rec.uid === mock.provider.selfUin).at(-1).text
  let agent = open()
  const answer = async text => {
    agent.handle(mock.send(ownerChat, mock.provider.ownerUin, text))
    await agent.idle()
  }
  try {
    await agent.idle()
    await answer('执行吧')
    assert.match(lastReply(), /哪项离线定时/)
    assert.deepEqual(agent.snapshot().schedulers.map(item => item.runCount), [0, 0])
    await answer('就那条吧')
    assert.match(lastReply(), /哪项离线定时/)
    assert.deepEqual(agent.snapshot().schedulers.map(item => item.runCount), [0, 0])
    agent.close()
    agent = open()
    await agent.idle()

    await answer('你还在线吗')
    assert.equal(lastReply(), '我在线。')
    await answer('快递那项')
    assert.deepEqual(agent.snapshot().schedulers.map(item => item.runCount), [1, 0])
    await answer('执行吧')
    assert.deepEqual(agent.snapshot().schedulers.map(item => item.runCount), [1, 1])
    assert.equal(wakePrompts.length, 2)
    assert.match(wakePrompts[0], /主人已确认补执行定时 sch-1/)
    assert.match(wakePrompts[1], /主人已确认补执行定时 sch-2/)
  } finally {
    agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('traffic recommendation and editable conversation overrides', async () => {
  const { createMessageWindows } = await loadModule('qq-agent-loop/message-windows')
  const dir = mkdtempSync(join(tmpdir(), 'message-windows-'))
  try {
    const file = join(dir, 'windows.json')
    let now = 0
    writeFileSync(file, JSON.stringify({ rules: { quietSeconds: 5 }, conversations: { 'group:1': 0 } }))
    const windows = createMessageWindows(file, () => now)
    assert.deepEqual(windows.settings('group:1'), { recommendedSeconds: 7, seconds: 0 })
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).rules.quietSeconds, 7)
    for (let period = 0; period < 6; period++) {
      now = period * 300000
      for (let message = 0; message < 15; message++) windows.observe('group:1')
    }
    assert.equal(windows.settings('group:1').recommendedSeconds, 180)
    for (let i = 0; i < 5; i++) windows.observe('group:2')
    writeFileSync(file, JSON.stringify({ conversations: { 'group:2': 0 } }))
    assert.deepEqual(windows.settings('group:2'), { recommendedSeconds: 30, seconds: 0 })
    now += 120000
    assert.deepEqual(windows.settings('group:2'), { recommendedSeconds: 7, seconds: 0 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('私聊语义订阅支持新建和已保存的裸 QQ 号', async () => {
  const [{ createAgentLoop }, { createMockQQ }] = await Promise.all([
    loadModule('qq-agent-loop/index'),
    loadModule('mock-qq/index'),
  ])
  const dir = mkdtempSync(join(tmpdir(), 'agent-watch-scope-'))
  const stateFile = join(dir, 'agent.json')
  const chatId = 'private:20001'
  const mock = createMockQQ(Date.now)
  const llm = scriptedLlm([
    { text: '', toolCalls: [call('subscription', {
      title: '打球通知',
      scope: [{ kind: 'private', chatId: '20001', senders: ['20001'] }],
      trigger: { type: 'semantic', instruction: '是否和打球有关' },
      triggerAction: '通知主人',
    })] },
    say(''),
    { text: '', toolCalls: [call('triggerSubscription', { id: 'sub-1' })] },
    say(''),
    { text: '', toolCalls: [call('triggerSubscription', { id: 'sub-1' })] },
    say(''),
  ])
  const open = () => createAgentLoop({ stateFile, provider: mock.provider, llm: () => llm.client })
  let agent = open()
  mock.setAgent(rec => agent.handle(rec))
  try {
    mock.send('private:10000', '10000', '帮我留意约球消息')
    await agent.idle()
    assert.equal(agent.snapshot().subscriptions[0].scope[0].chatId, chatId)

    mock.send(chatId, '20001', '北区排球场6.见')
    await agent.idle()
    assert.equal(agent.snapshot().subscriptions[0].triggeredCount, 1)

    agent.close()
    const saved = JSON.parse(readFileSync(stateFile, 'utf8'))
    saved.subscriptions[0].scope[0].chatId = '20001'
    writeFileSync(stateFile, JSON.stringify(saved))

    agent = open()
    await agent.idle()
    assert.equal(agent.snapshot().subscriptions[0].scope[0].chatId, chatId)
    mock.send(chatId, '20001', '北区排球场6.见')
    await agent.idle()
    assert.equal(agent.snapshot().subscriptions[0].triggeredCount, 2)
    assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).subscriptions[0].scope[0].chatId, chatId)
  } finally {
    agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('keyword and semantic subscriptions share a fixed window and immediate mode runs once per message', async (t) => {
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const { createMockQQ } = await loadModule('mock-qq/index')
  const dir = mkdtempSync(join(tmpdir(), 'agent-windows-'))
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 })
  let agent
  try {
    const chatId = 'group:30001'
    const stateFile = join(dir, 'agent.json')
    const windowFile = join(dir, 'windows.json')
    const subscriptions = [{ type: 'keyword', keywords: ['hit'] }, { type: 'semantic', instruction: 'check' }]
      .map((trigger, i) => ({ id: 'sub-' + i, title: 'watch', trigger, jobId: null,
        scope: [{ kind: 'group', chatId: i === 0 ? '30001' : chatId, senders: null }],
        once: false, triggerAction: 'report', status: 'active', triggeredCount: 0, createdAt: 0, lastTriggeredAt: null }))
    writeFileSync(stateFile, JSON.stringify({ subscriptions, jobs: [], schedulers: [] }))
    writeFileSync(windowFile, JSON.stringify({ conversations: { [chatId]: 1 } }))
    const mock = createMockQQ(Date.now)
    const calls = []
    agent = createAgentLoop({ stateFile, windowFile, provider: mock.provider,
      llm: () => ({ async chat(input) { calls.push(JSON.stringify(input)); return say('') } }) })
    await agent.idle()
    mock.setAgent(rec => agent.handle(rec))
    mock.send(chatId, '20001', 'hit one')
    t.mock.timers.tick(900)
    mock.send(chatId, '20001', 'hit two')
    assert.equal(calls.length, 0)
    assert.equal(agent.snapshot().events.filter(event => event.kind === 'wake').length, 0)
    t.mock.timers.tick(100)
    await agent.idle()
    assert.equal(calls.length, 1)
    const wakeEvents = agent.snapshot().events.filter(event => event.kind === 'wake')
    assert.equal(wakeEvents.length, 1)
    assert.match(wakeEvents[0].text, /group:30001 的订阅批次（4 项）/)
    assert.match(calls[0], /hit one/)
    assert.match(calls[0], /hit two/)
    writeFileSync(windowFile, JSON.stringify({ conversations: { [chatId]: 0 } }))
    mock.send(chatId, '20001', 'hit three')
    mock.send(chatId, '20001', 'hit four')
    await agent.idle()
    assert.equal(calls.length, 3)
  } finally {
    agent?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('owner messages wait for five seconds of silence and resume the same window after restart', async (t) => {
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const { createMockQQ } = await loadModule('mock-qq/index')
  const dir = mkdtempSync(join(tmpdir(), 'owner-window-'))
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 })
  const mock = createMockQQ(Date.now)
  const chatId = `private:${mock.provider.ownerUin}`
  const calls = []
  const options = {
    stateFile: join(dir, 'agent.json'), windowFile: join(dir, 'windows.json'), provider: mock.provider,
    llm: () => ({ async chat({ messages }) { calls.push(messages[0].content[0].text); return say('收到') } }),
  }
  let agent = createAgentLoop(options)
  try {
    mock.setAgent(rec => agent.handle(rec))
    for (const text of ['第一句', '第二句', '第三句']) {
      mock.send(chatId, mock.provider.ownerUin, text)
      t.mock.timers.tick(4000)
      await agent.idle()
      assert.equal(calls.length, 0)
    }
    agent.close()
    agent = createAgentLoop(options)
    await agent.idle()
    t.mock.timers.tick(999)
    assert.equal(calls.length, 0)
    t.mock.timers.tick(1)
    await agent.idle()
    assert.equal(calls.length, 1)
    assert.match(calls[0].split('# 触发来源')[1], /第一句[\s\S]+第二句[\s\S]+第三句/)
    assert.equal(mock.provider.readMessages(chatId, 1)[0].text, '收到')
  } finally {
    agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a correction in the same owner window reaches the missed-schedule decision before dispatch', async (t) => {
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const { createMockQQ } = await loadModule('mock-qq/index')
  const dir = mkdtempSync(join(tmpdir(), 'owner-schedule-window-'))
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 })
  const mock = createMockQQ(Date.now)
  const chatId = `private:${mock.provider.ownerUin}`
  const stateFile = join(dir, 'agent.json')
  const dueAt = Date.now() - 60_000
  writeFileSync(stateFile, JSON.stringify({ jobs: [reminderJob('job-1', dueAt - 60_000)], schedulers: [{
    id: 'sch-1', title: '发提醒', jobId: 'job-1', trigger: { type: 'once', at: dueAt }, nextRunAt: dueAt,
    status: 'active', triggerAction: '发提醒', runCount: 0, lastRunAt: null, createdAt: dueAt - 60_000,
  }] }))
  const decisions = []
  const prompts = []
  const agent = createAgentLoop({
    stateFile, windowFile: join(dir, 'windows.json'), provider: mock.provider,
    llm: () => ({ async chat({ messages, tools }) {
      if (tools[0].name === 'interpretMissedScheduleReply') {
        decisions.push(JSON.parse(messages[0].content[0].text).currentMessages)
        return { text: '', toolCalls: [call('interpretMissedScheduleReply', { decision: 'skip', ids: ['sch-1'], remaining: [2] })] }
      }
      prompts.push(messages[0].content[0].text)
      return say('我在线')
    } }),
  })
  try {
    await agent.idle()
    mock.setAgent(rec => agent.handle(rec))
    const texts = ['补执行 sch-1', '等等，先别执行', '你在线吗']
    for (const text of texts) mock.send(chatId, mock.provider.ownerUin, text)
    t.mock.timers.tick(4999)
    assert.deepEqual(decisions, [])
    assert.equal(agent.snapshot().schedulers[0].missedRunAt, dueAt)
    t.mock.timers.tick(1)
    await agent.idle()
    assert.deepEqual(decisions, [texts])
    assert.equal(agent.snapshot().schedulers[0].runCount, 0)
    assert.equal(agent.snapshot().schedulers[0].missedRunAt, undefined)
    assert.equal(prompts.length, 1)
    assert.match(prompts[0], /# 本次待处理消息[\s\S]+内容：你在线吗/)
    assert.equal(mock.provider.readMessages(chatId, 1)[0].text, '我在线')
  } finally {
    agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('owner chooses a lookback; restart resumes consumption without fetching the page again', async () => {
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const { createMockQQ } = await loadModule('mock-qq/index')
  const dir = mkdtempSync(join(tmpdir(), 'offline-range-'))
  const stateFile = join(dir, 'agent.json')
  const now = () => 1700000000000
  const mock = createMockQQ(now)
  const chatId = 'group:30001'
  const sub = { id: 'sub-1', title: 'watch', jobId: null, scope: [{ chatId, senders: null }],
    trigger: { type: 'keyword', keywords: [] }, once: false, triggerAction: 'report',
    status: 'active', triggeredCount: 0, createdAt: 0, lastTriggeredAt: null }
  writeFileSync(stateFile, JSON.stringify({ lastOnlineAt: now() - 48 * 3600000, jobs: [], subscriptions: [sub], schedulers: [] }))
  const rec = mock.send(chatId, '20001', 'test')
  const history = [...Array(99).fill(-25), -3, -1, -1, 1].map((hours, seq) => ({
    ...rec, seq, mid: 'offline-' + seq, at: now() + hours * 3600000, src: 'backfill', bf: 'restart',
  }))
  let pages = 0
  const options = { stateFile, provider: mock.provider, now, async offlinePage(_, end = history.length, size) {
    pages++
    return history.slice(Math.max(0, end - size), end)
  } }
  let loop
  try {
    const script = scriptedLlm([{ text: '', toolCalls: [call('setOfflineRange', { lookbackHours: 24 })] },
      say(''), say('')]) // Second in-range message encounters a model failure.
    loop = createAgentLoop({ ...options, llm: () => script.client })
    await loop.idle()
    assert.equal(pages, 3)
    assert.match(mock.provider.readMessages('private:10000', 1)[0].text, /约有 102 条/)
    const ownerHistory = () => mock.provider.readMessages('private:10000', Infinity)
    const before = ownerHistory().length
    loop.close()
    loop = createAgentLoop({ ...options, llm: () => script.client })
    await loop.idle()
    assert.equal(ownerHistory().length, before)
    loop.handle(mock.send('private:10000', '10000', '最近一天就行'))
    await loop.idle()
    const saved = JSON.parse(readFileSync(stateFile, 'utf8'))
    assert.equal(saved.offline.since, now() - 86400000)
    assert.equal(saved.offline.chats[0].pull.done, true)
    assert.equal(saved.offline.chats[0].consumed, 1)
    assert.deepEqual(saved.pending[0].wake.items.map(item => item.rec.seq), [100, 101])
    assert.ok(saved.offline.chats[0].pull.bytes > 0)
    loop.close()
    const remaining = scriptedLlm([{ text: '', toolCalls: [
      call('sendMessage', { target: { kind: 'private', chatId: 'private:10000' }, text: '群里有新消息' }, 'notify-owner'),
      call('sendMessage', { target: { kind: 'group', chatId }, text: '已收到' }, 'reply-group'),
    ] }, say('')])
    loop = createAgentLoop({ ...options, llm: () => remaining.client })
    await loop.idle()
    assert.equal(remaining.remaining(), 0)
    assert.equal(ownerHistory().at(-1).text, '【关机期间的订阅提醒】\n群里有新消息')
    assert.equal(mock.provider.readMessages(chatId, 1)[0].text, '已收到')
    assert.equal(pages, 3)
    assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).offline, undefined)
    assert.equal(loop.snapshot().subscriptions[0].triggeredCount, 3)
  } finally {
    loop?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('interrupted history pull resumes at the saved page and includes the time boundary once', async () => {
  const { newOfflineRequest, processOffline, clearOfflineFiles } = await loadModule('qq-agent-loop/offline')
  const dir = mkdtempSync(join(tmpdir(), 'offline-page-'))
  try {
    const request = newOfflineRequest(100, ['group:1'])
    request.since = 48
    let saved
    const consumed = []
    const cursors = []
    const options = { stateFile: join(dir, 'agent.json'), current: () => true, readable: () => true,
      save: () => { saved = structuredClone(request) },
      consume: async records => { consumed.push(records.map(rec => rec.seq)); return true },
      fetch: async (_, seq, count) => {
        cursors.push(seq)
        if (seq !== undefined) throw new Error('disconnected')
        return Array.from({ length: count }, (_, i) => ({ seq: i + 51, at: i + 51 }))
      },
    }
    await assert.rejects(processOffline(request, options), /disconnected/)
    assert.equal(saved.chats[0].pull.seq, 51)
    assert.equal(saved.chats[0].consumed, 0)
    await processOffline(saved, { ...options, save() {}, fetch: async (_, seq) => {
      cursors.push(seq)
      return Array.from({ length: 6 }, (_, i) => ({ seq: 46 + i, at: 46 + i }))
    } })
    assert.deepEqual(cursors, [undefined, 51, 51])
    assert.deepEqual(consumed.map(batch => batch.length), [20, 20, 13])
    assert.deepEqual(consumed.flat(), Array.from({ length: 53 }, (_, i) => 48 + i))
    clearOfflineFiles(options.stateFile, saved)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('small offline backlogs are consumed silently through the inclusive threshold', async () => {
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const { createMockQQ } = await loadModule('mock-qq/index')
  const { AUTO_OFFLINE_LIMIT } = await loadModule('qq-agent-loop/offline')
  for (const count of [0, 1, 2, AUTO_OFFLINE_LIMIT]) {
    const dir = mkdtempSync(join(tmpdir(), 'small-offline-'))
    const stateFile = join(dir, 'agent.json')
    const now = () => 1700000000000
    const mock = createMockQQ(now)
    const chatId = 'group:30001'
    const rec = mock.send(chatId, '20001', 'test')
    const sub = { id: 'sub-1', title: 'watch', jobId: null, scope: [{ chatId, senders: null }],
      trigger: { type: 'keyword', keywords: [] }, once: false, triggerAction: 'report',
      status: 'active', triggeredCount: 0, createdAt: 0, lastTriggeredAt: null }
    writeFileSync(stateFile, JSON.stringify({ lastOnlineAt: now() - 5000, jobs: [], schedulers: [], subscriptions: [sub] }))
    const before = mock.provider.readMessages('private:10000', Infinity).length
    const readOfflineFeed = id => {
      if (count === 2 && id === chatId) return [{ ...rec, at: now() - 6000, mid: 'late', src: 'backfill', bf: 'restart' }]
      return []
    }
    const windowFile = join(dir, 'windows.json')
    if (count === 2) writeFileSync(windowFile, JSON.stringify({ conversations: { [chatId]: 0 } }))
    let wakes = 0
    const loop = createAgentLoop({ stateFile, windowFile, readOfflineFeed, provider: mock.provider, now,
      llm: () => ({ async chat() { wakes++; return say('') } }),
      offlinePage: async (_, end = count + 1, size) => [ { ...rec, mid: 'before', at: now() - 6000 },
        ...Array.from({length: count}, (_, i) => ({ ...rec, mid: String(i), at: now() - 1000 }))
      ].map((r, seq) => ({ ...r, seq, src: 'backfill', bf: 'restart' })).slice(Math.max(0, end - size), end) })
    try {
      await loop.idle()
      assert.equal(mock.provider.readMessages('private:10000', Infinity).length, before)
      assert.equal(loop.snapshot().subscriptions[0].triggeredCount, count === 2 ? 3 : count)
      assert.equal(wakes, count === 2 ? 3 : Math.ceil(count / 20))
    } finally {
      loop.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('offline range resolves owner calendar expressions at Shanghai midnight', async () => {
  const { resolveRange } = await loadModule('qq-agent-loop/offline')
  const now = Date.parse('2026-11-24T00:15:00+08:00')
  const from = now - 40 * 86400000
  const choose = args => resolveRange(args, from, now, now)
  assert.equal(choose({ lastWeekday: 3 }), Date.parse('2026-11-18T00:00:00+08:00'))
  assert.equal(choose({ dayOfMonth: 24 }), Date.parse('2026-11-24T00:00:00+08:00'))
  assert.equal(choose({ dayOfMonth: 31 }), Date.parse('2026-10-31T00:00:00+08:00'))
  assert.equal(choose({ lookbackHours: 24 }), now - 86400000)
  assert.equal(choose({ action: 'all' }), from)
  assert.equal(choose({ action: 'skip' }), 'skip')
  assert.throws(() => choose({ date: '2026-02-30' }))
})

test('已结束任务在 72 小时后移出热区，历史跨重启可查且任务编号不重用', async t => {
  const [{ createAgentLoop }, { openAgentState }] = await Promise.all([
    loadModule('qq-agent-loop/index'), loadModule('qq-agent-loop/persistence'),
  ])
  const dir = mkdtempSync(join(tmpdir(), 'qq-agent-archive-'))
  const stateFile = join(dir, 'agent.json')
  const archiveFile = join(dir, 'agent-archive.json')
  const day = 86_400_000
  let clock = Date.parse('2026-11-20T10:00:00+08:00')
  const now = () => clock
  const seed = openAgentState(stateFile, now)
  const job = seed.store.createJob({ name: '旧报告', state: 'running', abstract: '已交付' })
  const subscription = seed.store.createSubscription({ jobId: job.id, title: '等复核', scope: [],
    trigger: { type: 'keyword', keywords: [] }, once: false, triggerAction: '原订阅动作' })
  const scheduler = { id: 'sch-1', jobId: null, title: '独立提醒', trigger: { type: 'once', at: clock + 1000 },
    triggerAction: '原定时动作', nextRunAt: null, status: 'ended', endedAt: clock, runCount: 1, lastRunAt: clock, createdAt: clock }
  seed.store.replaceEntities({ ...seed.store.entities(), schedulers: [scheduler] })
  seed.store.updateJob(job.id, { state: 'done' })
  const endedAt = clock
  clock += day
  seed.store.addToolResult(job.id, { name: 'job', params: {}, returns: { detail: '原始工具明细' }, at: clock })
  seed.save()

  const requests = []
  const replies = []
  const provider = { ownerUin: '100', selfUin: '200', listContacts: () => [], readMessages: () => [],
    sendMessage: async () => ({ ok: true, mid: 'sent' }) }
  const options = { provider, stateFile, now, llm: () => ({
    async chat(request) {
      requests.push(structuredClone(request))
      return replies.shift() ?? say('')
    },
  }) }
  let runtime = createAgentLoop(options)
  t.after(() => { runtime.close(); rmSync(dir, { recursive: true, force: true }) })
  let serial = 0
  async function message(...toolCalls) {
    replies.push({ text: '', toolCalls })
    const mid = String(++serial)
    runtime.handle({ kind: 'private', chatId: 'private:100', uid: '100', nick: '主人', at: now(), src: 'live',
      mid, seq: serial, text: '查历史', recalled: false, segs: ['text'] })
    await runtime.idle()
  }
  function output(id) {
    const item = requests.at(-1).messages.find(message => message.toolCallId === id)
    return JSON.parse(item.content[0].text)
  }

  clock = endedAt + 3 * day - 1
  await runtime.idle()
  runtime.tickSchedulers()
  assert.equal(runtime.snapshot().jobs.length, 1)
  await message(call('queryHistory', { keyword: '报告' }, 'recent'), call('queryJobs', {}, 'list'),
    call('queryJobs', { id: job.id, toolResultOffset: 0 }, 'ledger'))
  assert.doesNotMatch(requests[0].messages[0].content[0].text, /旧报告|等复核|独立提醒/)
  assert.deepEqual(output('recent').records.map(record => record.id), [job.id])
  assert.equal(output('list').jobs[0].toolExecutionCount, 1)
  assert.equal(output('list').jobs[0].toolExecutionResults, undefined)
  assert.equal(output('ledger').job.toolExecutionResults[0].returns.detail, '原始工具明细')

  clock++
  runtime.tickSchedulers()
  const saved = JSON.parse(readFileSync(stateFile, 'utf8'))
  assert.deepEqual([saved.jobs, saved.subscriptions, saved.schedulers], [[], [], []])
  const cold = readFileSync(archiveFile, 'utf8')
  assert.doesNotMatch(cold, /原始工具明细|原订阅动作|原定时动作/)
  assert.deepEqual(JSON.parse(cold).map(record => record.id), [job.id, subscription.id, scheduler.id])

  runtime.close()
  runtime = createAgentLoop(options)
  await runtime.idle()
  await message(call('queryHistory', { fromTime: '2026-11-20T00:00:00+08:00' }, 'old'),
    call('job', { name: '再做一次报告', state: 'running' }, 'new'))
  assert.equal(output('old').records.length, 3)
  assert.equal(output('new').id, 'job-2')
  runtime.reset()
  assert.deepEqual(JSON.parse(readFileSync(archiveFile, 'utf8')), [])
})

test('冷区已写入但热区保存失败时，重试不会丢失或重复归档记录', async t => {
  const [{ openArchive }, { createStore }] = await Promise.all([
    loadModule('qq-agent-loop/archive'), loadModule('qq-agent-loop/store'),
  ])
  const dir = mkdtempSync(join(tmpdir(), 'qq-agent-archive-retry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createStore(() => 1)
  const job = store.createJob({ name: '只归档一次', state: 'stopped' })
  const archive = openArchive(join(dir, 'agent.json'), store)
  const now = 3 * 86_400_000 + 1
  assert.throws(() => archive.archiveDue(now, new Set(), () => { throw new Error('热区写入失败') }), /热区写入失败/)
  assert.equal(store.job(job.id), job)
  assert.equal(archive.job(job.id), undefined)
  archive.archiveDue(now, new Set(), () => {})
  assert.equal(store.job(job.id), null)
  const history = archive.query({}, { ownerUin: '100', botUin: '200' })
  assert.deepEqual(history.records.map(record => record.id), [job.id])
})

test('主人可以立即归档单项或全部已结束任务，群消息不能触发归档', async t => {
  const [{ createAgentLoop }, { openAgentState }] = await Promise.all([
    loadModule('qq-agent-loop/index'), loadModule('qq-agent-loop/persistence'),
  ])
  const dir = mkdtempSync(join(tmpdir(), 'qq-agent-manual-archive-'))
  const stateFile = join(dir, 'agent.json')
  const now = () => Date.parse('2026-11-26T20:00:00+08:00')
  const seed = openAgentState(stateFile, now)
  const first = seed.store.createJob({ name: '交付报告', state: 'running' })
  const second = seed.store.createJob({ name: '停止跟进', state: 'stopped' })
  const active = seed.store.createJob({ name: '进行中', state: 'running' })
  const groupScope = [{ kind: 'group', chatId: 'group:300', senders: null }]
  const subscribe = (jobId, title) => seed.store.createSubscription({ jobId, title, scope: groupScope,
    trigger: { type: 'keyword', keywords: [] }, once: false, triggerAction: '处理提醒' })
  const linked = subscribe(first.id, '报告通知')
  const standalone = subscribe(null, '独立订阅')
  const live = subscribe(active.id, '触发群消息')
  const schedule = seed.store.createScheduler({ jobId: first.id, title: '检查报告',
    trigger: { type: 'once', at: now() + 60_000 }, triggerAction: '检查资料', nextRunAt: now() + 60_000 })
  seed.store.updateJob(first.id, { state: 'done' })
  seed.store.updateSubscription(standalone.id, { status: 'ended' })
  seed.save()

  const provider = { ownerUin: '100', selfUin: '200', listContacts: () => [], readMessages: () => [],
    sendMessage: async () => ({ ok: true, mid: 'sent' }) }
  const requests = []
  let args
  const runtime = createAgentLoop({ stateFile, provider, now, llm: () => ({
    async chat(request) {
      requests.push(structuredClone(request))
      return request.messages.length === 1 ? { text: '', toolCalls: [call('archiveJobs', args)] } : say('')
    },
  }) })
  t.after(() => { runtime.close(); rmSync(dir, { recursive: true, force: true }) })
  await runtime.idle()

  let seq = 0
  async function request(text, toolArgs, kind = 'private') {
    args = toolArgs
    requests.length = 0
    const mid = String(++seq)
    runtime.handle({ kind, chatId: kind === 'private' ? 'private:100' : 'group:300', uid: '100', nick: '主人',
      at: now(), src: 'live', mid, seq, text, recalled: false, segs: ['text'] })
    await runtime.idle()
    const result = requests.at(-1).messages.find(message => message.role === 'tool')
    return JSON.parse(result.content[0].text)
  }

  assert.equal((await request('归档', { all: true }, 'group')).ok, false)
  assert.equal(requests[0].tools.some(tool => tool.name === 'archiveJobs'), false)
  assert.equal((await request('归档', {})).ok, false)
  assert.match((await request('归档进行中的任务', { jobId: active.id })).error, /尚未结束/)
  assert.deepEqual(await request('归档交付报告', { jobId: first.id }), { ok: true, archivedCount: 1, jobId: first.id })
  assert.deepEqual(runtime.snapshot().jobs.map(job => job.id), [second.id, active.id])
  assert.equal((await request('再归档交付报告', { jobId: first.id })).alreadyArchived, true)
  assert.deepEqual(await request('归档', { all: true }), { ok: true, archivedCount: 1 })
  assert.match(requests[0].system, /只说「删掉」「清除」「清理」时传 all: true/)

  const saved = JSON.parse(readFileSync(stateFile, 'utf8'))
  assert.deepEqual(saved.jobs.map(job => job.id), [active.id])
  assert.deepEqual(saved.subscriptions.map(item => item.id), [standalone.id, live.id])
  assert.deepEqual(saved.schedulers, [])
  const records = JSON.parse(readFileSync(join(dir, 'agent-archive.json'), 'utf8'))
  assert.deepEqual(records.map(record => record.id), [first.id, linked.id, schedule.id, second.id])
})

test('暂停跨重启保留任务、订阅、定时和未处理消息，恢复后只消费一次', async t => {
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const { createMockQQ } = await loadModule('mock-qq/index')
  const dir = mkdtempSync(join(tmpdir(), 'qq-agent-pause-'))
  let clock = 1_700_000_000_000
  const mock = createMockQQ(() => clock)
  const script = scriptedLlm([
    { text: '', toolCalls: [call('job', { name: '等群回复', state: 'running' })] },
    { text: '', toolCalls: [
      call('subscription', { title: '群回复', jobId: 'job-1', scope: [{ chatId: 'group:30001', kind: 'group' }],
        trigger: { type: 'keyword', keywords: ['到了'] }, once: true, triggerAction: '通知主人' }),
      call('scheduler', { title: '稍后提醒', jobId: 'job-1', trigger: { type: 'once', at: clock + 60000 },
        triggerAction: '提醒主人' }),
    ] },
    say(''), { text: '', toolCalls: [call('sendMessage', { target: { kind: 'private', chatId: 'private:10000' }, text: '恢复后回复' })] }, say(''),
  ])
  const options = { provider: mock.provider, now: () => clock, stateFile: join(dir, 'agent.json'), llm: () => script.client }
  let agent = createAgentLoop(options)
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }) })
  mock.setAgent(rec => agent.handle(rec))
  mock.send('private:10000', '10000', '等群回复')
  await agent.idle()
  const entities = () => {
    const { jobs, subscriptions, schedulers } = agent.snapshot()
    return structuredClone({ jobs, subscriptions, schedulers })
  }
  const before = entities()
  assert.equal(before.subscriptions.length, 1)
  assert.equal(before.schedulers.length, 1)
  agent.setEnabled(false)
  clock += 61000
  agent.tickSchedulers()
  mock.send('group:30001', '20001', '到了')
  agent.close()
  agent = createAgentLoop({ ...options, enabled: false })
  agent.tickSchedulers()
  await agent.idle()
  assert.deepEqual(entities(), before)
  assert.equal(script.remaining(), 2)
  agent.setEnabled(true)
  agent.setEnabled(true)
  await agent.idle()
  assert.equal(script.remaining(), 0)
  assert.equal(agent.snapshot().subscriptions[0].status, 'ended')
  assert.equal(agent.snapshot().schedulers[0].missedRunAt, before.schedulers[0].nextRunAt)
  assert.equal(mock.provider.readMessages('private:10000', Infinity).filter(rec => rec.text === '恢复后回复').length, 1)
})

test('开关快速关开后丢弃旧模型回复，从安全位置继续处理', async t => {
  const { createAgentLoop } = await loadModule('qq-agent-loop/index')
  const { createMockQQ } = await loadModule('mock-qq/index')
  const mock = createMockQQ(Date.now)
  const started = Promise.withResolvers()
  const result = Promise.withResolvers()
  let calls = 0
  const agent = createAgentLoop({ provider: mock.provider, llm: () => ({ async chat({ signal }) {
    if (++calls === 1) { started.resolve(signal); return result.promise }
    return say('新回复')
  } }) })
  t.after(() => agent.close())
  mock.setAgent(rec => agent.handle(rec))
  mock.send('private:10000', '10000', '请回复')
  const signal = await started.promise
  agent.setEnabled(false)
  assert.ok(signal.aborted)
  agent.setEnabled(true)
  result.resolve(say('旧回复'))
  await agent.idle()
  assert.equal(calls, 2)
  const messages = mock.provider.readMessages('private:10000', Infinity)
  assert.equal(messages.filter(rec => rec.text === '旧回复').length, 0)
  assert.equal(messages.filter(rec => rec.text === '新回复').length, 1)
})
