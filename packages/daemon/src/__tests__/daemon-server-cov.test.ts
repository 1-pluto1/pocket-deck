import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ChatSession, ServerInfo } from '@pocket-deck/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

const mocks = vi.hoisted(() => ({
  dispatchNotification: vi
    .fn<(...args: unknown[]) => Promise<unknown[]>>()
    .mockResolvedValue([{ channel: 'ntfy', ok: true }]),
  readHerdrAgentOutput: vi
    .fn<(...args: unknown[]) => Promise<{ ok: boolean; text: string }>>()
    .mockResolvedValue({ ok: true, text: '' }),
  readNativeTranscriptEvents: vi.fn<(...args: unknown[]) => Promise<unknown[]>>().mockResolvedValue([]),
  extractLatestTurnReply: vi
    .fn<(...args: unknown[]) => { text: string; toolCount: number }>()
    .mockReturnValue({ text: '', toolCount: 0 }),
  startHerdrWatcher: vi.fn<(cb: (ev: unknown) => void) => () => void>(() => () => {}),
  herdrCallback: null as ((ev: unknown) => void) | null,
  getServerInfo: vi.fn<(...args: unknown[]) => Promise<ServerInfo>>(),
}));

vi.mock('../notify.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../notify.js')>();
  return {
    ...actual,
    dispatchNotification: mocks.dispatchNotification,
  };
});

vi.mock('../adapters/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../adapters/index.js')>();
  return {
    ...actual,
    readHerdrAgentOutput: mocks.readHerdrAgentOutput,
    readNativeTranscriptEvents: mocks.readNativeTranscriptEvents,
    extractLatestTurnReply: mocks.extractLatestTurnReply,
    startHerdrWatcher: (cb: (ev: unknown) => void) => {
      mocks.herdrCallback = cb;
      return mocks.startHerdrWatcher(cb);
    },
  };
});

vi.mock('../system.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../system.js')>();
  return {
    ...actual,
    getServerInfo: mocks.getServerInfo,
  };
});

import { type DaemonConfig, DEFAULT_NOTIFY, DEFAULT_SNIPPETS, DEFAULT_USAGE } from '../config.js';
import { AuthRateLimiter, createAuthGuard, isLoopbackAddress, resolveClientIp } from '../server/auth.js';
import {
  acceptsGzip,
  assertOptionalHttpUrl,
  buildPairingInfo,
  extractToken,
  getLanIpv4,
  getNodeLabel,
  HttpError,
  isCompressibleMime,
  parseRequestUrl,
  readBodyBuffer,
  readJsonBody,
  safeDecodeURIComponent,
  sanitizeSnippetId,
  sendJson,
  sendText,
  wsSend,
} from '../server/http-utils.js';
import { notifySessionTurnComplete, startHerdrNotificationWatcher } from '../server/notifications.js';
import { NotifyInbox } from '../server/notify-inbox.js';
import { createStaticHandler, resolveWebDistDir } from '../server/static.js';
import { createWebSocketSubsystem } from '../server/ws.js';
import { createPocketDeckServer } from '../server.js';
import { SessionStore } from '../store.js';
import { PtySession } from '../terminal.js';

function makeConfig(root: string, overrides: Partial<DaemonConfig> = {}): DaemonConfig {
  const dataDir = path.join(root, 'data');
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  return {
    host: '127.0.0.1',
    port: 0,
    authToken: 'cov-token-0123456789abcdef',
    defaultCwd: workspace,
    allowedRoot: workspace,
    dataDir,
    notify: { ...DEFAULT_NOTIFY },
    usage: { ...DEFAULT_USAGE },
    snippets: DEFAULT_SNIPPETS.map((s) => ({ ...s })),
    ...overrides,
  };
}

function makeServerInfo(overrides: Partial<ServerInfo> = {}): ServerInfo {
  return {
    hostname: 'test-host',
    platform: 'linux',
    arch: 'x64',
    uptimeSec: 123,
    defaultCwd: '/workspace',
    allowedRoot: '/workspace',
    loadAvg: [0.1, 0.2, 0.3],
    memory: { totalBytes: 1000, freeBytes: 500, usedPercent: 50 },
    disk: { totalBytes: 1000, freeBytes: 500, usedPercent: 50 },
    gpus: [],
    tailscale: { available: false, selfIp: undefined, dnsName: undefined, peers: [] },
    agents: [],
    ...overrides,
  } as unknown as ServerInfo;
}

function sendRawHttp(port: number, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(payload);
    });
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
    });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
}

function waitForMsg<T = Record<string, unknown>>(ws: WebSocket, predicate?: (msg: T) => boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WS message'));
    }, 3000);
    const onMsg = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString('utf8')) as T;
      if (!predicate || predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed);
      }
    };
    ws.on('message', onMsg);
  });
}

async function waitForOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) return;
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

async function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') }));
  });
}

function upgradeRaw(port: number, reqPath: string, headers: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const lines = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ];
      socket.write(lines.join('\r\n'));
    });
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
    });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
}

function createFakeWatcher(): fs.FSWatcher & {
  emitChange: (event: string, filename: string | null) => void;
  emitError: (err?: Error) => void;
  closeMock: ReturnType<typeof vi.fn>;
} {
  let changeCb: ((event: string, filename: string | null) => void) | null = null;
  let errorCb: ((err: Error) => void) | null = null;
  const closeMock = vi.fn();
  const watcher = {
    close: closeMock,
    on: (ev: string, cb: (...args: unknown[]) => void) => {
      if (ev === 'error') errorCb = cb as (err: Error) => void;
      return watcher;
    },
    emitChange: (event: string, filename: string | null) => changeCb?.(event, filename),
    emitError: (err = new Error('watch failed')) => errorCb?.(err),
    closeMock,
    __setChangeCb: (cb: (event: string, filename: string | null) => void) => {
      changeCb = cb;
    },
  };
  return watcher as unknown as fs.FSWatcher & {
    emitChange: (event: string, filename: string | null) => void;
    emitError: (err?: Error) => void;
    closeMock: ReturnType<typeof vi.fn>;
  };
}

