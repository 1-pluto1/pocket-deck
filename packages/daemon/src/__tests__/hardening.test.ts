import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatSession } from '@pocket-deck/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  AgentRunner,
  detectActiveAgySubagents,
  extractHerdrError,
  extractJsonError,
  readHerdrAgentOutput,
  sendHerdrPrompt,
  spawnHerdrAgent,
} from '../adapters/index.js';
import {
  type DaemonConfig,
  DEFAULT_NOTIFY,
  DEFAULT_SNIPPETS,
  DEFAULT_USAGE,
  loadConfig,
  saveConfig,
} from '../config.js';
import { mutateCliPermissionRule, readCliPermissions } from '../permissions.js';
import { createPocketDeckServer, type PocketDeckServerHandle } from '../server.js';
import { SessionStore } from '../store.js';
import { parseNvidiaSmiOutput } from '../system.js';
import { UsageAnalyticsService } from '../usage.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pd-hardening-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Daemon P0/P1 unit hardening regressions', () => {
  it('deletes a running managed session safely without uncaught errors or orphan event logs', async () => {
    const dataDir = makeTempDir('pd-del-run-data-');
    const cwd = makeTempDir('pd-del-run-cwd-');
    const store = new SessionStore(dataDir);
    let turnCompletedCalled = false;

    const runner = new AgentRunner(store, {
      onTurnComplete: () => {
        turnCompletedCalled = true;
      },
    });

    const session = store.createSession({ engine: 'shell', cwd }, cwd);
    await runner.runPrompt(session.id, {
      text: 'echo started; sleep 10; echo never',
    });
    expect(runner.isRunning(session.id)).toBe(true);

    // Abort and immediately delete before the child process finishes exiting
    runner.abort(session.id);
    expect(store.deleteSession(session.id)).toBe(true);

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const poll = () => {
        if (!runner.isRunning(session.id)) return resolve();
        if (Date.now() > deadline) return reject(new Error('Timed out waiting for aborted session cleanup'));
        setTimeout(poll, 20);
      };
      poll();
    });

    // Give any trailing stream callbacks a brief window to settle
    await new Promise((r) => setTimeout(r, 60));

    expect(store.getSession(session.id)).toBeUndefined();
    expect(turnCompletedCalled).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'events', `${session.id}.jsonl`))).toBe(false);
  });

  it('rejects leading-dash nativeSessionId in AgentRunner buildInteractiveResumeCommand', () => {
    const dir = makeTempDir('pd-resume-guard-');
    const store = new SessionStore(dir);
    const runner = new AgentRunner(store);

    const makeSession = (engine: ChatSession['engine'], nativeSessionId: string): ChatSession => ({
      id: 's_1',
      title: 'Test',
      engine,
      cwd: dir,
      mode: 'plan',
      nativeSessionId,
      status: 'idle',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastSeq: 0,
    });

    for (const engine of ['codex', 'claude', 'agy'] as const) {
      expect(() =>
        runner.buildInteractiveResumeCommand(
          makeSession(engine, '--dangerously-bypass-approvals-and-sandbox'),
        ),
      ).toThrow(/Invalid nativeSessionId/);
    }
  });

  it('returns the latest tail window from SessionStore.getEvents when afterSeq === 0 exceeds limit', () => {
    const dataDir = makeTempDir('pd-events-tail-');
    const store = new SessionStore(dataDir);
    const session = store.createSession({ engine: 'shell', cwd: dataDir }, dataDir);
    const evPath = path.join(dataDir, 'events', `${session.id}.jsonl`);

    // Write 2,150 synthetic events directly to keep test fast
    const lines: string[] = [];
    for (let seq = 1; seq <= 2150; seq += 1) {
      lines.push(
        JSON.stringify({
          seq,
          sessionId: session.id,
          timestamp: '2026-12-08T00:00:00.000Z',
          payload: { type: 'text_delta', turnId: 't1', text: `msg-${seq}` },
        }),
      );
    }
    fs.writeFileSync(evPath, `${lines.join('\n')}\n`, 'utf8');

    // Initial full load (afterSeq === 0) must return the LATEST 2,000 events (151..2150)
    const latest = store.getEvents(session.id, 0);
    expect(latest).toHaveLength(2000);
    expect(latest[0]?.seq).toBe(151);
    expect(latest[latest.length - 1]?.seq).toBe(2150);

    // Incremental catch-up (afterSeq > 0) still paginates forward from afterSeq
    const page = store.getEvents(session.id, 100, 50);
    expect(page).toHaveLength(50);
    expect(page[0]?.seq).toBe(101);
    expect(page[page.length - 1]?.seq).toBe(150);
  });

  it('does not falsely fail extractJsonError/extractHerdrError on plain terminal output containing "error"', async () => {
    const screenText = [
      'const resp = { "error": "simulated log line" };',
      'AssertionError: expected "error" to be undefined',
      'Tests: 12 passed',
    ].join('\n');

    expect(extractJsonError(screenText)).toBeUndefined();
    expect(extractHerdrError(screenText, '', true)).toBeUndefined();

    // Real JSON error envelopes ARE extracted even on exit 0
    expect(
      extractJsonError(JSON.stringify({ error: { code: 'agent_blocked', message: 'Agent is blocked' } })),
    ).toBe('Agent is blocked');
    expect(extractHerdrError(JSON.stringify({ error: { code: 'agent_not_found' } }), '', true)).toBe(
      'agent_not_found',
    );

    // Non-zero exit falls back to stderr/stdout when not JSON
    expect(extractHerdrError('', 'socket refused', false)).toBe('socket refused');

    // End-to-end test against stubbed herdr binary for readHerdrAgentOutput & spawnHerdrAgent
    const binDir = makeTempDir('pd-fake-herdr-');
    const fakeHerdr = path.join(binDir, 'herdr');
    fs.writeFileSync(
      fakeHerdr,
      `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'agent' && args[1] === 'read') {
  process.stdout.write('line 1\\nconst obj = {"error": "harmless terminal text"};\\nline 3\\n');
  process.exit(0);
}
if (args[0] === 'agent' && args[1] === 'prompt') {
  process.stderr.write('agent ' + (args[2] || '') + ' is not an active named agent\\n');
  process.exit(1);
}
if (args[0] === 'pane' && args[1] === 'send-text') {
  process.stdout.write('sent:' + (args[3] || ''));
  process.exit(0);
}
if (args[0] === 'pane' && args[1] === 'send-keys') {
  process.exit(0);
}
if (args[0] === 'workspace' && args[1] === 'create') {
  process.stdout.write(JSON.stringify({
    result: { workspace: { workspace_id: 'w9' }, root_pane: { pane_id: 'w9:p1' } }
  }));
  process.exit(0);
}
if (args[0] === 'agent' && args[1] === 'start') {
  const mode = process.env.FAKE_HERDR_START_MODE || 'empty-fail';
  if (mode === 'empty-fail') {
    process.exit(1);
  }
  if (mode === 'json-err-exit0') {
    process.stdout.write(JSON.stringify({ error: { code: 'spawn_failed', message: 'binary missing' } }));
    process.exit(0);
  }
}
process.exit(1);
`,
      { mode: 0o755 },
    );

    const prevPath = process.env.PATH ?? '';
    const prevMode = process.env.FAKE_HERDR_START_MODE;
    process.env.PATH = `${binDir}${path.delimiter}${prevPath}`;
    try {
      const readRes = await readHerdrAgentOutput('w1:p1', 30, 'visible');
      expect(readRes.ok).toBe(true);
      expect(readRes.text).toContain('"error": "harmless terminal text"');

      // Leading-dash target rejected
      const badTarget = await readHerdrAgentOutput('-evil', 30, 'visible');
      expect(badTarget.ok).toBe(false);

      // spawnHerdrAgent fails when agent start exits non-zero with empty stdout/stderr
      process.env.FAKE_HERDR_START_MODE = 'empty-fail';
      const emptyFail = await spawnHerdrAgent({ kind: 'agy', cwd: binDir });
      expect(emptyFail.ok).toBe(false);
      expect(emptyFail.error).toBeTruthy();

      // spawnHerdrAgent fails when agent start returns JSON error envelope with exit 0
      process.env.FAKE_HERDR_START_MODE = 'json-err-exit0';
      const jsonErr = await spawnHerdrAgent({ kind: 'agy', cwd: binDir });
      expect(jsonErr.ok).toBe(false);
      expect(jsonErr.error).toContain('binary missing');

      // sendHerdrPrompt falls back to pane send-text + send-keys enter on non-named panes (e.g. zcode)
      const promptRes = await sendHerdrPrompt('w1G:p1', 'hello zcode');
      expect(promptRes.ok).toBe(true);
      expect(promptRes.output).toBe('sent:hello zcode');
    } finally {
      process.env.PATH = prevPath;
      if (prevMode === undefined) delete process.env.FAKE_HERDR_START_MODE;
      else process.env.FAKE_HERDR_START_MODE = prevMode;
    }
  });

  it('captures multiple subagent spawns/replies in a single AGY record and handles >128KB child tail lines', () => {
    const root = makeTempDir('pd-agy-multi-');
    const geminiDir = path.join(root, '.gemini');
    const brainRoot = path.join(geminiDir, 'antigravity-cli', 'brain');
    const roots = { geminiDir, claudeDirs: [], codexDirs: [] };
    const nowSec = Math.floor(Date.now() / 1000);

    const parentId = 'aaaa0000-0000-4000-8000-000000000001';
    const childA = 'bbbb1111-1111-4111-8111-111111111111';
    const childB = 'cccc2222-2222-4222-8222-222222222222';
    const childC = 'dddd3333-3333-4333-8333-333333333333';

    const writeTranscript = (id: string, records: unknown[], mtimeSec: number) => {
      const fp = path.join(brainRoot, id, '.system_generated', 'logs', 'transcript.jsonl');
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
      fs.utimesSync(fp, mtimeSec, mtimeSec);
    };

    // Parent record spawns 3 subagents in ONE GENERIC record, and receives 2 replies in ONE SYSTEM_MESSAGE
    writeTranscript(
      parentId,
      [
        { type: 'USER_INPUT', content: '<USER_REQUEST>Parallel run</USER_REQUEST>' },
        {
          type: 'GENERIC',
          content: [
            `Spawned 1: {"conversationId": "${childA}"}`,
            `Spawned 2: {"conversationId": "${childB}"}`,
            `Spawned 3: {"conversationId": "${childC}"}`,
          ].join('\n'),
        },
        {
          type: 'SYSTEM_MESSAGE',
          source: 'SYSTEM',
          content: [
            `[Message] timestamp=2026-12-08T20:01:00Z sender=${childA} content=done A`,
            `[Message] timestamp=2026-12-08T20:02:00Z sender=${childB} content=done B`,
          ].join('\n'),
        },
      ],
      nowSec - 20,
    );

    // childA and childB would look active on their own, so parent multi-match must mark BOTH done
    for (const doneChild of [childA, childB]) {
      writeTranscript(
        doneChild,
        [
          { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: `[Message] sender=${parentId} content=work` },
          { type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'read_file' }] },
        ],
        nowSec - 5,
      );
    }

    // childC is still running AND its final JSONL line is > 160 KB (larger than 128 KB initial tail window)
    writeTranscript(
      childC,
      [
        { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: `[Message] sender=${parentId} content=work C` },
        {
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: 'X'.repeat(160 * 1024),
          tool_calls: [{ name: 'run_checks', args: {} }],
        },
      ],
      nowSec - 2,
    );

    const active = detectActiveAgySubagents(parentId, { roots, nowMs: nowSec * 1000 });
    expect(active.activeCount).toBe(1);
    expect(active.activeTool).toBe('run_checks');
  });

  it('clones DEFAULT_SNIPPETS, preserves saved empty snippets [], guards N/A tempC, and updates UsageAnalytics machineName dynamically', () => {
    // 1. config.ts snippets cloning & empty array preservation
    const cfgDir = makeTempDir('pd-cfg-snip-');
    const dataDir = makeTempDir('pd-data-snip-');
    const prevCfg = process.env.POCKET_DECK_CONFIG_DIR;
    const prevData = process.env.POCKET_DECK_DATA_DIR;
    try {
      process.env.POCKET_DECK_CONFIG_DIR = cfgDir;
      process.env.POCKET_DECK_DATA_DIR = dataDir;

      const c1 = loadConfig({ defaultCwd: dataDir, allowedRoot: dataDir });
      expect(c1.snippets).not.toBe(DEFAULT_SNIPPETS);
      expect(c1.snippets.length).toBe(DEFAULT_SNIPPETS.length);
      c1.snippets = [];
      saveConfig(c1);

      const c2 = loadConfig({ defaultCwd: dataDir, allowedRoot: dataDir });
      expect(c2.snippets).toEqual([]);
      expect(DEFAULT_SNIPPETS.length).toBeGreaterThan(0);
    } finally {
      if (prevCfg === undefined) delete process.env.POCKET_DECK_CONFIG_DIR;
      else process.env.POCKET_DECK_CONFIG_DIR = prevCfg;
      if (prevData === undefined) delete process.env.POCKET_DECK_DATA_DIR;
      else process.env.POCKET_DECK_DATA_DIR = prevData;
    }

    // 2. parseNvidiaSmiOutput tempC NaN guard
    const gpuParsed = parseNvidiaSmiOutput('0, Virtual GPU, 15, 1024, 8192, [N/A]\n---PROCS---\n');
    expect(gpuParsed.gpus).toHaveLength(1);
    expect(gpuParsed.gpus[0]?.tempC).toBeUndefined();

    // 3. Dynamic machineName getter in UsageAnalyticsService
    const homeDir = makeTempDir('pd-usage-dyn-');
    let currentAlias = 'box-alpha';
    const svc = new UsageAnalyticsService({
      homeDir,
      dataDir,
      machineName: () => currentAlias,
      getFeedUrl: () => '',
    });
    expect(svc.scanLocal().speed.machineName).toBe('box-alpha');
    currentAlias = 'box-beta';
    expect(svc.scanLocal().speed.machineName).toBe('box-beta');
  });
});

