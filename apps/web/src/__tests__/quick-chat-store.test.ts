import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteQuickChatThread,
  deriveQuickChatTitle,
  loadQuickChatState,
  MAX_QUICK_CHAT_MESSAGES,
  MAX_QUICK_CHAT_THREADS,
  QUICK_CHAT_STORAGE_KEY,
  type QuickChatStoreState,
  type QuickChatThread,
  type StoredQuickChatMessage,
  saveQuickChatState,
  upsertQuickChatThread,
} from '../lib/quick-chat-store';

function makeMsg(
  id: string,
  role: 'user' | 'assistant',
  text: string,
  extra: Partial<Pick<StoredQuickChatMessage, 'streaming' | 'error'>> = {},
): StoredQuickChatMessage {
  return { id, role, text, ...extra };
}

function makeThread(
  id: string,
  updatedAt: number,
  overrides: Partial<QuickChatThread> = {},
): QuickChatThread {
  const messages = overrides.messages ?? [
    makeMsg(`${id}-u1`, 'user', `消息 ${id}`),
    makeMsg(`${id}-a1`, 'assistant', `回复 ${id}`),
  ];
  return {
    id,
    title: overrides.title ?? deriveQuickChatTitle(messages),
    engine: overrides.engine ?? 'agy',
    model: overrides.model ?? 'gemini-helium-medium',
    messages,
    createdAt: overrides.createdAt ?? updatedAt - 1000,
    updatedAt,
  };
}

