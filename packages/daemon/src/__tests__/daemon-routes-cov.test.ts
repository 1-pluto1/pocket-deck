import { ChildProcess, type ExecFileException } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { QuickChatStreamEvent } from '@pocket-deck/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const routeMocks = vi.hoisted(() => ({
  getHerdrStatus: vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>().mockResolvedValue({
    available: true,
    running: true,
    sessions: [],
    workspaces: [],
    agents: [],
    panes: [],
  }),
  readNativeTranscriptEvents: vi.fn<(...args: unknown[]) => Promise<unknown[]>>().mockResolvedValue([]),
  resolveCanonicalAgySession: vi.fn<(id: string) => { sessionId: string }>((id) => ({ sessionId: id })),
  resolveCanonicalClaudeSession: vi.fn<(id: string) => { sessionId: string }>((id) => ({ sessionId: id })),
  resolveCanonicalCodexSession: vi.fn<(id: string) => { sessionId: string }>((id) => ({ sessionId: id })),
  resolveHerdrZcodeSessionId: vi.fn<(...args: unknown[]) => Promise<string | null>>().mockResolvedValue(null),
  sendHerdrPrompt: vi
    .fn<(...args: unknown[]) => Promise<Record<string, unknown>>>()
    .mockResolvedValue({ ok: true }),
  sendHerdrKeys: vi
    .fn<(...args: unknown[]) => Promise<Record<string, unknown>>>()
    .mockResolvedValue({ ok: true }),
  readHerdrAgentOutput: vi
    .fn<(...args: unknown[]) => Promise<Record<string, unknown>>>()
    .mockResolvedValue({ ok: true, text: 'screen' }),
  spawnHerdrAgent: vi
    .fn<(...args: unknown[]) => Promise<Record<string, unknown>>>()
    .mockResolvedValue({ ok: true, paneId: 'p1' }),
  spawnHerdrShell: vi
    .fn<(...args: unknown[]) => Promise<Record<string, unknown>>>()
    .mockResolvedValue({ ok: true, paneId: 's1' }),
  closeHerdrPane: vi
    .fn<(...args: unknown[]) => Promise<Record<string, unknown>>>()
    .mockResolvedValue({ ok: true }),
  discoverNativeSessions: vi.fn<(...args: unknown[]) => Promise<unknown[]>>().mockResolvedValue([]),
  handoffToTmux: vi
    .fn<(...args: unknown[]) => Promise<Record<string, unknown>>>()
    .mockResolvedValue({ ok: true, tmuxSession: 'pd-1' }),
  getTmuxSessions: vi.fn<() => Promise<unknown[]>>().mockResolvedValue([{ name: 'main' }]),
  getRemoteSshGpuStatus: vi
    .fn<(...args: unknown[]) => Promise<Record<string, unknown>>>()
    .mockResolvedValue({ ok: true, gpus: [] }),
  dispatchNotification: vi
    .fn<(...args: unknown[]) => Promise<Array<{ channel: string; ok: boolean }>>>()
    .mockResolvedValue([{ channel: 'ntfy', ok: true }]),
  readCliPermissions: vi
    .fn<(...args: unknown[]) => Record<string, unknown>>()
    .mockReturnValue({ engine: 'claude', rules: [] }),
  mutateCliPermissionRule: vi
    .fn<(...args: unknown[]) => Record<string, unknown>>()
    .mockReturnValue({ ok: true }),
  failExecFileNoStdio: false,
  emptyRawFilename: false,
}));

vi.mock('../files.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../files.js')>();
  return {
    ...actual,
    resolveRawFile: async (...args: Parameters<typeof actual.resolveRawFile>) => {
      if (routeMocks.emptyRawFilename) {
        return {
          fullPath: path.join(args[0], 'note.txt'),
          filename: '',
          mimeType: 'text/plain',
          sizeBytes: 5,
        };
      }
      return actual.resolveRawFile(...args);
    },
  };
});

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: ((...args: unknown[]) => {
      if (routeMocks.failExecFileNoStdio) {
        const cb = args[args.length - 1] as (err: ExecFileException | null) => void;
        const err = new Error('no stdio boom') as ExecFileException;
        err.code = 'ENOENT';
        cb(err);
        return {} as ChildProcess;
      }
      return (actual.execFile as unknown as (...a: unknown[]) => unknown)(...args);
    }) as typeof actual.execFile,
  };
});

vi.mock('../adapters/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../adapters/index.js')>();
  return {
    ...actual,
    getHerdrStatus: routeMocks.getHerdrStatus,
    readNativeTranscriptEvents: routeMocks.readNativeTranscriptEvents,
    resolveCanonicalAgySession: routeMocks.resolveCanonicalAgySession,
    resolveCanonicalClaudeSession: routeMocks.resolveCanonicalClaudeSession,
    resolveCanonicalCodexSession: routeMocks.resolveCanonicalCodexSession,
    resolveHerdrZcodeSessionId: routeMocks.resolveHerdrZcodeSessionId,
    sendHerdrPrompt: routeMocks.sendHerdrPrompt,
    sendHerdrKeys: routeMocks.sendHerdrKeys,
    readHerdrAgentOutput: routeMocks.readHerdrAgentOutput,
    spawnHerdrAgent: routeMocks.spawnHerdrAgent,
    spawnHerdrShell: routeMocks.spawnHerdrShell,
    closeHerdrPane: routeMocks.closeHerdrPane,
    discoverNativeSessions: routeMocks.discoverNativeSessions,
  };
});

vi.mock('../terminal.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../terminal.js')>();
  return {
    ...actual,
    handoffToTmux: routeMocks.handoffToTmux,
  };
});

vi.mock('../system.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../system.js')>();
  return {
    ...actual,
    getTmuxSessions: routeMocks.getTmuxSessions,
    getRemoteSshGpuStatus: routeMocks.getRemoteSshGpuStatus,
  };
});

vi.mock('../notify.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../notify.js')>();
  return {
    ...actual,
    dispatchNotification: routeMocks.dispatchNotification,
  };
});

vi.mock('../permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../permissions.js')>();
  return {
    ...actual,
    readCliPermissions: routeMocks.readCliPermissions,
    mutateCliPermissionRule: routeMocks.mutateCliPermissionRule,
  };
});

