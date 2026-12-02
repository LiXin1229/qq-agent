// Luma · 宿主半边（DSH 插件入口）
//
// 只做装配：建日志器 → 建控制面 → 挂面板路由 → 接插件生命周期。
// 具体分层：
//   - host/control.ts：配置、SnowLuma 进程与接入、状态快照（不认 HTTP）
//   - host/routes.ts：/luma/api/* 的 HTTP 语义（不做业务判断）
//   - onebot/snowluma/：SnowLuma 检测、控制台客户端、进程管理
//   - onebot/gateway.ts：OneBot 事件接入（正向 WS + 断线重连）
//   - qq-msg-store/：感知层（权限 / feed / 回补 / 事件入口），只从 index.ts 导入
// 还没做的：会话 / 订阅 / 任务 / 审批回路（见 markdown/分步实现方案.md 第 3 步起）。
//
// 注意：这个文件是 TypeScript 源码，DSH 实际加载的是 scripts/build-host.mjs 打出来的 dist/host.js。
// 改完必须 `npm run build:host` 并重启 DSH。

import { createMessageWindows } from './qq-agent-loop/index.js'
import { dataDir } from './core/store.js'
import { createLogger } from './core/logger.js'
import { createControl } from './host/control.js'
import { createDshSessions } from './host/dsh-sessions.js'
import { registerRoutes } from './host/routes.js'
import { createMockQQ, registerMockRoutes } from './mock-qq/index.js'
import { createLiveChatProvider } from './onebot/chat-provider.js'
import { createEventClient } from './onebot/gateway.js'
import { fetchSnowLumaPrivateHistory } from './onebot/snowluma/private-history.js'
import {
  createAgentLoop,
  createHostLlm,
  registerAgentRoutes,
} from './qq-agent-loop/index.js'
import type { AgentLoop, AgentLoopOptions, HostAttachments, HostDefaultModel, HostLlmService } from './qq-agent-loop/index.js'
import { createFeedRuntime, fetchGroupHistory, type FeedRecord } from './qq-msg-store/index.js'
import type { HostContext } from './types/host-context.js'

/** 插件名：与 cordis.patch.yml 里的 id 一致，日志和面板里都按这个名字找它。 */
export const name = 'luma'

/** 需要的宿主服务：面板接口要用 webServer；没有它就只跑后台的 SnowLuma 管理。 */
export const inject = ['webServer']

/** 面板接口前缀，网页半边写死同一个值。 */
const PREFIX = '/luma/api'
const devMode = process.env.LUMA_DEV_MODE === '1'

/**
 * 插件挂载入口，由 DSH 在激活该插件时调用。
 * @param ctx DSH 宿主上下文（用到的服务见 src/types/host-context.ts）。
 */
