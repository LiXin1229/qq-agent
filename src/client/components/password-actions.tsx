// Luma · 控制台密码：显示 / 收起 / 复制。
// 密码由插件自动生成和保存，这里只负责按需取一次并展示，状态自己管。

import * as React from 'react'

import { HelpTip } from './help-tip'

/** 控制台密码操作的输入。 */
export interface PasswordActionsProps {
  /** 读一次控制台密码；还没生成时返回空串。 */
  onRead: () => Promise<string>
  /** 失败 / 复制结果的提示出口；不传时用行内提示显示失败原因。 */
  notify?: (message: string, isError?: boolean) => void
  /** 是否在按钮里带问号说明，默认带。 */
  showTip?: boolean
  /** 外部密码可能变了（比如刚重置）：正在显示时按这个值的变化重新读一次。 */
  refreshKey?: number
}

/**
 * 控制台密码按钮组：显示密码 / 收起密码、密码文本（点击即复制）。
 * @param props 见 PasswordActionsProps。
 * @returns 一组并排的元素，直接放进 luma-inline 里用。
 */
export function PasswordActions({
  onRead,
  notify,
  showTip = true,
  refreshKey,
}: PasswordActionsProps): React.ReactElement {
  /** 已取到的密码；空 = 收起状态。 */
  const [password, setPassword] = React.useState('')
  /** 正在读密码。 */
  const [pending, setPending] = React.useState(false)
  /** 没有 notify 时，失败原因显示在行内。 */
  const [error, setError] = React.useState('')

  // 密码在显示状态下被外部重置了：重新读一次，别让旧密码留在屏幕上
  React.useEffect(() => {
    if (!password) return
    let alive = true
    void onRead().then((value) => {
      if (alive && value) setPassword(value)
    })
    return () => {
      alive = false
    }
  }, [refreshKey])

  /**
   * 报一条提示：有 notify 走外部提示，否则留在行内。
   * @param message 提示文字。
   * @param isError 是否按出错处理。
   * @returns 无。
   */
  const report = (message: string, isError = false): void => {
    if (notify) notify(message, isError)
    else setError(isError ? message : '')
  }

  /**
   * 显示 / 收起密码。
   * @returns 无。
   */
  const toggle = async (): Promise<void> => {
    if (password) {
      setPassword('')
      return
    }
    setPending(true)
    const value = await onRead()
    setPending(false)
    if (!value) {
      report('还没生成密码：先把 SnowLuma 启动起来', true)
      return
    }
    setError('')
    setPassword(value)
  }

  /**
   * 把密码复制到剪贴板。
   * @returns 无。
   */
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(password)
      report('密码已复制')
    } catch {
      report('复制失败，请手动选中密码', true)
    }
  }

  return (
    <>
      <button className="luma-btn" disabled={pending} onClick={() => void toggle()}>
        {password ? '收起密码' : '显示密码'}
        {showTip ? (
          <HelpTip>
            控制台密码由插件自动生成和保存，仅用于登录 SnowLuma 控制台
            {/* <ul className="luma-tip-list">
              <li>用户无需关心</li>
            </ul> */}
          </HelpTip>
        ) : null}
      </button>
      {password ? (
        <button type="button" className="luma-mono luma-copyable" onClick={() => void copy()}>
          {password}
        </button>
      ) : null}
      {error ? <span className="luma-hint">{error}</span> : null}
    </>
  )
}
