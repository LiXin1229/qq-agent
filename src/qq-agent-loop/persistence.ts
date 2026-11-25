import { readFileSync, statSync } from 'node:fs'
import { existsSync, writeJson } from '../core/store.js'
import type { FeedRecord } from '../qq-msg-store/index.js'
import { createStore, type StoredEntities } from './store.js'
import type { WakeCause } from './types.js'

import type { AgentMessage } from './llm.js'
import type { MissedClarification } from './missed-schedules.js'
import type { OfflineRequest } from './offline.js'

export interface PendingWake {
  wake: WakeCause
  resume?: { messages: AgentMessage[]; jobId: string | null }
  dshCall?: {
    jobId: string
    callId: string
    params: Record<string, unknown>
    deferredCallIds: string[]
    returns?: Record<string, unknown>
  }
  offline?: boolean
  readyAt?: number
  started: boolean
}

export function openAgentState(file: string | undefined, now: () => number) {
  type Saved = StoredEntities & {
    lastOnlineAt?: number
    offline?: OfflineRequest
    missedScheduleClarification?: MissedClarification[]
    pending: PendingWake[]
    seen: string[]
  }
  const saved: Saved | undefined = file && existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  const lastOnlineAt = saved?.lastOnlineAt ?? (file && saved ? Math.min(now(), statSync(file).mtimeMs) : now())
  const store = createStore(now, saved)
  const recoveryState = { offline: saved?.offline, missedScheduleClarification: saved?.missedScheduleClarification }
  const pending = saved?.pending ?? []
  const seen = new Set(saved?.seen)
  function save(): void {
    if (file) writeJson(file, {
      jobs: store.jobs(), subscriptions: store.subscriptions(), schedulers: store.schedulers(),
      lastOnlineAt: now(), offline: recoveryState.offline,
      missedScheduleClarification: recoveryState.missedScheduleClarification, pending, seen: [...seen],
    })
  }

  function recordKey(rec: FeedRecord) {
    return JSON.stringify([rec.chatId, rec.mid ?? [rec.seq, rec.uid, rec.at, rec.text]])
  }
  function accept(rec: FeedRecord): boolean {
    const key = recordKey(rec)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }

  return { lastOnlineAt, hasSeen: (rec: FeedRecord) => seen.has(recordKey(rec)), recoveryState, store, pending, save, accept, restored: Boolean(saved) }
}
