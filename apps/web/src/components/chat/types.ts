import type { AgentEngine, AgentMode, AttachmentRef } from '@pocket-deck/shared';
import type { TimelineItem } from '../../lib/chat-reducer';
import { getModelPresetsForEngine } from '../../lib/slash-commands';

export type QueuedHerdrMessageStatus = 'sending' | 'queued' | 'failed';

export interface QueuedHerdrMessage {
  id: string;
  paneId: string;
  text: string;
  attachments?: AttachmentRef[];
  createdAt: number;
  baseUserSeq: number;
  nativeSessionId?: string;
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

const MODEL_ANSI_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const SCREEN_MODEL_LINE_RE = /^\s*(?:[│┃║]\s*)?model\s*:\s*([A-Za-z0-9._:/-]{2,64})(?=\s|$|[│┃║])/im;

export function formatModelLabel(modelId: string, engine?: string): string {
  const clean = modelId.trim();
  const match = getModelPresetsForEngine(engine).find((p) => p.id.toLowerCase() === clean.toLowerCase());
  if (!match) return clean;
  return match.tier ? `${match.label} (${match.tier})` : match.label;
}

export function detectModelFromTranscriptOrScreen(
  items: TimelineItem[],
  screenText?: string,
  engine?: string,
): StoredModelSelection | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!item || item.kind !== 'turn') continue;
    const rawModel = (item.usage?.model ?? item.model ?? '').trim();
    if (rawModel) {
      return { id: rawModel, label: formatModelLabel(rawModel, engine) };
    }
  }
  if (screenText) {
    const cleaned = screenText.replace(MODEL_ANSI_RE, '').replace(/\r/g, '');
    const match = cleaned.match(SCREEN_MODEL_LINE_RE);
    if (match?.[1]) {
      const rawModel = match[1].trim();
      return { id: rawModel, label: formatModelLabel(rawModel, engine) };
    }
  }
  return undefined;
}
