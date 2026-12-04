import { readFileSync, statSync } from 'node:fs'
import { existsSync, writeJson } from '../core/store.js'
import type { FeedRecord } from '../qq-msg-store/index.js'
import { createStore, type StoredEntities } from './store.js'
import type { WakeCause } from './types.js'

import type { AgentMessage } from './llm.js'
import type { MissedClarification } from './missed-schedules.js'
import type { OfflineRequest } from './offline.js'
import { openArchive } from './archive.js'
import type { Delivery } from './outgoing-attachments.js'

export interface AttachmentCheckpoint {
  attachmentDeliveries?: [string, Delivery][]
  attachmentMatches?: { id: string; chatId: string; mid: string | null }[]
}

export interface PendingWake {
  wake: WakeCause
  dshSubscription?: { key: string; observations?: string; fileName?: string }
  resume?: AttachmentCheckpoint & {
    messages: AgentMessage[]; jobId: string | null; matchedSubscriptionIds?: string[]; parameterRetryUsed?: boolean
  }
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
    pausedAt?: number
    lastOnlineAt?: number
    offline?: OfflineRequest
    missedScheduleClarification?: MissedClarification[]
    arriving?: FeedRecord[]
    pending: PendingWake[]
    seen: string[]
  }
  const saved: Saved | undefined = file && existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  const at = now()
  const lastSavedAt = file && saved ? Math.min(at, statSync(file).mtimeMs) : at
  const lastOnlineAt = saved?.lastOnlineAt ?? lastSavedAt
  // 旧订阅、定时缺结束时间，最后落盘时间是它们已结束的最晚时间。
  const store = createStore(now, saved, Math.min(lastOnlineAt, at))
  const archive = openArchive(file, store)
  const recoveryState = { pausedAt: saved?.pausedAt, offline: saved?.offline, missedScheduleClarification: saved?.missedScheduleClarification }
  const arriving = saved?.arriving ?? []
  const pending = saved?.pending ?? []
  const seen = new Set(saved?.seen)
  function writeState(entities: StoredEntities): void {
    if (file) writeJson(file, {
      ...entities,
      lastOnlineAt: now(), pausedAt: recoveryState.pausedAt, offline: recoveryState.offline,
      missedScheduleClarification: recoveryState.missedScheduleClarification, pending, arriving, seen: [...seen],
    })
  }

  function save(): void {
    writeState(store.entities())
  }

  function protectedArchiveIds(): Set<string> {
    const protectedIds = new Set<string>()
    function protect(id: string | null | undefined): void {
      if (id) protectedIds.add(id)
    }
    function protectWake(wake: WakeCause): void {
      switch (wake.kind) {
        case 'batch': wake.items.forEach(protectWake); break
        case 'master':
          wake.subscriptionIds.forEach(protect)
          wake.followups?.forEach(message => message.subscriptionIds.forEach(protect))
          break
        case 'judge': wake.subscriptionIds.forEach(protect); break
        case 'scheduler': protect(wake.schedulerId); protect(wake.jobId); break
        case 'subscription': protect(wake.subscriptionId); protect(wake.jobId); break
      }
    }
    for (const entry of pending) {
      if (entry.started) continue
      protectWake(entry.wake)
      protect(entry.resume?.jobId)
      protect(entry.dshCall?.jobId)
    }
    for (const id of protectedIds) protect(store.subscription(id)?.jobId ?? store.scheduler(id)?.jobId)
    return protectedIds
  }

  function archiveDue(): void {
    archive.archiveDue(now(), protectedArchiveIds(), writeState)
  }

  function archiveJobs(args: Record<string, unknown>, ownerUin: string, botUin: string): Record<string, unknown> {
    return archive.archiveJobs(args, { ownerUin, botUin }, protectedArchiveIds(), writeState)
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

  return { arriving, lastOnlineAt, hasSeen: (rec: FeedRecord) => seen.has(recordKey(rec)), recoveryState, store, pending,
    save, accept, archive, archiveDue, archiveJobs, restored: Boolean(saved) }
}
