import type { AgentEngine, AgentMode, AttachmentRef } from '@pocket-deck/shared';

export type QueuedHerdrMessageStatus = 'sending' | 'queued' | 'failed';

export interface QueuedHerdrMessage {
  id: string;
  paneId: string;
  text: string;
  attachments?: AttachmentRef[];
  createdAt: number;
  baseUserSeq: number;
  status: QueuedHerdrMessageStatus;
  error?: string;
}

export const MODE_OPTIONS: { id: AgentMode; label: string }[] = [
  { id: 'default', label: 'Default' },
  { id: 'plan', label: 'Plan' },
  { id: 'accept-edits', label: 'Accept-Edits' },
  { id: 'auto', label: 'Auto' },
];

export interface LocalConversationNotice {
  id: string;
  kind: 'model' | 'compact';
  text: string;
  timeLabel: string;
  pending?: boolean;
}

export interface StoredModelSelection {
  id: string;
  label: string;
}

const SELECTED_MODELS_KEY = 'pd_selected_models_v1';

export function loadSelectedModels(): Record<string, StoredModelSelection> {
  try {
    const raw = localStorage.getItem(SELECTED_MODELS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, StoredModelSelection>;
  } catch {
    return {};
  }
}

export function saveSelectedModels(map: Record<string, StoredModelSelection>): void {
  try {
    localStorage.setItem(SELECTED_MODELS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function relativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s 前`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m 前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h 前`;
  return `${Math.floor(diffSec / 86400)}d 前`;
}

export function formatShortClock(date = new Date()): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function getQuickModelSlugs(engine: AgentEngine): string[] {
  if (engine === 'agy') {
    return ['gemini-4-neon-xhigh', 'gemini-4-hydrogen-xhigh', 'claude-opus-5-5-high'];
  }
  if (engine === 'claude') {
    return ['sonnet', 'opus'];
  }
  if (engine === 'codex') {
    return ['o3', 'gpt-5.4'];
  }
  if (engine === 'opencode') {
    return ['anthropic/claude-sonnet-4-5', 'opencode/big-pickle'];
  }
  if (engine === 'pi' || engine === 'omp') {
    return ['anthropic/claude-sonnet-4-5', 'openai/gpt-5.4'];
  }
  if (engine === 'zcode') {
    return ['glm-5', 'deepseek-v4-pro'];
  }
  return [];
}
