// Luma · 网页半边入口：向 DSH 注册侧栏入口和主面板。
//
// 目录结构：
//   page.tsx          面板容器：取数、模块路由、常驻头部（头像 / 状态 / 总开关）
//   panels/connect.tsx 「连接」模块页
//   panels/chat.tsx    「聊天」模块页（占位）
//   panels/messages.tsx「消息调试」模块页（按会话查看本地聊天记录）
//   components/help-tip.tsx 问号图标 + 悬停补充说明气泡
//   ui.tsx            样式表、图标、警示条、模块导航
//   api.ts            宿主接口调用与类型
//
// 这里只保留插件注册相关的东西，界面都在上面几个文件里。

import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'

import * as React from 'react'
// 只引类型：这两个包运行时装在 DSH 客户端里，import type 不会被打进产物。
import type {} from '@deepseek-ai/dsh-client-ui-layout/client' // 声明 main 主面板 slot
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client' // 给 ctx 补上 slots 服务
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client' // 声明 sidebar.panellist 的 props

import { LumaPage } from './page'
import { ChatGlyph } from './ui'

/** 面板 id：侧栏入口和主面板用同一个 id，DSH 靠它把点击和页面配对。 */
const PANEL_ID = 'luma'

/** 侧栏入口显示的名字（也是无障碍名称和折叠时的提示）。 */
const PANEL_LABEL = 'QQ助手'

/**
 * 侧栏入口图标：尺寸和选中态由侧栏通过 props 给。
 * @param props 侧栏给的图标份额：请求的边长和是否选中。
 * @returns 装饰性图标，无障碍名称由侧栏入口的 label 提供。
 */
function LumaIcon({ size }: PropsRuntime<'sidebar.panellist'>): React.ReactElement {
  return <ChatGlyph size={size} />
}

/** 需要的客户端服务：slots 不在就不注册任何 UI，插件其余部分照常运行。 */
export const inject = ['slots']

/**
 * 插件挂载入口：注册侧栏入口与它对应的面板。
 * ctx.slots 由 ui-renderer 提供；inject 声明了依赖，所以这里它一定在。
 * @param ctx 客户端 cordis 上下文。
 */
export function apply(ctx: Context): void {
  // order 20：排在「插件」(0) 和「自动化任务」(10) 后面。
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, LumaPage))
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => PANEL_LABEL }, LumaIcon),
  )
}
