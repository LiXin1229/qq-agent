import { readFileSync } from 'node:fs'
import { existsSync, writeJson } from '../core/store.js'
import type { FeedRecord } from '../qq-msg-store/index.js'
import { createStore, type StoredEntities } from './store.js'
import type { WakeCause } from './types.js'

export interface PendingWake {
  wake: WakeCause
  started: boolean
}

export function openAgentState(file: string | undefined, now: () => number) {
  type Saved = StoredEntities & { pending: PendingWake[]; seen: string[] }
  const saved: Saved | undefined = file && existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  const store = createStore(now, saved)
  const pending = saved?.pending ?? []
  const seen = new Set(saved?.seen)
  function save(): void {
    if (file) writeJson(file, {
      jobs: store.jobs(), subscriptions: store.subscriptions(), schedulers: store.schedulers(),
      pending, seen: [...seen],
    })
  }

  function accept(rec: FeedRecord): boolean {
    const key = JSON.stringify([rec.chatId, rec.mid ?? [rec.seq, rec.uid, rec.at, rec.text]])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }

  return { store, pending, save, accept, restored: Boolean(saved) }
}