describe('Daemon HTTP/WS P0 & P1 security hardening integration', () => {
  let tmpRoot = '';
  let configDir = '';
  let dataDir = '';
  let allowedRoot = '';
  let outsideDir = '';
  let handle: PocketDeckServerHandle;
  let baseUrl = '';
  let wsBaseUrl = '';
  const authToken = 'hardening-token-1234567890';
  const prevConfigDir = process.env.POCKET_DECK_CONFIG_DIR;
  const prevDataDir = process.env.POCKET_DECK_DATA_DIR;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-hardening-srv-'));
    configDir = path.join(tmpRoot, 'cfg');
    dataDir = path.join(tmpRoot, 'data');
    allowedRoot = path.join(tmpRoot, 'allowed');
    outsideDir = path.join(tmpRoot, 'outside');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(allowedRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    process.env.POCKET_DECK_CONFIG_DIR = configDir;
    process.env.POCKET_DECK_DATA_DIR = dataDir;

    const config: DaemonConfig = {
      host: '127.0.0.1',
      port: 0,
      authToken,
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

  async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${authToken}`);
    if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(`${baseUrl}${pathname}`, { ...init, headers });
  }

  it('handles JSON null, primitive, and array frames safely on /ws/terminal without crashing', async () => {
    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(`${wsBaseUrl}/ws/terminal?token=${encodeURIComponent(authToken)}`);
      socket.once('open', () => resolve(socket));
      socket.once('error', reject);
    });

    const messages: Array<{ type: string; message?: string }> = [];
    let pongResolve!: () => void;
    const pongPromise = new Promise<void>((r) => {
      pongResolve = r;
    });

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as { type: string; message?: string };
      messages.push(msg);
      if (msg.type === 'pong') pongResolve();
    });

    ws.send('null');
    ws.send('42');
    ws.send('[1, 2, 3]');
    ws.send(JSON.stringify({ type: 'ping' }));

    await pongPromise;
    ws.close();

    const errorMsgs = messages.filter((m) => m.type === 'error');
    expect(errorMsgs.length).toBeGreaterThanOrEqual(3);
    expect(messages.some((m) => m.type === 'pong')).toBe(true);
  });

  it('rejects PATCH /api/sessions/:id cwd: "" and blocks mass assignment of internal fields', async () => {
    const createRes = await api('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ engine: 'codex', title: 'Initial', cwd: allowedRoot }),
    });
    expect(createRes.status).toBe(201);
    const { session } = (await createRes.json()) as { session: ChatSession };

    // Empty cwd must be rejected with 400 (cannot bypass resolveWorkspaceCwd to process.cwd())
    const emptyCwdRes = await api(`/api/sessions/${session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ cwd: '' }),
    });
    expect(emptyCwdRes.status).toBe(400);

    const blankCwdRes = await api(`/api/sessions/${session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ cwd: '   ' }),
    });
    expect(blankCwdRes.status).toBe(400);

    // Mass assignment of status, nativeSessionId, lastPreview must be ignored
    const patchRes = await api(`/api/sessions/${session.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        title: 'Safe Title',
        status: 'running',
        nativeSessionId: '--dangerously-bypass-approvals-and-sandbox',
        lastPreview: 'injected preview',
      }),
    });
    expect(patchRes.status).toBe(200);
    const { session: updated } = (await patchRes.json()) as { session: ChatSession };
    expect(updated.title).toBe('Safe Title');
    expect(updated.cwd).toBe(allowedRoot);
    expect(updated.status).toBe('idle');
    expect(updated.nativeSessionId).toBeUndefined();
    expect(updated.lastPreview).toBeUndefined();

    // Re-validates existing.cwd against allowedRoot on POST /api/sessions/:id/prompt
    handle.store.updateSession(session.id, { cwd: outsideDir });
    const escapedPrompt = await api(`/api/sessions/${session.id}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(escapedPrompt.status).toBe(403);

    await api(`/api/sessions/${session.id}`, { method: 'DELETE' });
  });

  it('rejects relative attachment paths with 403 on both session prompt and herdr prompt', async () => {
    const createRes = await api('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ engine: 'shell', title: 'Att Test', cwd: allowedRoot }),
    });
    const { session } = (await createRes.json()) as { session: ChatSession };

    const relSessionAtt = await api(`/api/sessions/${session.id}/prompt`, {
      method: 'POST',
      body: JSON.stringify({
        text: 'check file',
        attachments: [{ name: 'rel.txt', path: 'relative/file.txt', mimeType: 'text/plain', sizeBytes: 10 }],
      }),
    });
    expect(relSessionAtt.status).toBe(403);

    const relHerdrAtt = await api('/api/herdr/agents/w1:p1/prompt', {
      method: 'POST',
      body: JSON.stringify({
        text: 'check file',
        attachments: [{ name: 'rel.txt', path: '../secret.txt', mimeType: 'text/plain', sizeBytes: 10 }],
      }),
    });
    expect(relHerdrAtt.status).toBe(403);

    await api(`/api/sessions/${session.id}`, { method: 'DELETE' });
  });

  it('safely deletes a running session over HTTP DELETE without crashing the daemon', async () => {
    const createRes = await api('/api/sessions', {
      method: 'POST',
      body: JSON.stringify({ engine: 'shell', title: 'Live Delete', cwd: allowedRoot }),
    });
    const { session } = (await createRes.json()) as { session: ChatSession };

    const promptRes = await api(`/api/sessions/${session.id}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ text: 'echo running; sleep 10' }),
    });
    expect(promptRes.status).toBe(200);

    const delRes = await api(`/api/sessions/${session.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);

    // Wait briefly for child process abort cleanup, then verify daemon is still healthy
    await new Promise((r) => setTimeout(r, 150));
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
  });

  it('returns 400 (never 500) on malformed JSON types in POST /api/upload and POST /api/snippets', async () => {
    const nullUpload = await api(`/api/upload?cwd=${encodeURIComponent(allowedRoot)}`, {
      method: 'POST',
      body: 'null',
    });
    expect(nullUpload.status).toBe(400);

    const badFilenameUpload = await api(`/api/upload?cwd=${encodeURIComponent(allowedRoot)}`, {
      method: 'POST',
      body: JSON.stringify({ filename: 123, base64: Buffer.from('hi').toString('base64') }),
    });
    expect(badFilenameUpload.status).toBe(400);

    const badSnippet = await api('/api/snippets', {
      method: 'POST',
      body: JSON.stringify({ name: 123, command: 'echo hi' }),
    });
    expect(badSnippet.status).toBe(400);

    const badSnippetCwd = await api('/api/snippets', {
      method: 'POST',
      body: JSON.stringify({ name: 'ok', command: 'echo hi', cwd: 999 }),
    });
    expect(badSnippetCwd.status).toBe(400);
  });
});

describe('Daemon disk-write debounce and Codex header cache optimizations', () => {
  it('debounces streaming sessions.json writes, recovers unflushed deltas from JSONL tail, and flushes cleanly', () => {
    const dataDir = makeTempDir('pd-debounce-');
    const store = new SessionStore(dataDir, { persistDebounceMs: 5000 });
    const session = store.createSession({ engine: 'claude', title: 'Stream Test', cwd: dataDir }, dataDir);
    store.appendEvent(session.id, { type: 'user_message', text: 'hello' });

    const sessionsFile = path.join(dataDir, 'sessions.json');
    const renameSpy = vi.spyOn(fs, 'renameSync');
    try {
      for (let i = 1; i <= 25; i += 1) {
        store.appendEvent(session.id, { type: 'text_delta', turnId: 't1', text: `chunk-${i}` });
      }
      // Streaming deltas must not rewrite sessions.json synchronously on every chunk
      expect(renameSpy).not.toHaveBeenCalled();

      // Raw sessions.json still holds seq=1 prior to flush
      const rawBeforeFlush = JSON.parse(fs.readFileSync(sessionsFile, 'utf8')) as ChatSession[];
      expect(rawBeforeFlush[0]?.lastSeq).toBe(1);

      // Simulating a hard crash before flush still recovers full seq & preview via JSONL tail
      const crashedRecovery = new SessionStore(dataDir);
      expect(crashedRecovery.getSession(session.id)?.lastSeq).toBe(26);
      expect(crashedRecovery.getSession(session.id)?.lastPreview).toBe('chunk-25');

      // Explicit flush persists the coalesced metadata in one atomic rename
      store.flush();
      expect(renameSpy).toHaveBeenCalledTimes(1);
      const rawAfterFlush = JSON.parse(fs.readFileSync(sessionsFile, 'utf8')) as ChatSession[];
      expect(rawAfterFlush[0]?.lastSeq).toBe(26);
      expect(rawAfterFlush[0]?.lastPreview).toBe('chunk-25');

      // Turn boundary persists immediately
      store.appendEvent(session.id, {
        type: 'turn_end',
        turnId: 't1',
        status: 'completed',
        exitCode: 0,
        durationMs: 120,
      });
      expect(renameSpy).toHaveBeenCalledTimes(2);
    } finally {
      renameSpy.mockRestore();
      store.flush();
    }
  });

  it('caches unchanged Codex session_meta headers across repeated scanLocal calls and invalidates on change', () => {
    const homeDir = makeTempDir('pd-codex-cache-home-');
    const dataDir = makeTempDir('pd-codex-cache-data-');
    const sessionsDir = path.join(homeDir, '.codex', 'sessions', '2026', '12', '08');
    fs.mkdirSync(sessionsDir, { recursive: true });
    const codexFile = path.join(sessionsDir, 'rollout-2026-12-08T10-00-00-test.jsonl');
    const baseLines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'codex-sess-alpha' } }),
      JSON.stringify({
        type: 'turn_context',
        timestamp: '2026-12-08T10:00:01Z',
        payload: { model: 'gpt-5-codex' },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-12-08T10:00:05Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 200,
              output_tokens: 300,
              reasoning_output_tokens: 0,
              total_tokens: 1300,
            },
          },
        },
      }),
    ];
    fs.writeFileSync(codexFile, `${baseLines.join('\n')}\n`, 'utf8');

    const svc = new UsageAnalyticsService({
      homeDir,
      dataDir,
      machineName: 'test-box',
      getFeedUrl: () => '',
    });

    const openSpy = vi.spyOn(fs, 'openSync');
    try {
      const first = svc.scanLocal();
      expect(first.rows.length).toBeGreaterThan(0);
      expect(openSpy).toHaveBeenCalledWith(codexFile, 'r');

      openSpy.mockClear();
      const second = svc.scanLocal();
      expect(second.rows).toEqual(first.rows);
      // Unchanged file must hit codexHeaderCache without re-opening the file
      expect(openSpy).not.toHaveBeenCalled();

      // Mutate file size/mtime -> cache must invalidate and re-read header
      fs.appendFileSync(codexFile, '\n', 'utf8');
      const now = new Date(Date.now() + 2000);
      fs.utimesSync(codexFile, now, now);

      svc.scanLocal();
      expect(openSpy).toHaveBeenCalledWith(codexFile, 'r');
    } finally {
      openSpy.mockRestore();
    }
  });
});

describe('Native CLI permissions store and security boundaries', () => {
  it('adds and removes AGY allow/deny rules atomically while preserving unrelated settings keys', () => {
    const homeDir = makeTempDir('pd-perm-home-');
    const allowedRoot = makeTempDir('pd-perm-root-');
    const agyDir = path.join(homeDir, '.gemini', 'antigravity-cli');
    fs.mkdirSync(agyDir, { recursive: true });
    const settingsPath = path.join(agyDir, 'settings.json');
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(
        {
          model: 'Gemini 4 Neon (XHigh)',
          toolPermission: 'always-proceed',
          notifications: { enabled: true },
          permissions: {
            allow: ['command(git status)'],
            deny: ['command(rm -rf)'],
            ask: ['command(git push)'],
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const initial = readCliPermissions({ engine: 'agy', allowedRoot, homeDir });
    expect(initial.allow).toEqual(['command(git status)']);
    expect(initial.deny).toEqual(['command(rm -rf)']);
    expect(initial.toolPermission).toBe('always-proceed');

    const added = mutateCliPermissionRule({
      action: 'add',
      engine: 'agy',
      kind: 'allow',
      rule: 'command(pytest)',
      allowedRoot,
      homeDir,
    });
    expect(added.changed).toBe(true);
    expect(added.allow).toEqual(['command(git status)', 'command(pytest)']);

    // Duplicate add is a clean no-op
    const dup = mutateCliPermissionRule({
      action: 'add',
      engine: 'agy',
      kind: 'allow',
      rule: 'command(pytest)',
      allowedRoot,
      homeDir,
    });
    expect(dup.changed).toBe(false);

    // Unrelated keys and permissions.ask must remain untouched on disk
    const persisted = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
    expect(persisted.model).toBe('Gemini 4 Neon (XHigh)');
    expect((persisted.permissions as Record<string, unknown>).ask).toEqual(['command(git push)']);

    const removed = mutateCliPermissionRule({
      action: 'remove',
      engine: 'agy',
      kind: 'deny',
      rule: 'command(rm -rf)',
      allowedRoot,
      homeDir,
    });
    expect(removed.changed).toBe(true);
    expect(removed.deny).toEqual([]);
  });

  it('enforces allowedRoot confinement for project-scoped Claude rules and rejects malformed rules/JSON', () => {
    const homeDir = makeTempDir('pd-perm-claude-home-');
    const allowedRoot = makeTempDir('pd-perm-claude-root-');
    const outsideDir = makeTempDir('pd-perm-claude-outside-');
    const projectDir = path.join(allowedRoot, 'demo-repo');
    fs.mkdirSync(projectDir, { recursive: true });

    const created = mutateCliPermissionRule({
      action: 'add',
      engine: 'claude',
      scope: 'project',
      cwd: projectDir,
      kind: 'allow',
      rule: 'Bash(pnpm test*)',
      allowedRoot,
      homeDir,
    });
    expect(created.scope).toBe('project');
    expect(created.filePath).toBe('.claude/settings.local.json');
    expect(created.allow).toEqual(['Bash(pnpm test*)']);
    expect(fs.existsSync(path.join(projectDir, '.claude', 'settings.local.json'))).toBe(true);

    // Outside allowedRoot must fail closed with 403
    expect(() =>
      readCliPermissions({
        engine: 'claude',
        scope: 'project',
        cwd: outsideDir,
        allowedRoot,
        homeDir,
      }),
    ).toThrow(/outside allowed root/i);

    // Control characters & unsupported engines must be rejected
    expect(() =>
      mutateCliPermissionRule({
        action: 'add',
        engine: 'agy',
        kind: 'allow',
        rule: 'command(foo)\nrm -rf /',
        allowedRoot,
        homeDir,
      }),
    ).toThrow(/control characters/i);
    expect(() => readCliPermissions({ engine: 'shell', allowedRoot, homeDir })).toThrow(
      /Unsupported permissions engine/i,
    );

    // Codex rules (~/.codex/rules/default.rules) parse, add/remove, and preserve comments
    const codexRulesPath = path.join(homeDir, '.codex', 'rules', 'default.rules');
    fs.mkdirSync(path.dirname(codexRulesPath), { recursive: true });
    fs.writeFileSync(
      codexRulesPath,
      '# Keep comment\nprefix_rule(pattern=["curl"], decision="allow")\n',
      'utf8',
    );
    const codexInitial = readCliPermissions({ engine: 'codex', allowedRoot, homeDir });
    expect(codexInitial.allow).toEqual(['curl']);
    const codexAdded = mutateCliPermissionRule({
      action: 'add',
      engine: 'codex',
      kind: 'allow',
      rule: 'git status',
      allowedRoot,
      homeDir,
    });
    expect(codexAdded.allow).toEqual(['curl', 'git status']);
    const codexDenied = mutateCliPermissionRule({
      action: 'add',
      engine: 'codex',
      kind: 'deny',
      rule: 'rm -rf',
      allowedRoot,
      homeDir,
    });
    expect(codexDenied.deny).toEqual(['rm -rf']);
    const codexRemoved = mutateCliPermissionRule({
      action: 'remove',
      engine: 'codex',
      kind: 'allow',
      rule: 'curl',
      allowedRoot,
      homeDir,
    });
    expect(codexRemoved.allow).toEqual(['git status']);
    const codexRulesRaw = fs.readFileSync(codexRulesPath, 'utf8');
    expect(codexRulesRaw).toContain('# Keep comment');
    expect(codexRulesRaw).toContain('prefix_rule(pattern=["git","status"], decision="allow")');
    expect(codexRulesRaw).toContain('prefix_rule(pattern=["rm","-rf"], decision="forbidden")');

    // Malformed existing settings.json must refuse to overwrite
    const badPath = path.join(homeDir, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(badPath), { recursive: true });
    fs.writeFileSync(badPath, '{not-valid-json', 'utf8');
    expect(() =>
      mutateCliPermissionRule({
        action: 'add',
        engine: 'claude',
        scope: 'global',
        kind: 'allow',
        rule: 'Read',
        allowedRoot,
        homeDir,
      }),
    ).toThrow(/invalid JSON/i);
    expect(fs.readFileSync(badPath, 'utf8')).toBe('{not-valid-json');
  });

  it('serves GET/POST/DELETE /api/cli-permissions over HTTP with Bearer auth', async () => {
    const homeDir = makeTempDir('pd-perm-http-home-');
    const dataDir = makeTempDir('pd-perm-http-data-');
    const allowedRoot = makeTempDir('pd-perm-http-root-');
    const token = 'perm-test-token-123456';
    const cfg: DaemonConfig = {
      host: '127.0.0.1',
      port: 0,
      authToken: token,
      defaultCwd: allowedRoot,
      allowedRoot,
      dataDir,
      notify: { ...DEFAULT_NOTIFY },
      snippets: [...DEFAULT_SNIPPETS],
      usage: { ...DEFAULT_USAGE },
    };
    const handle = createPocketDeckServer(cfg, { usageHomeDir: homeDir });
    const { port } = await handle.start();
    const base = `http://127.0.0.1:${port}`;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    try {
      const addRes = await fetch(`${base}/api/cli-permissions/rule`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ engine: 'agy', kind: 'allow', rule: 'command(agent-check)' }),
      });
      expect(addRes.status).toBe(200);
      const addedBody = (await addRes.json()) as { allow: string[]; changed: boolean };
      expect(addedBody.changed).toBe(true);
      expect(addedBody.allow).toContain('command(agent-check)');

      const getRes = await fetch(`${base}/api/cli-permissions?engine=agy`, { headers });
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as { allow: string[] };
      expect(getBody.allow).toEqual(['command(agent-check)']);

      const delRes = await fetch(`${base}/api/cli-permissions/rule`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ engine: 'agy', kind: 'allow', rule: 'command(agent-check)' }),
      });
      expect(delRes.status).toBe(200);
      const delBody = (await delRes.json()) as { allow: string[]; changed: boolean };
      expect(delBody.changed).toBe(true);
      expect(delBody.allow).toEqual([]);
    } finally {
      await handle.close();
    }
  });
});
