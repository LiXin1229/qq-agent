// Luma · 底部轻提示：一句话结果，3.2 秒自动收起。
// useToast 管状态与定时器，ToastView 只负责渲染，避免每个页面各写一套。

import * as React from 'react'

/** 一条提示：文字 + 是否按出错配色。 */
export interface ToastMessage {
  text: string
  err: boolean
}

/** useToast 的返回值。 */
export interface ToastApi {
  /** 当前要显示的提示；null = 不显示。 */
  toast: ToastMessage | null
  /** 弹一条提示，3.2 秒后自动收起；空文本直接忽略。 */
  showToast: (text: string, err?: boolean) => void
}

/**
 * 管提示状态和自动收起。
 * @returns 当前提示与 showToast。
 */
export function useToast(): ToastApi {
  const [toast, setToast] = React.useState<ToastMessage | null>(null)
  const timer = React.useRef<number | null>(null)

  // 组件卸载时清掉定时器，避免在已卸载的组件上 setState
  React.useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  /**
   * 弹一条提示，3.2 秒后自动收起。
   * @param text 提示文字。
   * @param err 是否按出错配色。
   * @returns 无。
   */
  const showToast = React.useCallback((text: string, err = false): void => {
    // 空文本没有内容可显示，直接忽略，避免弹出空白提示条
    if (!text) return
    setToast({ text, err })
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setToast(null), 3200)
  }, [])

  return { toast, showToast }
}

/**
 * 底部提示气泡。
 * @param props.toast 要显示的提示；null 时什么都不渲染。
 * @returns 气泡或 null。
 */
export function ToastView({ toast }: { toast: ToastMessage | null }): React.ReactElement | null {
  if (!toast) return null
  return (
    <div className={`luma-toast${toast.err ? ' err' : ''}`} role="status">
      {toast.text}
    </div>
  )
}
