// Luma · 面板的公共 UI：图标、警示条、模块导航。
// 只做展示，不读接口、不做业务判断；样式集中在 styles.css。

import * as React from 'react'

/**
 * 机器人图标：纯展示，颜色沿用 currentColor。
 * @param props.size 边长（侧栏 16/20px，面板里可以放大）。
 * @returns 装饰性 SVG。
 */
export function ChatGlyph({ size }: { size: number }): React.ReactElement {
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
 * 返回图标：向左的箭头，颜色沿用 currentColor。
 * @param props.size 边长，默认 14px。
 * @returns 装饰性 SVG。
 */
export function BackGlyph({ size = 14 }: { size?: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 12H5" />
      <path d="m11 6-6 6 6 6" />
    </svg>
  )
}

/**
 * 警示图标：三角感叹号，颜色由父级 CSS 控制。
 * @param props.size 边长，默认 14px。
 * @returns 装饰性 SVG。
 */
export function WarnGlyph({ size = 14 }: { size?: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 4.6 3.4 19h17.2L12 4.6z" />
      <path d="M12 10v4.2" />
      <path d="M12 17.4h.01" />
    </svg>
  )
}

/**
 * 提示条：warn 用状态色淡底，idle 用中性底色。
 * @param props.tone 语义（warn / idle）。
 * @param props.children 一句话说明。
 * @returns 提示条。
 */
export function Alert({ tone, children }: { tone: 'warn' | 'idle'; children: React.ReactNode }): React.ReactElement {
  return (
    <div className={`luma-alert${tone === 'idle' ? ' idle' : ''}`}>
      <WarnGlyph />
      <span>{children}</span>
    </div>
  )
}

/** 导航项：一个模块。 */
export interface NavItem {
  id: string
  label: string
}

/**
 * 模块导航：竖排列表（DSH 设置页同款），当前项用选中底色。
 * @param props.items 模块列表。
 * @param props.current 当前模块 id。
 * @param props.onSelect 点击后的回调。
 * @returns 导航列表。
 */
export function NavBar(props: { items: readonly NavItem[]; current: string; onSelect: (id: string) => void }): React.ReactElement {
  return (
    <nav className="luma-nav" role="tablist" aria-orientation="vertical" aria-label="Luma 模块">
      {props.items.map((item) => (
        <button key={item.id} type="button" role="tab" aria-selected={item.id === props.current}
          className={`luma-tab${item.id === props.current ? ' on' : ''}`} onClick={() => props.onSelect(item.id)}>
          {/* 图标位先留空（16×16），后续换成 svg，不影响文字对齐。 */}
          <span className="luma-tab-icon" aria-hidden="true" />
          <span className="luma-tab-label">{item.label}</span>
        </button>
      ))}
    </nav>
  )
}
