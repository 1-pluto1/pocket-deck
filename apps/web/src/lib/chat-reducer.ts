import type { AgentEngine, AgentMode, AttachmentRef, ChatEvent, UsageInfo } from '@pocket-deck/shared';

export interface ToolCallBlock {
  toolId: string;
  toolName: string;
  input: string;
  output?: string;
  isError?: boolean;
  status: 'running' | 'done' | 'error';
}

export type AssistantStep =
  | { kind: 'thinking'; id: string; text: string }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'tool'; id: string; tool: ToolCallBlock }
  | { kind: 'note'; id: string; level: 'info' | 'warn' | 'error'; text: string };

export interface UserTimelineItem {
  kind: 'user';
  seq: number;
  timestamp: string;
  text: string;
  attachments?: AttachmentRef[];
}

export interface TurnTimelineItem {
  kind: 'turn';
  turnId: string;
  startSeq: number;
  timestamp: string;
  engine: AgentEngine;
  mode: AgentMode;
  model?: string;
  steps: AssistantStep[];
  status: 'streaming' | 'completed' | 'aborted' | 'error';
  durationMs?: number;
  error?: string;
  usage?: UsageInfo;
  nativeSessionId?: string;
}

export interface SystemTimelineItem {
  kind: 'system';
  seq: number;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  text: string;
  nativeSessionId?: string;
}

export type TimelineItem = UserTimelineItem | TurnTimelineItem | SystemTimelineItem;

export interface ChatTimelineState {
  events: ChatEvent[];
  items: TimelineItem[];
  lastSeq: number;
}

