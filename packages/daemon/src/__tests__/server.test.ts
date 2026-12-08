import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ChatWsServerMsg,
  GitStatusResponse,
  HotSwitchResponse,
  NotifyConfig,
  PairingInfo,
  ServerInfo,
  TerminalServerMsg,
} from '@pocket-deck/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { type DaemonConfig, DEFAULT_NOTIFY, DEFAULT_SNIPPETS, DEFAULT_USAGE } from '../config.js';
import { WorkspaceFileError, saveUpload } from '../files.js';
import { dispatchNotification } from '../notify.js';
import { type PocketDeckServerHandle, createPocketDeckServer } from '../server.js';
import { DAEMON_VERSION } from '../version.js';
import { resolvePtyCommand } from '../terminal.js';

function openWs(url: string, onMessage?: (raw: WebSocket.RawData) => void): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    if (onMessage) {
      ws.on('message', onMessage);
    }
    const onOpen = () => {
      cleanup();
      resolve(ws);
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
}

function expectWsRejected(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => {
      ws.close();
      reject(new Error('Expected WebSocket connection to be rejected'));
    });
    ws.on('unexpected-response', (_req, res) => {
      expect(res.statusCode).toBe(401);
      res.resume();
      ws.terminate();
      resolve();
    });
    ws.on('error', () => {
      resolve();
    });
  });
}

describe('notify dispatcher (ntfy, ServerChan, Webhook)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('dispatches ntfy and generic webhook simultaneously with RFC2047 headers and click URL', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      return new Response('ok', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const cfg: NotifyConfig = {
      ...DEFAULT_NOTIFY,
      ntfyUrl: 'https://ntfy.sh',
      ntfyTopic: 'pocketdeck-test',
      ntfyToken: 'tk_abc',
      webhookUrl: 'https://hooks.example.com/notify',
      actionBaseUrl: 'http://100.88.1.2:8787',
    };

    const results = await dispatchNotification(cfg, {
      title: 'PocketDeck 测试通知',
      body: '中文通知内容验证',
      status: 'complete',
      priority: 'high',
      tags: ['white_check_mark'],
    });

    expect(results).toHaveLength(2);
    expect(results.every((r) => r.ok)).toBe(true);
    const ntfyCall = calls.find((c) => c.url === 'https://ntfy.sh/pocketdeck-test');
    expect(ntfyCall).toBeDefined();
    const ntfyHeaders = ntfyCall!.init.headers as Record<string, string>;
    expect(ntfyHeaders.Authorization).toBe('Bearer tk_abc');
    expect(ntfyHeaders.Title).toMatch(/^=\?UTF-8\?B\?/);
    expect(ntfyHeaders.Click).toBe('http://100.88.1.2:8787');
    expect(calls.some((c) => c.url === 'https://hooks.example.com/notify')).toBe(true);
  });

  it('reports channel failure when ntfy returns non-2xx HTTP status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('unauthorized', { status: 403 })),
    );

    const cfg: NotifyConfig = {
      ...DEFAULT_NOTIFY,
      ntfyUrl: 'https://ntfy.sh',
      ntfyTopic: 'bad-topic',
    };
    const results = await dispatchNotification(cfg, { title: 'Test', body: 'Body' });
    expect(results).toEqual([
      expect.objectContaining({
        channel: 'ntfy',
        ok: false,
      }),
    ]);
  });
});