describe('auth.ts full coverage', () => {
  it('checks loopback addresses and resolves client IPs across proxy scenarios', () => {
    expect(isLoopbackAddress(undefined)).toBe(false);
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('192.0.2.10')).toBe(false);

    expect(
      resolveClientIp('127.0.0.1', {
        'cf-ray': 'abc123',
        'cf-connecting-ip': ' 198.51.100.7 ',
      }),
    ).toBe('198.51.100.7');
    expect(resolveClientIp('192.0.2.2', { 'x-forwarded-for': ['198.51.100.1', ' 203.0.113.5 '] }, true)).toBe(
      '203.0.113.5',
    );
    expect(resolveClientIp('127.0.0.1', { 'x-forwarded-for': ' , ' })).toBe('127.0.0.1');
    expect(resolveClientIp(undefined, {}, false)).toBe('unknown');
    expect(resolveClientIp('192.0.2.9', { 'x-forwarded-for': '198.51.100.9' }, false)).toBe('192.0.2.9');
  });

  it('evicts expired unblocked, oldest unblocked, and hard-cap blocked entries', () => {
    const limiter = new AuthRateLimiter(2, 60_000, 1_000, 2);
    expect(limiter.size).toBe(0);

    // 1. Expired unblocked entry evicted first (while skipping protectedIp)
    limiter.recordFailure('192.0.2.1', 0);
    limiter.recordFailure('192.0.2.2', 5_000);
    limiter.recordFailure('192.0.2.3', 5_000);
    expect(limiter.size).toBe(2);
    expect(limiter.checkBlocked('192.0.2.1', 5_000).blocked).toBe(false);

    // 2. Oldest unblocked entry evicted when all unexpired
    limiter.clear();
    limiter.recordFailure('192.0.2.10', 10_000);
    limiter.recordFailure('192.0.2.10', 10_001); // blocked
    limiter.recordFailure('192.0.2.11', 10_002); // unblocked
    limiter.recordFailure('192.0.2.12', 10_003); // triggers eviction -> drops 192.0.2.11
    expect(limiter.size).toBe(2);
    expect(limiter.checkBlocked('192.0.2.10', 10_004).blocked).toBe(true);

    // 3. Hard cap evicts oldest blocked entry when all are blocked
    limiter.clear();
    limiter.recordFailure('192.0.2.20', 10_000);
    limiter.recordFailure('192.0.2.20', 10_001); // blocked
    limiter.recordFailure('192.0.2.21', 10_002);
    limiter.recordFailure('192.0.2.21', 10_003); // blocked
    limiter.recordFailure('192.0.2.22', 10_004); // triggers hard cap fallback -> drops 192.0.2.20
    expect(limiter.size).toBe(2);

    // Window expiry resets fail count
    limiter.clear();
    limiter.recordFailure('192.0.2.30', 0);
    expect(limiter.recordFailure('192.0.2.30', 5_000).locked).toBe(false);
    expect(limiter.recordFailure('192.0.2.30', 5_100).locked).toBe(true);
    expect(limiter.checkBlocked('192.0.2.30', 5_200)).toEqual({ blocked: true, retrySec: 60 });
    limiter.recordSuccess('192.0.2.30');
    expect(limiter.size).toBe(0);

    // Protected IP skip during tier 1, 2, 3 when protectedIp is oldest
    const tiny = new AuthRateLimiter(1, 60_000, 1_000, 1);
    tiny.recordFailure('192.0.2.40', 0); // blocked
    tiny.recordFailure('192.0.2.40', 10); // refreshed at end, still triggers nothing (size 1)
    tiny.recordFailure('192.0.2.41', 20); // evicts 40, keeps 41
    expect(tiny.size).toBe(1);

    // Explicitly hit protectedIp === key branches across all 3 eviction loops via private map
    const tricky = new AuthRateLimiter(1, 60_000, 1_000, 2);
    const map = (
      tricky as unknown as {
        records: Map<string, { fails: number; blockedUntil: number; lastSeenAt: number }>;
      }
    ).records;
    // Tier 1: protectedIp is expired and first
    map.set('192.0.2.50', { fails: 1, blockedUntil: 0, lastSeenAt: 0 });
    map.set('192.0.2.51', { fails: 1, blockedUntil: 50_000, lastSeenAt: 5_000 });
    map.set('192.0.2.52', { fails: 1, blockedUntil: 0, lastSeenAt: 0 });
    (tricky as unknown as { evict: (now: number, protectedIp: string) => void }).evict(5_000, '192.0.2.50');
    expect(map.has('192.0.2.50')).toBe(true);
    expect(map.has('192.0.2.52')).toBe(false);

    // Tier 2: protectedIp is unblocked and first; second is unblocked and evicted
    map.clear();
    map.set('192.0.2.60', { fails: 1, blockedUntil: 0, lastSeenAt: 5_000 });
    map.set('192.0.2.61', { fails: 1, blockedUntil: 50_000, lastSeenAt: 5_000 });
    map.set('192.0.2.62', { fails: 1, blockedUntil: 0, lastSeenAt: 5_000 });
    (tricky as unknown as { evict: (now: number, protectedIp: string) => void }).evict(5_000, '192.0.2.60');
    expect(map.has('192.0.2.60')).toBe(true);
    expect(map.has('192.0.2.62')).toBe(false);

    // Tier 3: protectedIp is blocked and first; second is blocked and evicted
    map.clear();
    map.set('192.0.2.70', { fails: 1, blockedUntil: 50_000, lastSeenAt: 5_000 });
    map.set('192.0.2.71', { fails: 1, blockedUntil: 50_000, lastSeenAt: 5_000 });
    map.set('192.0.2.72', { fails: 1, blockedUntil: 50_000, lastSeenAt: 5_000 });
    (tricky as unknown as { evict: (now: number, protectedIp: string) => void }).evict(5_000, '192.0.2.70');
    expect(map.has('192.0.2.70')).toBe(true);
    expect(map.has('192.0.2.71')).toBe(false);

    // Tier 3 natural exit when only protectedIp remains under maxTracked=0
    const zeroCap = new AuthRateLimiter(1, 60_000, 1_000, 0);
    const zmap = (
      zeroCap as unknown as {
        records: Map<string, { fails: number; blockedUntil: number; lastSeenAt: number }>;
      }
    ).records;
    zmap.set('192.0.2.80', { fails: 1, blockedUntil: 50_000, lastSeenAt: 5_000 });
    (zeroCap as unknown as { evict: (now: number, protectedIp: string) => void }).evict(5_000, '192.0.2.80');
    expect(zmap.has('192.0.2.80')).toBe(true);
  });
});

describe('http-utils.ts full coverage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers network interface selection, node label, pairing info, URL helpers, and gzip/mime helpers', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-http-utils-'));
    try {
      const cfg = makeConfig(tmp, { nodeName: '  MyNode  ' });
      expect(getNodeLabel(cfg)).toBe('MyNode');
      expect(getNodeLabel({ ...cfg, nodeName: '   ' })).toBe(os.hostname());

      vi.spyOn(os, 'networkInterfaces').mockReturnValue({
        empty: undefined,
        lo: [{ address: '127.0.0.1', netmask: '', family: 'IPv4', mac: '', internal: true, cidr: null }],
        ts: [{ address: '100.64.0.2', netmask: '', family: 'IPv4', mac: '', internal: false, cidr: null }],
        v6: [
          {
            address: '::1',
            netmask: 'ffff::',
            family: 'IPv6',
            mac: '',
            internal: false,
            cidr: null,
            scopeid: 0,
          },
        ],
      });
      expect(getLanIpv4()).toBeUndefined();

      mocks.getServerInfo.mockResolvedValueOnce(
        makeServerInfo({
          tailscale: {
            available: true,
            selfIp: '100.64.0.10',
            dnsName: 'box.example.ts.net',
            peers: [],
          } as unknown as ServerInfo['tailscale'],
        }),
      );
      const pairingTs = await buildPairingInfo(cfg, 4000);
      expect(pairingTs.localUrl).toBe('http://127.0.0.1:4000');
      expect(pairingTs.tailscaleIpUrl).toBe('http://100.64.0.10:4000');
      expect(pairingTs.tailscaleDnsUrl).toBe('http://box.example.ts.net:4000');
      expect(pairingTs.alias).toBe('MyNode');

      vi.spyOn(os, 'networkInterfaces').mockReturnValue({
        eth0: [{ address: '192.0.2.55', netmask: '', family: 'IPv4', mac: '', internal: false, cidr: null }],
      });
      expect(getLanIpv4()).toBe('192.0.2.55');
      const pairingNoAlias = await buildPairingInfo(
        { ...cfg, nodeName: undefined },
        4001,
        makeServerInfo({ alias: undefined, hostname: 'fallback-host' } as Partial<ServerInfo>),
      );
      expect(pairingNoAlias.localUrl).toBe('http://192.0.2.55:4001');
      expect(pairingNoAlias.alias).toBeUndefined();

      expect(parseRequestUrl(undefined)?.pathname).toBe('/');
      expect(parseRequestUrl('http://[::1')).toBeNull();
      expect(() => assertOptionalHttpUrl(undefined, 'url')).not.toThrow();
      expect(() => assertOptionalHttpUrl('https://example.com', 'url')).not.toThrow();
      expect(() => assertOptionalHttpUrl('javascript:alert(1)', 'url')).toThrow(HttpError);

      expect(acceptsGzip(undefined)).toBe(false);
      expect(acceptsGzip({ headers: {} } as http.IncomingMessage)).toBe(false);
      expect(
        acceptsGzip({ headers: { 'accept-encoding': ['br', 'gzip'] } } as unknown as http.IncomingMessage),
      ).toBe(true);
      expect(acceptsGzip({ headers: { 'accept-encoding': 'gzip' } } as http.IncomingMessage)).toBe(true);
      expect(isCompressibleMime('text/html')).toBe(true);
      expect(isCompressibleMime('application/json')).toBe(true);
      expect(isCompressibleMime('image/png')).toBe(false);

      expect(() => safeDecodeURIComponent('%E0%A4%A')).toThrow(HttpError);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('covers safeDecodeURIComponent, extractToken, wsSend, sanitizeSnippetId, sendJson/Text, and body readers', async () => {
    expect(() => safeDecodeURIComponent('%E0%A4%A')).toThrow(HttpError);
    expect(safeDecodeURIComponent('hello%20world')).toBe('hello world');

    const url = new URL('http://localhost/api?token=qtok');
    expect(extractToken({ headers: { authorization: 'Bearer  htok  ' } } as http.IncomingMessage, url)).toBe(
      'htok',
    );
    expect(extractToken({ headers: { authorization: 'Basic abc' } } as http.IncomingMessage, url)).toBe(
      'qtok',
    );
    expect(
      extractToken({ headers: {} } as http.IncomingMessage, new URL('http://localhost/api')),
    ).toBeUndefined();

    const closedWs = { readyState: WebSocket.CLOSED, send: vi.fn() } as unknown as WebSocket;
    wsSend(closedWs, { type: 'pong' });
    expect(closedWs.send).not.toHaveBeenCalled();
    const openWs = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;
    wsSend(openWs, { type: 'pong' });
    expect(openWs.send).toHaveBeenCalledOnce();

    expect(sanitizeSnippetId('Build App!')).toMatch(/^build-app-[a-z0-9]+$/);
    expect(sanitizeSnippetId('!!!')).toMatch(/^snippet-[a-z0-9]+$/);

    const makeRes = (acceptEnc?: string) => {
      let body = Buffer.alloc(0);
      const headers: Record<string, unknown> = {};
      const res = {
        req: { headers: acceptEnc ? { 'accept-encoding': acceptEnc } : {} },
        setHeader: (k: string, v: unknown) => {
          headers[k] = v;
        },
        writeHead: (code: number, h?: Record<string, unknown>) => {
          headers._status = code;
          Object.assign(headers, h);
        },
        end: (chunk?: Buffer | string) => {
          if (chunk) body = Buffer.from(chunk);
        },
        getHeaders: () => headers,
        getBody: () => body,
      };
      return res as unknown as http.ServerResponse & {
        getHeaders: () => Record<string, unknown>;
        getBody: () => Buffer;
      };
    };

    const gzRes = makeRes('gzip');
    sendJson(gzRes, 200, { text: 'a'.repeat(1500) });
    expect(gzRes.getHeaders()['Content-Encoding']).toBe('gzip');

    const plainRes = makeRes();
    sendText(plainRes, 201, 'hello');
    expect(plainRes.getHeaders()._status).toBe(201);
    expect(plainRes.getBody().toString('utf8')).toBe('hello');

    async function* strChunks(chunks: Array<string | Buffer>) {
      for (const c of chunks) yield c;
    }
    const bigHeaderReq = { headers: { 'content-length': '99999999' } } as unknown as http.IncomingMessage;
    await expect(readBodyBuffer(bigHeaderReq, 100)).rejects.toThrow(HttpError);

    const streamTooBig = Object.assign(strChunks(['123456', '789012']), {
      headers: {},
    }) as unknown as http.IncomingMessage;
    await expect(readBodyBuffer(streamTooBig, 10)).rejects.toThrow(HttpError);

    const strBufReq = Object.assign(strChunks(['{"a":1}']), {
      headers: {},
    }) as unknown as http.IncomingMessage;
    await expect(readJsonBody(strBufReq)).resolves.toEqual({ a: 1 });

    const emptyReq = Object.assign(strChunks([]), { headers: {} }) as unknown as http.IncomingMessage;
    await expect(readJsonBody(emptyReq)).resolves.toEqual({});

    const arrayReq = Object.assign(strChunks(['[1,2]']), { headers: {} }) as unknown as http.IncomingMessage;
    await expect(readJsonBody(arrayReq)).rejects.toThrow('JSON body must be an object');

    const badJsonReq = Object.assign(strChunks(['{oops']), {
      headers: {},
    }) as unknown as http.IncomingMessage;
    await expect(readJsonBody(badJsonReq)).rejects.toThrow('Invalid JSON request body');
  });
});

