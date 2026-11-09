// Luma · 日志列表：按时间正序展示，并做「粘底」自动滚动。
// 只负责渲染，不读接口。

import * as React from 'react'

import type { LogEntry } from '../api'

/** LogList 的输入。 */
export interface LogListProps {
  /** 按时间正序排好的日志（老的在前，新的在后）。 */
  logs: LogEntry[]
}

/**
 * 日志列表。
 * 用户停在底部（含首次渲染）时，新日志到达自动滚到最新一条；往上翻历史时不打扰。
 * @param props 见 LogListProps。
 * @returns 日志列表；没有日志时是一句空状态提示。
 */
export function LogList({ logs }: LogListProps): React.ReactElement {
  /** 列表容器，用来读写滚动位置。 */
  const listRef = React.useRef<HTMLUListElement | null>(null)
  /** 用户是否停在列表底部。 */
  const stickToBottomRef = React.useRef(true)

  /**
   * 记录用户当前的滚动位置：距离底部 8px 以内算「在底部」。
   * @returns 无。
   */
  const handleScroll = (): void => {
    const el = listRef.current
    if (!el) return
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 8
  }

  // 新日志到达（或首次渲染）时，只有原本就停在底部才继续滚到最新一条
  React.useEffect(() => {
    const el = listRef.current
    if (!el || !stickToBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [logs])

  if (logs.length === 0) return <p className="luma-sub">还没有日志。</p>

  return (
    <ul ref={listRef} className="luma-logs luma-mono" onScroll={handleScroll}>
      {logs.map((entry) => (
        <li key={`${entry.t}-${entry.area}-${entry.text}`} className={`lv-${entry.level}`}>
          {`${entry.time} [${entry.area}] ${entry.text}`}
        </li>
      ))}
    </ul>
  )
}
