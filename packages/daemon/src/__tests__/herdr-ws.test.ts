import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { HerdrTranscriptWsServerMsg } from '@pocket-deck/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { resolveNativeTranscriptWatchPath } from '../adapters/transcripts.js';
import { type DaemonConfig, DEFAULT_NOTIFY, DEFAULT_SNIPPETS, DEFAULT_USAGE } from '../config.js';
import { createWebSocketSubsystem } from '../server/ws.js';
import { createPocketDeckServer, type PocketDeckServerHandle } from '../server.js';
import { SessionStore } from '../store.js';

function createWsClient(url: string): {
  ws: WebSocket;
  opened: Promise<void>;
  nextMessage: () => Promise<HerdrTranscriptWsServerMsg>;
  closed: Promise<{ code: number; reason: string }>;
} {
  const ws = new WebSocket(url);
  const queue: HerdrTranscriptWsServerMsg[] = [];
  const waiters: Array<(msg: HerdrTranscriptWsServerMsg) => void> = [];

  ws.on('message', (raw) => {
    const parsed = JSON.parse(raw.toString('utf8')) as HerdrTranscriptWsServerMsg;
    const waiter = waiters.shift();
    if (waiter) {
      waiter(parsed);
    } else {
      queue.push(parsed);
    }
  });

  const opened = new Promise<void>((resolve, reject) => {
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onErr = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      ws.off('open', onOpen);
      ws.off('error', onErr);
    };
    ws.on('open', onOpen);
    ws.on('error', onErr);
  });

  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.once('close', (code, reason) => {
      resolve({ code, reason: reason.toString('utf8') });
    });
  });

  const nextMessage = (): Promise<HerdrTranscriptWsServerMsg> => {
    const queued = queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(onMsg);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error('Timed out waiting for WebSocket message'));
      }, 4000);
      const onMsg = (msg: HerdrTranscriptWsServerMsg) => {
        clearTimeout(timer);
        resolve(msg);
      };
      waiters.push(onMsg);
    });
  };

  return { ws, opened, nextMessage, closed };
}

function expectWsRejected401(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => {
      ws.close();
      reject(new Error('Expected WebSocket upgrade to be rejected with 401'));
    });
    ws.on('unexpected-response', (_req, res) => {
      try {
        expect(res.statusCode).toBe(401);
        res.resume();
        ws.terminate();
        resolve();
      } catch (err) {
        res.resume();
        ws.terminate();
        reject(err);
      }
    });
    ws.on('error', (err) => {
      reject(err);
    });
  });
}

describe('resolveNativeTranscriptWatchPath', () => {
  it('returns null for sqlite engines and unsafe session IDs', () => {
    expect(resolveNativeTranscriptWatchPath('opencode', 'sess-123')).toBeNull();
    expect(resolveNativeTranscriptWatchPath('zcode', 'sess-123')).toBeNull();
    expect(resolveNativeTranscriptWatchPath('agy', '../secret')).toBeNull();
    expect(resolveNativeTranscriptWatchPath('claude', '..')).toBeNull();
    expect(resolveNativeTranscriptWatchPath('codex', 'bad/id')).toBeNull();
  });
});