export function mergeChatEvents(existing: ChatEvent[], incoming: ChatEvent[]): ChatEvent[] {
  const bySeq = new Map<number, ChatEvent>();
  for (const ev of existing) {
    bySeq.set(ev.seq, ev);
  }
  for (const ev of incoming) {
    bySeq.set(ev.seq, ev);
  }
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

export function reduceChatEvents(events: ChatEvent[]): TimelineItem[] {
  const ordered = mergeChatEvents([], events);
  const items: TimelineItem[] = [];
  const turnById = new Map<string, TurnTimelineItem>();

  const ensureTurn = (
    turnId: string,
    ev: ChatEvent,
    defaults?: { engine?: AgentEngine; mode?: AgentMode; model?: string },
  ): TurnTimelineItem => {
    const existing = turnById.get(turnId);
    if (existing) return existing;

    const created: TurnTimelineItem = {
      kind: 'turn',
      turnId,
      startSeq: ev.seq,
      timestamp: ev.timestamp,
      engine: defaults?.engine ?? 'agy',
      mode: defaults?.mode ?? 'default',
      model: defaults?.model,
      steps: [],
      status: 'streaming',
    };
    turnById.set(turnId, created);
    items.push(created);
    return created;
  };

  const finalizeOpenImplicitTurns = () => {
    for (const item of items) {
      if (item.kind === 'turn' && item.status === 'streaming') {
        item.status = 'completed';
        for (const step of item.steps) {
          if (step.kind === 'tool' && step.tool.status === 'running') {
            step.tool.status = 'done';
          }
        }
      }
    }
  };

  for (const ev of ordered) {
    const p = ev.payload;

    switch (p.type) {
      case 'user_message': {
        finalizeOpenImplicitTurns();
        items.push({
          kind: 'user',
          seq: ev.seq,
          timestamp: ev.timestamp,
          text: p.text,
          attachments: p.attachments,
        });
        break;
      }

      case 'turn_start': {
        const turn = ensureTurn(p.turnId, ev, {
          engine: p.engine,
          mode: p.mode,
          model: p.model,
        });
        turn.engine = p.engine;
        turn.mode = p.mode;
        if (p.model) turn.model = p.model;
        turn.status = 'streaming';
        break;
      }

      case 'thinking_delta': {
        const turn = ensureTurn(p.turnId || `implicit_${ev.seq}`, ev);
        const last = turn.steps[turn.steps.length - 1];
        if (last && last.kind === 'thinking') {
          last.text += p.text;
        } else {
          turn.steps.push({
            kind: 'thinking',
            id: `think_${ev.seq}`,
            text: p.text,
          });
        }
        break;
      }

      case 'text_delta': {
        const turn = ensureTurn(p.turnId || `implicit_${ev.seq}`, ev);
        const last = turn.steps[turn.steps.length - 1];
        if (last && last.kind === 'text') {
          last.text += p.text;
        } else {
          turn.steps.push({
            kind: 'text',
            id: `text_${ev.seq}`,
            text: p.text,
          });
        }
        break;
      }

      case 'tool_start': {
        const turn = ensureTurn(p.turnId || `implicit_${ev.seq}`, ev);
        const existingStep = turn.steps.find(
          (s): s is Extract<AssistantStep, { kind: 'tool' }> =>
            s.kind === 'tool' && s.tool.toolId === p.toolId,
        );
        if (existingStep) {
          existingStep.tool.toolName = p.toolName;
          existingStep.tool.input = p.input;
          existingStep.tool.status = 'running';
        } else {
          turn.steps.push({
            kind: 'tool',
            id: `tool_${p.toolId}_${ev.seq}`,
            tool: {
              toolId: p.toolId,
              toolName: p.toolName,
              input: p.input,
              status: 'running',
            },
          });
        }
        break;
      }

      case 'tool_result': {
        const turn = ensureTurn(p.turnId || `implicit_${ev.seq}`, ev);
        const existingStep = turn.steps.find(
          (s): s is Extract<AssistantStep, { kind: 'tool' }> =>
            s.kind === 'tool' && s.tool.toolId === p.toolId,
        );
        if (existingStep) {
          existingStep.tool.output = p.output;
          existingStep.tool.isError = Boolean(p.isError);
          existingStep.tool.status = p.isError ? 'error' : 'done';
          if (p.toolName && !existingStep.tool.toolName) {
            existingStep.tool.toolName = p.toolName;
          }
        } else {
          turn.steps.push({
            kind: 'tool',
            id: `tool_${p.toolId}_${ev.seq}`,
            tool: {
              toolId: p.toolId,
              toolName: p.toolName || 'tool',
              input: '',
              output: p.output,
              isError: Boolean(p.isError),
              status: p.isError ? 'error' : 'done',
            },
          });
        }
        break;
      }

      case 'system_note': {
        if (p.turnId && turnById.has(p.turnId)) {
          const turn = turnById.get(p.turnId)!;
          turn.steps.push({
            kind: 'note',
            id: `note_${ev.seq}`,
            level: p.level,
            text: p.text,
          });
          if (p.nativeSessionId) {
            turn.nativeSessionId = p.nativeSessionId;
          }
        } else {
          items.push({
            kind: 'system',
            seq: ev.seq,
            timestamp: ev.timestamp,
            level: p.level,
            text: p.text,
            nativeSessionId: p.nativeSessionId,
          });
        }
        break;
      }

      case 'turn_end': {
        const turn = ensureTurn(p.turnId, ev);
        turn.status = p.status;
        turn.durationMs = p.durationMs;
        turn.error = p.error;
        turn.usage = p.usage;
        if (p.nativeSessionId) {
          turn.nativeSessionId = p.nativeSessionId;
        }
        for (const step of turn.steps) {
          if (step.kind === 'tool' && step.tool.status === 'running') {
            step.tool.status = p.status === 'error' ? 'error' : 'done';
          }
        }
        break;
      }
    }
  }

  return items;
}

export function buildChatTimelineState(events: ChatEvent[]): ChatTimelineState {
  const deduped = mergeChatEvents([], events);
  const lastSeq = deduped.length > 0 ? deduped[deduped.length - 1]!.seq : 0;
  return {
    events: deduped,
    items: reduceChatEvents(deduped),
    lastSeq,
  };
}

export function appendEventsToTimeline(
  prev: ChatTimelineState,
  incoming: ChatEvent[],
): ChatTimelineState {
  if (incoming.length === 0) return prev;
  const merged = mergeChatEvents(prev.events, incoming);
  const lastSeq = merged.length > 0 ? merged[merged.length - 1]!.seq : prev.lastSeq;
  return {
    events: merged,
    items: reduceChatEvents(merged),
    lastSeq,
  };
}
