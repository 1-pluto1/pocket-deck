import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineItem } from '../lib/chat-reducer';
import {
  getMaxUserSeq,
  loadQueuedHerdrMsgs,
  normalizeQueuedText,
  QUEUED_HERDR_STORAGE_KEY,
  QUEUED_HERDR_TTL_MS,
  type ReconcilableQueuedMessage,
  reconcileQueuedMessages,
  saveQueuedHerdrMsgs,
} from '../lib/herdr-queue';

interface TestQueuedMsg extends ReconcilableQueuedMessage {
  id: string;
}

function userItem(seq: number, text: string): TimelineItem {
  return {
    kind: 'user',
    seq,
    timestamp: '2026-12-20T00:00:00.000Z',
    text,
  };
}

function systemItem(seq: number, text: string): TimelineItem {
  return {
    kind: 'system',
    seq,
    timestamp: '2026-12-20T00:00:00.000Z',
    level: 'info',
    text,
  };
}

function queuedMsg(
  id: string,
  text: string,
  baseUserSeq: number,
  status: TestQueuedMsg['status'] = 'queued',
): TestQueuedMsg {
  return {
    id,
    text,
    baseUserSeq,
    status,
    createdAt: 1_700_000_000_000,
  };
}

describe('herdr-queue helpers', () => {
  it('computes getMaxUserSeq ignoring non-user items and ordering', () => {
    expect(getMaxUserSeq([])).toBe(0);
    expect(getMaxUserSeq([systemItem(42, 'hi')])).toBe(0);
    expect(
      getMaxUserSeq([userItem(10, 'a'), systemItem(99, 'sys'), userItem(4, 'b'), userItem(15, 'c')]),
    ).toBe(15);
  });

  it('normalizes whitespace and strips trailing Attached files blocks', () => {
    expect(
      normalizeQueuedText(
        '  请修复\n  这个 bug \n\nAttached files:\n- app.ts: /repo/app.ts\n- img.png: /tmp/img.png\n  ',
      ),
    ).toBe('请修复 这个 bug');
    expect(normalizeQueuedText('Attached files:\n- only.png: /tmp/only.png')).toBe('');
    expect(normalizeQueuedText('ok')).toBe('ok');
  });

  it('does not drop queued "继续" because of an older "继续" with seq <= baseUserSeq', () => {
    const queued = [queuedMsg('q1', '继续', 10, 'queued')];
    const items = [userItem(3, '继续'), userItem(10, '继续'), systemItem(11, '继续')];

    const result = reconcileQueuedMessages(queued, items);
    expect(result).toBe(queued);
    expect(result).toHaveLength(1);
  });

  it('consumes matching new user seq 1-to-1 when identical "继续" messages are queued', () => {
    const q1 = queuedMsg('q1', '继续', 10, 'sending');
    const q2 = queuedMsg('q2', '继续', 10, 'queued');
    const queued = [q1, q2];

    const afterOne = reconcileQueuedMessages(queued, [userItem(10, '继续'), userItem(11, '继续')]);
    expect(afterOne).toEqual([q2]);

    const afterTwo = reconcileQueuedMessages(afterOne, [
      userItem(10, '继续'),
      userItem(11, '继续'),
      userItem(12, '继续'),
    ]);
    expect(afterTwo).toEqual([]);

    // Staggered baseUserSeq consumes earliest qualifying seq first.
    const staggered = [queuedMsg('s1', '继续', 10), queuedMsg('s2', '继续', 12)];
    const afterStaggered = reconcileQueuedMessages(staggered, [userItem(13, '继续'), userItem(11, '继续')]);
    expect(afterStaggered).toEqual([]);
  });

  it('strips Attached files block and handles attachment-only messages', () => {
    const withText = queuedMsg('q1', '看下这个日志', 5);
    const attachmentOnly = queuedMsg('q2', '', 5);
    const attachmentOnlyEmpty = queuedMsg('q3', '', 5);
    const queued = [withText, attachmentOnly, attachmentOnlyEmpty];

    const items = [
      userItem(6, '看下这个日志\n\nAttached files:\n- err.log: /repo/err.log\n'),
      userItem(7, '请查看附件内容\n\nAttached files:\n- shot.png: /repo/shot.png'),
      userItem(8, 'Attached files:\n- raw.png: /repo/raw.png'),
    ];

    expect(reconcileQueuedMessages(queued, items)).toEqual([]);
  });

  it('never drops failed entries even when a newer matching user item exists', () => {
    const failed = queuedMsg('f1', '继续', 1, 'failed');
    const ok = queuedMsg('q1', '继续', 1, 'queued');

    const afterOne = reconcileQueuedMessages([failed, ok], [userItem(2, '继续')]);
    expect(afterOne).toEqual([failed]);

    const afterMore = reconcileQueuedMessages(afterOne, [userItem(2, '继续'), userItem(3, '继续')]);
    expect(afterMore).toBe(afterOne);
    expect(afterMore).toEqual([failed]);
  });

  it('preserves entries when items are empty during session reload and returns the same array reference when unchanged', () => {
    const queued = [queuedMsg('q1', 'ok', 5)];
    expect(reconcileQueuedMessages(queued, [])).toBe(queued);
    expect(reconcileQueuedMessages(queued, [userItem(5, 'ok')])).toBe(queued);
    expect(reconcileQueuedMessages(queued, [systemItem(6, 'ok')])).toBe(queued);

    const empty: TestQueuedMsg[] = [];
    expect(reconcileQueuedMessages(empty, [userItem(1, 'ok')])).toBe(empty);
  });
});