describe('/ws/herdr-transcript', () => {
  let tmpDir: string;
  let authToken: string;
  let serverHandle: PocketDeckServerHandle;
  let wsBaseUrl: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketdeck-herdr-ws-'));
    authToken = 'test-herdr-ws-token-123456';
    const config: DaemonConfig = {
      host: '127.0.0.1',
      port: 0,
      authToken,
      dataDir: path.join(tmpDir, 'data'),
      defaultCwd: tmpDir,
      allowedRoot: tmpDir,
      notify: { ...DEFAULT_NOTIFY },
      usage: { ...DEFAULT_USAGE },
      snippets: DEFAULT_SNIPPETS.map((s) => ({ ...s })),
    };
    serverHandle = createPocketDeckServer(config);
    const { port } = await serverHandle.start();
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await serverHandle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects unauthenticated upgrade with 401', async () => {
    await expectWsRejected401(
      `${wsBaseUrl}/ws/herdr-transcript?target=pane-1&engine=agy&nativeSessionId=missing-session`,
    );
  });

  it('returns ready watching:false for missing session and replies pong to ping', async () => {
    const client = createWsClient(
      `${wsBaseUrl}/ws/herdr-transcript?token=${encodeURIComponent(authToken)}&paneId=pane:1&engine=antigravity_cli&nativeSessionId=nonexistent-session-xyz`,
    );
    await client.opened;
    expect(await client.nextMessage()).toEqual({ type: 'ready', watching: false });

    client.ws.send(JSON.stringify({ type: 'ping' }));
    expect(await client.nextMessage()).toEqual({ type: 'pong' });

    client.ws.close();
    await client.closed;
  });

  it('rejects invalid target and unsupported engine with error + close code 4400', async () => {
    const badTarget = createWsClient(
      `${wsBaseUrl}/ws/herdr-transcript?token=${encodeURIComponent(authToken)}&target=-bad&engine=agy`,
    );
    await badTarget.opened;
    const err1 = await badTarget.nextMessage();
    expect(err1.type).toBe('error');
    expect((await badTarget.closed).code).toBe(4400);

    const badEngine = createWsClient(
      `${wsBaseUrl}/ws/herdr-transcript?token=${encodeURIComponent(authToken)}&target=pane-1&engine=unknown`,
    );
    await badEngine.opened;
    const err2 = await badEngine.nextMessage();
    expect(err2.type).toBe('error');
    expect((await badEngine.closed).code).toBe(4400);
  });

  it('pushes debounced dirty events for watched AGY transcript updates and closes cleanly', async () => {
    const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketdeck-herdr-watch-'));
    const geminiDir = path.join(isolatedDir, 'gemini');
    const sessionId = 'test-agy-session-001';
    const logsDir = path.join(geminiDir, 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const transcriptPath = path.join(logsDir, 'transcript.jsonl');
    fs.writeFileSync(transcriptPath, `${JSON.stringify({ type: 'USER_INPUT', content: 'hi' })}\n`);

    const config: DaemonConfig = {
      host: '127.0.0.1',
      port: 0,
      authToken: 'watch-token',
      dataDir: path.join(isolatedDir, 'data'),
      defaultCwd: isolatedDir,
      allowedRoot: isolatedDir,
      notify: { ...DEFAULT_NOTIFY },
      usage: { ...DEFAULT_USAGE },
      snippets: [],
    };
    const store = new SessionStore(config.dataDir);
    const wsSubsystem = createWebSocketSubsystem({
      config,
      store,
      checkAuth: () => ({ ok: true }),
      transcriptRoots: { geminiDir },
    });
    const httpServer = http.createServer();
    httpServer.on('upgrade', wsSubsystem.handleUpgrade);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const client = createWsClient(
        `ws://127.0.0.1:${port}/ws/herdr-transcript?target=pane:42&engine=antigravity&nativeSessionId=${encodeURIComponent(sessionId)}`,
      );
      await client.opened;
      expect(await client.nextMessage()).toEqual({ type: 'ready', watching: true });

      fs.appendFileSync(
        transcriptPath,
        `${JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'hello' })}\n`,
      );
      expect(await client.nextMessage()).toEqual({
        type: 'dirty',
        paneId: 'pane:42',
        engine: 'agy',
        nativeSessionId: sessionId,
      });

      // Also verify transcript_full.jsonl triggers dirty for agy
      fs.writeFileSync(
        path.join(logsDir, 'transcript_full.jsonl'),
        `${JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'full' })}\n`,
      );
      expect(await client.nextMessage()).toEqual({
        type: 'dirty',
        paneId: 'pane:42',
        engine: 'agy',
        nativeSessionId: sessionId,
      });

      // Leave client open during subsystem close to verify clean shutdown without hanging timers
      await wsSubsystem.close();
      await client.closed;
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      fs.rmSync(isolatedDir, { recursive: true, force: true });
    }
  });
});
