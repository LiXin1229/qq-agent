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
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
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
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M19 12H5" />
      <path d="m11 6-6 6 6 6" />
    </svg>
  )
}

/**
 * 标签图标：带圆孔的吊牌，颜色沿用 currentColor。
 * @param props.size 边长，默认 12px。
 * @returns 装饰性 SVG。
 */
export function TagGlyph({ size = 12 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.41l8.7 8.71a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z" />
      <circle cx="7.5" cy="7.5" r="0.8" fill="currentColor" />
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
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 4.6 3.4 19h17.2L12 4.6z" />
      <path d="M12 10v4.2" />
      <path d="M12 17.4h.01" />
    </svg>
  )
}

/** 数字输入框的属性。 */
export interface NumberInputProps {
  /** 当前值。 */
  value: string
  /** 值变化（已过滤非数字，最多 11 位）；只读展示时不用传。 */
  onChange?: (value: string) => void
  /** 占位文字。 */
  placeholder?: string
  /** 只读展示（比如已接入的助理号）。 */
  readOnly?: boolean
  /** 读屏用的名称；外层没有 label 时补一个。 */
  ariaLabel?: string
  /** 整块可点（只读展示时点一下进入修改）；传了鼠标就变成手型。 */
  onClick?: () => void
  /** 失焦时回调（用来立刻保存）。 */
  onBlur?: () => void
}

/**
 * 数字输入框：只收数字、最多 11 位，默认短宽度。
 * @param props 见 NumberInputProps。
 * @returns 输入框。
 */
export function NumberInput({
  value,
  onChange,
  placeholder,
  readOnly,
  ariaLabel,
  onClick,
  onBlur,
}: NumberInputProps): React.ReactElement {
  return (
    <input
      className={`luma-input luma-mono luma-number-input${onClick ? ' luma-clickable' : ''}`}
      placeholder={placeholder}
      aria-label={ariaLabel}
      inputMode="numeric"
      maxLength={11}
      value={value}
      readOnly={readOnly}
      onClick={onClick}
      onBlur={onBlur}
      onChange={onChange ? (event) => onChange(event.target.value.replace(/\D/g, '')) : undefined}
    />
  )
}

/** 文本输入框的属性。 */
export interface TextInputProps {
  /** 当前值。 */
  value: string
  /** 值变化；只读展示时不用传。 */
  onChange?: (value: string) => void
  /** 占位文字。 */
  placeholder?: string
  /** 只读展示（比如 SnowLuma 目录）。 */
  readOnly?: boolean
  /** 整块可点（只读展示时点一下进入修改）；传了鼠标就变成手型。 */
  onClick?: () => void
  /** 是否使用等宽字体：路径类适合，搜索词等普通文本不适合；默认 true。 */
  mono?: boolean
  /** 输入类型，默认 text；搜索框传 search 可保留浏览器自带的清除按钮。 */
  type?: 'text' | 'search'
  /** 读屏用的名称；外层没有 label 时补一个。 */
  ariaLabel?: string
}

/**
 * 文本输入框：比数字输入框宽一些，默认等宽字体，适合路径这类长文本。
 * @param props 见 TextInputProps。
 * @returns 输入框。
 */
export function TextInput({
  value,
  onChange,
  placeholder,
  readOnly,
  onClick,
  mono = true,
  type = 'text',
  ariaLabel,
}: TextInputProps): React.ReactElement {
  return (
    <input
      className={`luma-input${mono ? ' luma-mono' : ''} luma-text-input${onClick ? ' luma-clickable' : ''}`}
      type={type}
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      readOnly={readOnly}
      onClick={onClick}
      onChange={onChange ? (event) => onChange(event.target.value) : undefined}
    />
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
export function NavBar(props: {
  items: readonly NavItem[]
  current: string
  onSelect: (id: string) => void
}): React.ReactElement {
  return (
    <nav className="luma-nav" role="tablist" aria-orientation="vertical" aria-label="Luma 模块">
      {props.items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={item.id === props.current}
          className={`luma-tab${item.id === props.current ? ' on' : ''}`}
          onClick={() => props.onSelect(item.id)}
        >
          {/* 图标位先留空（16×16），后续换成 svg，不影响文字对齐。 */}
          <span className="luma-tab-icon" aria-hidden="true" />
          <span className="luma-tab-label">{item.label}</span>
        </button>
      ))}
    </nav>
  )
}
