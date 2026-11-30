// Luma · 自定义确认对话框：替代浏览器原生 window.confirm。
// 视觉按 deepseek-harness 的 dsh-ui-style：28px 圆角浮层 + elevation-panel 阴影，
// 只用 --dsw-* 语义变量；键盘支持 Esc 取消、Enter 确认，Tab 焦点只在两个按钮间循环。

import * as React from 'react'

/** 一次确认请求的文案。 */
export interface ConfirmOptions {
  /** 对话框标题，同时作为无障碍名称。 */
  title: string
  /** 正文说明。 */
  message: string
  /** 确认按钮文字，默认「确定」。 */
  confirmText?: string
  /** 取消按钮文字，默认「取消」。 */
  cancelText?: string
}

/** useConfirm 的返回值。 */
export interface ConfirmApi {
  /** 弹一次确认；确认返回 true，取消 / Esc 返回 false。 */
  confirm: (options: ConfirmOptions) => Promise<boolean>
  /** 要挂在组件树里的对话框；没有请求时为 null。 */
  dialog: React.ReactElement | null
}

/** 正在等待用户回答的确认请求。 */
interface PendingConfirm extends ConfirmOptions {
  /** 请求序号：让对话框重新挂载，焦点和键盘状态都从干净状态开始。 */
  id: number
  /** 结算这次请求。 */
  settle: (result: boolean) => void
}

/**
 * 管确认对话框的状态：confirm() 返回 Promise，用户点确认 / 取消后结算。
 * @returns confirm 方法与要渲染的 dialog。
 */
export function useConfirm(): ConfirmApi {
  const [pending, setPending] = React.useState<PendingConfirm | null>(null)
  const pendingRef = React.useRef<PendingConfirm | null>(null)
  const seq = React.useRef(0)

  /**
   * 弹一次确认；上一条还没回答就按取消结算，避免它的 Promise 一直挂着。
   * @param options 标题、正文与按钮文字。
   * @returns 确认 true，取消 false。
   */
  const confirm = React.useCallback((options: ConfirmOptions): Promise<boolean> => {
    pendingRef.current?.settle(false)
    return new Promise<boolean>((resolve) => {
      seq.current += 1
      const next: PendingConfirm = { ...options, id: seq.current, settle: resolve }
      pendingRef.current = next
      setPending(next)
    })
  }, [])

  /**
   * 结算当前请求：先清状态再 resolve，保证对话框先关掉。
   * @param result 用户选择的结果。
   * @returns 无。
   */
  const settle = React.useCallback((result: boolean): void => {
    const current = pendingRef.current
    if (!current) return
    pendingRef.current = null
    setPending(null)
    current.settle(result)
  }, [])

  // 组件卸载时把没回答的请求按取消结算，避免调用方一直 await
  React.useEffect(
    () => () => {
      pendingRef.current?.settle(false)
      pendingRef.current = null
    },
    [],
  )

  const dialog = pending ? (
    <ConfirmDialog
      key={pending.id}
      title={pending.title}
      message={pending.message}
      confirmText={pending.confirmText}
      cancelText={pending.cancelText}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  ) : null

  return { confirm, dialog }
}

/** 确认对话框的属性。 */
interface ConfirmDialogProps {
  /** 标题；同时用于 aria-labelledby。 */
  title: string
  /** 正文；同时用于 aria-describedby。 */
  message: string
  /** 确认按钮文字。 */
  confirmText?: string
  /** 取消按钮文字。 */
  cancelText?: string
  /** 用户确认。 */
  onConfirm: () => void
  /** 用户取消（按钮、Esc 或点遮罩）。 */
  onCancel: () => void
}

/**
 * 确认对话框本体：遮罩 + 浮层 + 取消 / 确认两个按钮。
 * @param props 见 ConfirmDialogProps。
 * @returns 铺满视口的对话框。
 */
function ConfirmDialog(props: ConfirmDialogProps): React.ReactElement {
  const titleId = React.useId()
  const descId = React.useId()
  const confirmRef = React.useRef<HTMLButtonElement>(null)
  const cancelRef = React.useRef<HTMLButtonElement>(null)

  // 打开时把焦点放到确认按钮（Enter 直接确认），关闭后还给原来的元素
  React.useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    confirmRef.current?.focus()
    return () => previous?.focus()
  }, [])

  // 挂在 document 上，焦点被点到浮层空白处也不会丢键盘操作
  const onConfirmRef = React.useRef(props.onConfirm)
  onConfirmRef.current = props.onConfirm
  const onCancelRef = React.useRef(props.onCancel)
  onCancelRef.current = props.onCancel

  /**
   * 键盘行为：Esc 取消、Enter 确认、Tab 在两个按钮间循环。
   * @param event 文档级键盘事件。
   * @returns 无。
   */
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCancelRef.current()
        return
      }
      if (event.key === 'Enter') {
        // 焦点在按钮上时交给浏览器原生 click，避免确认动作触发两次
        if (event.target instanceof HTMLElement && event.target.tagName === 'BUTTON') return
        event.preventDefault()
        onConfirmRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const active = document.activeElement
      // 焦点不在两个按钮上（比如刚点过浮层空白处）时，先拉回对话框
      if (active !== cancelRef.current && active !== confirmRef.current) {
        event.preventDefault()
        ;(event.shiftKey ? confirmRef.current : cancelRef.current)?.focus()
        return
      }
      if (event.shiftKey && active === cancelRef.current) {
        event.preventDefault()
        confirmRef.current?.focus()
      } else if (!event.shiftKey && active === confirmRef.current) {
        event.preventDefault()
        cancelRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return (
    <div
      className="luma-modal-mask"
      onMouseDown={(event) => {
        // 只有点在遮罩本身（不是浮层内部）才取消
        if (event.target === event.currentTarget) props.onCancel()
      }}
    >
      <div className="luma-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descId}>
        <h2 id={titleId} className="luma-modal-title">
          {props.title}
        </h2>
        <p id={descId} className="luma-modal-body">
          {props.message}
        </p>
        <div className="luma-modal-actions">
          <button ref={cancelRef} type="button" className="luma-modal-btn" onClick={props.onCancel}>
            {props.cancelText ?? '取消'}
          </button>
          <button ref={confirmRef} type="button" className="luma-modal-btn primary" onClick={props.onConfirm}>
            {props.confirmText ?? '确定'}
          </button>
        </div>
      </div>
    </div>
  )
}