describe('notify-inbox.ts full coverage', () => {
  it('normalizes levels, validates agentTarget, clamps fields, evicts past 60, and filters list()', () => {
    const inbox = new NotifyInbox();
    expect(inbox.latestId).toBe(0);
    expect(inbox.list()).toEqual({ latestId: 0, events: [] });

    const ev1 = inbox.push({
      title: '  Hi\r\nThere  ',
      body: 123 as unknown as string,
      level: 'warn',
      source: 'codex',
      reason: 'done',
      summary: 'all green',
      agentTarget: 'pane:1.0',
    });
    expect(ev1).toMatchObject({
      id: 1,
      title: 'Hi\nThere',
      body: '',
      level: 'warn',
      source: 'codex',
      reason: 'done',
      summary: 'all green',
      agentTarget: 'pane:1.0',
    });

    const ev2 = inbox.push({
      title: 'Invalid target',
      level: 'unknown-level',
      agentTarget: 'bad target/slash',
    });
    expect(ev2.level).toBe('info');
    expect(ev2.agentTarget).toBeUndefined();
    expect(inbox.push({ title: 'ok', level: 'ok' }).level).toBe('ok');
    expect(inbox.push({ title: 'err', level: 'error' }).level).toBe('error');

    for (let i = 0; i < 65; i += 1) {
      inbox.push({ title: `ev-${i}` });
    }
    expect(inbox.latestId).toBe(69);
    expect(inbox.list().events).toHaveLength(60);
    expect(inbox.list(-5).events).toHaveLength(60);
    expect(inbox.list(Number.NaN).events).toHaveLength(60);
    expect(inbox.list(67.9).events.map((e) => e.id)).toEqual([68, 69]);
  });
});

