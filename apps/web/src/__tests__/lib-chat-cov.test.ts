import type { ChatEvent } from '@pocket-deck/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildExportFilename, filterTimelineItems, formatTimelineAsMarkdown } from '../lib/chat-export';
import {
  appendEventsToTimeline,
  buildChatTimelineState,
  mergeChatEvents,
  reduceChatEvents,
  type TimelineItem,
} from '../lib/chat-reducer';
import {
  getDistanceFromBottom,
  isTimelineOverflowing,
  resolveScrollStickState,
  resolveTouchEndStickState,
} from '../lib/chat-scroll';
import {
  deleteQuickChatThread,
  deriveQuickChatTitle,
  loadQuickChatState,
  MAX_QUICK_CHAT_MESSAGES,
  MAX_QUICK_CHAT_THREADS,
  QUICK_CHAT_STORAGE_KEY,
  type QuickChatThread,
  type StoredQuickChatMessage,
  saveQuickChatState,
  upsertQuickChatThread,
} from '../lib/quick-chat-store';

function ev(seq: number, payload: ChatEvent['payload'], timestamp = '2026-12-20T00:00:00Z'): ChatEvent {
  return { seq, sessionId: 'sess-1', timestamp, payload };
}

function makeMsg(
  id: string,
  role: 'user' | 'assistant',
  text: string,
  extra?: Partial<Pick<StoredQuickChatMessage, 'streaming' | 'error'>>,
): StoredQuickChatMessage {
  return { id, role, text, ...extra };
}

