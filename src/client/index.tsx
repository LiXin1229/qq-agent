// Luma · 网页半边（骨架）：侧栏 NavBar 入口 + 点击后打开的面板。
//
// 骨架阶段只做两件事：
//   1. 在侧栏面板列表（sidebar.panellist）里注册一个入口；
//   2. 在主面板区（main）注册同 id 的页面，点入口就跳过去。
// 面板不读任何后端接口，只验证「装好插件 → 侧栏出现入口 → 点开是新面板」这条链路。

import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'

import * as React from 'react'
// 只引类型：这两个包运行时装在 DSH 客户端里，import type 不会被打进产物。
import type {} from '@deepseek-ai/dsh-client-ui-layout/client' // 声明 main 主面板 slot
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client' // 给 ctx 补上 slots 服务
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client' // 声明 sidebar.panellist 的 props

/** 面板 id：侧栏入口和主面板用同一个 id，DSH 靠它把点击和页面配对。 */
const PANEL_ID = 'luma'

/** 侧栏入口显示的名字（也是无障碍名称和折叠时的提示）。 */
const PANEL_LABEL = 'qq-agent'

/** 面板样式：只跟随 DSH 的主题变量，浅色 / 深色自动切换。 */
const CSS = `
.luma-root{height:100%;overflow:auto;box-sizing:border-box;padding:var(--dsh-frame-top-clearance,24px) 0 40px;
  background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2328);
  font-family:var(--dsh-font-family-ui,inherit);font-size:13px;line-height:1.6}
.luma-wrap{max-width:880px;margin:0 auto;padding:0 28px}
.luma-hero{display:flex;align-items:center;gap:16px;padding:20px;border-radius:16px;
  border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));background:var(--dsw-alias-bg-layer-1,#fff)}
.luma-hero h1{margin:0;font-size:20px;font-weight:650;letter-spacing:.4px}
.luma-hero p{margin:2px 0 0;color:var(--dsw-alias-label-secondary,#57606a)}
.luma-mark{width:44px;height:44px;flex:none;color:var(--dsw-alias-brand-primary,#3d7fd6)}
.luma-card{margin-top:12px;padding:18px 20px;border-radius:14px;
  border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));background:var(--dsw-alias-bg-layer-1,#fff)}
.luma-card h2{margin:0 0 6px;font-size:14px;font-weight:620}
.luma-card p{margin:0;color:var(--dsw-alias-label-secondary,#57606a)}
.luma-ok{display:inline-flex;align-items:center;gap:6px;margin-top:10px;padding:2px 10px;border-radius:999px;
  font-size:12px;background:var(--dsw-alias-bg-layer-2,#f6f8fa);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08))}
.luma-ok i{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-success-primary,#1a7f37)}
@media (max-width:640px){.luma-wrap{padding:0 14px}.luma-hero{padding:16px}}
`

/**
 * 图标本体：纯展示，颜色沿用 currentColor。
 * @param props.size 边长（侧栏展开 16px / 折叠 20px，面板里可以放大）。
 * @returns 装饰性 SVG。
 */
function ChatGlyph({ size }: { size: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.5 11.5a8 8 0 0 1-11.7 7.1L4 20l1.4-4.4A8 8 0 1 1 20.5 11.5z" />
      <path d="M9 12.6s1.1 1.4 3 1.4 3-1.4 3-1.4" />
      <path d="M9.6 9.4h.01M14.4 9.4h.01" />
    </svg>
  )
}

/**
 * 侧栏入口图标：尺寸和选中态由侧栏通过 props 给。
 * @param props 侧栏给的图标份额：请求的边长和是否选中。
 * @returns 装饰性图标，无障碍名称由侧栏入口的 label 提供。
 */
function LumaIcon({ size }: PropsRuntime<'sidebar.panellist'>): React.ReactElement {
  return <ChatGlyph size={size} />
}

/**
 * 面板主体：骨架阶段只报个到，说明后续内容会在这里长出来。
 * @returns 面板页面。
 */
function LumaPage(): React.ReactElement {
  return (
    <div className="luma-root">
      <style>{CSS}</style>
      <div className="luma-wrap">
        <div className="luma-hero">
          <span className="luma-mark"><ChatGlyph size={44} /></span>
          <div>
            <h1>Luma</h1>
            <p>QQ 聊天助手 · 骨架版</p>
          </div>
        </div>
        <div className="luma-card">
          <h2>骨架已通</h2>
          <p>侧栏入口和这个面板都已经挂上了 DSH 客户端。下一步按 markdown/design.md 填内容：连接向导、聊天中枢、状态。</p>
          <span className="luma-ok"><i />插件网页半边加载正常</span>
        </div>
      </div>
    </div>
  )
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
