import type { ExternalNotifyEvent, NotifyEventLevel, NotifyEventsResponse } from '@pocket-deck/shared';

const MAX_INBOX_EVENTS = 60;
const SAFE_AGENT_TARGET_RE = /^[a-zA-Z0-9:._-]{1,64}$/;

function normalizeLevel(raw: unknown): NotifyEventLevel {
  if (raw === 'ok' || raw === 'warn' || raw === 'error' || raw === 'info') {
    return raw;
  }
  return 'info';
}

function clampText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n/g, '\n').trim().slice(0, maxLen);
}

/**
 * Bounded in-memory notification inbox for external tools (`POST /api/notify/event`)
 * to push high-signal alerts to connected PocketDeck PWA / web clients.
 */
export class NotifyInbox {
  private seq = 0;
  private events: ExternalNotifyEvent[] = [];

  get latestId(): number {
    return this.seq;
  }

  push(input: {
    title: string;
    body?: string;
    level?: unknown;
    source?: unknown;
    reason?: unknown;
    summary?: unknown;
    agentTarget?: unknown;
  }): ExternalNotifyEvent {
    const title = clampText(input.title, 120);
    const body = clampText(input.body ?? '', 500);
    const source = clampText(input.source ?? '', 48) || undefined;
    const reason = clampText(input.reason ?? '', 48) || undefined;
    const summary = clampText(input.summary ?? '', 240) || undefined;
    const rawTarget = clampText(input.agentTarget ?? '', 64);
    const agentTarget = rawTarget && SAFE_AGENT_TARGET_RE.test(rawTarget) ? rawTarget : undefined;

    this.seq += 1;
    const event: ExternalNotifyEvent = {
      id: this.seq,
      timestamp: new Date().toISOString(),
      title,
      body,
      level: normalizeLevel(input.level),
      ...(source ? { source } : {}),
      ...(reason ? { reason } : {}),
      ...(summary ? { summary } : {}),
      ...(agentTarget ? { agentTarget } : {}),
    };
    this.events.push(event);
    if (this.events.length > MAX_INBOX_EVENTS) {
      this.events.splice(0, this.events.length - MAX_INBOX_EVENTS);
    }
    return event;
  }

  list(afterId = 0): NotifyEventsResponse {
    const safeAfter = Number.isFinite(afterId) && afterId > 0 ? Math.floor(afterId) : 0;
    const events = safeAfter > 0 ? this.events.filter((ev) => ev.id > safeAfter) : [...this.events];
    return {
      latestId: this.seq,
      events,
    };
  }
}