describe('quick-chat-store', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('derives titles from the first non-empty user message with collapse, trim, truncation, and fallback', () => {
    expect(deriveQuickChatTitle([])).toBe('新对话');
    expect(
      deriveQuickChatTitle([
        makeMsg('a1', 'assistant', '你好，有什么可以帮你'),
        makeMsg('u1', 'user', '   \n\t  '),
      ]),
    ).toBe('新对话');

    expect(
      deriveQuickChatTitle([
        makeMsg('a1', 'assistant', 'ignored assistant message'),
        makeMsg('u1', 'user', '   '),
        makeMsg('u2', 'user', '  帮我\n\t理一下   思路  '),
        makeMsg('u3', 'user', 'second message'),
      ]),
    ).toBe('帮我 理一下 思路');

    const longText = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十';
    const derived = deriveQuickChatTitle([makeMsg('u1', 'user', longText)]);
    expect(derived.length).toBe(28);
    expect(derived).toBe(longText.slice(0, 28));

    // Avoid splitting a surrogate pair right at index 28.
    const emojiBoundary = `${'a'.repeat(27)}😀tail`;
    expect(deriveQuickChatTitle([makeMsg('u1', 'user', emojiBoundary)])).toBe('a'.repeat(27));
  });

  it('round-trips saved threads sorted by updatedAt desc and preserves activeId', () => {
    const older = makeThread('t-old', 1000, { engine: 'claude', model: 'claude-sonnet' });
    const newer = makeThread('t-new', 3000, { engine: 'codex', model: 'gpt-5' });
    const middle = makeThread('t-mid', 2000, {
      engine: 'agy',
      messages: [makeMsg('m1', 'user', 'hi'), makeMsg('m2', 'assistant', 'boom', { error: 'network error' })],
    });

    saveQuickChatState({ activeId: 't-old', threads: [older, newer, middle] });

    const loaded = loadQuickChatState();
    expect(loaded.activeId).toBe('t-old');
    expect(loaded.threads.map((t) => t.id)).toEqual(['t-new', 't-mid', 't-old']);
    expect(loaded.threads[1]?.messages[1]).toEqual({
      id: 'm2',
      role: 'assistant',
      text: 'boom',
      error: 'network error',
    });
  });

  it('strips streaming flags on both save and load', () => {
    const thread = makeThread('t1', 2000, {
      messages: [
        makeMsg('u1', 'user', 'hello'),
        makeMsg('a1', 'assistant', 'partial...', { streaming: true }),
      ],
    });

    saveQuickChatState({ activeId: 't1', threads: [thread] });
    const rawSaved = JSON.parse(localStorage.getItem(QUICK_CHAT_STORAGE_KEY) ?? '{}') as QuickChatStoreState;
    const savedMsg = rawSaved.threads[0]?.messages[1];
    expect(savedMsg).toBeDefined();
    expect(savedMsg ? 'streaming' in savedMsg : true).toBe(false);

    // Simulate a leftover streaming: true flag written directly to localStorage.
    localStorage.setItem(
      QUICK_CHAT_STORAGE_KEY,
      JSON.stringify({
        activeId: 't1',
        threads: [thread],
      }),
    );
    const reloaded = loadQuickChatState();
    const reloadedMsg = reloaded.threads[0]?.messages[1];
    expect(reloadedMsg).toBeDefined();
    expect(reloadedMsg ? 'streaming' in reloadedMsg : true).toBe(false);
    expect(reloadedMsg?.text).toBe('partial...');
  });

  it('enforces MAX_QUICK_CHAT_THREADS (30) and MAX_QUICK_CHAT_MESSAGES (100)', () => {
    const manyThreads = Array.from({ length: MAX_QUICK_CHAT_THREADS + 5 }, (_, idx) =>
      makeThread(`t-${idx}`, (idx + 1) * 100),
    );
    const manyMessages = Array.from({ length: MAX_QUICK_CHAT_MESSAGES + 25 }, (_, idx) =>
      makeMsg(`m-${idx}`, idx % 2 === 0 ? 'user' : 'assistant', `msg-${idx}`),
    );
    manyThreads[manyThreads.length - 1] = makeThread('t-34', 3500, { messages: manyMessages });

    saveQuickChatState({ activeId: 't-0', threads: manyThreads });
    const loaded = loadQuickChatState();

    expect(loaded.threads).toHaveLength(MAX_QUICK_CHAT_THREADS);
    expect(loaded.threads[0]?.id).toBe('t-34');
    expect(loaded.threads[MAX_QUICK_CHAT_THREADS - 1]?.id).toBe('t-5');
    // Evicted activeId falls back to newest thread.
    expect(loaded.activeId).toBe('t-34');

    expect(loaded.threads[0]?.messages).toHaveLength(MAX_QUICK_CHAT_MESSAGES);
    expect(loaded.threads[0]?.messages[0]?.id).toBe('m-25');
    expect(loaded.threads[0]?.messages[MAX_QUICK_CHAT_MESSAGES - 1]?.id).toBe('m-124');
  });

  it('ignores empty threads on save and removes the storage key when none remain', () => {
    const valid = makeThread('t1', 1000);
    const empty = makeThread('t-empty', 2000, { messages: [] });

    saveQuickChatState({ activeId: 't-empty', threads: [empty, valid] });
    const loaded = loadQuickChatState();
    expect(loaded.threads.map((t) => t.id)).toEqual(['t1']);
    expect(loaded.activeId).toBe('t1');

    saveQuickChatState({ activeId: 't-empty', threads: [empty] });
    expect(localStorage.getItem(QUICK_CHAT_STORAGE_KEY)).toBeNull();

    saveQuickChatState({ activeId: null, threads: [valid] });
    expect(localStorage.getItem(QUICK_CHAT_STORAGE_KEY)).not.toBeNull();
    saveQuickChatState({ activeId: null, threads: [] });
    expect(localStorage.getItem(QUICK_CHAT_STORAGE_KEY)).toBeNull();
  });

  it('upserts threads sorted by updatedAt desc and capped at MAX_QUICK_CHAT_THREADS', () => {
    let state: QuickChatStoreState = { activeId: null, threads: [] };
    for (let idx = 0; idx < MAX_QUICK_CHAT_THREADS + 2; idx++) {
      state = upsertQuickChatThread(state, makeThread(`t-${idx}`, idx + 1));
    }
    expect(state.threads).toHaveLength(MAX_QUICK_CHAT_THREADS);
    expect(state.threads[0]?.id).toBe(`t-${MAX_QUICK_CHAT_THREADS + 1}`);
    expect(state.threads[MAX_QUICK_CHAT_THREADS - 1]?.id).toBe('t-2');
    // Unsaved draft mode (activeId === null) stays null on background upsert.
    expect(state.activeId).toBeNull();

    // Replace existing thread by id and move it to the top.
    const activeState: QuickChatStoreState = { ...state, activeId: 't-10' };
    const updated = makeThread('t-10', 9999, { title: '更新后标题' });
    const afterReplace = upsertQuickChatThread(activeState, updated);
    expect(afterReplace.threads).toHaveLength(MAX_QUICK_CHAT_THREADS);
    expect(afterReplace.threads[0]).toEqual(updated);
    expect(afterReplace.activeId).toBe('t-10');
    expect(afterReplace.threads.filter((t) => t.id === 't-10')).toHaveLength(1);

    // If active thread gets evicted by a newer thread past cap, fall back to newest thread.
    const oldestActive: QuickChatStoreState = { ...state, activeId: 't-2' };
    const afterEvict = upsertQuickChatThread(oldestActive, makeThread('t-newest', 10000));
    expect(afterEvict.threads.some((t) => t.id === 't-2')).toBe(false);
    expect(afterEvict.activeId).toBe('t-newest');
  });

  it('deletes threads and updates activeId cleanly when deleting active or inactive threads', () => {
    const t1 = makeThread('t1', 3000);
    const t2 = makeThread('t2', 2000);
    const t3 = makeThread('t3', 1000);
    const initial: QuickChatStoreState = { activeId: 't1', threads: [t1, t2, t3] };

    // Deleting missing id is a no-op.
    expect(deleteQuickChatThread(initial, 'missing')).toBe(initial);

    // Deleting inactive thread keeps activeId.
    const afterInactive = deleteQuickChatThread(initial, 't2');
    expect(afterInactive.activeId).toBe('t1');
    expect(afterInactive.threads.map((t) => t.id)).toEqual(['t1', 't3']);

    // Deleting active thread moves activeId to threads[0]?.id ?? null.
    const afterActive = deleteQuickChatThread(afterInactive, 't1');
    expect(afterActive.activeId).toBe('t3');
    expect(afterActive.threads.map((t) => t.id)).toEqual(['t3']);

    const afterLast = deleteQuickChatThread(afterActive, 't3');
    expect(afterLast).toEqual({ activeId: null, threads: [] });

    // Deleting while composing a new unsaved chat keeps activeId null.
    const drafting: QuickChatStoreState = { activeId: null, threads: [t1, t2] };
    expect(deleteQuickChatThread(drafting, 't1')).toEqual({ activeId: null, threads: [t2] });
  });

  it('recovers safely from corrupt JSON, invalid engines, malformed entries, and throwing or missing localStorage', () => {
    localStorage.setItem(QUICK_CHAT_STORAGE_KEY, '{broken');
    expect(loadQuickChatState()).toEqual({ activeId: null, threads: [] });

    localStorage.setItem(QUICK_CHAT_STORAGE_KEY, JSON.stringify(['not', 'an', 'object']));
    expect(loadQuickChatState()).toEqual({ activeId: null, threads: [] });

    localStorage.setItem(
      QUICK_CHAT_STORAGE_KEY,
      JSON.stringify({
        activeId: 'invalid-engine',
        threads: [
          null,
          { id: '', engine: 'agy', model: 'm', messages: [], createdAt: 1, updatedAt: 2 },
          {
            id: 'invalid-engine',
            title: 'bad',
            engine: 'openai',
            model: 'gpt',
            messages: [makeMsg('u1', 'user', 'hi')],
            createdAt: 1,
            updatedAt: 5000,
          },
          {
            id: 'bad-time',
            title: 'bad',
            engine: 'agy',
            model: 'm',
            messages: [makeMsg('u1', 'user', 'hi')],
            createdAt: 'nope',
            updatedAt: 5000,
          },
          {
            id: 'bad-messages',
            title: 'bad',
            engine: 'agy',
            model: 'm',
            messages: 'not-an-array',
            createdAt: 1,
            updatedAt: 5000,
          },
          {
            id: 'good',
            title: '   ',
            engine: 'claude',
            model: 'claude-sonnet',
            messages: [
              null,
              { id: 'bad-role', role: 'system', text: 'skip' },
              { id: 'u1', role: 'user', text: '保留的消息', streaming: true },
            ],
            createdAt: 100,
            updatedAt: 200,
          },
        ],
      }),
    );

    expect(loadQuickChatState()).toEqual({
      activeId: 'good',
      threads: [
        {
          id: 'good',
          title: '保留的消息',
          engine: 'claude',
          model: 'claude-sonnet',
          messages: [{ id: 'u1', role: 'user', text: '保留的消息' }],
          createdAt: 100,
          updatedAt: 200,
        },
      ],
    });

    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    });
    expect(loadQuickChatState()).toEqual({ activeId: null, threads: [] });
    expect(() => saveQuickChatState({ activeId: 't1', threads: [makeThread('t1', 1)] })).not.toThrow();
    expect(() => saveQuickChatState({ activeId: null, threads: [] })).not.toThrow();

    vi.stubGlobal('localStorage', undefined);
    expect(loadQuickChatState()).toEqual({ activeId: null, threads: [] });
    expect(() => saveQuickChatState({ activeId: 't1', threads: [makeThread('t1', 1)] })).not.toThrow();
  });
});