describe('herdr-queue persistence', () => {
  const BASE_NOW = 1_700_000_000_000;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('round-trips queued and failed messages per pane and strips empty panes', () => {
    const msg1: TestQueuedMsg = {
      id: 'q1',
      text: 'first',
      baseUserSeq: 3,
      status: 'queued',
      createdAt: BASE_NOW - 1000,
    };
    const msg2: TestQueuedMsg = {
      id: 'f1',
      text: 'retry me',
      baseUserSeq: 4,
      status: 'failed',
      createdAt: BASE_NOW - 500,
    };

    saveQueuedHerdrMsgs({ '%1': [msg1], '%2': [], '%3': [msg2] });

    const stored = JSON.parse(localStorage.getItem(QUEUED_HERDR_STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(Object.keys(stored)).toEqual(['%1', '%3']);
    expect(loadQueuedHerdrMsgs<TestQueuedMsg>(BASE_NOW)).toEqual({
      '%1': [msg1],
      '%3': [msg2],
    });
  });

  it('converts leftover sending entries to queued on reload while keeping failed as failed', () => {
    const sending: TestQueuedMsg = {
      id: 's1',
      text: 'in flight',
      baseUserSeq: 7,
      status: 'sending',
      createdAt: BASE_NOW - 100,
    };
    const failed: TestQueuedMsg = {
      id: 'f1',
      text: 'boom',
      baseUserSeq: 8,
      status: 'failed',
      createdAt: BASE_NOW - 50,
    };

    saveQueuedHerdrMsgs({ '%1': [sending, failed] });

    expect(loadQueuedHerdrMsgs<TestQueuedMsg>(BASE_NOW)).toEqual({
      '%1': [{ ...sending, status: 'queued' }, failed],
    });
  });

  it('prunes entries older than the 12-hour TTL and retains entries right at the boundary', () => {
    const expired: TestQueuedMsg = {
      id: 'old',
      text: 'expired',
      baseUserSeq: 1,
      status: 'queued',
      createdAt: BASE_NOW - QUEUED_HERDR_TTL_MS - 1,
    };
    const boundary: TestQueuedMsg = {
      id: 'edge',
      text: 'still valid',
      baseUserSeq: 2,
      status: 'queued',
      createdAt: BASE_NOW - QUEUED_HERDR_TTL_MS,
    };

    saveQueuedHerdrMsgs({ '%1': [expired, boundary], '%2': [expired] });

    expect(loadQueuedHerdrMsgs<TestQueuedMsg>(BASE_NOW)).toEqual({
      '%1': [boundary],
    });
  });

  it('removes storage key when saving empty maps or maps containing only empty arrays', () => {
    saveQueuedHerdrMsgs({ '%1': [queuedMsg('q1', 'hello', 1)] });
    expect(localStorage.getItem(QUEUED_HERDR_STORAGE_KEY)).not.toBeNull();

    saveQueuedHerdrMsgs({ '%1': [], '%2': [] });
    expect(localStorage.getItem(QUEUED_HERDR_STORAGE_KEY)).toBeNull();

    saveQueuedHerdrMsgs({ '%1': [queuedMsg('q2', 'world', 2)] });
    saveQueuedHerdrMsgs({});
    expect(localStorage.getItem(QUEUED_HERDR_STORAGE_KEY)).toBeNull();
  });

  it('handles corrupted JSON, malformed entries, and missing or throwing localStorage safely', () => {
    localStorage.setItem(QUEUED_HERDR_STORAGE_KEY, '{not-json');
    expect(loadQueuedHerdrMsgs<TestQueuedMsg>(BASE_NOW)).toEqual({});

    localStorage.setItem(QUEUED_HERDR_STORAGE_KEY, JSON.stringify(['not', 'an', 'object']));
    expect(loadQueuedHerdrMsgs<TestQueuedMsg>(BASE_NOW)).toEqual({});

    localStorage.setItem(
      QUEUED_HERDR_STORAGE_KEY,
      JSON.stringify({
        '': [{ id: 'no-pane', createdAt: BASE_NOW, status: 'queued' }],
        '%bad': 'not-an-array',
        '%mixed': [
          null,
          { createdAt: 'nope', status: 'queued' },
          { createdAt: BASE_NOW, status: 'bogus' },
          { id: 'ok', text: 'kept', baseUserSeq: 1, createdAt: BASE_NOW, status: 'queued' },
        ],
      }),
    );
    expect(loadQueuedHerdrMsgs<TestQueuedMsg>(BASE_NOW)).toEqual({
      '%mixed': [{ id: 'ok', text: 'kept', baseUserSeq: 1, createdAt: BASE_NOW, status: 'queued' }],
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
    expect(loadQueuedHerdrMsgs<TestQueuedMsg>(BASE_NOW)).toEqual({});
    expect(() => saveQueuedHerdrMsgs({ '%1': [queuedMsg('q1', 'x', 1)] })).not.toThrow();
    expect(() => saveQueuedHerdrMsgs({})).not.toThrow();

    vi.stubGlobal('localStorage', undefined);
    expect(loadQueuedHerdrMsgs<TestQueuedMsg>(BASE_NOW)).toEqual({});
    expect(() => saveQueuedHerdrMsgs({ '%1': [queuedMsg('q1', 'x', 1)] })).not.toThrow();
  });
});
