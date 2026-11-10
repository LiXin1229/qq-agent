// Luma · 全局轻提示：直接复用 DSH 内置 Toast，外观、动画和层级都与宿主一致。
// useToast 只管「当前提示 + 递增序号」，停留、渐隐和卸载交给 Toast 自己。

import * as React from 'react'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives'

/** 一条提示：文字 + 是否按出错配色。 */
export interface ToastMessage {
  text: string
  err: boolean
  /** 第几次弹出：只用来当 key，让同一条文字再次出现时重新播放动画。 */
  seq: number
}

/** useToast 的返回值。 */
export interface ToastApi {
  /** 当前要显示的提示；null = 不显示。 */
  toast: ToastMessage | null
  /** 弹一条提示；空文本直接忽略。 */
  showToast: (text: string, err?: boolean) => void
  /** 收起当前提示：Toast 渐隐结束后调用。 */
  dismissToast: () => void
}

/**
 * 管提示状态。停留时长与渐隐由 Toast 组件负责，这里只保证每次弹出都有新序号。
 * @returns 当前提示、showToast 与 dismissToast。
 */
export function useToast(): ToastApi {
  const [toast, setToast] = React.useState<ToastMessage | null>(null)
  const seq = React.useRef(0)

  /**
   * 弹一条提示，同一条文字再次调用也会重新计时。
   * @param text 提示文字。
   * @param err 是否显示警告图标。
   * @returns 无。
   */
  const showToast = React.useCallback((text: string, err = false): void => {
    // 空文本没有内容可显示，直接忽略，避免弹出空白提示条
    if (!text) return
    seq.current += 1
    setToast({ text, err, seq: seq.current })
  }, [])

  /**
   * 收起当前提示。
   * @returns 无。
   */
  const dismissToast = React.useCallback((): void => {
    setToast(null)
  }, [])

  return { toast, showToast, dismissToast }
}

/**
 * 提示气泡：位置、配色、停留时长都来自 DSH 内置 Toast（顶部居中，3 秒后渐隐）。
 * @param props.toast 要显示的提示；null 时什么都不渲染。
 * @param props.onDone 渐隐结束后回调，用来清空提示。
 * @returns 气泡或 null。
 */
export function ToastView({
  toast,
  onDone,
}: {
  toast: ToastMessage | null
  onDone: () => void
}): React.ReactElement | null {
  if (!toast) return null
  return (
    <Toast
      key={toast.seq}
      text={toast.text}
      onDone={onDone}
      {...(toast.err ? { icon: <IconWarningOutlineRegular /> } : {})}
    />
  )
}