function makeThread(
  id: string,
  updatedAt: number,
  overrides: Partial<QuickChatThread> = {},
): QuickChatThread {
  return {
    id,
    title: `Thread ${id}`,
    engine: 'codex',
    model: 'gpt-5.4',
    messages: [makeMsg('m1', 'user', 'hello')],
    createdAt: 1000,
    updatedAt,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('chat-reducer: full lifecycle and edge branch coverage', () => {
  it('merges, deduplicates, sorts, and handles empty states cleanly', () => {
    const emptyState = buildChatTimelineState([]);
    expect(emptyState).toEqual({ events: [], items: [], lastSeq: 0 });
    expect(appendEventsToTimeline(emptyState, [])).toBe(emptyState);

    const merged = mergeChatEvents(
      [ev(2, { type: 'system_note', level: 'info', text: 'old' })],
      [
        ev(2, { type: 'system_note', level: 'warn', text: 'new' }),
        ev(1, { type: 'system_note', level: 'info', text: 'first' }),
      ],
    );
    expect(merged.map((e) => e.seq)).toEqual([1, 2]);
    expect(merged[1]?.payload).toMatchObject({ level: 'warn', text: 'new' });

    const appended = appendEventsToTimeline(emptyState, merged);
    expect(appended.lastSeq).toBe(2);
    expect(appended.items).toHaveLength(2);
  });

  it('reduces implicit turns, repeated tool updates, orphan results, notes, and error ends', () => {
    const items = reduceChatEvents([
      // Implicit turn via thinking_delta, merging consecutive thinking
      ev(1, { type: 'thinking_delta', turnId: '', text: 'a' }),
      ev(2, { type: 'thinking_delta', turnId: 'implicit_1', text: 'b' }),
      // User message finalizes open implicit turn and marks running tools done
      ev(3, { type: 'tool_start', turnId: '', toolId: 't_run', toolName: 'Read', input: '{}' }),
      ev(4, { type: 'user_message', text: 'next' }),

      // Explicit turn_start twice (with/without model) + tool update + tool_result filling toolName
      ev(5, { type: 'turn_start', turnId: 't1', engine: 'claude', mode: 'plan' }),
      ev(6, { type: 'turn_start', turnId: 't1', engine: 'claude', mode: 'auto', model: 'sonnet' }),
      ev(7, { type: 'text_delta', turnId: 't1', text: 'hi ' }),
      ev(8, { type: 'text_delta', turnId: 't1', text: 'there' }),
      ev(9, { type: 'tool_start', turnId: 't1', toolId: 'c1', toolName: '', input: '1' }),
      ev(10, { type: 'tool_start', turnId: 't1', toolId: 'c1', toolName: '', input: '2' }),
      ev(11, {
        type: 'tool_result',
        turnId: 't1',
        toolId: 'c1',
        toolName: 'Bash',
        output: 'boom',
        isError: true,
      }),
      // Orphan tool_result without toolName and with toolName
      ev(12, { type: 'tool_result', turnId: 't1', toolId: 'orphan1', output: 'ok', isError: false }),
      ev(13, {
        type: 'tool_result',
        turnId: 't1',
        toolId: 'orphan2',
        toolName: 'Grep',
        output: 'err',
        isError: true,
      }),
      // System notes attached to existing turn (with and without nativeSessionId)
      ev(14, { type: 'system_note', turnId: 't1', level: 'info', text: 'n1' }),
      ev(15, {
        type: 'system_note',
        turnId: 't1',
        level: 'warn',
        text: 'n2',
        nativeSessionId: 'ns-1',
      }),
      // Standalone system note (unknown turnId)
      ev(16, { type: 'system_note', turnId: 'missing', level: 'error', text: 'sys err' }),
      // Running tool closed as error on turn_end(status='error')
      ev(17, { type: 'tool_start', turnId: 't1', toolId: 'c_open', toolName: 'Edit', input: '{}' }),
      ev(18, {
        type: 'turn_end',
        turnId: 't1',
        status: 'error',
        exitCode: 1,
        error: 'failed',
        durationMs: 123,
        nativeSessionId: 'ns-2',
      }),

      // Implicit text_delta + implicit tool_result + turn_end(status='completed') closing running tool
      ev(19, { type: 'text_delta', turnId: '', text: 'part' }),
      ev(20, { type: 'tool_result', turnId: '', toolId: 'imp_r', output: 'out', isError: false }),
      ev(21, { type: 'tool_start', turnId: 't2', toolId: 'c2', toolName: 'Read', input: '{}' }),
      ev(22, { type: 'turn_end', turnId: 't2', status: 'completed', exitCode: 0, durationMs: 50 }),
    ]);

    const t1 = items.find(
      (i): i is Extract<TimelineItem, { kind: 'turn' }> => i.kind === 'turn' && i.turnId === 't1',
    );
    expect(t1?.model).toBe('sonnet');
    expect(t1?.mode).toBe('auto');
    expect(t1?.nativeSessionId).toBe('ns-2');
    expect(t1?.steps.find((s) => s.kind === 'text')).toMatchObject({ text: 'hi there' });
    expect(t1?.steps.find((s) => s.kind === 'tool' && s.tool.toolId === 'c1')).toMatchObject({
      tool: { toolName: 'Bash', input: '2', status: 'error', output: 'boom' },
    });
    expect(t1?.steps.find((s) => s.kind === 'tool' && s.tool.toolId === 'orphan1')).toMatchObject({
      tool: { toolName: 'tool', status: 'done' },
    });
    expect(t1?.steps.find((s) => s.kind === 'tool' && s.tool.toolId === 'orphan2')).toMatchObject({
      tool: { toolName: 'Grep', status: 'error' },
    });
    expect(t1?.steps.find((s) => s.kind === 'tool' && s.tool.toolId === 'c_open')).toMatchObject({
      tool: { status: 'error' },
    });

    const implicitRunning = items.find(
      (i): i is Extract<TimelineItem, { kind: 'turn' }> => i.kind === 'turn' && i.turnId === 'implicit_3',
    );
    expect(implicitRunning?.status).toBe('completed');
    expect(implicitRunning?.steps[0]).toMatchObject({ kind: 'tool', tool: { status: 'done' } });

    const t2 = items.find(
      (i): i is Extract<TimelineItem, { kind: 'turn' }> => i.kind === 'turn' && i.turnId === 't2',
    );
    expect(t2?.steps[0]).toMatchObject({ kind: 'tool', tool: { status: 'done' } });

    expect(items.some((i) => i.kind === 'system' && i.text === 'sys err')).toBe(true);
  });
});

describe('chat-export: filtering, Markdown formatting, and filename sanitization', () => {
  const richItems: TimelineItem[] = [
    {
      kind: 'user',
      seq: 1,
      timestamp: '2026-12-20T00:00:00Z',
      text: '  ',
      attachments: [
        { name: 'spec.pdf', path: '/workspace/spec.pdf', mimeType: 'application/pdf', sizeBytes: 10 },
      ],
    },
    { kind: 'system', seq: 2, timestamp: '2026-12-20T00:00:01Z', level: 'warn', text: 'sys warning' },
    {
      kind: 'turn',
      turnId: 't1',
      startSeq: 3,
      timestamp: '2026-12-20T00:00:02Z',
      engine: 'claude',
      mode: 'default',
      model: 'claude-sonnet-4-6',
      status: 'error',
      error: 'rate limit',
      durationMs: 420,
      usage: { inputTokens: 100 },
      steps: [
        { kind: 'thinking', id: 'th1', text: 'deep thought' },
        {
          kind: 'tool',
          id: 'tl1',
          tool: {
            toolId: 'tl1',
            toolName: 'a<b>&c',
            input: '',
            output: '   ',
            isError: true,
            status: 'error',
          },
        },
        {
          kind: 'tool',
          id: 'tl2',
          tool: {
            toolId: 'tl2',
            toolName: 'Read',
            input: '```code```',
            status: 'done',
          },
        },
        { kind: 'note', id: 'n1', level: 'info', text: 'note body' },
        { kind: 'text', id: 'tx0', text: '   ' },
        { kind: 'text', id: 'tx1', text: 'final answer' },
      ],
    },
    {
      kind: 'turn',
      turnId: 't2',
      startSeq: 4,
      timestamp: '2026-12-20T00:00:03Z',
      engine: 'codex',
      mode: 'default',
      status: 'completed',
      usage: { outputTokens: 50, costUsd: 0.0123 },
      steps: [],
    },
  ];

  it('filters across all item and step kinds including missing outputs and non-matches', () => {
    expect(filterTimelineItems(richItems, 'spec.pdf')).toHaveLength(1);
    expect(
      filterTimelineItems(
        [{ kind: 'user', seq: 9, timestamp: '2026-12-20T00:00:00Z', text: 'hello user' }],
        'hello',
      ),
    ).toHaveLength(1);
    expect(filterTimelineItems(richItems, 'sys warning')).toHaveLength(1);
    expect(filterTimelineItems(richItems, 'claude')).toHaveLength(1);
    expect(filterTimelineItems(richItems, 'claude-sonnet-4-6')).toHaveLength(1);
    expect(filterTimelineItems(richItems, 'rate limit')).toHaveLength(1);
    expect(filterTimelineItems(richItems, 'deep thought')).toHaveLength(1);
    expect(filterTimelineItems(richItems, 'note body')).toHaveLength(1);
    expect(filterTimelineItems(richItems, 'final answer')).toHaveLength(1);
    expect(filterTimelineItems(richItems, 'a<b>&c')).toHaveLength(1);
    expect(filterTimelineItems(richItems, '```code```')).toHaveLength(1);
    expect(filterTimelineItems(richItems, 'no-such-match')).toEqual([]);
  });

  it('formats empty and rich timelines and builds safe filenames', () => {
    const emptyMd = formatTimelineAsMarkdown([], { title: '   ' });
    expect(emptyMd).toContain('# PocketDeck Transcript');
    expect(emptyMd).toContain('_No messages recorded._');

    const richMd = formatTimelineAsMarkdown(richItems, {
      title: 'Session',
      engine: 'claude',
      cwd: '/workspace/repo',
      exportedAt: '2026-12-20T00:00:00Z',
    });
    expect(richMd).toContain('**Attachments:**');
    expect(richMd).toContain('a&lt;b&gt;&amp;c');
    expect(richMd).toContain('(error)');
    expect(richMd).toContain('(empty)');
    expect(richMd).toContain('````\n```code```\n````');
    expect(richMd).toContain('> **[INFO]** note body');
    expect(richMd).toContain('> **Error**: rate limit');
    expect(richMd).toContain('420ms · tokens: 100 in / 0 out');
    expect(richMd).toContain('tokens: 0 in / 50 out · $0.0123');

    expect(buildExportFilename('  !!!  ')).toMatch(/^pocketdeck-transcript-\d{8}\.md$/);
    expect(buildExportFilename('Test/Run: 01')).toMatch(/^pocketdeck-test-run-01-\d{8}\.md$/);
  });
});

describe('chat-scroll: hysteresis and touch-end stick state', () => {
  it('handles overflowing, clamped distance, scroll hysteresis, and touch-end cases', () => {
    expect(isTimelineOverflowing({ scrollTop: 0, scrollHeight: 400, clientHeight: 400 })).toBe(false);
    expect(getDistanceFromBottom({ scrollTop: 200, scrollHeight: 500, clientHeight: 400 })).toBe(0);

    // Non-overflowing always sticks
    expect(
      resolveScrollStickState({
        metrics: { scrollTop: 0, scrollHeight: 500, clientHeight: 490 },
        prevScrollTop: 10,
        userDragging: true,
      }),
    ).toBe(true);
    expect(
      resolveTouchEndStickState({
        metrics: { scrollTop: 0, scrollHeight: 500, clientHeight: 490 },
        currentStickRef: false,
      }),
    ).toBe(true);

    // Scrolling up past leave threshold unsticks
    expect(
      resolveScrollStickState({
        metrics: { scrollTop: 400, scrollHeight: 1000, clientHeight: 500 },
        prevScrollTop: 460,
        userDragging: true,
      }),
    ).toBe(false);

    // Within at-bottom threshold sticks unless user is actively dragging up
    expect(
      resolveScrollStickState({
        metrics: { scrollTop: 490, scrollHeight: 1000, clientHeight: 500 },
        prevScrollTop: 495,
        userDragging: true,
      }),
    ).toBeNull();
    expect(
      resolveScrollStickState({
        metrics: { scrollTop: 490, scrollHeight: 1000, clientHeight: 500 },
        prevScrollTop: 480,
        userDragging: false,
      }),
    ).toBe(true);

    // Touch-end branches
    expect(
      resolveTouchEndStickState({
        metrics: { scrollTop: 480, scrollHeight: 1000, clientHeight: 500 },
        currentStickRef: false,
      }),
    ).toBe(true);
    expect(
      resolveTouchEndStickState({
        metrics: { scrollTop: 400, scrollHeight: 1000, clientHeight: 500 },
        currentStickRef: false,
      }),
    ).toBe(false);
    expect(
      resolveTouchEndStickState({
        metrics: { scrollTop: 460, scrollHeight: 1000, clientHeight: 500 },
        currentStickRef: true,
      }),
    ).toBe(true);
    expect(
      resolveTouchEndStickState({
        metrics: { scrollTop: 460, scrollHeight: 1000, clientHeight: 500 },
        currentStickRef: false,
      }),
    ).toBe(false);
  });
});

describe('quick-chat-store: full validation, capping, truncation, and CRUD branches', () => {
  it('derives titles with UTF-16 surrogate safety and covers load/save/upsert/delete edge cases', () => {
    // 27 ASCII chars + emoji (high surrogate at index 27)
    const surrogateBoundary = `${'a'.repeat(27)}😀rest`;
    expect(
      deriveQuickChatTitle([makeMsg('1', 'assistant', 'ignored'), makeMsg('2', 'user', surrogateBoundary)]),
    ).toBe('a'.repeat(27));
    expect(deriveQuickChatTitle([makeMsg('1', 'user', '   ')])).toBe('新对话');

    // Empty storage returns empty state
    localStorage.clear();
    expect(loadQuickChatState()).toEqual({ activeId: null, threads: [] });

    // Non-record / invalid fields / duplicate IDs / message cap / thread cap / blank title
    const manyMessages = Array.from({ length: MAX_QUICK_CHAT_MESSAGES + 5 }, (_, i) =>
      makeMsg(`m${i}`, 'user', `msg ${i}`, { streaming: true, error: i === 5 ? 'err' : '' }),
    );
    const manyThreads = Array.from({ length: MAX_QUICK_CHAT_THREADS + 2 }, (_, i) =>
      makeThread(`t${i}`, 1000 + i),
    );
    localStorage.setItem(
      QUICK_CHAT_STORAGE_KEY,
      JSON.stringify({
        activeId: 'missing',
        threads: [
          null,
          { id: '', engine: 'codex' },
          { id: 'bad-eng', engine: 'invalid' },
          { id: 'bad-model', engine: 'codex', model: 123 },
          { id: 'bad-created', engine: 'codex', model: 'm', createdAt: 'x', updatedAt: 1 },
          {
            id: 'bad-updated',
            engine: 'codex',
            model: 'm',
            createdAt: 1,
            updatedAt: Number.POSITIVE_INFINITY,
          },
          { id: 'bad-msgs', engine: 'codex', model: 'm', createdAt: 1, updatedAt: 1, messages: 'nope' },
          {
            id: 'dup-target',
            title: 123,
            engine: 'claude',
            model: 'sonnet',
            createdAt: 1,
            updatedAt: 99999,
            messages: [
              null,
              { id: '', role: 'user', text: 'x' },
              { id: 'bad-role', role: 'system', text: 'x' },
              { id: 'bad-text', role: 'user', text: 123 },
              ...manyMessages,
            ],
          },
          { ...makeThread('dup-target', 50000) },
          ...manyThreads,
        ],
      }),
    );

    const loaded = loadQuickChatState();
    expect(loaded.threads).toHaveLength(MAX_QUICK_CHAT_THREADS);
    expect(loaded.activeId).toBe('dup-target');
    expect(loaded.threads[0]?.messages).toHaveLength(MAX_QUICK_CHAT_MESSAGES);
    expect(loaded.threads[0]?.title).toBe('msg 5');

    // Empty valid threads -> empty state
    localStorage.setItem(QUICK_CHAT_STORAGE_KEY, JSON.stringify({ activeId: 'x', threads: [{}] }));
    expect(loadQuickChatState()).toEqual({ activeId: null, threads: [] });

    // Non-record / corrupt JSON
    localStorage.setItem(QUICK_CHAT_STORAGE_KEY, '{bad');
    expect(loadQuickChatState()).toEqual({ activeId: null, threads: [] });
    localStorage.setItem(QUICK_CHAT_STORAGE_KEY, '[]');
    expect(loadQuickChatState()).toEqual({ activeId: null, threads: [] });

    // saveQuickChatState derives blank title, skips empty thread, falls back activeId, removes when empty
    saveQuickChatState({
      activeId: 'stale',
      threads: [
        makeThread('empty', 1, { messages: [] }),
        makeThread('t-blank', 10, { title: '   ', messages: [makeMsg('u1', 'user', 'derived')] }),
      ],
    });
    const afterSave = loadQuickChatState();
    expect(afterSave.activeId).toBe('t-blank');
    expect(afterSave.threads[0]?.title).toBe('derived');

    saveQuickChatState({ activeId: null, threads: [] });
    expect(localStorage.getItem(QUICK_CHAT_STORAGE_KEY)).toBeNull();

    // Storage quota error swallowed
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => saveQuickChatState({ activeId: 't1', threads: [makeThread('t1', 1)] })).not.toThrow();

    // localStorage undefined
    vi.stubGlobal('localStorage', undefined);
    expect(loadQuickChatState()).toEqual({ activeId: null, threads: [] });
    expect(() => saveQuickChatState({ activeId: 't1', threads: [makeThread('t1', 1)] })).not.toThrow();

    // upsert & delete branches
    const t1 = makeThread('t1', 10);
    const t2 = makeThread('t2', 20);
    const s0 = { activeId: null, threads: [] as QuickChatThread[] };
    const s1 = upsertQuickChatThread(s0, t1);
    expect(s1.activeId).toBeNull();
    const sStale = upsertQuickChatThread({ activeId: 'gone', threads: [t1] }, t2);
    expect(sStale.activeId).toBe('t2');
    expect(deleteQuickChatThread(sStale, 'nope')).toBe(sStale);
    expect(deleteQuickChatThread(sStale, 't1').activeId).toBe('t2');
    expect(deleteQuickChatThread({ activeId: 'stale', threads: [t1, t2] }, 't1').activeId).toBe('t2');
    expect(deleteQuickChatThread({ activeId: 'stale', threads: [t1] }, 't1')).toEqual({
      activeId: null,
      threads: [],
    });
    expect(deleteQuickChatThread({ activeId: 't2', threads: [t2] }, 't2')).toEqual({
      activeId: null,
      threads: [],
    });
  });
});