describe('PocketDeck daemon HTTP & WebSocket integration', () => {
  let tmpRoot = '';
  let configDir = '';
  let dataDir = '';
  let allowedRoot = '';
  let repoDir = '';
  let outsideDir = '';
  let handle: PocketDeckServerHandle;
  let baseUrl = '';
  let wsBaseUrl = '';
  const authToken = 'test-secret-token-1234567890';
  const prevConfigDir = process.env.POCKET_DECK_CONFIG_DIR;
  const prevDataDir = process.env.POCKET_DECK_DATA_DIR;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketdeck-server-test-'));
    configDir = path.join(tmpRoot, 'config');
    dataDir = path.join(tmpRoot, 'data');
    allowedRoot = path.join(tmpRoot, 'workspace');
    repoDir = path.join(allowedRoot, 'demo-repo');
    outsideDir = path.join(tmpRoot, 'outside-secret');

    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET_VALUE\n', 'utf8');

    // Initialize temp git repo with committed, staged, unstaged, and untracked files
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@pocketdeck.dev'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'PocketDeck Test'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'line1\nline2\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'staged.txt'), 'initial\n', 'utf8');
    execFileSync('git', ['add', 'tracked.txt', 'staged.txt'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: repoDir });

    fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'line1\nline2-edited\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'staged.txt'), 'initial\nstaged-change\n', 'utf8');
    execFileSync('git', ['add', 'staged.txt'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'untracked.txt'), 'hello untracked\nsecond line\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'large.txt'), 'A'.repeat(300 * 1024), 'utf8');
    fs.writeFileSync(
      path.join(repoDir, 'pixel.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
    );

    process.env.POCKET_DECK_CONFIG_DIR = configDir;
    process.env.POCKET_DECK_DATA_DIR = dataDir;

    const config: DaemonConfig = {
      host: '127.0.0.1',
      port: 0,
      authToken,
      defaultCwd: repoDir,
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
    if (handle) {
      await handle.close();
    }
    if (prevConfigDir === undefined) delete process.env.POCKET_DECK_CONFIG_DIR;
    else process.env.POCKET_DECK_CONFIG_DIR = prevConfigDir;
    if (prevDataDir === undefined) delete process.env.POCKET_DECK_DATA_DIR;
    else process.env.POCKET_DECK_DATA_DIR = prevDataDir;
    if (tmpRoot) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  async function api(pathname: string, init: RequestInit & { noAuth?: boolean } = {}): Promise<Response> {
    const { noAuth, headers: rawHeaders, ...rest } = init;
    const headers = new Headers(rawHeaders);
    if (!noAuth) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    if (rest.body && typeof rest.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(`${baseUrl}${pathname}`, { ...rest, headers });
  }

  it('serves /api/health publicly and enforces Bearer auth on REST and WebSocket endpoints', async () => {
    const healthRes = await api('/api/health', { noAuth: true });
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; version: string; hostname: string };
    expect(health.ok).toBe(true);
    expect(health.version).toBe(DAEMON_VERSION);

    const unauthInfo = await api('/api/info', { noAuth: true });
    expect(unauthInfo.status).toBe(401);

    const wrongInfo = await api('/api/info', {
      noAuth: true,
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(wrongInfo.status).toBe(401);

    const okInfo = await api('/api/info');
    expect(okInfo.status).toBe(200);
    const info = (await okInfo.json()) as ServerInfo;
    expect(info.defaultCwd).toBe(repoDir);
    expect(info.allowedRoot).toBe(allowedRoot);
    expect(info.engines.some((e) => e.id === 'shell' && e.available)).toBe(true);

    const pairingRes = await api(`/api/pairing?token=${encodeURIComponent(authToken)}`, {
      noAuth: true,
    });
    expect(pairingRes.status).toBe(200);
    const pairing = (await pairingRes.json()) as PairingInfo;
    expect(pairing.pairingUri).toContain('pocketdeck://pair?');
    expect(pairing.qrSvg).toContain('<svg');

    // Node alias update persists and surfaces across /api/health, /api/info, and /api/pairing
    const aliasRes = await api('/api/node/alias', {
      method: 'PUT',
      body: JSON.stringify({ alias: '主力开发机' }),
    });
    expect(aliasRes.status).toBe(200);
    const aliasBody = (await aliasRes.json()) as { ok: boolean; alias: string };
    expect(aliasBody).toEqual({ ok: true, alias: '主力开发机' });

    const healthWithAlias = (await (await api('/api/health', { noAuth: true })).json()) as {
      ok: boolean;
      alias?: string;
    };
    expect(healthWithAlias.alias).toBe('主力开发机');

    const infoWithAlias = (await (await api('/api/info')).json()) as ServerInfo;
    expect(infoWithAlias.alias).toBe('主力开发机');

    const pairingWithAlias = (await (await api('/api/pairing')).json()) as PairingInfo;
    expect(pairingWithAlias.alias).toBe('主力开发机');
    expect(pairingWithAlias.pairingUri).toContain(`name=${encodeURIComponent('主力开发机')}`);

    await expectWsRejected(`${wsBaseUrl}/ws/terminal?token=bad-token`);
    await expectWsRejected(`${wsBaseUrl}/ws/chat?sessionId=missing&token=bad-token`);
  });

  it('supports session CRUD, shell streaming over /ws/chat, and afterSeq replay', async () => {
    const createRes = await api('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ engine: 'shell', title: 'Shell Test', cwd: repoDir }),
    });
    expect(createRes.status).toBe(201);
    const { session } = (await createRes.json()) as { session: { id: string; title: string } };
    expect(session.title).toBe('Shell Test');

    const listRes = await api('/api/sessions');
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { sessions: Array<{ id: string }> };
    expect(listData.sessions.some((s) => s.id === session.id)).toBe(true);

    const patchRes = await api(`/api/sessions/${session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Renamed Shell' }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { session: { title: string } };
    expect(patched.session.title).toBe('Renamed Shell');

    // Connect /ws/chat and verify snapshot + ping/pong + streamed shell turn
    const received: ChatWsServerMsg[] = [];
    let turnDoneResolve!: () => void;
    const turnDone = new Promise<void>((resolve) => {
      turnDoneResolve = resolve;
    });

    const ws = await openWs(
      `${wsBaseUrl}/ws/chat?token=${encodeURIComponent(authToken)}&sessionId=${session.id}&afterSeq=0`,
      (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as ChatWsServerMsg;
        received.push(msg);
        if (msg.type === 'event' && msg.event.payload.type === 'turn_end') {
          turnDoneResolve();
        }
      },
    );

    ws.send(JSON.stringify({ type: 'ping' }));

    const promptRes = await api(`/api/sessions/${session.id}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ text: 'echo pocketdeck-stream-ok' }),
    });
    expect(promptRes.status).toBe(200);

    await turnDone;
    ws.close();

    expect(received.some((m) => m.type === 'snapshot')).toBe(true);
    expect(received.some((m) => m.type === 'pong')).toBe(true);
    const events = received
      .filter((m): m is Extract<ChatWsServerMsg, { type: 'event' }> => m.type === 'event')
      .map((m) => m.event);
    expect(
      events.some((e) => e.payload.type === 'text_delta' && e.payload.text.includes('pocketdeck-stream-ok')),
    ).toBe(true);
    const maxSeq = events[events.length - 1]!.seq;
    expect(maxSeq).toBeGreaterThanOrEqual(3);

    // Reconnect with afterSeq=1 and ensure only seq > 1 are replayed in snapshot
    let snapshotResolve!: (msg: Extract<ChatWsServerMsg, { type: 'snapshot' }>) => void;
    const snapshotPromise = new Promise<Extract<ChatWsServerMsg, { type: 'snapshot' }>>((resolve) => {
      snapshotResolve = resolve;
    });
    const wsReplay = await openWs(
      `${wsBaseUrl}/ws/chat?token=${encodeURIComponent(authToken)}&sessionId=${session.id}&afterSeq=1`,
      (raw) => {
        const parsed = JSON.parse(raw.toString('utf8')) as ChatWsServerMsg;
        if (parsed.type === 'snapshot') {
          snapshotResolve(parsed);
        }
      },
    );
    const snapshotMsg = await snapshotPromise;
    wsReplay.close();
    expect(snapshotMsg.type).toBe('snapshot');
    expect(snapshotMsg.events.length).toBeGreaterThan(0);
    expect(snapshotMsg.events.every((e) => e.seq > 1)).toBe(true);

    const delRes = await api(`/api/sessions/${session.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
  });

  it('serves file listing/preview/raw, blocks path traversal, handles uploads, and computes git status & diff', async () => {
    const listRes = await api(`/api/files?cwd=${encodeURIComponent(repoDir)}`);
    expect(listRes.status).toBe(200);
    const listing = (await listRes.json()) as { entries: Array<{ name: string }> };
    expect(listing.entries.some((e) => e.name === 'tracked.txt')).toBe(true);

    // Text preview truncated to 256 KB
    const largeRes = await api(`/api/files/content?cwd=${encodeURIComponent(repoDir)}&rel=large.txt`);
    expect(largeRes.status).toBe(200);
    const large = (await largeRes.json()) as {
      isBinary: boolean;
      sizeBytes: number;
      content: string;
      rawUrl: string;
    };
    expect(large.isBinary).toBe(false);
    expect(large.sizeBytes).toBe(300 * 1024);
    expect(Buffer.byteLength(large.content, 'utf8')).toBe(256 * 1024);
    expect(large.rawUrl).toContain('/api/files/raw');

    // Binary preview & raw image serving
    const binRes = await api(`/api/files/content?cwd=${encodeURIComponent(repoDir)}&rel=pixel.png`);
    expect(binRes.status).toBe(200);
    const binJson = (await binRes.json()) as { isBinary: boolean; mimeType: string; content?: string };
    expect(binJson.isBinary).toBe(true);
    expect(binJson.mimeType).toBe('image/png');
    expect(binJson.content).toBeUndefined();

    const rawRes = await api(`/api/files/raw?cwd=${encodeURIComponent(repoDir)}&rel=pixel.png`);
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get('content-type')).toBe('image/png');
    const rawBuf = Buffer.from(await rawRes.arrayBuffer());
    expect(rawBuf.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    // Path traversal blocking
    const travFiles = await api(
      `/api/files?cwd=${encodeURIComponent(repoDir)}&rel=${encodeURIComponent('../../outside-secret')}`,
    );
    expect(travFiles.status).toBe(403);

    const travRead = await api(
      `/api/files/content?cwd=${encodeURIComponent(repoDir)}&rel=${encodeURIComponent('../../outside-secret/secret.txt')}`,
    );
    expect(travRead.status).toBe(403);

    const travCwd = await api(`/api/git/status?cwd=${encodeURIComponent(outsideDir)}`);
    expect(travCwd.status).toBe(403);

    // Git status & diff (including staged, unstaged, and untracked '+' lines)
    const gitStatusRes = await api(`/api/git/status?cwd=${encodeURIComponent(repoDir)}`);
    expect(gitStatusRes.status).toBe(200);
    const gitStatus = (await gitStatusRes.json()) as GitStatusResponse;
    expect(gitStatus.isGitRepo).toBe(true);
    expect(gitStatus.files.some((f) => f.path === 'tracked.txt' && !f.staged)).toBe(true);
    expect(gitStatus.files.some((f) => f.path === 'staged.txt' && f.staged)).toBe(true);
    expect(gitStatus.files.some((f) => f.path === 'untracked.txt' && f.status === '??')).toBe(true);

    const untrackedDiffRes = await api(`/api/git/diff?cwd=${encodeURIComponent(repoDir)}&path=untracked.txt`);
    expect(untrackedDiffRes.status).toBe(200);
    const untrackedDiff = (await untrackedDiffRes.json()) as { diff: string };
    expect(untrackedDiff.diff).toContain('+hello untracked');
    expect(untrackedDiff.diff).toContain('+second line');

    const stagedDiffRes = await api(`/api/git/diff?cwd=${encodeURIComponent(repoDir)}&path=staged.txt`);
    expect(stagedDiffRes.status).toBe(200);
    const stagedDiff = (await stagedDiffRes.json()) as { diff: string };
    expect(stagedDiff.diff).toContain('+staged-change');

    // JSON base64 upload with sanitized filename
    const uploadJsonRes = await api(`/api/upload?cwd=${encodeURIComponent(repoDir)}`, {
      method: 'POST',
      body: JSON.stringify({
        filename: '../../my screenshot (1).png',
        mimeType: 'image/png',
        base64: Buffer.from('fake-png-bytes').toString('base64'),
      }),
    });
    expect(uploadJsonRes.status).toBe(201);
    const uploaded1 = (await uploadJsonRes.json()) as {
      attachment: { name: string; path: string; sizeBytes: number };
    };
    expect(uploaded1.attachment.path.startsWith(path.join(repoDir, '.pocket-deck-uploads'))).toBe(true);
    expect(uploaded1.attachment.name).toBe('my_screenshot__1_.png');
    expect(fs.readFileSync(uploaded1.attachment.path, 'utf8')).toBe('fake-png-bytes');

    // Raw binary upload
    const rawUploadRes = await api(`/api/upload?cwd=${encodeURIComponent(repoDir)}&filename=note.txt`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: Buffer.from('raw-upload-body'),
    });
    expect(rawUploadRes.status).toBe(201);
    const uploaded2 = (await rawUploadRes.json()) as { attachment: { path: string } };
    expect(fs.readFileSync(uploaded2.attachment.path, 'utf8')).toBe('raw-upload-body');
  });

  it('supports snippets CRUD/run and notify config persistence', async () => {
    const listSnip = await api('/api/snippets');
    expect(listSnip.status).toBe(200);
    const listData = (await listSnip.json()) as { snippets: Array<{ id: string }> };
    expect(listData.snippets.length).toBeGreaterThan(0);

    const createSnip = await api('/api/snippets', {
      method: 'POST',
      body: JSON.stringify({
        id: 'hello-snip',
        name: 'Hello Snippet',
        command: 'echo snippet-run-ok',
      }),
    });
    expect(createSnip.status).toBe(201);

    const runSnip = await api('/api/snippets/hello-snip/run', {
      method: 'POST',
      body: JSON.stringify({ cwd: repoDir }),
    });
    expect(runSnip.status).toBe(200);
    const runResult = (await runSnip.json()) as { exitCode: number; stdout: string };
    expect(runResult.exitCode).toBe(0);
    expect(runResult.stdout.trim()).toBe('snippet-run-ok');

    const delSnip = await api('/api/snippets/hello-snip', { method: 'DELETE' });
    expect(delSnip.status).toBe(200);

    const putNotify = await api('/api/notify', {
      method: 'PUT',
      body: JSON.stringify({
        ntfyUrl: 'https://ntfy.example.com',
        ntfyTopic: 'saved-topic',
        webhookUrl: 'https://hooks.example.com/saved',
        notifyOnBlocked: false,
      }),
    });
    expect(putNotify.status).toBe(200);

    const getNotify = await api('/api/notify');
    expect(getNotify.status).toBe(200);
    const { notify: notifyCfg } = (await getNotify.json()) as { notify: NotifyConfig };
    expect(notifyCfg.ntfyUrl).toBe('https://ntfy.example.com');
    expect(notifyCfg.ntfyTopic).toBe('saved-topic');
    expect(notifyCfg.webhookUrl).toBe('https://hooks.example.com/saved');
    expect(notifyCfg.notifyOnBlocked).toBe(false);
  });

  it('bridges real PTY terminal input, resize, and echo output over /ws/terminal', async () => {
    const ws = await openWs(`${wsBaseUrl}/ws/terminal?token=${encodeURIComponent(authToken)}`);
    let outputText = '';
    let readyResolve!: (msg: Extract<TerminalServerMsg, { type: 'ready' }>) => void;
    let echoResolve!: () => void;
    let pongResolve!: () => void;

    const readyPromise = new Promise<Extract<TerminalServerMsg, { type: 'ready' }>>((r) => {
      readyResolve = r;
    });
    const echoPromise = new Promise<void>((r) => {
      echoResolve = r;
    });
    const pongPromise = new Promise<void>((r) => {
      pongResolve = r;
    });

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as TerminalServerMsg;
      if (msg.type === 'ready') {
        readyResolve(msg);
      } else if (msg.type === 'pong') {
        pongResolve();
      } else if (msg.type === 'output') {
        outputText += msg.data;
        if (outputText.includes('PTY_ECHO_CONFIRMED_987')) {
          echoResolve();
        }
      }
    });

    ws.send(
      JSON.stringify({
        type: 'attach',
        backend: 'shell',
        cwd: repoDir,
        cols: 80,
        rows: 24,
      }),
    );

    const readyMsg = await readyPromise;
    expect(readyMsg.backend).toBe('shell');
    expect(readyMsg.cwd).toBe(repoDir);

    ws.send(JSON.stringify({ type: 'ping' }));
    await pongPromise;

    ws.send(JSON.stringify({ type: 'resize', cols: 100, rows: 30 }));
    ws.send(JSON.stringify({ type: 'input', data: 'echo PTY_ECHO_CONFIRMED_987\r' }));

    await echoPromise;
    expect(outputText).toContain('PTY_ECHO_CONFIRMED_987');
    ws.close();
  });

  it('validates terminal backends, rejects oversized uploads, and supports tmux handoff + herdr/native endpoints', async () => {
    // resolvePtyCommand validation across backends
    const sshCmd = await resolvePtyCommand(
      { type: 'attach', backend: 'ssh', sshHost: 'gpu.node-1', cols: 80, rows: 24 },
      repoDir,
      allowedRoot,
    );
    expect(sshCmd.backend).toBe('ssh');
    expect(sshCmd.cmd.join(' ')).toContain('ssh gpu.node-1');

    await expect(
      resolvePtyCommand(
        { type: 'attach', backend: 'ssh', sshHost: '-oProxyCommand=evil', cols: 80, rows: 24 },
        repoDir,
        allowedRoot,
      ),
    ).rejects.toThrow(/Invalid SSH host alias/);

    await expect(
      resolvePtyCommand(
        { type: 'attach', backend: 'herdr-agent', herdrTarget: 'bad target!', cols: 80, rows: 24 },
        repoDir,
        allowedRoot,
      ),
    ).rejects.toThrow(/Invalid herdr agent target/);

    await expect(
      resolvePtyCommand(
        { type: 'attach', backend: 'shell', cwd: outsideDir, cols: 80, rows: 24 },
        repoDir,
        allowedRoot,
      ),
    ).rejects.toThrow(/outside allowedRoot/);

    // Upload > 20 MB guard
    const tooBig = Buffer.alloc(20 * 1024 * 1024 + 1);
    await expect(
      saveUpload(repoDir, allowedRoot, 'huge.bin', 'application/octet-stream', tooBig),
    ).rejects.toBeInstanceOf(WorkspaceFileError);

    // Herdr & native-sessions endpoints respond cleanly
    const herdrRes = await api('/api/herdr/status');
    expect(herdrRes.status).toBe(200);
    const herdrBefore = (await herdrRes.json()) as { notifyEventSeq?: number };
    expect(herdrBefore.notifyEventSeq).toBe(0);

    // Generic external notification inbox: reject blank title, accept valid event, advance seq
    const badNotify = await api('/api/notify/event', {
      method: 'POST',
      body: JSON.stringify({ title: '   ' }),
    });
    expect(badNotify.status).toBe(400);

    const pushEv = await api('/api/notify/event', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Job #4 finished',
        body: 'Exit 0 on GPU 1 (42m)',
        level: 'ok',
        source: 'gpu-pool',
        dispatchExternal: false,
      }),
    });
    expect(pushEv.status).toBe(201);
    const pushedBody = (await pushEv.json()) as {
      ok: boolean;
      event: { id: number; title: string; level: string; source?: string };
    };
    expect(pushedBody.ok).toBe(true);
    expect(pushedBody.event).toMatchObject({
      id: 1,
      title: 'Job #4 finished',
      level: 'ok',
      source: 'gpu-pool',
    });

    const eventsAfter0 = await api('/api/notify/events?afterId=0');
    expect(eventsAfter0.status).toBe(200);
    expect(await eventsAfter0.json()).toMatchObject({
      latestId: 1,
      events: [{ id: 1, title: 'Job #4 finished', source: 'gpu-pool' }],
    });

    const eventsAfter1 = await api('/api/notify/events?afterId=1');
    expect(await eventsAfter1.json()).toEqual({ latestId: 1, events: [] });

    const herdrAfter = (await (await api('/api/herdr/status')).json()) as { notifyEventSeq?: number };
    expect(herdrAfter.notifyEventSeq).toBe(1);

    const nativeRes = await api('/api/native-sessions?limit=5');
    expect(nativeRes.status).toBe(200);

    // Tmux handoff endpoint
    const createRes = await api('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ engine: 'shell', title: 'Tmux Handoff', cwd: repoDir }),
    });
    const { session } = (await createRes.json()) as { session: { id: string } };
    let createdTmuxSession = '';
    try {
      const handoffRes = await api(`/api/sessions/${session.id}/handoff-tmux`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      expect(handoffRes.status).toBe(200);
      const handoff = (await handoffRes.json()) as HotSwitchResponse;
      createdTmuxSession = handoff.tmuxSession;
      expect(handoff.tmuxSession).toMatch(/^pd-/);
      expect(handoff.cwd).toBe(repoDir);
    } finally {
      if (createdTmuxSession) {
        try {
          execFileSync('tmux', ['kill-session', '-t', createdTmuxSession]);
        } catch {
          // Ignore if tmux didn't keep session running
        }
      }
      await api(`/api/sessions/${session.id}`, { method: 'DELETE' });
    }
  });
});
