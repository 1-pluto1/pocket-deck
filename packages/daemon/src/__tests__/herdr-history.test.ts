import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChatEvent } from '@pocket-deck/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRouteContext } from '../server/routes/context.js';

const mockReadNativeTranscriptEvents = vi.fn(
  async (_engine: string, _nativeSessionId: string, _afterSeq = 0): Promise<ChatEvent[]> => [],
);

vi.mock('../adapters/index.js', () => ({
  closeHerdrPane: vi.fn(),
  getHerdrStatus: vi.fn(async () => ({ available: true, agents: [], panes: [] })),
  readHerdrAgentOutput: vi.fn(),
  readNativeTranscriptEvents: (engine: string, nativeSessionId: string, afterSeq = 0) =>
    mockReadNativeTranscriptEvents(engine, nativeSessionId, afterSeq),
  resolveCanonicalAgySession: (sessionId: string) => ({ sessionId }),
  resolveCanonicalClaudeSession: (sessionId: string) => ({ sessionId }),
  resolveCanonicalCodexSession: (sessionId: string) => ({ sessionId }),
  resolveHerdrZcodeSessionId: vi.fn(async () => null),
  sendHerdrKeys: vi.fn(),
  sendHerdrPrompt: vi.fn(),
  spawnHerdrAgent: vi.fn(),
  spawnHerdrShell: vi.fn(),
}));

import { handleHerdrRoutes } from '../server/routes/herdr.js';

function makeTranscript(totalTurns: number, eventsPerTurn: number): ChatEvent[] {
  const events: ChatEvent[] = [];
  let seq = 1;
  for (let turn = 0; turn < totalTurns; turn += 1) {
    const turnId = `turn-${turn}`;
    events.push({
      seq: seq++,
      sessionId: 'sess-1',
      timestamp: '2026-12-20T00:00:00.000Z',
      payload: { type: 'user_message', text: `Prompt ${turn}` },
    });
    if (eventsPerTurn >= 2) {
      events.push({
        seq: seq++,
        sessionId: 'sess-1',
        timestamp: '2026-12-20T00:00:01.000Z',
        payload: { type: 'turn_start', turnId, engine: 'claude', mode: 'auto' },
      });
    }
    for (let i = 2; i < eventsPerTurn; i += 1) {
      events.push({
        seq: seq++,
        sessionId: 'sess-1',
        timestamp: '2026-12-20T00:00:02.000Z',
        payload: { type: 'text_delta', turnId, text: `Chunk ${turn}-${i}` },
      });
    }
  }
  return events;
}

interface TranscriptResponse {
  events: ChatEvent[];
  totalCount?: number;
  truncated?: boolean;
  earliestSeq?: number;
}

async function fetchTranscript(query: string): Promise<{ status: number; body: TranscriptResponse }> {
  const reqUrl = new URL(
    `http://localhost/api/herdr/agents/pane-1/transcript?engine=claude&nativeSessionId=sess-1${query}`,
  );
  const req = { headers: {} } as unknown as IncomingMessage;
  let status = 0;
  let rawBody = '';
  const res = {
    req,
    setHeader: vi.fn(),
    writeHead: vi.fn((code: number) => {
      status = code;
    }),
    end: vi.fn((chunk?: Buffer | string) => {
      if (chunk) {
        rawBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk;
      }
    }),
  } as unknown as ServerResponse;

  const ctx = {
    config: { allowedRoot: '/tmp', defaultCwd: '/tmp' },
    notifyInbox: { latestId: 0 },
  } as unknown as ApiRouteContext;

  const handled = await handleHerdrRoutes(req, res, reqUrl, 'GET', reqUrl.pathname, ctx);
  expect(handled).toBe(true);
  return { status, body: JSON.parse(rawBody) as TranscriptResponse };
}

