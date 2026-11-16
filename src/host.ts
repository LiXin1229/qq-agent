// Luma · 宿主半边（DSH 插件入口）
//
// 只做装配：建日志器 → 建控制面 → 挂面板路由 → 接插件生命周期。
// 具体分层：
//   - host/control.ts：配置、SnowLuma 进程与接入、状态快照（不认 HTTP）
//   - host/routes.ts：/luma/api/* 的 HTTP 语义（不做业务判断）
//   - onebot/snowluma/：SnowLuma 检测、控制台客户端、进程管理
// 还没做的：QQ 网关连接（OneBot v11，正在重写）、聊天中枢。
//
// 注意：这个文件是 TypeScript 源码，DSH 实际加载的是 scripts/build-host.mjs 打出来的 dist/host.js。
// 改完必须 `npm run build:host` 并重启 DSH。

import { createLogger } from './core/logger.js'
import { createControl } from './host/control.js'
import { registerRoutes } from './host/routes.js'
import { fetchFriendHistory, fetchGroupHistory } from './onebot/history.js'
import { createFeedRuntime } from './store/runtime.js'
import type { HostContext } from './types/host-context.js'

/** 插件名：与 cordis.patch.yml 里的 id 一致，日志和面板里都按这个名字找它。 */
export const name = 'luma'

/** 需要的宿主服务：面板接口要用 webServer；没有它就只跑后台的 SnowLuma 管理。 */
export const inject = ['webServer']

/** 面板接口前缀，网页半边写死同一个值。 */
const PREFIX = '/luma/api'

/**
 * 插件挂载入口，由 DSH 在激活该插件时调用。
 * @param ctx DSH 宿主上下文（用到的服务见 src/types/host-context.ts）。
 */
export function apply(ctx: HostContext): void {
  const logger = createLogger({ dsh: ctx })
  const log = logger.child('core')
  const control = createControl(logger)
  // 权限 / 存储 / 回补的运行时；主人号与机器人号取当前配置快照，
  // 配置改号后面板路由会用旧值——完整重建留给后续的宿主装配步骤。
  const settings = control.config().config
  const runtime = createFeedRuntime({
    ownerUin: settings.userQQ,
    selfUin: settings.botQQ,
    log: logger.child('store'),
    // 回补靠它拉网关历史；地址每次现读，面板改了配置下一轮自动生效
    fetch: async (chatId, page) => {
      const endpoint = control.endpoint()
      if (chatId.startsWith('group:')) {
        return fetchGroupHistory(endpoint, chatId.slice('group:'.length), { seq: page.seq, count: page.count })
      }
      if (chatId.startsWith('private:')) {
        return fetchFriendHistory(endpoint, chatId.slice('private:'.length), {
          seq: page.seq,
          count: page.count,
        })
      }
      throw new Error(`会话 id 不合法：${chatId}`)
    },
  })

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
    })
  }

  ctx.effect(
    () => () => {
      // 卸载即 flush，不挂 process.on('exit')
      void runtime.close()
    },
    'luma: 感知层存储',
  )

  ctx.effect(() => {
    // 勾了「自动启动」就把 SnowLuma 拉起来；起来之后再补一次历史：
    // DSH 关闭期间的消息还在网关里，太早拉会连不上
    void control.start().then(() => runtime.start())
    return () => {
      control.stop()
    }
  }, 'luma: SnowLuma 管理')
}
