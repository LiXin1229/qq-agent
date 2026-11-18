// Luma · 敏感动作留痕（本层不依赖 DSH / OneBot）
//
// 只记「删了什么东西」这类不可恢复的动作，落在 <dataDir>/audit.jsonl：
//   - 一次动作一行 JSON，append-only，不做轮转；
//   - 写入前统一过 redact，避免动作描述里混进 token / 密码；
//   - 前端二次确认只是体验，后端留痕是底线：直接调 API 也会留一条。

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { LogSink } from '../core/logger.js'
import { redact } from '../core/redact.js'

/** 留痕的动作类型（将来有新的不可恢复动作就往这里加）。 */
export type AuditAction = 'feed.remove'

/** 一条留痕记录。 */
export interface AuditEntry {
  /** 动作发生的时刻（ms）。 */
  at: number
  /** 动作类型。 */
  action: AuditAction
  /** 涉及的会话 id。 */
  chatId: string
  /** 本次删掉的消息条数。 */
  removed: number
  /** 游标是否一并删除。 */
  cursors?: boolean
  /** 一并删除的缺口条数。 */
  gaps?: number
  /** 触发来源：api = 面板接口直接调用。 */
  via?: string
}

/** 留痕出口。 */
export interface AuditStore {
  /** 追加一条留痕并落盘（失败只告警，不影响主流程）。 */
  record(entry: Omit<AuditEntry, 'at'>): void
  /** 读最近 limit 条（新的在后），供测试与排障。 */
  list(limit?: number): AuditEntry[]
}

/** 打开留痕存储需要的依赖。 */
export interface AuditOptions {
  /** 插件数据根目录；文件落在 <dataDir>/audit.jsonl。 */
  dataDir: string
  /** 取当前时刻，默认 Date.now；测试注入假时钟。 */
  now?: () => number
  /** 日志出口：写失败时告警。 */
  log?: LogSink
}

/**
 * 打开留痕存储。
 * @param options 见 AuditOptions。
 * @returns 留痕出口。
 */
export function createAudit(options: AuditOptions): AuditStore {
  const now = options.now ?? Date.now
  const log = options.log
  const file = join(options.dataDir, 'audit.jsonl')

  /**
   * 把一条记录序列化成一行（先脱敏再落盘）。
   * @param entry 完整记录。
   * @returns 一行 JSON（不含换行）。
   */
  function toLine(entry: AuditEntry): string {
    return redact(JSON.stringify(entry))
  }

  return {
    record(entry: Omit<AuditEntry, 'at'>): void {
      try {
        mkdirSync(options.dataDir, { recursive: true })
        appendFileSync(file, `${toLine({ ...entry, at: now() })}\n`, 'utf8')
      } catch (error) {
        log?.warn(`留痕写入失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },

    list(limit?: number): AuditEntry[] {
      let text = ''
      try {
        text = readFileSync(file, 'utf8')
      } catch {
        return []
      }
      const out: AuditEntry[] = []
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue
        try {
          out.push(JSON.parse(line) as AuditEntry)
        } catch {
          // 半行写入不阻塞读取，跳过即可
        }
      }
      return limit !== undefined && out.length > limit ? out.slice(-limit) : out
    },
  }
}