describe('GET /api/herdr/agents/:target/transcript backward pagination', () => {
  beforeEach(() => {
    mockReadNativeTranscriptEvents.mockReset();
  });

  it('returns the tail with truncated, totalCount, and earliestSeq on initial ?limit=N', async () => {
    // 10 turns * 10 events = 100 events (seq 1..100).
    // limit=25 => raw startIdx=75 (turn 7, mid-turn), snaps back to seq 71 (turn 7 user_message).
    const allEvents = makeTranscript(10, 10);
    mockReadNativeTranscriptEvents.mockImplementation(async () => allEvents);

    const { status, body } = await fetchTranscript('&limit=25');
    expect(status).toBe(200);
    expect(body.totalCount).toBe(100);
    expect(body.truncated).toBe(true);
    expect(body.earliestSeq).toBe(71);
    expect(body.events[0]?.payload.type).toBe('user_message');
    expect(body.events[0]?.seq).toBe(71);
    expect(body.events.at(-1)?.seq).toBe(100);
    expect(body.events).toHaveLength(30);
  });

  it('returns strictly older events on ?beforeSeq=<earliestSeq>&limit=N without overlap', async () => {
    const allEvents = makeTranscript(10, 10);
    mockReadNativeTranscriptEvents.mockImplementation(async () => allEvents);

    const page1 = await fetchTranscript('&limit=25');
    expect(page1.body.earliestSeq).toBe(71);

    const page2 = await fetchTranscript(`&beforeSeq=${page1.body.earliestSeq}&limit=25`);
    expect(page2.status).toBe(200);
    expect(page2.body.totalCount).toBe(100);
    expect(page2.body.truncated).toBe(true);
    expect(page2.body.events.every((ev) => ev.seq < (page1.body.earliestSeq ?? 0))).toBe(true);
    expect(page2.body.events[0]?.payload.type).toBe('user_message');
    expect(page2.body.events[0]?.seq).toBe(41);
    expect(page2.body.events.at(-1)?.seq).toBe(70);
  });

  it('walks backwards to truncated: false and covers the full transcript with zero duplicates', async () => {
    const allEvents = makeTranscript(12, 10);
    mockReadNativeTranscriptEvents.mockImplementation(async () => allEvents);

    const pages: ChatEvent[][] = [];
    let beforeSeq = 0;
    let truncated = true;
    let guard = 0;

    while (truncated) {
      guard += 1;
      expect(guard).toBeLessThan(20);
      const query = beforeSeq > 0 ? `&beforeSeq=${beforeSeq}&limit=25` : '&limit=25';
      const { status, body } = await fetchTranscript(query);
      expect(status).toBe(200);
      expect(body.totalCount).toBe(allEvents.length);
      if (beforeSeq > 0) {
        expect(body.events.every((ev) => ev.seq < beforeSeq)).toBe(true);
      }
      pages.unshift(body.events);
      truncated = Boolean(body.truncated);
      beforeSeq = body.earliestSeq ?? 0;
    }

    expect(truncated).toBe(false);
    expect(beforeSeq).toBe(1);
    const combined = pages.flat();
    expect(combined.map((ev) => ev.seq)).toEqual(allEvents.map((ev) => ev.seq));
  });

  it('defaults limit to 250 when beforeSeq is provided without limit', async () => {
    // 320 events total; beforeSeq=301 leaves pool 1..300 (length 300 > 250).
    const allEvents = makeTranscript(32, 10);
    mockReadNativeTranscriptEvents.mockImplementation(async () => allEvents);

    const { status, body } = await fetchTranscript('&beforeSeq=301');
    expect(status).toBe(200);
    expect(body.totalCount).toBe(320);
    expect(body.truncated).toBe(true);
    expect(body.events.at(-1)?.seq).toBe(300);
    // raw startIdx=50 (seq 51), which is already a user_message boundary.
    expect(body.earliestSeq).toBe(51);
    expect(body.events).toHaveLength(250);
  });

  it('clamps limit below 20 to 20 and reports truncated: false when pool fits within limit', async () => {
    const allEvents = makeTranscript(4, 10); // seq 1..40, turns at 1, 11, 21, 31
    mockReadNativeTranscriptEvents.mockImplementation(async () => allEvents);

    // limit=5 clamps to 20 => raw startIdx=20 (seq 21, user_message)
    const clamped = await fetchTranscript('&limit=5');
    expect(clamped.status).toBe(200);
    expect(clamped.body.totalCount).toBe(40);
    expect(clamped.body.truncated).toBe(true);
    expect(clamped.body.earliestSeq).toBe(21);
    expect(clamped.body.events).toHaveLength(20);

    // limit=100 fits entire transcript => truncated: false with earliestSeq
    const full = await fetchTranscript('&limit=100');
    expect(full.status).toBe(200);
    expect(full.body.totalCount).toBe(40);
    expect(full.body.truncated).toBe(false);
    expect(full.body.earliestSeq).toBe(1);
    expect(full.body.events).toHaveLength(40);
  });

  it('returns truncated: false when turn-boundary snap-back reaches index 0', async () => {
    // 1 turn of 35 events: seq 1 is user_message, rest are text_delta.
    // limit=20 => startIdx=15 snaps back (<= 60 events) all the way to index 0.
    const allEvents = makeTranscript(1, 35);
    mockReadNativeTranscriptEvents.mockImplementation(async () => allEvents);

    const { status, body } = await fetchTranscript('&limit=20');
    expect(status).toBe(200);
    expect(body.totalCount).toBe(35);
    expect(body.truncated).toBe(false);
    expect(body.earliestSeq).toBe(1);
    expect(body.events).toHaveLength(35);
  });

  it('returns empty pagination envelope when beforeSeq precedes all events', async () => {
    const allEvents = makeTranscript(3, 10);
    mockReadNativeTranscriptEvents.mockImplementation(async () => allEvents);

    const { status, body } = await fetchTranscript('&beforeSeq=1&limit=20');
    expect(status).toBe(200);
    expect(body).toEqual({
      events: [],
      totalCount: 30,
      truncated: false,
      earliestSeq: 0,
    });
  });

  it('keeps legacy { events } response when neither limit nor beforeSeq is provided', async () => {
    const allEvents = makeTranscript(3, 10);
    mockReadNativeTranscriptEvents.mockImplementation(async () => allEvents);

    const { status, body } = await fetchTranscript('');
    expect(status).toBe(200);
    expect(body).toEqual({ events: allEvents });
    expect('totalCount' in body).toBe(false);
    expect('truncated' in body).toBe(false);
    expect('earliestSeq' in body).toBe(false);
  });

  it('ignores beforeSeq and limit when afterSeq > 0 and returns strictly newer events', async () => {
    const allEvents = makeTranscript(5, 10);
    mockReadNativeTranscriptEvents.mockImplementation(async (_engine, _sessionId, afterSeq = 0) =>
      allEvents.filter((ev) => ev.seq > afterSeq),
    );

    const { status, body } = await fetchTranscript('&afterSeq=45&beforeSeq=30&limit=20');
    expect(status).toBe(200);
    expect(mockReadNativeTranscriptEvents).toHaveBeenCalledWith('claude', 'sess-1', 45);
    expect(body).toEqual({ events: allEvents.slice(45) });
    expect(body.events.map((ev) => ev.seq)).toEqual([46, 47, 48, 49, 50]);
    expect('totalCount' in body).toBe(false);
    expect('truncated' in body).toBe(false);
    expect('earliestSeq' in body).toBe(false);
  });
});
