/**
 * Client-side per-conversation drafts, unread-done view timestamps,
 * and persisted grouping preferences (localStorage-backed, fail-safe).
 */

const DRAFTS_KEY = 'pd_conv_drafts_v1';
const VIEWED_AT_KEY = 'pd_agent_viewed_at_v1';
const COLLAPSED_GROUPS_KEY = 'pd_collapsed_groups_v1';
const GROUP_BY_KEY = 'pd_agent_group_by_v1';

const MAX_DRAFTS = 50;
const MAX_VIEWED_ENTRIES = 120;

export type AgentGroupByMode = 'status' | 'project';

function readJsonRecord<T>(key: string): Record<string, T> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, T>;
    }
  } catch {
    // ignore storage failures
  }
  return {};
}

function writeJsonRecord(key: string, data: Record<string, unknown>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // ignore quota / private-mode failures
  }
}

export function buildConversationDraftKey(
  kind: 'herdr' | 'session',
  targetId: string,
): string {
  return `${kind}:${targetId}`;
}

export function loadDraftMap(): Record<string, string> {
  const raw = readJsonRecord<unknown>(DRAFTS_KEY);
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && v.length > 0) {
      clean[k] = v;
    }
  }
  return clean;
}

export function saveConversationDraft(
  current: Record<string, string>,
  convKey: string,
  text: string,
): Record<string, string> {
  const next = { ...current };
  if (text.trim().length === 0) {
    delete next[convKey];
  } else {
    // Refresh insertion order so LRU cap keeps recent drafts
    delete next[convKey];
    next[convKey] = text;
    const keys = Object.keys(next);
    if (keys.length > MAX_DRAFTS) {
      for (const oldKey of keys.slice(0, keys.length - MAX_DRAFTS)) {
        delete next[oldKey];
      }
    }
  }
  writeJsonRecord(DRAFTS_KEY, next);
  return next;
}

export function loadViewedAtMap(): Record<string, number> {
  const raw = readJsonRecord<unknown>(VIEWED_AT_KEY);
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      clean[k] = v;
    }
  }
  return clean;
}

export function markConversationViewed(
  current: Record<string, number>,
  convKey: string,
  nowMs = Date.now(),
): Record<string, number> {
  const next = { ...current };
  delete next[convKey];
  next[convKey] = nowMs;
  const keys = Object.keys(next);
  if (keys.length > MAX_VIEWED_ENTRIES) {
    for (const oldKey of keys.slice(0, keys.length - MAX_VIEWED_ENTRIES)) {
      delete next[oldKey];
    }
  }
  writeJsonRecord(VIEWED_AT_KEY, next);
  return next;
}

export function markManyConversationsViewed(
  current: Record<string, number>,
  convKeys: string[],
  nowMs = Date.now(),
): Record<string, number> {
  if (convKeys.length === 0) return current;
  const next = { ...current };
  for (const key of convKeys) {
    delete next[key];
    next[key] = nowMs;
  }
  const keys = Object.keys(next);
  if (keys.length > MAX_VIEWED_ENTRIES) {
    for (const oldKey of keys.slice(0, keys.length - MAX_VIEWED_ENTRIES)) {
      delete next[oldKey];
    }
  }
  writeJsonRecord(VIEWED_AT_KEY, next);
  return next;
}

export function loadCollapsedGroups(): Record<string, boolean> {
  const raw = readJsonRecord<unknown>(COLLAPSED_GROUPS_KEY);
  const clean: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'boolean') {
      clean[k] = v;
    }
  }
  return clean;
}

export function saveCollapsedGroups(next: Record<string, boolean>): void {
  writeJsonRecord(COLLAPSED_GROUPS_KEY, next);
}

export function loadAgentGroupBy(): AgentGroupByMode {
  try {
    const val = window.localStorage.getItem(GROUP_BY_KEY);
    if (val === 'project') return 'project';
  } catch {
    // ignore
  }
  return 'status';
}

export function saveAgentGroupBy(mode: AgentGroupByMode): void {
  try {
    window.localStorage.setItem(GROUP_BY_KEY, mode);
  } catch {
    // ignore
  }
}