import type http from 'node:http';
import { type DaemonConfig, DEFAULT_NOTIFY, DEFAULT_SNIPPETS, DEFAULT_USAGE } from '../config.js';
import type { ApiRouteContext } from '../server/routes/context.js';
import { buildQuickChatSpawnSpec, handleQuickChatRoutes } from '../server/routes/quick-chat.js';
import { createPocketDeckServer, type PocketDeckServerHandle } from '../server.js';

function parseSse(raw: string): QuickChatStreamEvent[] {
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5).trim()) as QuickChatStreamEvent);
}

describe('daemon routes full coverage', () => {
  const authToken = 'routes-cov-token-0123456789';
  const origPath = process.env.PATH ?? '';
  let tmpRoot = '';
  let binDir = '';
  let workspace = '';
  let outsideFile = '';
  let insideFile = '';
  let baseUrl = '';
  let config: DaemonConfig;
  let handle: PocketDeckServerHandle;

  const authHeaders = () => ({
    Authorization: `Bearer ${config.authToken}`,
    'Content-Type': 'application/json',
  });

  const prevConfigDir = process.env.POCKET_DECK_CONFIG_DIR;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-routes-cov-'));
    const configDir = path.join(tmpRoot, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    process.env.POCKET_DECK_CONFIG_DIR = configDir;
    binDir = path.join(tmpRoot, 'bin');
    const dataDir = path.join(tmpRoot, 'data');
    workspace = path.join(tmpRoot, 'workspace');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
    insideFile = path.join(workspace, 'note.txt');
    outsideFile = path.join(tmpRoot, 'outside.txt');
    fs.writeFileSync(insideFile, 'hello workspace');
    fs.writeFileSync(outsideFile, 'secret outside');

    config = {
      host: '127.0.0.1',
      port: 0,
      authToken,
      defaultCwd: workspace,
      allowedRoot: workspace,
      dataDir,
      notify: { ...DEFAULT_NOTIFY },
      usage: { ...DEFAULT_USAGE },
      snippets: DEFAULT_SNIPPETS.map((s) => ({ ...s })),
    };

    handle = createPocketDeckServer(config, { usageHomeDir: tmpRoot });
    const { port } = await handle.start();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PATH = origPath;
    config.authToken = authToken;
    routeMocks.getHerdrStatus.mockResolvedValue({
      available: true,
      running: true,
      sessions: [],
      workspaces: [],
      agents: [],
      panes: [],
    });
    routeMocks.readNativeTranscriptEvents.mockResolvedValue([]);
    routeMocks.resolveCanonicalAgySession.mockImplementation((id) => ({ sessionId: id }));
    routeMocks.resolveCanonicalClaudeSession.mockImplementation((id) => ({ sessionId: id }));
    routeMocks.resolveCanonicalCodexSession.mockImplementation((id) => ({ sessionId: id }));
    routeMocks.resolveHerdrZcodeSessionId.mockResolvedValue(null);
    routeMocks.sendHerdrPrompt.mockResolvedValue({ ok: true });
    routeMocks.sendHerdrKeys.mockResolvedValue({ ok: true });
    routeMocks.readHerdrAgentOutput.mockResolvedValue({ ok: true, text: 'screen' });
    routeMocks.spawnHerdrAgent.mockResolvedValue({ ok: true, paneId: 'p1' });
    routeMocks.spawnHerdrShell.mockResolvedValue({ ok: true, paneId: 's1' });
    routeMocks.closeHerdrPane.mockResolvedValue({ ok: true });
    routeMocks.discoverNativeSessions.mockResolvedValue([]);
    routeMocks.handoffToTmux.mockResolvedValue({ ok: true, tmuxSession: 'pd-1' });
    routeMocks.getTmuxSessions.mockResolvedValue([{ name: 'main' }]);
    routeMocks.getRemoteSshGpuStatus.mockResolvedValue({ ok: true, gpus: [] });
    routeMocks.dispatchNotification.mockResolvedValue([{ channel: 'ntfy', ok: true }]);
    routeMocks.readCliPermissions.mockReturnValue({ engine: 'claude', rules: [] });
    routeMocks.mutateCliPermissionRule.mockReturnValue({ ok: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    process.env.PATH = origPath;
  });

  afterAll(async () => {
    await handle.close();
    if (prevConfigDir === undefined) delete process.env.POCKET_DECK_CONFIG_DIR;
    else process.env.POCKET_DECK_CONFIG_DIR = prevConfigDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('covers routes/herdr.ts including engine aliases, transcript paging, prompts, keys, screen, spawn, and close', async () => {
    // status
    const st = await fetch(`${baseUrl}/api/herdr/status?fresh=1`, { headers: authHeaders() });
    expect(st.status).toBe(200);
    expect(routeMocks.getHerdrStatus).toHaveBeenCalledWith(true);

    // invalid target
    expect(
      (await fetch(`${baseUrl}/api/herdr/agents/-bad/transcript`, { headers: authHeaders() })).status,
    ).toBe(400);

    // transcript lookup from getHerdrStatus + aliases (claude-code, codex-cli, antigravity, oh-my-pi, zcode, unknown)
    routeMocks.getHerdrStatus.mockResolvedValueOnce({
      available: true,
      running: true,
      agents: [
        {
          paneId: 'other',
          agentName: 'named-t',
          terminalId: 'term-t',
          agent: 'Claude',
          nativeSessionId: 'c1',
          cwd: workspace,
          agentStatus: 'idle',
        },
      ],
    });
    expect(
      (await fetch(`${baseUrl}/api/herdr/agents/term-t/transcript`, { headers: authHeaders() })).status,
    ).toBe(200);
    expect(routeMocks.readNativeTranscriptEvents).toHaveBeenCalledWith('claude', 'c1', 0);

    routeMocks.getHerdrStatus.mockResolvedValueOnce({
      available: true,
      running: true,
      agents: [{ paneId: 'p1', agent: 'Claude', nativeSessionId: 'c1', cwd: workspace, agentStatus: 'idle' }],
    });
    expect(
      (await fetch(`${baseUrl}/api/herdr/agents/p1/transcript`, { headers: authHeaders() })).status,
    ).toBe(200);
    expect(routeMocks.readNativeTranscriptEvents).toHaveBeenCalledWith('claude', 'c1', 0);

    for (const [raw, expected] of [
      ['Claude', 'claude'],
      ['claude-code', 'claude'],
      ['codex_cli', 'codex'],
      ['antigravity_cli', 'agy'],
      ['oh-my-pi', 'omp'],
      ['mystery', 'agy'],
    ] as const) {
      await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=${raw}&nativeSessionId=sid1&afterSeq=3`, {
        headers: authHeaders(),
      });
      expect(routeMocks.readNativeTranscriptEvents).toHaveBeenLastCalledWith(expected, 'sid1', 3);
    }
    await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=codex&nativeSessionId=sid1&afterSeq=-1`, {
      headers: authHeaders(),
    });
    expect(routeMocks.readNativeTranscriptEvents).toHaveBeenLastCalledWith('codex', 'sid1', 0);

    // canonical subagent -> parent resolution for Claude and Codex
    routeMocks.resolveCanonicalClaudeSession.mockReturnValueOnce({ sessionId: 'claude-parent-1' });
    await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=claude&nativeSessionId=claude-sub-1`, {
      headers: authHeaders(),
    });
    expect(routeMocks.resolveCanonicalClaudeSession).toHaveBeenCalledWith('claude-sub-1');
    expect(routeMocks.readNativeTranscriptEvents).toHaveBeenLastCalledWith('claude', 'claude-parent-1', 0);

    routeMocks.resolveCanonicalCodexSession.mockReturnValueOnce({ sessionId: 'codex-parent-1' });
    await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=codex&nativeSessionId=codex-sub-1`, {
      headers: authHeaders(),
    });
    expect(routeMocks.resolveCanonicalCodexSession).toHaveBeenCalledWith('codex-sub-1');
    expect(routeMocks.readNativeTranscriptEvents).toHaveBeenLastCalledWith('codex', 'codex-parent-1', 0);

    // zcode resolving nativeSessionId
    routeMocks.resolveHerdrZcodeSessionId.mockResolvedValueOnce('zc-123');
    await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=zcode`, { headers: authHeaders() });
    expect(routeMocks.readNativeTranscriptEvents).toHaveBeenLastCalledWith('zcode', 'zc-123', 0);

    routeMocks.resolveHerdrZcodeSessionId.mockResolvedValueOnce(null);
    const zEmpty = await (
      await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=zcode`, { headers: authHeaders() })
    ).json();
    expect(zEmpty.events).toEqual([]);

    // transcript pagination: pool <= limit, snap to user_message, snap to turn_start (with & without preceding user_message), no snap point
    const makeEv = (seq: number, type: string) => ({ seq, payload: { type } });
    routeMocks.readNativeTranscriptEvents.mockResolvedValueOnce([
      makeEv(1, 'user_message'),
      makeEv(2, 'text'),
    ]);
    const nonTrunc = await (
      await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=claude&nativeSessionId=s1&limit=20`, {
        headers: authHeaders(),
      })
    ).json();
    expect(nonTrunc.truncated).toBe(false);

    // snap to user_message (with undefined seq to cover ?? 0)
    const userSnapEvents = [
      ...Array.from({ length: 15 }, (_, i) => makeEv(i + 1, 'text')),
      { payload: { type: 'user_message' } },
      ...Array.from({ length: 24 }, (_, i) => makeEv(i + 17, 'text')),
    ];
    routeMocks.readNativeTranscriptEvents.mockResolvedValueOnce(userSnapEvents);
    const userSnap = await (
      await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=claude&nativeSessionId=s1&limit=20`, {
        headers: authHeaders(),
      })
    ).json();
    expect(userSnap.truncated).toBe(true);
    expect(userSnap.earliestSeq).toBe(0);

    // snap to turn_start preceded by user_message
    const turnWithUser = [
      ...Array.from({ length: 10 }, (_, i) => makeEv(i + 1, 'text')),
      makeEv(11, 'user_message'),
      makeEv(12, 'turn_start'),
      ...Array.from({ length: 25 }, (_, i) => makeEv(i + 13, 'text')),
    ];
    routeMocks.readNativeTranscriptEvents.mockResolvedValueOnce(turnWithUser);
    const turnSnap1 = await (
      await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=claude&nativeSessionId=s1&limit=20`, {
        headers: authHeaders(),
      })
    ).json();
    expect(turnSnap1.earliestSeq).toBe(11);

    // snap to turn_start NOT preceded by user_message
    const turnSolo = [
      ...Array.from({ length: 10 }, (_, i) => makeEv(i + 1, 'text')),
      makeEv(11, 'tool_call'),
      makeEv(12, 'turn_start'),
      ...Array.from({ length: 25 }, (_, i) => makeEv(i + 13, 'text')),
    ];
    routeMocks.readNativeTranscriptEvents.mockResolvedValueOnce(turnSolo);
    const turnSnap2 = await (
      await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=codex&nativeSessionId=s1&limit=20`, {
        headers: authHeaders(),
      })
    ).json();
    expect(turnSnap2.earliestSeq).toBe(12);

    // beforeSeq without explicit limit (defaults to 250) & no snap point
    const noSnap = Array.from({ length: 30 }, (_, i) => makeEv(i + 1, 'text'));
    routeMocks.readNativeTranscriptEvents.mockResolvedValueOnce(noSnap);
    const beforeRes = await (
      await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=codex&nativeSessionId=s1&beforeSeq=25`, {
        headers: authHeaders(),
      })
    ).json();
    expect(beforeRes.events).toHaveLength(24);

    // Empty pool case
    routeMocks.readNativeTranscriptEvents.mockResolvedValueOnce([]);
    const emptyPool = await (
      await fetch(`${baseUrl}/api/herdr/agents/p1/transcript?engine=codex&nativeSessionId=s1&limit=20`, {
        headers: authHeaders(),
      })
    ).json();
    expect(emptyPool.earliestSeq).toBe(0);

    // prompt validation & attachments
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/p1/prompt`, {
          method: 'POST',
          headers: authHeaders(),
          body: '{}',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/p1/prompt`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ attachments: [{ name: 'bad' }] }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/p1/prompt`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ attachments: [{ name: 'x', path: outsideFile }] }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/p1/prompt`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ text: 'check', attachments: [{ name: 'note.txt', path: insideFile }] }),
        })
      ).status,
    ).toBe(200);
    expect(routeMocks.sendHerdrPrompt).toHaveBeenLastCalledWith('p1', expect.stringContaining(insideFile));
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/p1/prompt`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ text: 'only text' }),
        })
      ).status,
    ).toBe(200);

    // keys
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/p1/keys`, {
          method: 'POST',
          headers: authHeaders(),
          body: '{"keys":[]}',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/p1/keys`, {
          method: 'POST',
          headers: authHeaders(),
          body: '{"keys":["Enter"]}',
        })
      ).status,
    ).toBe(200);

    // screen
    routeMocks.getHerdrStatus.mockResolvedValueOnce({
      available: true,
      running: true,
      agents: [{ paneId: 'p9', agentName: 'named', terminalId: 't1', agentStatus: 'working' }],
    });
    const scr = await (
      await fetch(`${baseUrl}/api/herdr/agents/named/screen?lines=abc&source=recent`, {
        headers: authHeaders(),
      })
    ).json();
    expect(scr.status).toBe('working');
    await fetch(`${baseUrl}/api/herdr/agents/p9/screen?lines=500`, { headers: authHeaders() });
    expect(routeMocks.readHerdrAgentOutput).toHaveBeenLastCalledWith('p9', 200, 'visible');
    routeMocks.getHerdrStatus.mockResolvedValueOnce({
      available: true,
      running: true,
      agents: [{ paneId: 'other', agentName: 'other', terminalId: 'term-s', agentStatus: 'done' }],
    });
    const scrTerm = await (
      await fetch(`${baseUrl}/api/herdr/agents/term-s/screen`, { headers: authHeaders() })
    ).json();
    expect(scrTerm.status).toBe('done');

    // spawn agent/shell & close pane (201/200 and 500)
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/spawn`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ kind: 'invalid' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/spawn`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ kind: 'claude', label: 'L1', name: 'N1', cwd: workspace }),
        })
      ).status,
    ).toBe(201);
    routeMocks.spawnHerdrAgent.mockResolvedValueOnce({ ok: false, error: 'fail' });
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/agents/spawn`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ kind: 'codex' }),
        })
      ).status,
    ).toBe(500);

    expect(
      (
        await fetch(`${baseUrl}/api/herdr/shells/spawn`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ label: 'sh' }),
        })
      ).status,
    ).toBe(201);
    routeMocks.spawnHerdrShell.mockResolvedValueOnce({ ok: false });
    expect(
      (
        await fetch(`${baseUrl}/api/herdr/shells/spawn`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ cwd: workspace }),
        })
      ).status,
    ).toBe(500);

    expect(
      (await fetch(`${baseUrl}/api/herdr/panes/p1/close`, { method: 'POST', headers: authHeaders() })).status,
    ).toBe(200);
    routeMocks.closeHerdrPane.mockResolvedValueOnce({ ok: false });
    expect(
      (await fetch(`${baseUrl}/api/herdr/panes/p1/close`, { method: 'POST', headers: authHeaders() })).status,
    ).toBe(500);
  });

  it('covers routes/sessions.ts across create, patch, delete, events, prompt, abort, handoff-tmux, and native import', async () => {
    // create validation
    for (const bad of [
      { engine: 'invalid' },
      { engine: 'claude', title: 1 },
      { engine: 'claude', cwd: 1 },
      { engine: 'claude', mode: 'bad' },
      { engine: 'claude', model: 1 },
      { engine: 'claude', nativeSessionId: 1 },
      { engine: 'claude', nativeSessionId: '-flag' },
    ]) {
      expect(
        (
          await fetch(`${baseUrl}/api/sessions`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify(bad),
          })
        ).status,
      ).toBe(400);
    }

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        engine: 'claude',
        title: 'My Claude',
        cwd: '',
        mode: 'plan',
        model: 'sonnet',
        nativeSessionId: 'cid-1',
      }),
    });
    expect(createRes.status).toBe(201);
    const { session } = await createRes.json();

    // PATCH validation & success & 404
    expect(
      (
        await fetch(`${baseUrl}/api/sessions/missing`, {
          method: 'PATCH',
          headers: authHeaders(),
          body: '{}',
        })
      ).status,
    ).toBe(404);
    for (const bad of [{ title: 1 }, { cwd: 1 }, { cwd: '' }, { mode: 'nope' }, { model: 1 }]) {
      expect(
        (
          await fetch(`${baseUrl}/api/sessions/${session.id}`, {
            method: 'PATCH',
            headers: authHeaders(),
            body: JSON.stringify(bad),
          })
        ).status,
      ).toBe(400);
    }
    expect(
      (
        await fetch(`${baseUrl}/api/sessions/${session.id}`, {
          method: 'PATCH',
          headers: authHeaders(),
          body: JSON.stringify({ title: 'Updated', cwd: workspace, mode: 'auto', model: 'opus' }),
        })
      ).status,
    ).toBe(200);
    vi.spyOn(handle.store, 'updateSession').mockReturnValueOnce(undefined);
    expect(
      (
        await fetch(`${baseUrl}/api/sessions/${session.id}`, {
          method: 'PATCH',
          headers: authHeaders(),
          body: JSON.stringify({ title: 'Ghost' }),
        })
      ).status,
    ).toBe(404);

    // events
    expect((await fetch(`${baseUrl}/api/sessions/missing/events`, { headers: authHeaders() })).status).toBe(
      404,
    );
    expect(
      (await fetch(`${baseUrl}/api/sessions/${session.id}/events`, { headers: authHeaders() })).status,
    ).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/sessions/${session.id}/events?afterSeq=-2`, { headers: authHeaders() }))
        .status,
    ).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/sessions/${session.id}/events?afterSeq=1`, { headers: authHeaders() }))
        .status,
    ).toBe(200);

    // prompt validation & success & 409
    expect(
      (
        await fetch(`${baseUrl}/api/sessions/missing/prompt`, {
          method: 'POST',
          headers: authHeaders(),
          body: '{"text":"hi"}',
        })
      ).status,
    ).toBe(404);
    for (const bad of [
      {},
      { attachments: [{ name: 'a' }] },
      { attachments: [{ name: 'a', path: outsideFile }] },
      { text: 'hi', mode: 'bad' },
      { text: 'hi', model: 123 },
    ]) {
      expect(
        (
          await fetch(`${baseUrl}/api/sessions/${session.id}/prompt`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify(bad),
          })
        ).status,
      ).toBe(
        (bad as { attachments?: Array<{ path?: string }> }).attachments?.[0]?.path === outsideFile
          ? 403
          : 400,
      );
    }
    vi.spyOn(handle.runner, 'isRunning').mockReturnValueOnce(true);
    expect(
      (
        await fetch(`${baseUrl}/api/sessions/${session.id}/prompt`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ text: 'hi' }),
        })
      ).status,
    ).toBe(409);

    vi.spyOn(handle.runner, 'runPrompt').mockResolvedValueOnce({ turnId: 't1' });
    const origGetSession = handle.store.getSession.bind(handle.store);
    let getCalls = 0;
    const gsSpy = vi.spyOn(handle.store, 'getSession').mockImplementation((id) => {
      getCalls += 1;
      if (getCalls === 2) return undefined;
      return origGetSession(id);
    });
    expect(
      (
        await fetch(`${baseUrl}/api/sessions/${session.id}/prompt`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ text: 'hi', attachments: [{ name: 'note.txt', path: insideFile }] }),
        })
      ).status,
    ).toBe(200);
    gsSpy.mockRestore();

    // abort
    expect(
      (await fetch(`${baseUrl}/api/sessions/missing/abort`, { method: 'POST', headers: authHeaders() }))
        .status,
    ).toBe(404);
    expect(
      (await fetch(`${baseUrl}/api/sessions/${session.id}/abort`, { method: 'POST', headers: authHeaders() }))
        .status,
    ).toBe(200);

    // handoff-tmux
    expect(
      (
        await fetch(`${baseUrl}/api/sessions/missing/handoff-tmux`, {
          method: 'POST',
          headers: authHeaders(),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/sessions/${session.id}/handoff-tmux`, {
          method: 'POST',
          headers: authHeaders(),
        })
      ).status,
    ).toBe(200);
    const badNatSession = handle.store.createSession({ engine: 'codex', nativeSessionId: '-bad' }, workspace);
    expect(
      (
        await fetch(`${baseUrl}/api/sessions/${badNatSession.id}/handoff-tmux`, {
          method: 'POST',
          headers: authHeaders(),
        })
      ).status,
    ).toBe(400);

    // delete (running, missing, deleteSession returns false)
    expect(
      (await fetch(`${baseUrl}/api/sessions/missing`, { method: 'DELETE', headers: authHeaders() })).status,
    ).toBe(404);
    vi.spyOn(handle.runner, 'isRunning').mockReturnValueOnce(true);
    const abortSpy = vi.spyOn(handle.runner, 'abort').mockReturnValueOnce(true);
    vi.spyOn(handle.store, 'deleteSession').mockReturnValueOnce(false);
    expect(
      (await fetch(`${baseUrl}/api/sessions/${session.id}`, { method: 'DELETE', headers: authHeaders() }))
        .status,
    ).toBe(404);
    expect(abortSpy).toHaveBeenCalledWith(session.id);

    // native-sessions list & import
    expect((await fetch(`${baseUrl}/api/native-sessions`, { headers: authHeaders() })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/native-sessions?limit=abc`, { headers: authHeaders() })).status).toBe(
      200,
    );
    expect((await fetch(`${baseUrl}/api/native-sessions?limit=500`, { headers: authHeaders() })).status).toBe(
      200,
    );
    expect(
      (
        await fetch(`${baseUrl}/api/native-sessions/import`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ engine: 'opencode', nativeSessionId: 'x' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/native-sessions/import`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ engine: 'claude', nativeSessionId: 123 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/native-sessions/import`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ engine: 'claude', nativeSessionId: '-bad' }),
        })
      ).status,
    ).toBe(400);

    routeMocks.readNativeTranscriptEvents.mockResolvedValue([
      { seq: 1, payload: { type: 'user_message', text: 'hello' } },
    ]);
    vi.spyOn(handle.store, 'getSession').mockReturnValueOnce(undefined);
    for (const cwd of [undefined, tmpRoot, path.join(workspace, 'nonexistent'), insideFile, workspace]) {
      const imp = await fetch(`${baseUrl}/api/native-sessions/import`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ engine: 'codex', nativeSessionId: 'codex-1', cwd, title: 'Imported' }),
      });
      expect(imp.status).toBe(201);
      expect((await imp.json()).importedEvents).toBe(1);
    }
  });

  it('covers routes/system.ts across info, alias, password, pairing, tmux, ssh gpu, notify, usage, and cli-permissions', async () => {
    expect((await fetch(`${baseUrl}/api/info?fresh=1`, { headers: authHeaders() })).status).toBe(200);

    // node alias
    expect(
      (
        await fetch(`${baseUrl}/api/node/alias`, {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({ alias: 'a'.repeat(49) }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/node/alias`, {
          method: 'PATCH',
          headers: authHeaders(),
          body: JSON.stringify({ alias: 'LabBox' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/node/alias`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ alias: 123 }),
        })
      ).status,
    ).toBe(200);

    // password validation & rotation
    expect(
      (
        await fetch(`${baseUrl}/api/auth/password`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ newPassword: 123 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/auth/password`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ newPassword: 'short' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/auth/password`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ newPassword: 'x'.repeat(257) }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/auth/password`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ newPassword: 'new-strong-password-123' }),
        })
      ).status,
    ).toBe(200);
    config.authToken = authToken;

    // pairing, tmux, ssh gpu
    expect((await fetch(`${baseUrl}/api/pairing`, { headers: authHeaders() })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/tmux`, { headers: authHeaders() })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/ssh/gpu-node/gpu?fresh=1`, { headers: authHeaders() })).status).toBe(
      200,
    );
    expect(routeMocks.getRemoteSshGpuStatus).toHaveBeenCalledWith('gpu-node', true);

    // notify config get/put/test
    expect((await fetch(`${baseUrl}/api/notify`, { headers: authHeaders() })).status).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/notify`, {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({
            notify: {
              ntfyUrl: 'https://ntfy.example.com',
              ntfyTopic: 'pd',
              ntfyToken: 'tk',
              webhookUrl: 'https://hook.example.com',
              serverChanKey: 'sc',
              actionBaseUrl: 'https://app.example.com',
              notifyOnComplete: false,
              notifyOnBlocked: false,
              notifyOnError: false,
            },
          }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/notify`, { method: 'PUT', headers: authHeaders(), body: '{}' })).status,
    ).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/notify/test`, { method: 'POST', headers: authHeaders() })).status,
    ).toBe(200);

    // notify event inbox
    expect(
      (await fetch(`${baseUrl}/api/notify/event`, { method: 'POST', headers: authHeaders(), body: '{}' }))
        .status,
    ).toBe(400);
    for (const payload of [
      { title: 'Done', reason: 'finished', source: 'codex', level: 'ok', summary: 'ok' },
      { reason: 'blocked', level: 'warn', body: 'need ok' },
      { title: 'Err', level: 'error', dispatchExternal: false },
      { title: 'ErrFwd', level: 'error' },
      { title: 'Info', level: 'info' },
    ]) {
      expect(
        (
          await fetch(`${baseUrl}/api/notify/event`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify(payload),
          })
        ).status,
      ).toBe(201);
    }
    routeMocks.dispatchNotification.mockRejectedValueOnce(new Error('push err'));
    const failPushEv = await (
      await fetch(`${baseUrl}/api/notify/event`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ title: 'FailPush' }),
      })
    ).json();
    expect(failPushEv.external).toEqual([]);
    expect((await fetch(`${baseUrl}/api/notify/events`, { headers: authHeaders() })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/notify/events?afterId=1`, { headers: authHeaders() })).status).toBe(
      200,
    );
    expect((await fetch(`${baseUrl}/api/notify/events?afterId=abc`, { headers: authHeaders() })).status).toBe(
      200,
    );

    // usage & usage config
    routeMocks.getHerdrStatus.mockResolvedValueOnce({
      available: true,
      running: true,
      agents: [{ agentStatus: 'working' }, { agentStatus: 'blocked' }],
    });
    expect((await fetch(`${baseUrl}/api/usage?refresh=1`, { headers: authHeaders() })).status).toBe(200);
    routeMocks.getHerdrStatus.mockResolvedValueOnce({
      available: true,
      running: true,
    });
    expect((await fetch(`${baseUrl}/api/usage`, { headers: authHeaders() })).status).toBe(200);
    routeMocks.getHerdrStatus.mockRejectedValueOnce(new Error('herdr down'));
    expect((await fetch(`${baseUrl}/api/usage?refresh=true`, { headers: authHeaders() })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/usage/config`, { headers: authHeaders() })).status).toBe(200);
    const savedUsage = config.usage;
    (config as unknown as { usage?: DaemonConfig['usage'] }).usage = undefined;
    expect((await fetch(`${baseUrl}/api/usage/config`, { headers: authHeaders() })).status).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/usage/config`, {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/usage/config`, {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({ feedUrl: 123 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/usage/config`, {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/usage/config`, {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({ feedUrl: 'https://feed.example.com/u' }),
        })
      ).status,
    ).toBe(200);
    config.usage = savedUsage;

    // cli-permissions
    expect(
      (
        await fetch(
          `${baseUrl}/api/cli-permissions?engine=claude&scope=project&cwd=${encodeURIComponent(workspace)}`,
          { headers: authHeaders() },
        )
      ).status,
    ).toBe(200);
    expect((await fetch(`${baseUrl}/api/cli-permissions`, { headers: authHeaders() })).status).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/cli-permissions/rule`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            engine: 'codex',
            kind: 'allow',
            rule: 'prefix_rule(["ls"])',
            cwd: workspace,
          }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/cli-permissions/rule`, {
          method: 'DELETE',
          headers: authHeaders(),
          body: JSON.stringify({ engine: 'claude', kind: 'allow', rule: 'Read', cwd: 123 }),
        })
      ).status,
    ).toBe(200);
  });

  it('covers routes/workspace.ts across raw errors, JSON/binary uploads, and snippet CRUD/run', async () => {
    // Default query param fallbacks across git/files endpoints
    expect((await fetch(`${baseUrl}/api/git/status`, { headers: authHeaders() })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/git/diff`, { headers: authHeaders() })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/files`, { headers: authHeaders() })).status).toBe(200);
    expect(
      (await fetch(`${baseUrl}/api/files/content?rel=note.txt`, { headers: authHeaders() })).status,
    ).toBe(200);
    expect((await fetch(`${baseUrl}/api/files/content`, { headers: authHeaders() })).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/files/raw?rel=note.txt`, { headers: authHeaders() })).status).toBe(
      200,
    );
    routeMocks.emptyRawFilename = true;
    const rawEmptyName = await fetch(`${baseUrl}/api/files/raw?rel=note.txt`, { headers: authHeaders() });
    routeMocks.emptyRawFilename = false;
    expect(rawEmptyName.status).toBe(200);
    expect(rawEmptyName.headers.get('content-disposition')).toContain('filename="file"');
    expect((await fetch(`${baseUrl}/api/files/raw`, { headers: authHeaders() })).status).toBe(400);

    // /api/files/raw stream errors (headersSent false & true) + unicode filename
    const unicodeFile = path.join(workspace, '测试文件.txt');
    fs.writeFileSync(unicodeFile, 'content');
    const rawOk = await fetch(
      `${baseUrl}/api/files/raw?cwd=${encodeURIComponent(workspace)}&rel=${encodeURIComponent('测试文件.txt')}`,
      { headers: authHeaders() },
    );
    expect(rawOk.status).toBe(200);
    expect(rawOk.headers.get('content-disposition')).toContain('filename*=UTF-8');

    const { handleWorkspaceRoutes } = await import('../server/routes/workspace.js');
    for (const headersSent of [false, true]) {
      const fakeStream = Object.assign(new EventEmitter(), { pipe: vi.fn() });
      const createSpy = vi
        .spyOn(fs, 'createReadStream')
        .mockReturnValueOnce(fakeStream as unknown as fs.ReadStream);
      const writeHead = vi.fn();
      const destroy = vi.fn();
      const end = vi.fn();
      const fakeRes = {
        headersSent,
        setHeader: vi.fn(),
        writeHead,
        end,
        destroy,
        req: { headers: {} },
      } as unknown as http.ServerResponse;
      await handleWorkspaceRoutes(
        {} as http.IncomingMessage,
        fakeRes,
        new URL(`http://localhost/api/files/raw?cwd=${encodeURIComponent(workspace)}&rel=note.txt`),
        'GET',
        '/api/files/raw',
        { config } as ApiRouteContext,
      );
      fakeStream.emit('error', new Error('io err'));
      if (headersSent) {
        expect(destroy).toHaveBeenCalled();
      } else {
        expect(writeHead).toHaveBeenLastCalledWith(500, expect.any(Object));
      }
      createSpy.mockRestore();
    }

    // uploads
    for (const bad of ['{bad', '[]', '{"filename":1}', '{"mimeType":1}', '{"filename":"x.txt"}']) {
      expect(
        (
          await fetch(`${baseUrl}/api/upload?cwd=${encodeURIComponent(workspace)}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
            body: bad,
          })
        ).status,
      ).toBe(400);
    }
    expect(
      (
        await fetch(`${baseUrl}/api/upload?cwd=${encodeURIComponent(workspace)}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: 'img.png',
            mimeType: 'image/png',
            base64: 'data:image/png;base64,aGVsbG8=',
          }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await fetch(`${baseUrl}/api/upload?cwd=${encodeURIComponent(workspace)}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${authToken}`, 'X-Filename': 'bin.dat' },
          body: Buffer.from('abc'),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await fetch(`${baseUrl}/api/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${authToken}` },
          body: Buffer.from('xyz'),
        })
      ).status,
    ).toBe(201);

    // snippets validation, create, update, delete, run
    for (const bad of [
      { name: 1, command: 'ls' },
      { name: ' ', command: 'ls' },
      { name: 's', command: 'ls', cwd: 1 },
      { name: 's', command: 'ls', id: 1 },
      { name: 's', command: 'ls', category: 1 },
      { name: 's', command: 'ls', description: 1 },
    ]) {
      expect(
        (
          await fetch(`${baseUrl}/api/snippets`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify(bad),
          })
        ).status,
      ).toBe(400);
    }

    const snCreate = await fetch(`${baseUrl}/api/snippets`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        id: 'sn-1',
        name: 'Echo',
        command: 'echo ok',
        cwd: workspace,
        category: 'cat',
        description: 'desc',
      }),
    });
    expect(snCreate.status).toBe(201);
    const snUpd = await fetch(`${baseUrl}/api/snippets`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ id: 'sn-1', name: 'Echo2', command: 'echo ok2' }),
    });
    expect(snUpd.status).toBe(201);
    const snAuto = await fetch(`${baseUrl}/api/snippets`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ name: 'FailCode', command: 'exit 7' }),
    });
    const failSn = (await snAuto.json()).snippet;

    expect(
      (await fetch(`${baseUrl}/api/snippets/nope`, { method: 'DELETE', headers: authHeaders() })).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/snippets/nope/run`, {
          method: 'POST',
          headers: authHeaders(),
          body: '{}',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/snippets/sn-1/run`, {
          method: 'POST',
          headers: authHeaders(),
          body: '{"cwd":1}',
        })
      ).status,
    ).toBe(400);

    const runOk = await (
      await fetch(`${baseUrl}/api/snippets/sn-1/run`, { method: 'POST', headers: authHeaders(), body: '{}' })
    ).json();
    expect(runOk.exitCode).toBe(0);
    const runFail = await (
      await fetch(`${baseUrl}/api/snippets/${failSn.id}/run`, {
        method: 'POST',
        headers: authHeaders(),
        body: '{}',
      })
    ).json();
    expect(runFail.exitCode).toBe(7);

    // Non-numeric error with undefined stdout/stderr
    routeMocks.failExecFileNoStdio = true;
    const runNoStdio = await (
      await fetch(`${baseUrl}/api/snippets/sn-1/run`, { method: 'POST', headers: authHeaders(), body: '{}' })
    ).json();
    routeMocks.failExecFileNoStdio = false;
    expect(runNoStdio).toMatchObject({ exitCode: 1, stdout: '', stderr: 'no stdio boom' });

    // Fallback shell + non-numeric error code
    const origShell = process.env.SHELL;
    process.env.SHELL = '/nonexistent-shell-pd';
    const runShellErr = await (
      await fetch(`${baseUrl}/api/snippets/sn-1/run`, { method: 'POST', headers: authHeaders(), body: '{}' })
    ).json();
    expect(runShellErr.exitCode).toBe(1);
    delete process.env.SHELL;
    const runDefaultShell = await (
      await fetch(`${baseUrl}/api/snippets/sn-1/run`, { method: 'POST', headers: authHeaders(), body: '{}' })
    ).json();
    expect(runDefaultShell.exitCode).toBe(0);
    process.env.SHELL = origShell;

    expect(
      (await fetch(`${baseUrl}/api/snippets/sn-1`, { method: 'DELETE', headers: authHeaders() })).status,
    ).toBe(200);
  });

  it('covers routes/quick-chat.ts validation, CLI flags, errors, trailing buffer, timeout, and abort', async () => {
    // Verify new Claude & Codex flags
    const claudeSpec = buildQuickChatSpawnSpec('claude', 'sonnet', 'hello');
    expect(claudeSpec.args).toContain('--disable-slash-commands');
    expect(claudeSpec.args).toContain('--strict-mcp-config');
    expect(claudeSpec.args).not.toContain('--bare');

    const codexSpec = buildQuickChatSpawnSpec('codex', 'gpt-5', 'hello');
    expect(codexSpec.args).toContain('--no-subagents');
    expect(codexSpec.args).toContain('--color');
    expect(codexSpec.args).toContain('never');

    // Validation edge cases
    for (const payload of [
      { engine: 'claude', model: 123, messages: [{ role: 'user', text: 'hi' }] },
      { engine: 'claude', messages: ['not-an-obj'] },
      { engine: 'claude', messages: [{ role: 'user', text: 42 }] },
    ]) {
      expect(
        (
          await fetch(`${baseUrl}/api/quick-chat/stream`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify(payload),
          })
        ).status,
      ).toBe(400);
    }

    // 1. Spawn error (empty PATH -> ENOENT)
    process.env.PATH = '';
    const enoentRes = await fetch(`${baseUrl}/api/quick-chat/stream`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ engine: 'codex', messages: [{ role: 'user', text: 'hi' }] }),
    });
    expect(parseSse(await enoentRes.text())[0]).toMatchObject({ type: 'error' });

    // 2. Non-zero exit without stderr or lastError, and trailing line without newline
    const shimSilent = path.join(binDir, 'codex');
    fs.writeFileSync(
      shimSilent,
      ['#!/usr/bin/env node', 'process.stderr.write("e".repeat(9000));', 'process.exit(3);'].join('\n'),
    );
    fs.chmodSync(shimSilent, 0o755);
    process.env.PATH = `${binDir}${path.delimiter}${origPath}`;
    const errRes = await fetch(`${baseUrl}/api/quick-chat/stream`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ engine: 'codex', messages: [{ role: 'user', text: 'hi' }] }),
    });
    expect(parseSse(await errRes.text())[0]?.type).toBe('error');

    // 3. No stderr + exit 4 -> Process exited with code 4
    fs.writeFileSync(shimSilent, '#!/usr/bin/env node\nprocess.exit(4);\n');
    fs.chmodSync(shimSilent, 0o755);
    const codeRes = await fetch(`${baseUrl}/api/quick-chat/stream`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ engine: 'codex', messages: [{ role: 'user', text: 'hi' }] }),
    });
    expect(parseSse(await codeRes.text())).toEqual([
      { type: 'error', message: 'Process exited with code 4' },
    ]);

    // 4. Signal exit (null code) with no stderr/lastError
    fs.writeFileSync(shimSilent, '#!/usr/bin/env node\nprocess.kill(process.pid, "SIGKILL");\n');
    fs.chmodSync(shimSilent, 0o755);
    const sigRes = await fetch(`${baseUrl}/api/quick-chat/stream`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ engine: 'codex', messages: [{ role: 'user', text: 'hi' }] }),
    });
    expect(parseSse(await sigRes.text())).toEqual([
      { type: 'error', message: 'Process exited with code null' },
    ]);

    // 4b. Trailing stdout JSON without newline + parsed error event + writeSse when destroyed
    const reqDestroyed = Object.assign(new EventEmitter(), {
      headers: {},
      [Symbol.asyncIterator]: async function* () {
        yield Buffer.from(JSON.stringify({ engine: 'codex', messages: [{ role: 'user', text: 'hi' }] }));
      },
    });
    const resDestroyed = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: true,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
    });
    await handleQuickChatRoutes(
      reqDestroyed as unknown as http.IncomingMessage,
      resDestroyed as unknown as http.ServerResponse,
      new URL('http://localhost/api/quick-chat/stream'),
      'POST',
      '/api/quick-chat/stream',
      { config } as ApiRouteContext,
    );
    await new Promise((r) => setTimeout(r, 200));
    expect(resDestroyed.write).not.toHaveBeenCalled();

    const claudeShim = path.join(binDir, 'claude');
    fs.writeFileSync(
      claudeShim,
      [
        '#!/usr/bin/env node',
        'process.stdout.write(JSON.stringify({ type: "error", error: { message: "bad key" } }) + "\\r");',
        'process.exit(0);',
      ].join('\n'),
    );
    fs.chmodSync(claudeShim, 0o755);
    const parsedErrRes = await fetch(`${baseUrl}/api/quick-chat/stream`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ engine: 'claude', messages: [{ role: 'user', text: 'hi' }] }),
    });
    expect(parseSse(await parsedErrRes.text())).toEqual([{ type: 'error', message: 'bad key' }]);

    // 5. Client abort & timeout & killProcessTree fallback using handleQuickChatRoutes directly
    const slowShim = path.join(binDir, 'slow');
    fs.writeFileSync(
      slowShim,
      '#!/usr/bin/env node\nprocess.on("SIGTERM", () => {});\nsetTimeout(() => {}, 10000);\n',
    );
    fs.chmodSync(slowShim, 0o755);

    const reqAbort = Object.assign(new EventEmitter(), {
      headers: {},
      [Symbol.asyncIterator]: async function* () {
        yield Buffer.from(JSON.stringify({ engine: 'codex', messages: [{ role: 'user', text: 'hi' }] }));
      },
    });
    const resAbort = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
    });
    fs.writeFileSync(
      shimSilent,
      '#!/usr/bin/env node\nprocess.on("SIGTERM", () => {});\nsetTimeout(() => process.exit(0), 2200);\n',
    );
    fs.chmodSync(shimSilent, 0o755);

    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('no process group');
    });
    const childKillSpy = vi.spyOn(ChildProcess.prototype, 'kill').mockImplementationOnce(() => {
      throw new Error('already exited');
    });
    await handleQuickChatRoutes(
      reqAbort as unknown as http.IncomingMessage,
      resAbort as unknown as http.ServerResponse,
      new URL('http://localhost/api/quick-chat/stream'),
      'POST',
      '/api/quick-chat/stream',
      { config } as ApiRouteContext,
    );
    reqAbort.emit('aborted');
    // Second close event is ignored
    resAbort.emit('close');
    await new Promise((r) => setTimeout(r, 1700));
    childKillSpy.mockRestore();
    killSpy.mockRestore();

    // 6. Safety timeout branch via fake timers on a quick-chat call
    vi.useFakeTimers();
    const reqTimeout = Object.assign(new EventEmitter(), {
      headers: {},
      [Symbol.asyncIterator]: async function* () {
        yield Buffer.from(JSON.stringify({ engine: 'codex', messages: [{ role: 'user', text: 'hi' }] }));
      },
    });
    const writes: string[] = [];
    const resTimeout = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: (s: string) => writes.push(s),
      end: vi.fn(),
    });
    await handleQuickChatRoutes(
      reqTimeout as unknown as http.IncomingMessage,
      resTimeout as unknown as http.ServerResponse,
      new URL('http://localhost/api/quick-chat/stream'),
      'POST',
      '/api/quick-chat/stream',
      { config } as ApiRouteContext,
    );
    await vi.advanceTimersByTimeAsync(116_600);
    expect(writes.join('')).toContain('Quick chat timed out');
    resTimeout.emit('close');
    reqTimeout.emit('aborted');
    vi.useRealTimers();

    // 7. Non-matching route returns false
    expect(
      await handleQuickChatRoutes(
        {} as http.IncomingMessage,
        {} as http.ServerResponse,
        new URL('http://localhost/api/other'),
        'GET',
        '/api/other',
        { config } as ApiRouteContext,
      ),
    ).toBe(false);
  });
});
