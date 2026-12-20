import type { TimelineItem } from './chat-reducer';

const ATTACHED_FILES_BLOCK_RE = /\n*[ \t]*Attached files:[ \t]*\n((?:[ \t]*- [^\n]+\n?)+)\s*$/;
const ATTACHMENT_ONLY_FALLBACK_TEXT = '请查看附件内容';

export const QUEUED_HERDR_STORAGE_KEY = 'pocketdeck_herdr_queue_v1';
export const QUEUED_HERDR_TTL_MS = 12 * 60 * 60 * 1000;

export type QueuedHerdrStatus = 'sending' | 'queued' | 'failed';

export interface ReconcilableQueuedMessage {
  text: string;
  baseUserSeq: number;
  status: QueuedHerdrStatus;
  createdAt: number;
}

function isValidStoredEntry(value: unknown): value is { createdAt: number; status: QueuedHerdrStatus } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) return false;
  return rec.status === 'sending' || rec.status === 'queued' || rec.status === 'failed';
}

export function loadQueuedHerdrMsgs<T extends { createdAt: number; status: QueuedHerdrStatus }>(
  nowMs = Date.now(),
): Record<string, T[]> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(QUEUED_HERDR_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const result: Record<string, T[]> = {};
    for (const [paneId, list] of Object.entries(parsed)) {
      if (
        !paneId ||
        paneId === '__proto__' ||
        paneId === 'constructor' ||
        paneId === 'prototype' ||
        !Array.isArray(list)
      ) {
        continue;
      }

      const valid: T[] = [];
      for (const entry of list) {
        if (!isValidStoredEntry(entry)) continue;
        if (nowMs - entry.createdAt > QUEUED_HERDR_TTL_MS) continue;
        valid.push(entry.status === 'sending' ? ({ ...entry, status: 'queued' } as T) : (entry as T));
      }
      if (valid.length > 0) {
        result[paneId] = valid;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveQueuedHerdrMsgs<T extends { createdAt: number }>(map: Record<string, T[]>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const cleaned: Record<string, T[]> = {};
    let hasEntries = false;
    for (const [paneId, list] of Object.entries(map)) {
      if (!paneId || !Array.isArray(list) || list.length === 0) continue;
      cleaned[paneId] = list;
      hasEntries = true;
    }
    if (!hasEntries) {
      localStorage.removeItem(QUEUED_HERDR_STORAGE_KEY);
      return;
    }
    localStorage.setItem(QUEUED_HERDR_STORAGE_KEY, JSON.stringify(cleaned));
  } catch {
    // ignore storage quota or SSR errors
  }
}

export function getMaxUserSeq(items: TimelineItem[]): number {
  let maxSeq = 0;
  for (const item of items) {
    if (item.kind === 'user' && item.seq > maxSeq) {
      maxSeq = item.seq;
    }
  }
  return maxSeq;
}

export function normalizeQueuedText(raw: string): string {
  return raw.replace(ATTACHED_FILES_BLOCK_RE, '').replace(/\s+/g, ' ').trim();
}

function isQueuedTextMatch(entryNorm: string, itemNorm: string): boolean {
  if (entryNorm === itemNorm) return true;
  if (entryNorm === '' && itemNorm === ATTACHMENT_ONLY_FALLBACK_TEXT) return true;
  return false;
}

export function reconcileQueuedMessages<T extends ReconcilableQueuedMessage>(
  queued: T[],
  items: TimelineItem[],
  _nowMs?: number,
): T[] {
  if (queued.length === 0 || items.length === 0) return queued;

  const userCandidates: Array<{ seq: number; norm: string }> = [];
  for (const item of items) {
    if (item.kind === 'user') {
      userCandidates.push({ seq: item.seq, norm: normalizeQueuedText(item.text) });
    }
  }
  if (userCandidates.length === 0) return queued;

  // Consume the earliest qualifying seq first so staggered identical messages match cleanly.
  userCandidates.sort((a, b) => a.seq - b.seq);
  const consumedSeqs = new Set<number>();
  let removed = false;
  const next: T[] = [];

  for (const entry of queued) {
    if (entry.status === 'failed') {
      next.push(entry);
      continue;
    }

    const entryNorm = normalizeQueuedText(entry.text);
    const match = userCandidates.find(
      (candidate) =>
        candidate.seq > entry.baseUserSeq &&
        !consumedSeqs.has(candidate.seq) &&
        isQueuedTextMatch(entryNorm, candidate.norm),
    );

    if (match) {
      consumedSeqs.add(match.seq);
      removed = true;
    } else {
      next.push(entry);
    }
  }

  return removed ? next : queued;
}
