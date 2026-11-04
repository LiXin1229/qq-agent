// Luma · 宿主半边（DSH 插件入口）
//
// 骨架阶段这里只声明插件身份，不启动任何服务：
//   - 不连 OneBot、不建会话、不注册 HTTP 接口
// 后续按 markdown/design.md 的分层顺序往上加：
//   OneBot 服务层（src/onebot/）→ 聊天中枢（src/chat/）→ 面板接口 /luma/api/*
//
// 注意：这个文件是 TypeScript 源码，DSH 实际加载的是 scripts/build-host.mjs
// 打出来的 dist/host.js。改完必须 `npm run build:host` 并重启 DSH。

import type { HostContext } from './types/host-context.js'

/** 插件名：与 cordis.patch.yml 里的 id 一致，日志和面板里都按这个名字找它。 */
export const name = 'luma'

/**
 * 插件挂载入口，由 DSH 在激活该插件时调用。
 * 骨架阶段没有任何服务要做，留空即可；后续所有初始化都写在这里。
 * @param ctx DSH 宿主上下文（用到的服务见 src/types/host-context.ts）。
 */
export function apply(ctx: HostContext): void {
  // 骨架阶段不用 ctx，显式引用一次，避免「声明了却没用」的类型噪音。
  void ctx
}