describe('notifications.ts full coverage', () => {
  beforeEach(() => {
    mocks.dispatchNotification.mockClear();
    mocks.dispatchNotification.mockResolvedValue([{ channel: 'ntfy', ok: true }]);
    mocks.readHerdrAgentOutput.mockReset();
    mocks.readHerdrAgentOutput.mockResolvedValue({ ok: true, text: '' });
    mocks.readNativeTranscriptEvents.mockReset();
    mocks.readNativeTranscriptEvents.mockResolvedValue([]);
    mocks.extractLatestTurnReply.mockReset();
    mocks.extractLatestTurnReply.mockReturnValue({ text: '', toolCount: 0 });
    mocks.herdrCallback = null;
  });

  it('dispatches turn-complete notifications across aborted, error, and completed outcomes', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-notify-'));
    try {
      const cfg = makeConfig(tmp, {
        nodeName: 'NodeA',
        notify: { ...DEFAULT_NOTIFY, notifyOnComplete: true, notifyOnError: true },
      });
      const baseSession = {
        id: 's1',
        title: 'Task',
        engine: 'claude',
        cwd: cfg.defaultCwd,
      } as ChatSession;

      notifySessionTurnComplete(cfg, baseSession, { status: 'aborted' });
      expect(mocks.dispatchNotification).not.toHaveBeenCalled();

      mocks.dispatchNotification.mockRejectedValueOnce(new Error('net down'));
      notifySessionTurnComplete(cfg, baseSession, { status: 'error', durationMs: 10 });
      expect(mocks.dispatchNotification).toHaveBeenCalledWith(
        cfg.notify,
        expect.objectContaining({
          status: 'error',
          body: 'Agent turn failed',
          source: 'Claude Code · Task',
        }),
      );

      notifySessionTurnComplete(
        cfg,
        { ...baseSession, engine: 'codex' },
        { status: 'completed', preview: 'done!' },
      );
      expect(mocks.dispatchNotification).toHaveBeenCalledWith(
        cfg.notify,
        expect.objectContaining({
          status: 'complete',
          body: 'done!',
          source: 'Codex · Task',
        }),
      );

      mocks.dispatchNotification.mockRejectedValueOnce(new Error('net down 2'));
      notifySessionTurnComplete(cfg, { ...baseSession, engine: 'agy' }, { status: 'completed' });
      expect(mocks.dispatchNotification).toHaveBeenCalledWith(
        cfg.notify,
        expect.objectContaining({ body: 'Turn completed', source: 'agy · Task' }),
      );

      const quietCfg = makeConfig(tmp, {
        notify: { ...DEFAULT_NOTIFY, notifyOnComplete: false, notifyOnError: false },
      });
      notifySessionTurnComplete(quietCfg, baseSession, { status: 'error', error: 'boom' });
      notifySessionTurnComplete(quietCfg, baseSession, { status: 'completed', preview: 'ok' });
      expect(mocks.dispatchNotification).toHaveBeenCalledTimes(3);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('handles Herdr watcher blocked & completed events for Claude, Codex, and other engines', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-herdr-notify-'));
    try {
      const cfg = makeConfig(tmp, {
        notify: { ...DEFAULT_NOTIFY, notifyOnBlocked: true, notifyOnComplete: true },
      });
      const stop = startHerdrNotificationWatcher(cfg);
      const emit = mocks.herdrCallback!;
      expect(emit).toBeTypeOf('function');

      // Blocked with output preview
      mocks.readHerdrAgentOutput.mockResolvedValueOnce({ ok: true, text: 'line1  \n\nline2\nline3' });
      emit({
        prevStatus: 'working',
        nextStatus: 'blocked',
        agent: { paneId: 'p1', agent: 'claude-code', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.dispatchNotification).toHaveBeenLastCalledWith(
        cfg.notify,
        expect.objectContaining({
          status: 'blocked',
          title: 'Herdr 等待审批 · Claude Code',
          source: 'herdr · Claude Code (p1)',
          preview: 'line1\nline2\nline3',
        }),
      );

      // Blocked when output fails & dispatch rejects (outer catch)
      mocks.readHerdrAgentOutput.mockRejectedValueOnce(new Error('pane gone'));
      mocks.dispatchNotification.mockRejectedValueOnce(new Error('push failed'));
      emit({
        prevStatus: 'working',
        nextStatus: 'blocked',
        agent: { paneId: 'p2', agent: 'codex-cli', agentName: 'worker-2', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.dispatchNotification).toHaveBeenLastCalledWith(
        cfg.notify,
        expect.objectContaining({
          title: 'Herdr 等待审批 · worker-2',
          source: 'herdr · Codex (p2)',
          preview: undefined,
        }),
      );

      // Working -> done with long transcript summary + tool count
      mocks.readNativeTranscriptEvents.mockResolvedValueOnce([{ seq: 1 }]);
      mocks.extractLatestTurnReply.mockReturnValueOnce({ text: 'A'.repeat(720), toolCount: 3 });
      emit({
        prevStatus: 'working',
        nextStatus: 'done',
        agent: {
          paneId: 'p3',
          agent: 'antigravity',
          nativeSessionId: 'sid-1',
          workspaceLabel: 'WS3',
          cwd: cfg.defaultCwd,
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.readNativeTranscriptEvents).toHaveBeenCalledWith('agy', 'sid-1', 0);
      expect(mocks.dispatchNotification).toHaveBeenLastCalledWith(
        cfg.notify,
        expect.objectContaining({
          status: 'complete',
          title: 'Herdr 已完成 · WS3',
          body: expect.stringContaining('本轮调用 3 次工具'),
        }),
      );

      // Working -> idle with short summary + no tools + oh-my-pi alias
      mocks.readNativeTranscriptEvents.mockResolvedValueOnce([{ seq: 1 }]);
      mocks.extractLatestTurnReply.mockReturnValueOnce({ text: 'short reply', toolCount: 0 });
      emit({
        prevStatus: 'working',
        nextStatus: 'idle',
        agent: { paneId: 'p4', agent: 'oh-my-pi', nativeSessionId: 'sid-2', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.readNativeTranscriptEvents).toHaveBeenCalledWith('omp', 'sid-2', 0);
      expect(mocks.dispatchNotification).toHaveBeenLastCalledWith(
        cfg.notify,
        expect.objectContaining({ body: 'short reply' }),
      );

      // Working -> done where transcript throws and screen fallback succeeds
      mocks.readNativeTranscriptEvents.mockRejectedValueOnce(new Error('missing file'));
      mocks.readHerdrAgentOutput.mockResolvedValueOnce({
        ok: true,
        text: 'fallback line 1\nfallback line 2',
      });
      emit({
        prevStatus: 'working',
        nextStatus: 'done',
        agent: { paneId: 'p5', agent: 'claude', nativeSessionId: 'sid-3', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.dispatchNotification).toHaveBeenLastCalledWith(
        cfg.notify,
        expect.objectContaining({
          source: 'herdr · Claude Code (p5)',
          preview: 'fallback line 1\nfallback line 2',
          body: 'Pane p5 (Claude Code) 已完成当前任务（状态：done）',
        }),
      );

      // Working -> done with empty agent label, no nativeSessionId, screen throws, dispatch throws
      mocks.readHerdrAgentOutput.mockRejectedValueOnce(new Error('screen err'));
      mocks.dispatchNotification.mockRejectedValueOnce(new Error('push err'));
      emit({
        prevStatus: 'working',
        nextStatus: 'done',
        agent: { paneId: 'p6', agent: '   ', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));

      // Working -> done with opencode (supported engine) and blank screen output
      mocks.readHerdrAgentOutput.mockResolvedValueOnce({ ok: true, text: '   ' });
      emit({
        prevStatus: 'working',
        nextStatus: 'done',
        agent: { paneId: 'p7', agent: 'opencode', nativeSessionId: 'oc-1', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.readNativeTranscriptEvents).toHaveBeenCalledWith('opencode', 'oc-1', 0);

      // Working -> done with codex-cli and claude-code aliases (covers normalizeAgentEngine aliases)
      mocks.readNativeTranscriptEvents.mockResolvedValueOnce([]);
      emit({
        prevStatus: 'working',
        nextStatus: 'done',
        agent: { paneId: 'p8a', agent: 'claude-code', nativeSessionId: 'cc-1', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.readNativeTranscriptEvents).toHaveBeenLastCalledWith('claude', 'cc-1', 0);

      mocks.readNativeTranscriptEvents.mockResolvedValueOnce([]);
      emit({
        prevStatus: 'working',
        nextStatus: 'done',
        agent: { paneId: 'p8b', agent: 'codex-cli', nativeSessionId: 'cx-1', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.readNativeTranscriptEvents).toHaveBeenLastCalledWith('codex', 'cx-1', 0);

      // Working -> done with codex
      mocks.readHerdrAgentOutput.mockResolvedValueOnce({ ok: false, text: '' });
      emit({
        prevStatus: 'working',
        nextStatus: 'done',
        agent: { paneId: 'p8', agent: 'codex', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.dispatchNotification).toHaveBeenLastCalledWith(
        cfg.notify,
        expect.objectContaining({ source: 'herdr · Codex (p8)' }),
      );

      // Non-matching transition (idle -> done) is ignored
      const countBefore = mocks.dispatchNotification.mock.calls.length;
      emit({
        prevStatus: 'idle',
        nextStatus: 'done',
        agent: { paneId: 'p9', agent: 'claude', cwd: cfg.defaultCwd },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.dispatchNotification.mock.calls.length).toBe(countBefore);

      stop();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('static.ts full coverage', () => {
  const origWebDir = process.env.POCKET_DECK_WEB_DIR;

  afterEach(() => {
    vi.restoreAllMocks();
    if (origWebDir === undefined) {
      delete process.env.POCKET_DECK_WEB_DIR;
    } else {
      process.env.POCKET_DECK_WEB_DIR = origWebDir;
    }
  });

  it('resolves web dist dir with POCKET_DECK_WEB_DIR and returns null when missing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-static-resolve-'));
    const origCwd = process.cwd();
    try {
      const dist = path.join(tmp, 'dist');
      fs.mkdirSync(dist, { recursive: true });
      fs.writeFileSync(path.join(dist, 'index.html'), '<html>ok</html>');
      process.env.POCKET_DECK_WEB_DIR = dist;
      expect(resolveWebDistDir()).toBe(dist);

      delete process.env.POCKET_DECK_WEB_DIR;
      process.chdir(tmp);
      const existsSpy = vi.spyOn(fs, 'existsSync').mockReturnValue(false);
      expect(resolveWebDistDir()).toBeNull();
      existsSpy.mockRestore();
    } finally {
      process.chdir(origCwd);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('serves fallback, SPA routes, nested dir index, immutable gzip LRU cache, HEAD, 400/404/405, and stream errors', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-static-'));
    let srv: http.Server | null = null;
    try {
      const dist = path.join(tmp, 'dist');
      const assets = path.join(dist, 'assets');
      const subDir = path.join(dist, 'docs');
      const emptyDir = path.join(dist, 'empty');
      fs.mkdirSync(assets, { recursive: true });
      fs.mkdirSync(subDir, { recursive: true });
      fs.mkdirSync(emptyDir, { recursive: true });
      fs.writeFileSync(path.join(dist, 'index.html'), '<html>root</html>');
      fs.writeFileSync(path.join(subDir, 'index.html'), '<html>docs</html>');
      fs.writeFileSync(path.join(dist, 'tiny.txt'), 'hi');
      const bigAsset = path.join(assets, 'app.js');
      fs.writeFileSync(bigAsset, 'console.log("hello");'.repeat(100));

      // Create 65 extra compressible assets to trigger LRU eviction (> 64 entries)
      for (let i = 0; i < 65; i += 1) {
        fs.writeFileSync(path.join(assets, `chunk-${i}.js`), `const x${i} = "${'a'.repeat(1200)}";`);
      }

      const nullHandler = createStaticHandler(null);
      srv = http.createServer((req, res) => nullHandler(req, res, parseRequestUrl(req.url)!));
      await new Promise<void>((resolve) => srv!.listen(0, '127.0.0.1', resolve));
      let port = (srv.address() as net.AddressInfo).port;
      const fallbackRes = await fetch(`http://127.0.0.1:${port}/`);
      expect(fallbackRes.status).toBe(200);
      expect(await fallbackRes.text()).toContain('PocketDeck daemon is running');
      await new Promise<void>((resolve) => srv!.close(() => resolve()));

      const handler = createStaticHandler(dist);
      srv = http.createServer((req, res) => {
        try {
          handler(req, res, parseRequestUrl(req.url)!);
        } catch (err) {
          res.writeHead(err instanceof HttpError ? err.statusCode : 500);
          res.end((err as Error).message);
        }
      });
      await new Promise<void>((resolve) => srv!.listen(0, '127.0.0.1', resolve));
      port = (srv.address() as net.AddressInfo).port;
      const base = `http://127.0.0.1:${port}`;

      // 405 non-GET/HEAD
      expect((await fetch(`${base}/`, { method: 'POST' })).status).toBe(405);
      // 400 null byte
      expect((await fetch(`${base}/%00bad`)).status).toBe(400);
      // 200 root
      expect(await (await fetch(`${base}/`)).text()).toBe('<html>root</html>');
      // 200 nested index
      expect(await (await fetch(`${base}/docs`)).text()).toBe('<html>docs</html>');
      // SPA fallback for empty dir and unknown non-extension route
      expect(await (await fetch(`${base}/empty`)).text()).toBe('<html>root</html>');
      expect(await (await fetch(`${base}/chat/abc`)).text()).toBe('<html>root</html>');
      // 404 missing asset with extension
      expect((await fetch(`${base}/missing.js`)).status).toBe(404);
      // tiny file GET & HEAD
      expect(await (await fetch(`${base}/tiny.txt`)).text()).toBe('hi');
      expect((await fetch(`${base}/tiny.txt`, { method: 'HEAD' })).status).toBe(200);

      // Gzip miss, hit, HEAD, recompress on update, LRU eviction
      const gz1 = await fetch(`${base}/assets/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
      expect(gz1.status).toBe(200);
      expect(gz1.headers.get('cache-control')).toContain('immutable');
      const gz2 = await fetch(`${base}/assets/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
      expect(gz2.status).toBe(200);
      const gzHead = await fetch(`${base}/assets/app.js`, {
        method: 'HEAD',
        headers: { 'Accept-Encoding': 'gzip' },
      });
      expect(gzHead.status).toBe(200);

      // Modify app.js so mtimeMs/size changes and existing cache entry is replaced
      fs.writeFileSync(bigAsset, 'console.log("updated");'.repeat(120));
      const gz3 = await fetch(`${base}/assets/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
      expect(gz3.status).toBe(200);

      for (let i = 0; i < 65; i += 1) {
        const r = await fetch(`${base}/assets/chunk-${i}.js`, { headers: { 'Accept-Encoding': 'gzip' } });
        expect(r.status).toBe(200);
      }

      // Direct invocation with undefined method & stream error handlers (headersSent false & true)
      const { EventEmitter } = await import('node:events');
      for (const headersSent of [false, true]) {
        const fakeStream = Object.assign(new EventEmitter(), { pipe: vi.fn() });
        const spy = vi
          .spyOn(fs, 'createReadStream')
          .mockReturnValueOnce(fakeStream as unknown as fs.ReadStream);
        const destroy = vi.fn();
        const writeHead = vi.fn();
        const end = vi.fn();
        const fakeRes = {
          headersSent,
          setHeader: vi.fn(),
          writeHead,
          end,
          destroy,
          req: { headers: {} },
        } as unknown as http.ServerResponse;
        handler(
          { method: undefined, headers: {} } as http.IncomingMessage,
          fakeRes,
          new URL('http://localhost/tiny.txt'),
        );
        fakeStream.emit('error', new Error('disk fail'));
        if (headersSent) {
          expect(destroy).toHaveBeenCalledOnce();
        } else {
          expect(writeHead).toHaveBeenLastCalledWith(500, expect.any(Object));
        }
        spy.mockRestore();
      }
    } finally {
      if (srv) await new Promise<void>((resolve) => srv!.close(() => resolve()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('server.ts full coverage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers malformed URL, OPTIONS, 426 WS GET, alias health, static errors, listen error, running abort, and close paths', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-srv-cov-'));
    const prevConfigDir = process.env.POCKET_DECK_CONFIG_DIR;
    const configDir = path.join(tmp, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    process.env.POCKET_DECK_CONFIG_DIR = configDir;
    const cfg = makeConfig(tmp, { nodeName: 'DeckNode' });
    const handle = createPocketDeckServer(cfg, { usageHomeDir: tmp });
    const handleNoAlias = createPocketDeckServer({ ...makeConfig(path.join(tmp, 'b')), nodeName: undefined });

    try {
      // Closing before start hits !server.listening branch
      await handleNoAlias.close();

      const { port } = await handle.start();
      const base = `http://127.0.0.1:${port}`;

      // Alias in /api/health
      const health = await (await fetch(`${base}/api/health`)).json();
      expect(health).toMatchObject({ ok: true, alias: 'DeckNode' });

      // Direct request event with method undefined & undefined config.usage
      const savedUsage = cfg.usage;
      (cfg as unknown as { usage?: DaemonConfig['usage'] }).usage = undefined;
      const usageRes = await fetch(`${base}/api/usage`, {
        headers: { Authorization: `Bearer ${cfg.authToken}` },
      });
      expect(usageRes.status).toBe(200);
      cfg.usage = savedUsage;

      const fakeReqRes = {
        end: vi.fn(),
        setHeader: vi.fn(),
        writeHead: vi.fn(),
        req: { headers: {} },
      };
      handle.server.emit('request', { method: undefined, url: '/api/health', headers: {} }, fakeReqRes);
      expect(fakeReqRes.writeHead).toHaveBeenCalledWith(200, expect.any(Object));

      // OPTIONS preflight
      const opt = await fetch(`${base}/api/health`, { method: 'OPTIONS' });
      expect(opt.status).toBe(204);

      // GET /ws/chat -> 426
      const wsGet = await fetch(`${base}/ws/chat`);
      expect(wsGet.status).toBe(426);

      // Malformed URL -> 400
      const malformed = await sendRawHttp(
        port,
        'GET http://[::1 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n',
      );
      expect(malformed).toContain('400 Bad Request');

      // Static handler throwing HttpError (malformed %E0%A4%A) when dist dir is set
      const dist = path.join(tmp, 'web-dist');
      fs.mkdirSync(dist, { recursive: true });
      fs.writeFileSync(path.join(dist, 'index.html'), '<html>ok</html>');
      process.env.POCKET_DECK_WEB_DIR = dist;
      const staticSrv = createPocketDeckServer(makeConfig(path.join(tmp, 'c')));
      const { port: sPort } = await staticSrv.start();
      expect((await fetch(`http://127.0.0.1:${sPort}/%E0%A4%A`)).status).toBe(400);

      // Static handler throwing unexpected non-HttpError -> 500
      fs.writeFileSync(path.join(dist, 'boom.js'), 'console.log(1);');
      const origStat = fs.statSync;
      const statSpy = vi.spyOn(fs, 'statSync').mockImplementation((p, ...rest) => {
        if (String(p).endsWith('boom.js') || String(p).endsWith('index.html')) {
          throw new Error('stat boom');
        }
        return origStat(p, ...(rest as [never]));
      });
      expect((await fetch(`http://127.0.0.1:${sPort}/boom.js`)).status).toBe(500);
      statSpy.mockRestore();
      delete process.env.POCKET_DECK_WEB_DIR;

      // Trigger API 500 generic error (both message and empty message)
      vi.spyOn(handle.store, 'listSessions').mockImplementationOnce(() => {
        throw new Error('boom list');
      });
      const err1 = await fetch(`${base}/api/sessions`, {
        headers: { Authorization: `Bearer ${cfg.authToken}` },
      });
      expect(err1.status).toBe(500);
      expect((await err1.json()).error).toBe('boom list');

      vi.spyOn(handle.store, 'listSessions').mockImplementationOnce(() => {
        throw new Error('');
      });
      const err2 = await fetch(`${base}/api/sessions`, {
        headers: { Authorization: `Bearer ${cfg.authToken}` },
      });
      expect(err2.status).toBe(500);
      expect((await err2.json()).error).toBe('Internal server error');

      // Exercise start() rejecting on EADDRINUSE
      const conflict = createPocketDeckServer(makeConfig(path.join(tmp, 'd'), { port }));
      await expect(conflict.start()).rejects.toThrow();

      // Abort running session on close()
      const s = handle.store.createSession({ engine: 'claude', title: 'run' }, cfg.defaultCwd);
      vi.spyOn(handle.runner, 'isRunning').mockImplementation((id) => id === s.id);
      const abortSpy = vi.spyOn(handle.runner, 'abort').mockReturnValue(true);

      // Exercise close() forceTimer fallback when server.close never calls back
      vi.useFakeTimers();
      const origClose = staticSrv.server.close.bind(staticSrv.server);
      vi.spyOn(staticSrv.server, 'close').mockImplementation(() => staticSrv.server);
      const closeAllSpy = vi.spyOn(staticSrv.server, 'closeAllConnections').mockImplementation(() => {});
      const closePromise = staticSrv.close();
      await vi.advanceTimersByTimeAsync(2600);
      await closePromise;
      expect(closeAllSpy).toHaveBeenCalled();
      vi.useRealTimers();
      origClose();

      await handle.close();
      expect(abortSpy).toHaveBeenCalledWith(s.id);
    } finally {
      vi.useRealTimers();
      delete process.env.POCKET_DECK_WEB_DIR;
      if (prevConfigDir === undefined) delete process.env.POCKET_DECK_CONFIG_DIR;
      else process.env.POCKET_DECK_CONFIG_DIR = prevConfigDir;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('ws.ts full coverage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('covers upgrade errors, chat/terminal/herdr-transcript edge cases, Claude subagents, Codex rollout, watcher errors, and heartbeat', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-ws-cov-'));
    const dataDir = path.join(tmp, 'data');
    const workspace = path.join(tmp, 'workspace');
    const geminiDir = path.join(tmp, '.gemini');
    const claudeDir = path.join(tmp, '.claude');
    const codexDir = path.join(tmp, '.codex');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });

    const agyId = '11111111-1111-1111-1111-111111111111';
    const agyLogDir = path.join(geminiDir, 'antigravity-cli', 'brain', agyId, '.system_generated', 'logs');
    fs.mkdirSync(agyLogDir, { recursive: true });
    fs.writeFileSync(path.join(agyLogDir, 'transcript.jsonl'), '{}\n');

    const claudeId = '22222222-2222-2222-2222-222222222222';
    const claudeSubId = 'agent-sub-999';
    const claudeProjDir = path.join(claudeDir, 'projects', 'proj-a');
    fs.mkdirSync(path.join(claudeProjDir, claudeId, 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(claudeProjDir, `${claudeId}.jsonl`), '{}\n');
    fs.writeFileSync(
      path.join(claudeProjDir, claudeId, 'subagents', `${claudeSubId}.jsonl`),
      `${JSON.stringify({ sessionId: claudeId, type: 'assistant' })}\n`,
    );

    const codexId = '33333333-3333-3333-3333-333333333333';
    const codexSubId = '44444444-4444-4444-4444-444444444444';
    const codexSessDir = path.join(codexDir, 'sessions', '2026', '01', '01');
    fs.mkdirSync(codexSessDir, { recursive: true });
    fs.writeFileSync(path.join(codexSessDir, `rollout-2026-01-01-${codexId}.jsonl`), '{}\n');
    fs.writeFileSync(
      path.join(codexSessDir, `rollout-2026-01-01-${codexSubId}.jsonl`),
      `${JSON.stringify({
        type: 'session_meta',
        payload: { source: { subagent: { thread_spawn: { parent_thread_id: codexId } } } },
      })}\n`,
    );

    const cfg = makeConfig(tmp);
    const store = new SessionStore(dataDir);
    const session = store.createSession({ engine: 'claude', title: 'ws-test' }, workspace);
    const limiter = new AuthRateLimiter(2, 60_000, 60_000, 100);
    const checkAuth = createAuthGuard(cfg, limiter);

    // Capture heartbeat callback while keeping real timers for WS I/O
    let heartbeatFn: (() => void) | null = null;
    const origSetInterval = globalThis.setInterval;
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
      if (ms === 25_000) {
        heartbeatFn = fn;
      }
      return origSetInterval(fn, ms);
    }) as typeof setInterval);

    const wsSub = createWebSocketSubsystem({
      config: cfg,
      store,
      checkAuth,
      transcriptRoots: { geminiDir, claudeDirs: [claudeDir], codexDirs: [codexDir] },
    });
    const srv = http.createServer();
    srv.on('upgrade', wsSub.handleUpgrade);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = (srv.address() as net.AddressInfo).port;
    const authQ = `token=${encodeURIComponent(cfg.authToken)}`;

    try {
      // Malformed upgrade URL -> 400
      expect(await upgradeRaw(port, 'http://[::1')).toContain('400 Bad Request');
      // Unknown WS path -> 404
      expect(await upgradeRaw(port, `/ws/unknown?${authQ}`)).toContain('404 Not Found');
      // Rate-limited 429 upgrade
      const rlIp = '198.51.100.88';
      expect(await upgradeRaw(port, '/ws/chat?token=bad', { 'X-Forwarded-For': rlIp })).toContain(
        '401 Unauthorized',
      );
      expect(await upgradeRaw(port, '/ws/chat?token=bad', { 'X-Forwarded-For': rlIp })).toContain(
        '429 Too Many Requests',
      );
      limiter.clear();

      // /ws/chat: missing sessionId param -> error + 4404
      const noSidChat = new WebSocket(`ws://127.0.0.1:${port}/ws/chat?${authQ}`);
      const noSidErr = waitForMsg(noSidChat);
      const noSidClose = waitForClose(noSidChat);
      expect((await noSidErr).type).toBe('error');
      expect((await noSidClose).code).toBe(4404);

      // /ws/chat: missing session -> error + 4404
      const missingChat = new WebSocket(`ws://127.0.0.1:${port}/ws/chat?sessionId=nope&${authQ}`);
      const missingErr = waitForMsg(missingChat);
      const missingClose = waitForClose(missingChat);
      expect((await missingErr).type).toBe('error');
      expect((await missingClose).code).toBe(4404);

      // /ws/chat: valid session, ping, non-JSON, non-ping JSON, broadcastChat, heartbeat
      const chatWs = new WebSocket(
        `ws://127.0.0.1:${port}/ws/chat?sessionId=${session.id}&afterSeq=-5&${authQ}`,
      );
      const firstChatMsg = waitForMsg(chatWs);
      await waitForOpen(chatWs);
      expect((await firstChatMsg).type).toBe('snapshot');
      const pongMsg = waitForMsg(chatWs);
      chatWs.send('not-json');
      chatWs.send(JSON.stringify({ type: 'noop' }));
      chatWs.send(JSON.stringify({ type: 'ping' }));
      expect((await pongMsg).type).toBe('pong');

      // Broadcast skips non-OPEN sockets
      const bcastMsg = waitForMsg(chatWs);
      wsSub.broadcastChat('nonexistent', { type: 'pong' });
      wsSub.broadcastChat(session.id, { type: 'pong' });
      expect((await bcastMsg).type).toBe('pong');

      // Heartbeat: alive -> ping -> pong -> alive; then dead -> terminate
      expect(heartbeatFn).toBeTypeOf('function');
      heartbeatFn!(); // sends ping, sets alive=false
      chatWs.emit('pong'); // sets alive=true
      const chatWs2 = new WebSocket(`ws://127.0.0.1:${port}/ws/chat?sessionId=${session.id}&${authQ}`);
      const snap2 = waitForMsg(chatWs2);
      await waitForOpen(chatWs2);
      await snap2;

      const termSpy = vi.spyOn(WebSocket.prototype, 'terminate');
      // Heartbeat skips non-OPEN sockets
      const skipReadySpy = vi
        .spyOn(WebSocket.prototype, 'readyState', 'get')
        .mockReturnValueOnce(WebSocket.CLOSING);
      heartbeatFn!();
      skipReadySpy.mockRestore();
      heartbeatFn!(); // marks alive=false & pings
      heartbeatFn!(); // terminates dead sockets
      expect(termSpy).toHaveBeenCalled();
      termSpy.mockRestore();
      await waitForClose(chatWs);
      await waitForClose(chatWs2);

      // /ws/chat: ping throwing triggers terminate
      const chatWs3 = new WebSocket(`ws://127.0.0.1:${port}/ws/chat?sessionId=${session.id}&${authQ}`);
      const snap3 = waitForMsg(chatWs3);
      await waitForOpen(chatWs3);
      await snap3;
      const pingSpy = vi.spyOn(WebSocket.prototype, 'ping').mockImplementationOnce(() => {
        throw new Error('broken socket');
      });
      heartbeatFn!();
      pingSpy.mockRestore();
      await waitForClose(chatWs3);

      // /ws/terminal: invalid JSON, non-object, ping, input/resize without pty, attach error, stale attach, max ptys
      const termWs = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal?${authQ}`);
      await waitForOpen(termWs);
      termWs.send('{bad');
      expect((await waitForMsg(termWs)).message).toContain('Invalid JSON');
      termWs.send('[1,2]');
      expect((await waitForMsg(termWs)).message).toContain('Invalid terminal message payload');
      termWs.send(JSON.stringify({ type: 'ping' }));
      expect((await waitForMsg(termWs)).type).toBe('pong');
      termWs.send(JSON.stringify({ type: 'input', data: 123 }));
      termWs.send(JSON.stringify({ type: 'input', data: 'ls\n' }));
      termWs.send(JSON.stringify({ type: 'resize', cols: 80, rows: 24 }));

      let capturedCallbacks: {
        onOutput: (d: string) => void;
        onExit: (c: number) => void;
        onError: (m: string) => void;
      } | null = null;
      const makeMockPty = (id: string) => ({
        id,
        resolved: { backend: 'shell', target: 't1', tmuxSession: undefined, cwd: workspace },
        writeInput: vi.fn(),
        resize: vi.fn(),
        close: vi.fn(),
      });

      const spawnSpy = vi.spyOn(PtySession, 'spawn').mockImplementation(async (_req, _cwd, _root, cbs) => {
        capturedCallbacks = cbs as unknown as typeof capturedCallbacks;
        return makeMockPty('pty-1') as unknown as PtySession;
      });
      termWs.send(JSON.stringify({ type: 'attach', backend: 'shell' }));
      expect((await waitForMsg(termWs)).type).toBe('ready');

      termWs.send(JSON.stringify({ type: 'input', data: 'echo hi\n' }));
      termWs.send(JSON.stringify({ type: 'resize', cols: 100, rows: 40 }));
      capturedCallbacks!.onOutput('hello');
      expect((await waitForMsg(termWs)).type).toBe('output');
      capturedCallbacks!.onError('oops');
      expect((await waitForMsg(termWs)).type).toBe('error');
      const oldCbs = capturedCallbacks!;
      capturedCallbacks!.onExit(0);
      expect((await waitForMsg(termWs)).type).toBe('exit');

      // Attach throwing sync error inside resize handler
      spawnSpy.mockResolvedValueOnce(
        Object.assign(makeMockPty('pty-err'), {
          resize: () => {
            throw new Error('');
          },
        }) as unknown as PtySession,
      );
      termWs.send(JSON.stringify({ type: 'attach', backend: 'shell' }));
      expect((await waitForMsg(termWs)).type).toBe('ready');
      termWs.send(JSON.stringify({ type: 'resize', cols: 80, rows: 24 }));
      expect((await waitForMsg(termWs)).message).toBe('Invalid terminal message');

      // Stale callbacks after re-attach are ignored
      oldCbs.onOutput('stale');
      oldCbs.onError('stale');
      oldCbs.onExit(1);

      // Spawn rejects cleanly
      spawnSpy.mockRejectedValueOnce(new Error('spawn failed'));
      termWs.send(JSON.stringify({ type: 'attach', backend: 'shell' }));
      expect((await waitForMsg(termWs)).message).toBe('spawn failed');

      // Spawn resolves AFTER socket closes -> closes orphaned pty
      let resolveLate!: (p: PtySession) => void;
      const latePty = makeMockPty('pty-late');
      spawnSpy.mockImplementationOnce(
        () =>
          new Promise<PtySession>((res) => {
            resolveLate = res;
          }),
      );
      termWs.send(JSON.stringify({ type: 'attach', backend: 'shell' }));
      await new Promise((r) => setTimeout(r, 15));
      termWs.close();
      await waitForClose(termWs);
      resolveLate(latePty as unknown as PtySession);
      await new Promise((r) => setTimeout(r, 15));
      expect(latePty.close).toHaveBeenCalledOnce();

      // MAX_ACTIVE_PTYS (32) limit
      const spawnedPtys: Array<{ close: ReturnType<typeof vi.fn> }> = [];
      spawnSpy.mockImplementation(async () => {
        const p = makeMockPty(`pty-${spawnedPtys.length}`);
        spawnedPtys.push(p);
        return p as unknown as PtySession;
      });
      const sockets: WebSocket[] = [];
      for (let i = 0; i < 32; i += 1) {
        const w = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal?${authQ}`);
        await waitForOpen(w);
        w.send(JSON.stringify({ type: 'attach', backend: 'shell' }));
        expect((await waitForMsg(w)).type).toBe('ready');
        sockets.push(w);
      }
      const overflow = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal?${authQ}`);
      await waitForOpen(overflow);
      overflow.send(JSON.stringify({ type: 'attach', backend: 'shell' }));
      expect((await waitForMsg(overflow)).message).toContain('Too many active terminal sessions');
      overflow.close();
      for (const w of sockets) w.close();
      await new Promise((r) => setTimeout(r, 40));
      spawnSpy.mockRestore();

      // /ws/herdr-transcript: missing target & missing engine -> 4400
      const noTarget = new WebSocket(`ws://127.0.0.1:${port}/ws/herdr-transcript?engine=claude&${authQ}`);
      const noTargetErr = waitForMsg(noTarget);
      const noTargetClose = waitForClose(noTarget);
      expect((await noTargetErr).type).toBe('error');
      expect((await noTargetClose).code).toBe(4400);

      const noEngine = new WebSocket(`ws://127.0.0.1:${port}/ws/herdr-transcript?target=p1&${authQ}`);
      const noEngineErr = waitForMsg(noEngine);
      const noEngineClose = waitForClose(noEngine);
      expect((await noEngineErr).type).toBe('error');
      expect((await noEngineClose).code).toBe(4400);

      // /ws/herdr-transcript: Codex subagent ID resolves to canonical parent thread
      const hCodex = new WebSocket(
        `ws://127.0.0.1:${port}/ws/herdr-transcript?paneId=p1&engine=codex-cli&nativeSessionId=${codexSubId}&${authQ}`,
      );
      const hCodexReady = waitForMsg(hCodex);
      await waitForOpen(hCodex);
      expect(await hCodexReady).toEqual({ type: 'ready', watching: true });
      const hCodexPong = waitForMsg(hCodex);
      hCodex.send('not-json');
      hCodex.send(JSON.stringify({ type: 'noop' }));
      hCodex.send(JSON.stringify({ type: 'ping' }));
      expect((await hCodexPong).type).toBe('pong');
      const dirtyCodex = waitForMsg(hCodex, (m) => m.type === 'dirty');
      fs.appendFileSync(path.join(codexSessDir, `rollout-2026-01-01-${codexId}.jsonl`), '{"a":1}\n');
      expect(await dirtyCodex).toMatchObject({
        type: 'dirty',
        paneId: 'p1',
        engine: 'codex',
        nativeSessionId: codexId,
      });
      hCodex.close();
      await waitForClose(hCodex);

      // Claude with pre-existing + lazy subagents dir + fs.watch mock for error/throw paths
      const claudeSubDir = path.join(claudeProjDir, claudeId, 'subagents');
      const claudeSharedSubDir = path.join(claudeProjDir, 'subagents');
      fs.mkdirSync(claudeSubDir, { recursive: true });
      const watchers = new Map<string, ReturnType<typeof createFakeWatcher>>();
      const watchSpy = vi.spyOn(fs, 'watch').mockImplementation(((
        dir: fs.PathLike,
        _opts: unknown,
        cb: (ev: string, fn: string | null) => void,
      ) => {
        const key = String(dir);
        if (key === claudeSharedSubDir) {
          throw new Error('cannot watch shared subagents');
        }
        const fw = createFakeWatcher();
        (fw as unknown as { __setChangeCb: (c: typeof cb) => void }).__setChangeCb(cb);
        watchers.set(key, fw);
        return fw;
      }) as unknown as typeof fs.watch);

      const hClaude1 = new WebSocket(
        `ws://127.0.0.1:${port}/ws/herdr-transcript?target=p2&engine=claude-code&nativeSessionId=${claudeSubId}&${authQ}`,
      );
      const hClaude1Ready = waitForMsg(hClaude1);
      const hClaude2 = new WebSocket(
        `ws://127.0.0.1:${port}/ws/herdr-transcript?target=p2b&engine=claude&nativeSessionId=${claudeId}&${authQ}`,
      );
      const hClaude2Ready = waitForMsg(hClaude2);
      await waitForOpen(hClaude1);
      await waitForOpen(hClaude2);
      expect(await hClaude1Ready).toEqual({ type: 'ready', watching: true });
      expect(await hClaude2Ready).toEqual({ type: 'ready', watching: true });

      // Trigger subagent jsonl change + lazy shared subagents dir creation (throws)
      const subWatcher = watchers.get(claudeSubDir)!;
      const dirtyFromSub = waitForMsg(hClaude1, (m) => m.type === 'dirty');
      subWatcher.emitChange('change', 'agent-1.jsonl');
      expect(await dirtyFromSub).toMatchObject({
        type: 'dirty',
        engine: 'claude',
        nativeSessionId: claudeId,
      });

      fs.mkdirSync(claudeSharedSubDir, { recursive: true });
      const dirtyBatch = waitForMsg(hClaude1, (m) => m.type === 'dirty');
      watchers.get(claudeProjDir)!.emitChange('rename', 'subagents');
      // Rapid changes reset debounce timer
      watchers.get(claudeProjDir)!.emitChange('change', `${claudeId}.jsonl`);
      watchers.get(claudeProjDir)!.emitChange('change', '');
      await dirtyBatch;

      // Subagent watcher error deletes from watchedSubDirs while parent stays active
      subWatcher.emitError(new Error('sub removed'));
      // Close first Claude subscriber -> shared parent watcher remains open for hClaude2
      hClaude1.close();
      await waitForClose(hClaude1);

      // Parent watcher error notifies remaining subscriber with watching: false (and handles throwing watcher.close)
      const parentErrMsg = waitForMsg(hClaude2, (m) => m.type === 'ready');
      watchers.get(claudeProjDir)!.closeMock.mockImplementationOnce(() => {
        throw new Error('already closed');
      });
      watchers.get(claudeProjDir)!.emitError(new Error('dir deleted'));
      expect(await parentErrMsg).toEqual({ type: 'ready', watching: false });
      hClaude2.close();
      await waitForClose(hClaude2);

      // Directly exercise sendHerdrTranscriptMsg closed branch via debounce timer firing after socket transitions to CLOSED
      const hDebClosed = new WebSocket(
        `ws://127.0.0.1:${port}/ws/herdr-transcript?target=p-deb&engine=claude&nativeSessionId=${claudeId}&${authQ}`,
      );
      const hDebReady = waitForMsg(hDebClosed);
      await waitForOpen(hDebClosed);
      await hDebReady;
      const origSetTimeout = globalThis.setTimeout;
      let capturedDebounce: (() => void) | null = null;
      const stSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms: number) => {
        if (ms === 120) {
          capturedDebounce = fn;
          return { unref: () => {} } as unknown as ReturnType<typeof setTimeout>;
        }
        return origSetTimeout(fn, ms);
      }) as typeof setTimeout);
      watchers.get(claudeProjDir)!.emitChange('change', `${claudeId}.jsonl`);
      stSpy.mockRestore();
      expect(capturedDebounce).toBeTypeOf('function');
      const closedReadySpy = vi
        .spyOn(WebSocket.prototype, 'readyState', 'get')
        .mockReturnValueOnce(WebSocket.CLOSED);
      capturedDebounce!();
      closedReadySpy.mockRestore();
      // Also hit sendHerdrTranscriptMsg closed guard (line 38) when readyState flips between check and send
      const flipReadySpy = vi
        .spyOn(WebSocket.prototype, 'readyState', 'get')
        .mockReturnValueOnce(WebSocket.OPEN)
        .mockReturnValueOnce(WebSocket.CLOSED);
      capturedDebounce!();
      flipReadySpy.mockRestore();
      hDebClosed.close();
      await waitForClose(hDebClosed);

      // Lazy Claude subagent dir successfully attached after connect
      fs.rmSync(claudeSharedSubDir, { recursive: true, force: true });
      const origWatchImpl = watchSpy.getMockImplementation() as unknown as (
        dir: fs.PathLike,
        opts: unknown,
        cb: (ev: string, fn: string | null) => void,
      ) => fs.FSWatcher;
      watchSpy.mockImplementation(((
        dir: fs.PathLike,
        opts: unknown,
        cb: (ev: string, fn: string | null) => void,
      ) => {
        const key = String(dir);
        if (key === claudeSharedSubDir) {
          const fw = createFakeWatcher();
          (fw as unknown as { __setChangeCb: (c: typeof cb) => void }).__setChangeCb(cb);
          watchers.set(key, fw);
          return fw;
        }
        return origWatchImpl(dir, opts, cb);
      }) as unknown as typeof fs.watch);
      const hClaude3 = new WebSocket(
        `ws://127.0.0.1:${port}/ws/herdr-transcript?target=p2c&engine=claude&nativeSessionId=${claudeId}&${authQ}`,
      );
      const hClaude3Ready = waitForMsg(hClaude3);
      await waitForOpen(hClaude3);
      await hClaude3Ready;
      fs.mkdirSync(claudeSharedSubDir, { recursive: true });
      const lazyDirty = waitForMsg(hClaude3, (m) => m.type === 'dirty');
      watchers.get(claudeProjDir)!.emitChange('rename', 'subagents');
      expect(await lazyDirty).toMatchObject({ type: 'dirty', paneId: 'p2c' });
      hClaude3.close();
      await waitForClose(hClaude3);

      // subscribeDirWatch throwing synchronously -> ready watching: false
      watchSpy.mockImplementationOnce(() => {
        throw new Error('ENOSPC');
      });
      const hFail = new WebSocket(
        `ws://127.0.0.1:${port}/ws/herdr-transcript?target=p3&engine=agy&nativeSessionId=${agyId}&${authQ}`,
      );
      const hFailReady = waitForMsg(hFail);
      await waitForOpen(hFail);
      expect(await hFailReady).toEqual({ type: 'ready', watching: false });
      hFail.close();
      await waitForClose(hFail);

      // Keep an AGY watcher (oh-my-pi alias tested first), pending debounce timer, active PTY, chatWs, and terminalWs open during wsSub.close()
      const hOmp = new WebSocket(
        `ws://127.0.0.1:${port}/ws/herdr-transcript?target=p4o&engine=oh-my-pi&${authQ}`,
      );
      const hOmpReady = waitForMsg(hOmp);
      await waitForOpen(hOmp);
      expect(await hOmpReady).toEqual({ type: 'ready', watching: false });
      hOmp.close();
      await waitForClose(hOmp);

      const hAgy = new WebSocket(
        `ws://127.0.0.1:${port}/ws/herdr-transcript?target=p4&engine=antigravity&nativeSessionId=${agyId}&${authQ}`,
      );
      const hAgyReady = waitForMsg(hAgy);
      await waitForOpen(hAgy);
      expect(await hAgyReady).toEqual({ type: 'ready', watching: true });
      // Schedule a debounce timer and leave it pending so detachWatch clears it
      watchers.get(agyLogDir)!.emitChange('change', 'transcript_full.jsonl');

      const stayChat = new WebSocket(`ws://127.0.0.1:${port}/ws/chat?sessionId=${session.id}&${authQ}`);
      const staySnap = waitForMsg(stayChat);
      await waitForOpen(stayChat);
      await staySnap;

      const stayTermPty = {
        id: 'stay-pty',
        resolved: { backend: 'shell', target: 't-stay', tmuxSession: undefined, cwd: workspace },
        writeInput: vi.fn(),
        resize: vi.fn(),
        close: vi.fn(),
      };
      const staySpawnSpy = vi
        .spyOn(PtySession, 'spawn')
        .mockResolvedValueOnce(stayTermPty as unknown as PtySession);
      const stayTerm = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal?${authQ}`);
      await waitForOpen(stayTerm);
      const stayReady = waitForMsg(stayTerm);
      stayTerm.send(JSON.stringify({ type: 'attach', backend: 'shell' }));
      await stayReady;
      staySpawnSpy.mockRestore();

      watchers.get(agyLogDir)!.closeMock.mockImplementationOnce(() => {
        throw new Error('close err');
      });
      await wsSub.close();
      expect(stayTermPty.close).toHaveBeenCalled();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      watchSpy.mockRestore();
    } finally {
      store.flush();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