export function apply(ctx: HostContext): void {
  const logger = createLogger({ dsh: ctx })
  const log = logger.child('core')
  const windowFile = dataDir('message-windows.json')
  const liveWindows = createMessageWindows(windowFile, Date.now)
  let liveAgent: AgentLoop | undefined
  let accountChanged = false
  const control = createControl(logger, () => {
    accountChanged = true
    liveAgent?.cancelForAccountChange()
  }, enabled => liveAgent?.setEnabled(enabled))
  let dispatchLive: ((rec: FeedRecord) => void) | undefined
  let active = true
  const storeLog = logger.child('store')
  // const historyLog = logger.child('history')
  const runtime: ReturnType<typeof createFeedRuntime> = createFeedRuntime({
    // 主人号每次现取：面板改号后权限短路与回补立即跟随（与 Policy 热生效口径一致）
    ownerUin: () => control.config().config.userQQ,
    selfUin: () => control.config().config.botQQ,
    log: storeLog,
    dispatch: (rec) => dispatchLive?.(rec),
    // 回补靠它拉网关历史；地址每次现读，面板改了配置下一轮自动生效
    fetch: async (chatId, page) => {
      const endpoint = control.endpoint()
      if (chatId.startsWith('group:')) {
        return fetchGroupHistory(endpoint, chatId.slice('group:'.length), {
          ...page,
          // trace: { source: 'store', log: historyLog },
        })
      }
      if (chatId.startsWith('private:')) {
        const { botQQ, snowluma } = control.config().config
        return fetchSnowLumaPrivateHistory(endpoint, {
          dir: snowluma.dir,
          botQQ,
          userId: chatId.slice('private:'.length),
          count: page.count,
          messageId: page.messageId,
          canRead: () => {
            const current = control.config().config
            return active && current.botQQ === botQQ && current.snowluma.dir === snowluma.dir &&
              runtime.access.canRead(chatId)
          },
          log: storeLog,
          // historyLog,
        })
      }
      throw new Error(`会话 id 不合法：${chatId}`)
    },
  })

  const liveChat = createLiveChatProvider({
    runtime,
    account: () => control.config().config,
    endpoint: () => control.endpoint(),
    active: () => active,
    agentEnabled: () => control.config().config.agentEnabled,
    // historyLog,
  })

  /** 真实和模拟 Agent 复用模型接入，各自管理状态和生命周期。 */
  function startAgent(options: Omit<AgentLoopOptions, 'llm' | 'log'>): AgentLoop {
    return createAgentLoop({
      ...options,
      windowFile,
      ownerRoundBudget: () => control.config().config.ownerRoundBudget,
      toolLogMaxChars: () => control.config().config.toolLogMaxChars,
      llm: () =>
        createHostLlm({
          getLlm: () => ctx.get('llm') as HostLlmService | undefined,
          getModel: () => ctx.get('agentDefaultModel') as HostDefaultModel | undefined,
          getAttachments: () => ctx.get('attachments') as HostAttachments | undefined,
        }),
      log: (line) => log.info(line),
    })
  }

  const webServer = ctx.webServer
  if (!webServer) {
    log.warn('宿主没有 webServer 服务，面板接口不注册（后台的 SnowLuma 管理照常）')
  } else {
    registerRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      control,
      runtime,
      listSessionContacts: liveChat.listSessionContacts,
      messageWindows: () => liveWindows.snapshot(liveChat.provider.listContacts().filter(chat => chat.canRead).map(chat => chat.chatId),
        `private:${liveChat.provider.ownerUin}`),
      setMessageWindow: (chatId, value) => liveWindows.setConversation(chatId, value),
      // 真实 agent 懒创建：事件接入并核对登录号后才存在
      liveAgent: () => liveAgent?.snapshot() ?? null,
    })
  }

  if (webServer && devMode) {
    // mock-qq：agent 调试面板用的模拟 QQ（内存态，不连 SnowLuma、不写 feed）。
    const mock = createMockQQ(Date.now, dataDir('mock-qq.json'))
    registerMockRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      mock,
    })

    // agent-loop：面板上以人类身份发的每条消息都会回调到 handle；
    // 模型走宿主 llm 服务（每次唤醒现取，服务后注册也能用上）。
    const mockAgent = startAgent({
      provider: mock.provider,
      stateFile: dataDir('mock-agent.json'),
      offlinePage: async (chatId, before, count) => {
        const history = mock.provider.readMessages(chatId, Infinity)
        const end = before ?? history.length
        const start = Math.max(0, end - count)
        return history.slice(start, end).map((rec, index) => ({
          ...rec, seq: start + index, src: 'backfill', bf: 'restart',
        }))
      },
    })
    ctx.effect(() => () => mockAgent.close(), 'luma: 模拟 Agent')
    registerAgentRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      agent: mockAgent,
    })
    mock.setAgent((rec) => mockAgent.handle(rec))
  }

  // OneBot 事件接入（分步实现方案第 0 步）：连 SnowLuma 的正向 WS 收全量事件。
  // 地址每次尝试都现读，面板改了 SnowLuma 目录 / 机器人号下一轮自动生效。
  const live = createEventClient({
    endpoint: () => control.endpoint(),
    expectUin: () => control.config().config.botQQ,
    onEvent: (ev) => {
      const { botQQ, userQQ } = control.config().config
      const verified = botQQ !== '' && userQQ !== '' && botQQ !== userQQ && String(ev.self_id ?? '') === botQQ
      if (active && verified) {
        if (!liveAgent) {
          const loop = startAgent({
            provider: liveChat.provider,
            enabled: control.config().config.agentEnabled,
            stillAvailable: rec => runtime.feed.read(rec.chatId, { fromAt: rec.at, toAt: rec.at })
              .some(current => current.mid === rec.mid && current.uid === rec.uid && !current.recalled),
            offlinePage: liveChat.historyPage,
            waitForOfflineFeed: () => runtime.idle(),
            readOfflineFeed: chatId => liveChat.provider.readMessages(chatId, Infinity),
            messageWindows: liveWindows,
            stateFile: dataDir('agent.json'),
            canRead: (chatId) => runtime.access.canRead(chatId),
            canWrite: (chatId) => runtime.access.canWrite(chatId),
            dshSessions: createDshSessions(ctx),
          })
          liveAgent = loop
          if (accountChanged) loop.cancelForAccountChange()
          liveChat.provider.onMessage((rec) => loop.handle(rec))
        }
        dispatchLive = liveChat.dispatch
      }
      try {
        runtime.ingress.onEvent(ev)
      } finally {
        dispatchLive = undefined
      }
    },
    // 连接就绪 + 登录号核对通过（self_id 不符的会被丢弃并断开）→ 排一次 restart 回补；
    // 上面 SnowLuma 启动后那条仍然保留：没配 WS 地址时靠它兜底
    onReady: () => runtime.start(),
    onReconnect: ({ from, to }) => runtime.noteDisconnect(from, to),
    log: logger.child('gateway'),
  })

  ctx.effect(
    () => () => {
      active = false
      liveAgent?.close()
      // 卸载即 flush，不挂 process.on('exit')
      void runtime.close()
    },
    'luma: 感知层存储',
  )

  ctx.effect(() => {
    // 勾了「自动启动」就把 SnowLuma 拉起来；起来之后再补一次历史：
    // DSH 关闭期间的消息还在网关里，太早拉会连不上。
    // 只兜底「没配 WS 地址」的场景（那时 onReady 永远不会来）；配了 WS 就等
    // 「连接就绪且登录号核对通过」的 onReady——连的不是助手自己的号时绝不拉历史（行为表 S-01）
    void control.start().then(() => {
      if (control.endpoint().wsUrl === '') runtime.start()
    })
    return () => {
      control.stop()
    }
  }, 'luma: SnowLuma 管理')

  ctx.effect(() => {
    // 事件客户端：连接循环自带重试与退避，SnowLuma 没起来就先空转重探
    live.start()
    return () => {
      void live.stop()
    }
  }, 'luma: OneBot 事件接入')
}
