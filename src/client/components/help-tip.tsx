// Luma · 补充说明：问号图标，鼠标悬停时在上方浮出一层 DSH 风格的小气泡。
// 气泡内容由 children 插槽定义；只做展示，不读接口。

import * as React from 'react'

/** HelpTip 的输入。 */
export interface HelpTipProps {
  /** 气泡内容（插槽）：一句话补充说明，文本或简单节点都可以。 */
  children: React.ReactNode
  /** 问号图标边长，默认 16px。 */
  size?: number
  /** 根节点样式，常用来设置 margin（图标与相邻文字之间的间距）。 */
  style?: React.CSSProperties
}

/**
 * 问号图标 + 悬停气泡。
 * 只在有指针的设备上通过 CSS 展示（触摸屏不触发），键盘 focus 不触发。
 * @param props 见 HelpTipProps。
 * @returns 图标与气泡；气泡通过 aria-describedby 关联到外层容器。
 */
export function HelpTip({ children, size = 16, style }: HelpTipProps): React.ReactElement {
  const id = React.useId()
  return (
    <span className="luma-tip" aria-describedby={id} style={style}>
      {/* 问号圆圈沿用 heroicons 的 path，颜色交给 CSS 的 currentColor。 */}
      <svg
        className="luma-tip-icon"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 5.25h.008v.008H12v-.008Z" />
      </svg>
      <span className="luma-tip-bubble" id={id} role="tooltip">
        {children}
      </span>
    </span>
  )
}
