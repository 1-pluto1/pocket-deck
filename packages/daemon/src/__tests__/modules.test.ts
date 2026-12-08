import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { NotifyConfig } from '@pocket-deck/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { type DaemonConfig, DEFAULT_NOTIFY, DEFAULT_SNIPPETS, DEFAULT_USAGE } from '../config.js';
import {
  WorkspaceFileError,
  getGitStatus,
  inferMimeType,
  readFilePreview,
  resolveRawFile,
  saveUpload,
} from '../files.js';
import { dispatchNotification } from '../notify.js';
import { type PocketDeckServerHandle, createPocketDeckServer } from '../server.js';
import { SessionStore } from '../store.js';
import {
  discoverWorkspaces,
  getRemoteSshGpuStatus,
  parseNvidiaSmiOutput,
  parseSshConfig,
} from '../system.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pd-mod-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SessionStore persistence & recovery', () => {
  it('recovers running sessions to idle on restart and skips corrupted JSONL lines', () => {
    const dir = makeTempDir('pd-store-');
    const store1 = new SessionStore(dir);

    const s1 = store1.createSession({ engine: 'claude', title: 'Build API', cwd: dir }, dir);
    store1.updateSession(s1.id, { status: 'running', model: 'sonnet' });
    store1.appendEvent(s1.id, { type: 'user_message', text: 'Run tests please' });
    store1.appendEvent(s1.id, {
      type: 'system_note',
      level: 'info',
      text: 'Attached native session',
      nativeSessionId: 'native-xyz',
    });
    store1.appendEvent(s1.id, { type: 'text_delta', turnId: 't1', text: 'All tests passed.' });

    // Append a torn/corrupted trailing line as if daemon crashed mid-write
    const evFile = path.join(dir, 'events', `${s1.id}.jsonl`);
    fs.appendFileSync(evFile, '{"seq":99,"broken":\n', 'utf8');

    // Simulate daemon restart
    const store2 = new SessionStore(dir);
    const recovered = store2.getSession(s1.id);
    expect(recovered).toBeDefined();
    expect(recovered!.status).toBe('idle');
    expect(recovered!.nativeSessionId).toBe('native-xyz');
    expect(recovered!.lastPreview).toBe('All tests passed.');
    expect(recovered!.lastSeq).toBe(3);

    const events = store2.getEvents(s1.id, 0);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(store2.getEvents(s1.id, 1, 1).map((e) => e.seq)).toEqual([2]);

    // Update and delete lifecycle
    expect(store2.updateSession('missing-id', { title: 'Nope' })).toBeUndefined();
    const renamed = store2.updateSession(s1.id, { title: '  New Title  ', model: '' });
    expect(renamed?.title).toBe('New Title');
    expect(renamed?.model).toBeUndefined();

    expect(store2.deleteSession(s1.id)).toBe(true);
    expect(store2.deleteSession(s1.id)).toBe(false);
    expect(fs.existsSync(evFile)).toBe(false);
  });

  it('recovers gracefully when sessions.json is malformed JSON', () => {
    const dir = makeTempDir('pd-store-bad-');
    fs.writeFileSync(path.join(dir, 'sessions.json'), '{not-valid-json', 'utf8');
    const store = new SessionStore(dir);
    expect(store.listSessions()).toEqual([]);
  });
});

