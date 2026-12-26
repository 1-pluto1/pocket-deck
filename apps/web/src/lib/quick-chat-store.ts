import type { QuickChatEngine } from '@pocket-deck/shared';

export const QUICK_CHAT_STORAGE_KEY = 'pocketdeck_quick_chats_v1';
export const MAX_QUICK_CHAT_THREADS = 30;
export const MAX_QUICK_CHAT_MESSAGES = 100;

const MAX_QUICK_CHAT_TITLE_LENGTH = 28;
const DEFAULT_QUICK_CHAT_TITLE = '新对话';
const VALID_ENGINES = new Set<QuickChatEngine>(['agy', 'claude', 'codex']);

export interface StoredQuickChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  streaming?: boolean;
  error?: string;
}

export interface QuickChatThread {
  id: string;
  title: string;
  engine: QuickChatEngine;
  model: string;
  messages: StoredQuickChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface QuickChatStoreState {
  activeId: string | null;
  threads: QuickChatThread[];
}

function emptyState(): QuickChatStoreState {
  return { activeId: null, threads: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidEngine(value: unknown): value is QuickChatEngine {
  return typeof value === 'string' && VALID_ENGINES.has(value as QuickChatEngine);
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const sliced = text.slice(0, maxLength);
  const lastCode = sliced.charCodeAt(sliced.length - 1);
  // Avoid leaving an unpaired UTF-16 high surrogate at the truncation boundary.
  return lastCode >= 0xd800 && lastCode <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

function stripMessageForStorage(message: StoredQuickChatMessage): StoredQuickChatMessage {
  const clean: StoredQuickChatMessage = {
    id: message.id,
    role: message.role,
    text: message.text,
  };
  if (typeof message.error === 'string' && message.error.length > 0) {
    clean.error = message.error;
  }
  return clean;
}

function normalizeMessage(value: unknown): StoredQuickChatMessage | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  if (value.role !== 'user' && value.role !== 'assistant') return null;
  if (typeof value.text !== 'string') return null;

  return stripMessageForStorage({
    id: value.id,
    role: value.role,
    text: value.text,
    error: typeof value.error === 'string' ? value.error : undefined,
  });
}

function normalizeMessages(messages: unknown): StoredQuickChatMessage[] | null {
  if (!Array.isArray(messages)) return null;
  const cleaned: StoredQuickChatMessage[] = [];
  for (const entry of messages) {
    const normalized = normalizeMessage(entry);
    if (normalized) {
      cleaned.push(normalized);
    }
  }
  return cleaned.length > MAX_QUICK_CHAT_MESSAGES ? cleaned.slice(-MAX_QUICK_CHAT_MESSAGES) : cleaned;
}

function sortAndCapThreads(threads: QuickChatThread[]): QuickChatThread[] {
  const sorted = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
  const seenIds = new Set<string>();
  const unique: QuickChatThread[] = [];
  for (const thread of sorted) {
    if (seenIds.has(thread.id)) continue;
    seenIds.add(thread.id);
    unique.push(thread);
    if (unique.length >= MAX_QUICK_CHAT_THREADS) break;
  }
  return unique;
}

function normalizeThread(value: unknown): QuickChatThread | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  if (!isValidEngine(value.engine)) return null;
  if (typeof value.model !== 'string') return null;
  if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt)) return null;
  if (typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)) return null;

  const messages = normalizeMessages(value.messages);
  if (!messages) return null;

  const rawTitle = typeof value.title === 'string' ? value.title.replace(/\s+/g, ' ').trim() : '';
  const title = rawTitle
    ? truncateText(rawTitle, MAX_QUICK_CHAT_TITLE_LENGTH)
    : deriveQuickChatTitle(messages);

  return {
    id: value.id,
    title,
    engine: value.engine,
    model: value.model,
    messages,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

export function deriveQuickChatTitle(messages: StoredQuickChatMessage[]): string {
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.text !== 'string') continue;
    const normalized = message.text.replace(/\s+/g, ' ').trim();
    if (normalized.length > 0) {
      return truncateText(normalized, MAX_QUICK_CHAT_TITLE_LENGTH);
    }
  }
  return DEFAULT_QUICK_CHAT_TITLE;
}

export function loadQuickChatState(): QuickChatStoreState {
  if (typeof localStorage === 'undefined') return emptyState();
  try {
    const raw = localStorage.getItem(QUICK_CHAT_STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed) || !Array.isArray(parsed.threads)) return emptyState();

    const validThreads: QuickChatThread[] = [];
    for (const entry of parsed.threads) {
      const thread = normalizeThread(entry);
      if (thread) {
        validThreads.push(thread);
      }
    }

    const threads = sortAndCapThreads(validThreads);
    const firstThread = threads[0];
    if (!firstThread) return emptyState();

    const activeId =
      typeof parsed.activeId === 'string' && threads.some((t) => t.id === parsed.activeId)
        ? parsed.activeId
        : firstThread.id;

    return { activeId, threads };
  } catch {
    return emptyState();
  }
}

export function saveQuickChatState(state: QuickChatStoreState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const nonEmpty: QuickChatThread[] = [];
    for (const thread of state.threads) {
      if (!thread || !isValidEngine(thread.engine) || thread.messages.length === 0) continue;
      const cleanedMessages = thread.messages.slice(-MAX_QUICK_CHAT_MESSAGES).map(stripMessageForStorage);
      nonEmpty.push({
        id: thread.id,
        title: thread.title.trim()
          ? truncateText(thread.title.replace(/\s+/g, ' ').trim(), MAX_QUICK_CHAT_TITLE_LENGTH)
          : deriveQuickChatTitle(cleanedMessages),
        engine: thread.engine,
        model: thread.model,
        messages: cleanedMessages,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
      });
    }

    const threads = sortAndCapThreads(nonEmpty);
    const firstThread = threads[0];
    if (!firstThread) {
      localStorage.removeItem(QUICK_CHAT_STORAGE_KEY);
      return;
    }

    const activeId =
      state.activeId !== null && threads.some((t) => t.id === state.activeId)
        ? state.activeId
        : firstThread.id;

    localStorage.setItem(QUICK_CHAT_STORAGE_KEY, JSON.stringify({ activeId, threads }));
  } catch {
    // ignore storage quota, private-mode, or SSR errors
  }
}

export function upsertQuickChatThread(
  state: QuickChatStoreState,
  thread: QuickChatThread,
): QuickChatStoreState {
  const withoutExisting = state.threads.filter((item) => item.id !== thread.id);
  const threads = sortAndCapThreads([thread, ...withoutExisting]);
  const activeId =
    state.activeId === null || threads.some((item) => item.id === state.activeId)
      ? state.activeId
      : threads[0]!.id;
  return { activeId, threads };
}

export function deleteQuickChatThread(state: QuickChatStoreState, id: string): QuickChatStoreState {
  const threads = state.threads.filter((item) => item.id !== id);
  if (threads.length === state.threads.length) return state;

  const activeId =
    state.activeId === id
      ? (threads[0]?.id ?? null)
      : state.activeId === null || threads.some((item) => item.id === state.activeId)
        ? state.activeId
        : (threads[0]?.id ?? null);

  return { activeId, threads };
}