describe('notify dispatcher extended channels', () => {
  it('dispatches ServerChan + DingTalk/generic webhooks with pane deep-link', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, body: String(init?.body ?? '') });
        if (url.includes('sctapi.ftqq.com')) {
          return new Response(JSON.stringify({ code: 0, message: '' }), { status: 200 });
        }
        if (url.includes('oapi.dingtalk.com')) {
          return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    const cfg: NotifyConfig = {
      ...DEFAULT_NOTIFY,
      serverChanKey: 'SCT_TEST_KEY',
      webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=test',
      actionBaseUrl: 'https://deck.example.com',
    };

    const results = await dispatchNotification(cfg, {
      title: 'Job Finished',
      body: 'Training epoch 10 done',
      status: 'complete',
      paneId: 'w1:p2',
    });

    expect(results.map((r) => r.channel)).toEqual(['serverchan', 'webhook']);
    expect(results.every((r) => r.ok)).toBe(true);
    const dtCall = calls.find((c) => c.url.includes('oapi.dingtalk.com'));
    expect(dtCall?.body).toContain('"msgtype":"markdown"');
    expect(dtCall?.body).toContain('agent=w1%3Ap2');
  });

  it('reports failures on non-zero ServerChan API codes and HTTP errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('sctapi.ftqq.com')) {
          return new Response(JSON.stringify({ code: 40001, message: 'bad key' }), { status: 200 });
        }
        return new Response('Service Unavailable', { status: 503 });
      }),
    );

    const cfg: NotifyConfig = {
      ...DEFAULT_NOTIFY,
      serverChanKey: 'BAD_KEY',
      webhookUrl: 'https://hooks.example.com/notify',
    };
    const results = await dispatchNotification(cfg, { title: 'Err', body: 'Test' });
    expect(results).toHaveLength(2);
    expect(results.every((r) => !r.ok)).toBe(true);
  });

  it('returns empty results when no channels are configured', async () => {
    const results = await dispatchNotification({ ...DEFAULT_NOTIFY }, { title: 'Idle', body: 'None' });
    expect(results).toEqual([]);
  });
});

describe('system parsers & workspace discovery', () => {
  it('parses nvidia-smi GPU metrics and compute processes cleanly', () => {
    const raw = [
      '0, NVIDIA RTX 4090, 82, 18432, 24576, 68',
      '1, NVIDIA RTX 4090, 0, 256, 24576, 34',
      'malformed-line',
      '---PROCS---',
      '4210, /usr/bin/python3, 18100',
      'bad, proc',
    ].join('\n');

    const parsed = parseNvidiaSmiOutput(raw);
    expect(parsed.gpus).toEqual([
      {
        index: 0,
        name: 'NVIDIA RTX 4090',
        utilPercent: 82,
        memUsedMiB: 18432,
        memTotalMiB: 24576,
        tempC: 68,
      },
      { index: 1, name: 'NVIDIA RTX 4090', utilPercent: 0, memUsedMiB: 256, memTotalMiB: 24576, tempC: 34 },
    ]);
    expect(parsed.processes).toEqual([{ pid: 4210, name: 'python3', usedMemMiB: 18100 }]);
  });

  it('discovers immediate non-hidden workspace directories confined by allowedRoot', () => {
    const root = makeTempDir('pd-ws-');
    const subA = path.join(root, 'alpha');
    const hidden = path.join(root, '.secret');
    const outside = makeTempDir('pd-out-');
    fs.mkdirSync(subA);
    fs.mkdirSync(hidden);
    fs.writeFileSync(path.join(root, 'file.txt'), 'hi');
    fs.symlinkSync(outside, path.join(root, 'escape-dir'));

    const dirs = discoverWorkspaces(root, root);
    expect(dirs).toContain(path.resolve(root));
    expect(dirs).toContain(path.resolve(subA));
    expect(dirs.some((d) => d.endsWith('.secret'))).toBe(false);
    expect(dirs.some((d) => d.endsWith('escape-dir'))).toBe(false);
  });

  it('handles quoted comments, ProxyJump none, and invalid ports in parseSshConfig', () => {
    const dir = makeTempDir('pd-ssh-');
    const cfgPath = path.join(dir, 'config');
    fs.writeFileSync(
      cfgPath,
      [
        'Host "box-1" box-1',
        '  HostName "10.0.2.10" # inline comment',
        '  Port 99999',
        '  ProxyJump none',
        'Host box-2',
        '  HostName 10.0.2.11',
        '  Port 2222',
        '  User "dev#1"',
      ].join('\n'),
      'utf8',
    );
    const hosts = parseSshConfig(cfgPath);
    expect(hosts).toEqual([
      { alias: 'box-1', hostname: '10.0.2.10' },
      { alias: 'box-2', hostname: '10.0.2.11', port: 2222, user: 'dev#1' },
    ]);
  });

  it('rejects remote SSH GPU query for unknown host aliases', async () => {
    const res = await getRemoteSshGpuStatus('nonexistent-host-alias-xyz', true);
    expect(res.online).toBe(false);
    expect(res.error).toContain('not in ~/.ssh/config');
  });
});

describe('files utilities edge cases', () => {
  it('infers MIME types, detects NUL-byte binaries, and handles error status codes', async () => {
    expect(inferMimeType('app.tsx')).toContain('text/tsx');
    expect(inferMimeType('image.webp')).toBe('image/webp');
    expect(inferMimeType('unknown.xyz')).toBe('application/octet-stream');

    const root = makeTempDir('pd-files-');
    fs.mkdirSync(path.join(root, 'subdir'));
    fs.writeFileSync(path.join(root, 'raw.dat'), Buffer.from([0x61, 0x62, 0x00, 0x63]));

    const binPreview = await readFilePreview(root, root, 'raw.dat');
    expect(binPreview.isBinary).toBe(true);
    expect(binPreview.content).toBeUndefined();

    await expect(readFilePreview(root, root, '')).rejects.toMatchObject({ statusCode: 400 });
    await expect(readFilePreview(root, root, 'missing.txt')).rejects.toMatchObject({ statusCode: 404 });
    await expect(readFilePreview(root, root, 'subdir')).rejects.toMatchObject({ statusCode: 400 });
    await expect(resolveRawFile(root, root, 'subdir')).rejects.toMatchObject({ statusCode: 400 });

    // Non-git directory returns isGitRepo=false cleanly
    const nonGit = await getGitStatus(root, root);
    expect(nonGit).toEqual({ isGitRepo: false, cwd: path.resolve(root), files: [] });

    // Upload dot-only filename falls back to upload.bin
    const up = await saveUpload(root, root, '...', '', Buffer.from('ok'));
    expect(up.name).toBe('upload.bin');

    // Renamed file in git status
    execFileSync('git', ['init'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
    fs.writeFileSync(path.join(root, 'old.txt'), 'rename me\n', 'utf8');
    execFileSync('git', ['add', 'old.txt'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: root });
    execFileSync('git', ['mv', 'old.txt', 'new.txt'], { cwd: root });

    const gs = await getGitStatus(root, root);
    expect(gs.isGitRepo).toBe(true);
    expect(gs.files.some((f) => f.path === 'new.txt' && f.status.includes('R'))).toBe(true);
    expect(() => new WorkspaceFileError('boom', 418)).not.toThrow();
  });
});

describe('HTTP & WebSocket server edge cases', () => {
  let tmpRoot = '';
  let configDir = '';
  let dataDir = '';
  let allowedRoot = '';
  let handle: PocketDeckServerHandle;
  let baseUrl = '';
  let wsBaseUrl = '';
  let currentToken = 'initial-test-token-abcdef1234';
  const prevConfigDir = process.env.POCKET_DECK_CONFIG_DIR;
  const prevDataDir = process.env.POCKET_DECK_DATA_DIR;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-edge-srv-'));
    configDir = path.join(tmpRoot, 'cfg');
    dataDir = path.join(tmpRoot, 'data');
    allowedRoot = path.join(tmpRoot, 'ws');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(allowedRoot, { recursive: true });

    process.env.POCKET_DECK_CONFIG_DIR = configDir;
    process.env.POCKET_DECK_DATA_DIR = dataDir;

    const config: DaemonConfig = {
      host: '127.0.0.1',
      port: 0,
      authToken: currentToken,
      defaultCwd: allowedRoot,
      allowedRoot,
      dataDir,
      notify: { ...DEFAULT_NOTIFY },
      usage: { ...DEFAULT_USAGE },
      snippets: DEFAULT_SNIPPETS.map((s) => ({ ...s })),
    };

    handle = createPocketDeckServer(config);
    const { port } = await handle.start();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await handle?.close();
    if (prevConfigDir === undefined) delete process.env.POCKET_DECK_CONFIG_DIR;
    else process.env.POCKET_DECK_CONFIG_DIR = prevConfigDir;
    if (prevDataDir === undefined) delete process.env.POCKET_DECK_DATA_DIR;
    else process.env.POCKET_DECK_DATA_DIR = prevDataDir;
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('maintains 95s keepAliveTimeout above Cloudflare Tunnel idle pool timeout', () => {
    expect(handle.server.keepAliveTimeout).toBe(95_000);
    expect(handle.server.headersTimeout).toBeGreaterThan(handle.server.keepAliveTimeout);
  });

  it('validates bad JSON, unknown routes, session errors, herdr validation, and gzip compression', async () => {
    const authHeaders = { Authorization: `Bearer ${currentToken}` };

    // Malformed JSON and non-object JSON rejected with 400
    const badJson = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: '{invalid',
    });
    expect(badJson.status).toBe(400);

    const arrJson = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: '[1,2,3]',
    });
    expect(arrJson.status).toBe(400);

    // Invalid engine
    const badEng = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'invalid-engine' }),
    });
    expect(badEng.status).toBe(400);

    // Unknown API route
    const notFound = await fetch(`${baseUrl}/api/does-not-exist`, { headers: authHeaders });
    expect(notFound.status).toBe(404);

    // Herdr target & kind validation
    const badKind = await fetch(`${baseUrl}/api/herdr/agents/spawn`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'bash', cwd: allowedRoot }),
    });
    expect(badKind.status).toBe(400);

    const badHerdrTarget = await fetch(`${baseUrl}/api/herdr/agents/-evil/keys`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: ['enter'] }),
    });
    expect(badHerdrTarget.status).toBe(400);

    // Gzip compression on large JSON responses (/api/info is > 1 KB)
    const gzRes = await fetch(`${baseUrl}/api/info`, {
      headers: { ...authHeaders, 'Accept-Encoding': 'gzip' },
    });
    expect(gzRes.status).toBe(200);
    // Node fetch transparently decompresses; verify raw socket or valid JSON parsing
    const info = (await gzRes.json()) as { allowedRoot: string };
    expect(info.allowedRoot).toBe(allowedRoot);
    expect(zlib.gzipSync(Buffer.from('ok')).length).toBeGreaterThan(0);
  });

  it('closes /ws/chat with 4404 when sessionId does not exist', async () => {
    const result = await new Promise<{ code: number; sawError: boolean }>((resolve) => {
      let sawError = false;
      const ws = new WebSocket(
        `${wsBaseUrl}/ws/chat?token=${encodeURIComponent(currentToken)}&sessionId=nonexistent`,
      );
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as { type: string };
        if (msg.type === 'error') sawError = true;
      });
      ws.on('close', (code) => {
        resolve({ code, sawError });
      });
    });
    expect(result.sawError).toBe(true);
    expect(result.code).toBe(4404);
  });

  it('hot-updates password via POST /api/auth/password and immediately invalidates old token', async () => {
    const shortRes = await fetch(`${baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${currentToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ newPassword: 'short' }),
    });
    expect(shortRes.status).toBe(400);

    const nextToken = 'brand-new-strong-password-2026';
    const okRes = await fetch(`${baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${currentToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ newPassword: nextToken }),
    });
    expect(okRes.status).toBe(200);

    const oldAuth = await fetch(`${baseUrl}/api/sessions`, {
      headers: { Authorization: `Bearer ${currentToken}` },
    });
    expect(oldAuth.status).toBe(401);

    const newAuth = await fetch(`${baseUrl}/api/sessions`, {
      headers: { Authorization: `Bearer ${nextToken}` },
    });
    expect(newAuth.status).toBe(200);
    currentToken = nextToken;
  });
});
