import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type {
  ChatEvent,
  HerdrAgentInfo,
  HerdrPaneInfo,
  HerdrStatus,
  HerdrWorkspaceInfo,
} from '@pocket-deck/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface MockExecResult {
  stdout?: string;
  stderr?: string;
  err?: NodeJS.ErrnoException & { stdout?: string; stderr?: string };
}

type ExecHandler = (args: string[]) => MockExecResult | Promise<MockExecResult>;
let execHandler: ExecHandler = () => ({ stdout: '', stderr: '' });
const execCalls: string[][] = [];

vi.mock('node:child_process', () => {
  const mockExecFile = Object.assign(
    (
      _cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: unknown, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push(args);
      Promise.resolve(execHandler(args)).then(
        (res) => {
          if (res.err) cb(res.err, res.stdout ?? '', res.stderr ?? '');
          else cb(null, res.stdout ?? '', res.stderr ?? '');
        },
        (err) => cb(err, '', ''),
      );
    },
    {
      [promisify.custom]: async (_cmd: string, args: string[]) => {
        execCalls.push(args);
        const res = await execHandler(args);
        if (res.err) {
          throw res.err;
        }
        return { stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
      },
    },
  );
  return { execFile: mockExecFile };
});

import {
  closeHerdrPane,
  enrichHerdrSnapshotAgents,
  extractHerdrError,
  extractJsonError,
  getHerdrPaneProcessPids,
  getHerdrStatus,
  invalidateHerdrStatusCache,
  normalizeHerdrKey,
  parseHerdrSnapshotPayload,
  readHerdrAgentOutput,
  resolveHerdrZcodeSessionId,
  sendHerdrKeys,
  sendHerdrPrompt,
  sendHerdrText,
  spawnHerdrAgent,
  spawnHerdrShell,
  startHerdrWatcher,
} from '../adapters/herdr.js';
import {
  discoverSqliteNativeSessions,
  openSqliteReadOnly,
  peekSqliteTranscriptSummary,
  readSqliteTranscriptEvents,
  resolveZcodeSessionId,
  type SqliteDatabaseLike,
  sqliteTableExists,
} from '../adapters/sqlite-ro.js';
import {
  detectActiveAgySubagents,
  detectActiveClaudeSubagents,
  detectActiveCodexSubagents,
  discoverNativeSessions,
  extractLatestTurnReply,
  peekNativeTranscriptSummary,
  readNativeTranscriptEvents,
  resolveCanonicalAgySession,
  resolveCanonicalClaudeSession,
  resolveCanonicalCodexSession,
  resolveNativeTranscriptWatchPath,
  resolveZcodeNativeSessionId,
} from '../adapters/transcripts.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pd-cov-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeErr(message: string, extra?: { code?: string; stdout?: string; stderr?: string }) {
  const e = new Error(message) as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
  if (extra?.code) e.code = extra.code;
  if (extra?.stdout !== undefined) e.stdout = extra.stdout;
  if (extra?.stderr !== undefined) e.stderr = extra.stderr;
  return e;
}

function writeJsonl(fp: string, lines: Array<unknown | string>, mtimeSec?: number): string {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const body = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n');
  fs.writeFileSync(fp, `${body}\n`, 'utf8');
  if (mtimeSec !== undefined) fs.utimesSync(fp, mtimeSec, mtimeSec);
  return fp;
}

beforeEach(() => {
  execCalls.length = 0;
  execHandler = () => ({ stdout: '', stderr: '' });
  invalidateHerdrStatusCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('herdr.ts full branch coverage', () => {
  it('handles extractJsonError, extractHerdrError, and parseHerdrSnapshotPayload edge cases', () => {
    expect(extractJsonError('')).toBeUndefined();
    expect(extractJsonError('not json')).toBeUndefined();
    expect(extractJsonError(JSON.stringify({ ok: true }))).toBeUndefined();
    expect(extractJsonError(JSON.stringify({ error: 'boom' }))).toBe('boom');
    expect(extractJsonError(JSON.stringify({ error: { message: 'bad msg' } }))).toBe('bad msg');
    expect(extractJsonError(JSON.stringify({ error: { code: 'E_FAIL' } }))).toBe('E_FAIL');
    expect(extractJsonError(JSON.stringify({ error: {} }))).toBe('herdr returned error');
    expect(extractJsonError(JSON.stringify({ error: 123 }))).toBe('herdr returned error');
    expect(extractJsonError('[]')).toBeUndefined();

    expect(extractHerdrError(JSON.stringify({ error: 'jerr' }), '', true)).toBe('jerr');
    expect(extractHerdrError('', JSON.stringify({ error: 'serr' }), true)).toBe('serr');
    expect(extractHerdrError('ok', '', true)).toBeUndefined();
    expect(extractHerdrError('', 'stderr-msg', false)).toBe('stderr-msg');
    expect(extractHerdrError('stdout-msg', '', false)).toBe('stdout-msg');
    expect(extractHerdrError('', '', false)).toBeUndefined();

    expect(parseHerdrSnapshotPayload(null)).toEqual({ workspaces: [], agents: [], panes: [] });
    expect(parseHerdrSnapshotPayload('bad')).toEqual({ workspaces: [], agents: [], panes: [] });
    expect(parseHerdrSnapshotPayload([])).toEqual({ workspaces: [], agents: [], panes: [] });

    const parsed = parseHerdrSnapshotPayload({
      version: '1.0',
      workspaces: [null, { workspaceId: 'ws1', paneCount: 1, tabCount: 2, agentStatus: 'weird' }, {}],
      agents: [
        null,
        {
          workspaceId: 'ws1',
          paneId: 'p1',
          tabId: 't1',
          terminalId: 'tm1',
          terminalTitle: 'term',
          agentName: 'ag1',
          agentStatus: 'idle',
          cwd: '/ws',
          nativeSessionId: 'ns1',
          sessionSource: 'manual',
          stateChangeSeq: 3,
        },
        {},
      ],
      panes: [
        null,
        {
          workspaceId: 'ws1',
          paneId: 'p1',
          tabId: 't1',
          terminalId: 'tm1',
          cwd: '/ws',
          agent: 'codex',
          agentStatus: 'working',
          terminalTitle: 'pt',
          nativeSessionId: 'ns1',
        },
        { workspace_label: 'fallback', terminal_title: 'tt', native_session_id: 'ns2' },
      ],
    });
    expect(parsed.workspaces).toHaveLength(2);
    expect(parsed.workspaces[0]?.agentStatus).toBe('unknown');
    expect(parsed.workspaces[1]?.workspaceId).toBe('');
    expect(parsed.agents[0]).toMatchObject({
      workspaceLabel: 'ws1',
      agent: 'unknown',
      agentName: 'ag1',
      nativeSessionId: 'ns1',
      sessionSource: 'manual',
      stateChangeSeq: 3,
    });
    expect(parsed.agents[1]?.paneId).toBe('');
    expect(parsed.panes[1]).toMatchObject({
      workspaceLabel: 'fallback',
      terminalTitle: 'tt',
      nativeSessionId: 'ns2',
    });
  });

  it('normalizes all herdr key aliases and modifiers', () => {
    expect(normalizeHerdrKey('   ')).toBe('');
    expect(normalizeHerdrKey('Escape')).toBe('esc');
    expect(normalizeHerdrKey('Return')).toBe('enter');
    expect(normalizeHerdrKey('Spacebar')).toBe('space');
    expect(normalizeHerdrKey('bs')).toBe('backspace');
    expect(normalizeHerdrKey('ArrowUp')).toBe('up');
    expect(normalizeHerdrKey('ArrowDown')).toBe('down');
    expect(normalizeHerdrKey('ArrowLeft')).toBe('left');
    expect(normalizeHerdrKey('ArrowRight')).toBe('right');
    expect(normalizeHerdrKey('backtab')).toBe('shift+tab');
    expect(normalizeHerdrKey('s-tab')).toBe('shift+tab');
    expect(normalizeHerdrKey('c-d')).toBe('ctrl+d');
    expect(normalizeHerdrKey('control+z')).toBe('ctrl+z');
    expect(normalizeHerdrKey('s+enter')).toBe('shift+enter');
    expect(normalizeHerdrKey('alt+x')).toBe('alt+x');
    expect(normalizeHerdrKey('meta+tab')).toBe('alt+tab');
    expect(normalizeHerdrKey('f12')).toBe('f12');
    expect(normalizeHerdrKey('CustomKey')).toBe('CustomKey');
  });

  it('handles enrichHerdrSnapshotAgents across unsupported engines, multi-subagents, timestamps, and working states', () => {
    const root = makeTempDir('pd-enrich-');
    const geminiDir = path.join(root, '.gemini');
    const claudeDir = path.join(root, '.claude');
    const codexDir = path.join(root, '.codex');
    const nowSec = Math.floor(Date.now() / 1000);

    // Claude parent with 2 active subagents (no tool name)
    const cp = 'cp-1';
    writeJsonl(path.join(claudeDir, 'projects', 'p', `${cp}.jsonl`), [
      { type: 'assistant', sessionId: cp, message: { content: [{ type: 'text', text: 'hi' }] } },
    ]);
    writeJsonl(
      path.join(claudeDir, 'projects', 'p', cp, 'subagents', 'agent-a.jsonl'),
      [{ type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] } }],
      nowSec - 1,
    );
    writeJsonl(
      path.join(claudeDir, 'projects', 'p', cp, 'subagents', 'agent-b.jsonl'),
      [{ type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] } }],
      nowSec - 2,
    );

    // Codex parent with 1 active subagent (tool name) + 1 peek activeTool
    const xp = 'xp-1';
    writeJsonl(path.join(codexDir, 'sessions', '2026', 'rollout-xp-1.jsonl'), [
      { type: 'session_meta', payload: { id: xp, cwd: '/ws' } },
      { type: 'response_item', payload: { type: 'function_call', name: 'shell' } },
    ]);
    writeJsonl(
      path.join(codexDir, 'sessions', '2026', 'rollout-xc-1.jsonl'),
      [
        {
          type: 'session_meta',
          payload: { id: 'xc-1', source: { subagent: { thread_spawn: { parent_thread_id: xp } } } },
        },
        { type: 'event_msg', payload: { type: 'task_started' } },
        { type: 'response_item', payload: { type: 'function_call', name: 'grep' } },
      ],
      nowSec - 1,
    );

    // Working claude with 2 subagents and NO tool name (uses fallback label)
    const cp2 = 'cp-2';
    writeJsonl(path.join(claudeDir, 'projects', 'p', `${cp2}.jsonl`), [
      { type: 'assistant', sessionId: cp2, message: { content: [{ type: 'text', text: 'wait' }] } },
    ]);
    writeJsonl(
      path.join(claudeDir, 'projects', 'p', cp2, 'subagents', 'agent-c.jsonl'),
      [
        {
          type: 'assistant',
          message: { content: [{ type: 'tool_use', name: 'Read' }], stop_reason: 'tool_use' },
        },
      ],
      nowSec - 1,
    );
    writeJsonl(
      path.join(claudeDir, 'projects', 'p', cp2, 'subagents', 'agent-d.jsonl'),
      [{ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }] } }],
      nowSec - 2,
    );

    // Claude with 1 active subagent and NO tool name ('子代理运行中')
    const cp3 = 'cp-3';
    writeJsonl(path.join(claudeDir, 'projects', 'p', `${cp3}.jsonl`), [
      { type: 'assistant', sessionId: cp3, message: { content: [{ type: 'text', text: 'wait' }] } },
    ]);
    writeJsonl(
      path.join(claudeDir, 'projects', 'p', cp3, 'subagents', 'agent-e.jsonl'),
      [{ type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] } }],
      nowSec - 1,
    );

    // Epoch-0 mtime subagent yields undefined latestActivityAt (covers pickNewerIsoTimestamp(!b))
    const cpEpoch = 'cp-epoch';
    writeJsonl(path.join(claudeDir, 'projects', 'p', `${cpEpoch}.jsonl`), [
      { type: 'assistant', sessionId: cpEpoch, message: { content: [{ type: 'text', text: 'ep' }] } },
    ]);
    writeJsonl(
      path.join(claudeDir, 'projects', 'p', cpEpoch, 'subagents', 'agent-ep.jsonl'),
      [{ type: 'assistant', message: { content: [{ type: 'text', text: 'run' }] } }],
      0,
    );

    // OpenCode engine (no subagent detector)
    const opencodeDb = path.join(root, 'empty.db');

    const agents: HerdrAgentInfo[] = [
      {
        paneId: 'p0',
        workspaceId: 'w1',
        tabId: 't0',
        agent: 'claude',
        agentStatus: 'idle',
        cwd: '/ws',
        focused: false,
      },
      {
        paneId: 'p1',
        workspaceId: 'w1',
        tabId: 't1',
        agent: 'shell',
        agentStatus: 'idle',
        cwd: '/ws',
        focused: false,
        nativeSessionId: 's1',
      },
      {
        paneId: 'p2',
        workspaceId: 'w1',
        tabId: 't2',
        agent: 'claude',
        agentStatus: 'unknown',
        cwd: '/ws',
        focused: false,
        nativeSessionId: cp,
      },
      {
        paneId: 'p3',
        workspaceId: 'w2',
        tabId: 't3',
        agent: 'codex',
        agentStatus: 'working',
        cwd: '/ws',
        focused: false,
        nativeSessionId: xp,
      },
      {
        paneId: 'p4',
        workspaceId: 'w3',
        tabId: 't4',
        agent: 'claude',
        agentStatus: 'working',
        cwd: '/ws',
        focused: false,
        nativeSessionId: cp2,
      },
      {
        paneId: 'p5',
        workspaceId: 'w4',
        tabId: 't5',
        agent: 'opencode',
        agentStatus: 'done',
        cwd: '/ws',
        focused: false,
        nativeSessionId: 'missing',
      },
      {
        paneId: 'p6',
        workspaceId: '',
        tabId: 't6',
        agent: 'claude',
        agentStatus: 'idle',
        cwd: '/ws',
        focused: false,
        nativeSessionId: cp,
      },
      {
        paneId: '',
        workspaceId: 'w5',
        tabId: 't7',
        agent: 'claude',
        agentStatus: 'done',
        cwd: '/ws',
        focused: false,
        nativeSessionId: cp3,
      },
    ];
    const panes: HerdrPaneInfo[] = [
      { paneId: '', workspaceId: 'w1', tabId: 't0', cwd: '/ws', focused: false, agentStatus: 'idle' },
      {
        paneId: 'p2',
        workspaceId: 'w1',
        tabId: 't2',
        cwd: '/ws',
        focused: false,
        agent: 'claude',
        agentStatus: 'unknown',
        nativeSessionId: cp,
      },
      {
        paneId: 'p3',
        workspaceId: 'w2',
        tabId: 't3',
        cwd: '/ws',
        focused: false,
        agent: 'codex',
        agentStatus: 'working',
        nativeSessionId: xp,
      },
    ];
    const workspaces: HerdrWorkspaceInfo[] = [
      {
        workspaceId: 'w1',
        label: 'w1',
        number: 1,
        paneCount: 1,
        tabCount: 1,
        focused: false,
        agentStatus: 'idle',
      },
      {
        workspaceId: 'w2',
        label: 'w2',
        number: 2,
        paneCount: 1,
        tabCount: 1,
        focused: false,
        agentStatus: 'done',
      },
      {
        workspaceId: 'w5',
        label: 'w5',
        number: 5,
        paneCount: 1,
        tabCount: 1,
        focused: false,
        agentStatus: 'blocked',
      },
    ];

    const roots = {
      geminiDir,
      claudeDirs: [claudeDir],
      codexDirs: [codexDir],
      opencodeDbPaths: [opencodeDb],
      zcodeDbPaths: [],
    };
    enrichHerdrSnapshotAgents(agents, panes, workspaces, { roots, nowMs: nowSec * 1000 });
    expect(agents[2]?.agentStatus).toBe('working');
    expect(agents[2]?.activeTool).toBe('2 个子代理运行中');
    expect(agents[3]?.activeTool).toBe('shell');
    expect(agents[4]?.activeTool).toBe('子代理(2) · Read');
    expect(agents[7]?.activeTool).toBe('子代理运行中');
    expect(workspaces[0]?.agentStatus).toBe('working');
    expect(workspaces[1]?.agentStatus).toBe('done');
    expect(workspaces[2]?.agentStatus).toBe('blocked');
    // Exercise pickNewerIsoTimestamp branches with invalid Date.toISOString edge case via mocked Date.parse
    const origParse = Date.parse;
    vi.spyOn(Date, 'parse').mockImplementationOnce(() => Number.NaN);
    enrichHerdrSnapshotAgents(
      [
        {
          paneId: 'p2',
          workspaceId: 'w1',
          tabId: 't2',
          agent: 'claude',
          agentStatus: 'done',
          cwd: '/ws',
          focused: false,
          nativeSessionId: cp,
        },
      ],
      [],
      [],
      { roots, nowMs: nowSec * 1000 },
    );
    Date.parse = origParse;
    vi.spyOn(Date, 'parse')
      .mockImplementationOnce(() => 1000)
      .mockImplementationOnce(() => Number.NaN);
    enrichHerdrSnapshotAgents(
      [
        {
          paneId: 'p2',
          workspaceId: 'w1',
          tabId: 't2',
          agent: 'claude',
          agentStatus: 'done',
          cwd: '/ws',
          focused: false,
          nativeSessionId: cp,
        },
      ],
      [],
      [],
      { roots, nowMs: nowSec * 1000 },
    );
    enrichHerdrSnapshotAgents(
      [
        {
          paneId: 'pe',
          workspaceId: 'w1',
          tabId: 'te',
          agent: 'claude',
          agentStatus: 'done',
          cwd: '/ws',
          focused: false,
          nativeSessionId: cpEpoch,
        },
      ],
      [],
      [],
      { roots, nowMs: 1000 },
    );
  });

  it('covers getHerdrPaneProcessPids, resolveHerdrZcodeSessionId, and getHerdrStatus caching/fallbacks', async () => {
    expect(await getHerdrPaneProcessPids('-bad')).toEqual([]);

    execHandler = () => ({ err: makeErr('fail') });
    expect(await getHerdrPaneProcessPids('p1')).toEqual([]);

    execHandler = () => ({ stdout: 'not-json' });
    expect(await getHerdrPaneProcessPids('p1')).toEqual([]);

    execHandler = () => ({
      stdout: JSON.stringify({
        result: {
          process_info: {
            foreground_processes: [{ pid: 101 }, { pid: -1 }, { pid: 1.5 }, null],
            shell_pid: 202,
          },
        },
      }),
    });
    expect(await getHerdrPaneProcessPids('p1')).toEqual([101, 202]);

    const root = makeTempDir('pd-zcode-herdr-');
    const zdbPath = path.join(root, 'z.sqlite');
    const db = new DatabaseSync(zdbPath);
    db.exec(`
      CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT, path TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, time_deleted INTEGER);
      CREATE TABLE session_runtime_presence (session_id TEXT, process_id INTEGER);
    `);
    db.prepare('INSERT INTO session_runtime_presence VALUES (?, ?)').run('z_pid', 101);
    db.close();
    expect(await resolveHerdrZcodeSessionId('p1', '/ws', { zcodeDbPaths: [zdbPath] })).toBe('z_pid');

    // status ENOENT
    execHandler = () => ({ err: makeErr('missing', { code: 'ENOENT' }) });
    expect(await getHerdrStatus(true)).toMatchObject({ available: false, running: false });

    // status not ok + non-JSON -> --version ENOENT
    execHandler = (args) => {
      if (args[0] === 'status') return { err: makeErr('nope', { stdout: 'plain' }) };
      return { err: makeErr('missing', { code: 'ENOENT' }) };
    };
    expect(await getHerdrStatus(true)).toMatchObject({ available: false, running: false });

    // status non-JSON -> --version succeeds, session list malformed
    execHandler = (args) => {
      if (args[0] === 'status') return { err: makeErr('nope', { stdout: 'not-json' }) };
      if (args[0] === '--version') return { stdout: 'herdr 0.9.9' };
      if (args[0] === 'session') return { stdout: '{bad' };
      return { stdout: '' };
    };
    const stVer = await getHerdrStatus(true);
    expect(stVer).toMatchObject({ available: true, running: false, version: '0.9.9', sessions: [] });
    // Cached hit
    const callsBeforeCache = execCalls.length;
    expect(await getHerdrStatus(false)).toBe(stVer);
    expect(execCalls.length).toBe(callsBeforeCache);

    // Concurrent in-flight dedup + full snapshot + session list + missing zcode resolution via homedir db
    const fakeHomeZ = makeTempDir('pd-zhome-');
    const homeZDbPath = path.join(fakeHomeZ, '.zcode', 'cli', 'db', 'db.sqlite');
    fs.mkdirSync(path.dirname(homeZDbPath), { recursive: true });
    const hzdb = new DatabaseSync(homeZDbPath);
    hzdb.exec(`
      CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT, path TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, time_deleted INTEGER);
      CREATE TABLE session_runtime_presence (session_id TEXT, process_id INTEGER);
    `);
    hzdb.prepare('INSERT INTO session_runtime_presence VALUES (?, ?)').run('z_resolved_1', 777);
    hzdb.close();
    vi.spyOn(os, 'homedir').mockReturnValue(fakeHomeZ);

    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    execHandler = async (args) => {
      if (args[0] === 'status') {
        await gate;
        return { stdout: JSON.stringify({ server: { status: 'running', version: '1.2' } }) };
      }
      if (args[0] === 'session') {
        return {
          stdout: JSON.stringify({
            sessions: [
              {},
              { name: 'main', running: true, socket_path: '/tmp/h.sock' },
              { name: 'idle', status: 'stopped', socket: '/tmp/i.sock' },
              { name: 'bare' },
            ],
          }),
        };
      }
      if (args[0] === 'api') {
        return {
          stdout: JSON.stringify({
            result: {
              snapshot: {
                version: '1.3',
                workspaces: [],
                agents: [
                  {
                    pane_id: 'zp1',
                    workspace_id: 'w1',
                    tab_id: 't1',
                    agent: 'zcode',
                    agent_status: 'idle',
                    cwd: '/ws',
                  },
                  {
                    pane_id: 'zp2',
                    workspace_id: 'w1',
                    tab_id: 't2',
                    agent: 'zcode',
                    agent_status: 'idle',
                    cwd: '/ws2',
                  },
                ],
                panes: [
                  {
                    pane_id: 'zp1',
                    workspace_id: 'w1',
                    tab_id: 't1',
                    agent: 'zcode',
                    agent_status: 'idle',
                    cwd: '/ws',
                  },
                ],
              },
            },
          }),
        };
      }
      if (args[0] === 'pane' && args[3] === 'zp1') {
        return { stdout: JSON.stringify({ result: { process_info: { shell_pid: 777 } } }) };
      }
      if (args[0] === 'pane') return { stdout: '{}' };
      return { stdout: '' };
    };
    invalidateHerdrStatusCache();
    const pA = getHerdrStatus(false);
    const pB = getHerdrStatus(false);
    release();
    const [rA, rB] = await Promise.all([pA, pB]);
    expect(rA).toBe(rB);
    expect(rA.running).toBe(true);
    expect(rA.sessions).toHaveLength(3);
    expect(rA.agents[0]?.nativeSessionId).toBe('z_resolved_1');
    expect(rA.panes[0]?.nativeSessionId).toBe('z_resolved_1');

    // Malformed snapshot stdout
    execHandler = (args) => {
      if (args[0] === 'status')
        return { stdout: JSON.stringify({ client: { version: '0.8' }, server: { running: true } }) };
      if (args[0] === 'api') return { stdout: '{bad' };
      return { stdout: '{}' };
    };
    expect((await getHerdrStatus(true)).agents).toEqual([]);

    // Snapshot fails -> fallback to `agent list` (valid + malformed)
    execHandler = (args) => {
      if (args[0] === 'status') return { stdout: JSON.stringify({ server: { running: true } }) };
      if (args[0] === 'api') return { err: makeErr('no api') };
      if (args[0] === 'agent')
        return {
          stdout: JSON.stringify({
            agents: [
              { pane_id: 'p9', workspace_id: 'w1', tab_id: 't1', agent: 'claude', agent_status: 'idle' },
            ],
          }),
        };
      return { stdout: '{}' };
    };
    expect((await getHerdrStatus(true)).agents).toHaveLength(1);

    execHandler = (args) => {
      if (args[0] === 'status') return { stdout: JSON.stringify({ server: { running: true } }) };
      if (args[0] === 'api') return { err: makeErr('no api') };
      if (args[0] === 'agent') return { stdout: '{bad' };
      return { stdout: '{}' };
    };
    expect((await getHerdrStatus(true)).agents).toEqual([]);

    // status returns empty stdout and ok=true -> available=true, running=false
    execHandler = (args) => {
      if (args[0] === 'status') return { stdout: '' };
      return { stdout: '{}' };
    };
    expect((await getHerdrStatus(true)).available).toBe(true);
  });

  it('covers sendHerdrPrompt, sendHerdrKeys, sendHerdrText, and readHerdrAgentOutput', async () => {
    // sendHerdrPrompt
    expect(await sendHerdrPrompt('-bad', 'hi')).toEqual({
      ok: false,
      output: '',
      error: 'Invalid Herdr target',
    });
    expect(await sendHerdrPrompt('p1', '   ')).toEqual({
      ok: false,
      output: '',
      error: 'Prompt text cannot be empty',
    });

    execHandler = () => ({ err: makeErr('no bin', { code: 'ENOENT' }) });
    expect(await sendHerdrPrompt('p1', 'hi')).toMatchObject({ ok: false, error: 'herdr CLI not available' });

    execHandler = () => ({ stdout: 'sent' });
    expect(await sendHerdrPrompt('p1', 'hi')).toEqual({ ok: true, output: 'sent' });

    // fallback succeeds
    execHandler = (args) => {
      if (args[0] === 'agent') return { err: makeErr('not found', { stderr: 'agent not found' }) };
      return { stdout: 'fallback-ok' };
    };
    expect(await sendHerdrPrompt('p1', 'hi')).toEqual({ ok: true, output: 'fallback-ok' });

    // fallback send-text ok, enter fails
    execHandler = (args) => {
      if (args[0] === 'agent') return { stdout: JSON.stringify({ error: 'no agent' }) };
      if (args[1] === 'send-text') return { stdout: 'ok' };
      return { err: makeErr('enter failed') };
    };
    expect(await sendHerdrPrompt('p1', 'hi')).toMatchObject({ ok: false, error: 'no agent' });

    // non-fallback failure with empty output/stderr
    execHandler = () => ({ err: makeErr('failed') });
    expect(await sendHerdrPrompt('p1', 'hi')).toMatchObject({
      ok: false,
      error: 'herdr agent prompt failed',
    });

    // sendHerdrKeys
    expect(await sendHerdrKeys('bad target', ['enter'])).toMatchObject({
      ok: false,
      error: 'Invalid Herdr target',
    });
    expect(await sendHerdrKeys('p1', ['   '])).toMatchObject({
      ok: false,
      error: 'At least one key is required',
    });

    execHandler = () => ({ err: makeErr('no bin', { code: 'ENOENT' }) });
    expect(await sendHerdrKeys('p1', ['enter'])).toMatchObject({
      ok: false,
      error: 'herdr CLI not available',
    });

    execHandler = () => ({ stdout: 'keys-ok' });
    expect(await sendHerdrKeys('p1', ['Escape'])).toEqual({ ok: true, output: 'keys-ok' });

    execHandler = (args) => {
      if (args[0] === 'agent') return { stderr: JSON.stringify({ error: 'unsupported' }) };
      return { stdout: 'pane-keys-ok' };
    };
    expect(await sendHerdrKeys('p1', ['enter'])).toEqual({ ok: true, output: 'pane-keys-ok' });

    execHandler = () => ({ err: makeErr('fail') });
    expect(await sendHerdrKeys('p1', ['enter'])).toMatchObject({
      ok: false,
      error: 'herdr agent send-keys failed',
    });

    // sendHerdrText
    expect(await sendHerdrText('', 'abc')).toMatchObject({ ok: false, error: 'Invalid Herdr target' });
    expect(await sendHerdrText('p1', '')).toMatchObject({ ok: false, error: 'Text cannot be empty' });

    execHandler = () => ({ err: makeErr('no bin', { code: 'ENOENT' }) });
    expect(await sendHerdrText('p1', 'abc')).toMatchObject({ ok: false, error: 'herdr CLI not available' });

    execHandler = () => ({ err: makeErr('fail') });
    expect(await sendHerdrText('p1', 'abc')).toMatchObject({
      ok: false,
      error: 'herdr pane send-text failed',
    });

    execHandler = () => ({ stdout: 'typed' });
    expect(await sendHerdrText('p1', 'abc')).toEqual({ ok: true, output: 'typed' });

    // readHerdrAgentOutput
    expect(await readHerdrAgentOutput('bad!', 10)).toMatchObject({
      ok: false,
      error: 'Invalid Herdr target',
    });

    execHandler = () => ({ err: makeErr('no bin', { code: 'ENOENT' }) });
    expect(await readHerdrAgentOutput('p1', 0)).toMatchObject({
      ok: false,
      error: 'herdr CLI not available',
    });

    execHandler = () => ({ stdout: '\x1b[32mhello\x1b[0m' });
    expect(await readHerdrAgentOutput('p1', 5000, 'recent')).toEqual({
      ok: true,
      text: 'hello',
      source: 'recent',
    });

    // pane fallback ok
    execHandler = (args) => {
      if (args[0] === 'agent') return { stderr: JSON.stringify({ error: 'named agent missing' }) };
      return { stdout: 'pane-screen' };
    };
    expect(await readHerdrAgentOutput('p1', 20, 'visible')).toEqual({
      ok: true,
      text: 'pane-screen',
      source: 'visible',
    });

    // visible fails -> falls back to recent which succeeds
    execHandler = (args) => {
      if (args.includes('visible')) return { err: makeErr('fail') };
      return { stdout: 'recent-screen' };
    };
    expect(await readHerdrAgentOutput('p1', 20, 'visible')).toEqual({
      ok: true,
      text: 'recent-screen',
      source: 'recent',
    });

    // recent fails cleanly
    execHandler = () => ({ err: makeErr('fail') });
    expect(await readHerdrAgentOutput('p1', 20, 'recent')).toMatchObject({
      ok: false,
      error: 'herdr agent read failed',
    });
  });

  it('covers spawnHerdrAgent, spawnHerdrShell, closeHerdrPane, and watcher error guards', async () => {
    // spawnHerdrAgent invalid kind
    expect(await spawnHerdrAgent({ kind: 'shell' as never, cwd: '/ws' })).toMatchObject({
      ok: false,
      error: 'Unsupported Herdr agent kind: shell',
    });

    // workspace create ENOENT
    execHandler = () => ({ err: makeErr('missing', { code: 'ENOENT' }) });
    expect(await spawnHerdrAgent({ kind: 'claude', cwd: '/' })).toMatchObject({
      ok: false,
      error: 'herdr CLI not available',
    });

    // workspace create error without detail
    execHandler = () => ({ err: makeErr('fail') });
    expect(await spawnHerdrAgent({ kind: 'claude', cwd: '/ws' })).toMatchObject({
      ok: false,
      error: 'Failed to create Herdr workspace',
    });

    // malformed JSON
    execHandler = () => ({ stdout: '{bad' });
    expect(await spawnHerdrAgent({ kind: 'claude', cwd: '/ws' })).toMatchObject({
      ok: false,
      error: 'Malformed JSON from herdr workspace create',
    });

    // missing pane_id
    execHandler = () => ({ stdout: JSON.stringify({ result: { workspace: { workspace_id: 'w1' } } }) });
    expect(await spawnHerdrAgent({ kind: 'claude', cwd: '/ws' })).toMatchObject({
      ok: false,
      error: 'herdr workspace create did not return a pane_id',
    });

    // zcode ENOENT
    execHandler = (args) => {
      if (args[0] === 'workspace') {
        return {
          stdout: JSON.stringify({
            result: { workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'p1' } },
          }),
        };
      }
      return { err: makeErr('missing', { code: 'ENOENT' }) };
    };
    expect(await spawnHerdrAgent({ kind: 'zcode', cwd: '/ws', name: '1234!!!' })).toMatchObject({
      ok: false,
      error: 'herdr CLI not available',
    });

    // zcode pane run fail
    execHandler = (args) => {
      if (args[0] === 'workspace') {
        return {
          stdout: JSON.stringify({
            result: { workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'p1' } },
          }),
        };
      }
      return { err: makeErr('fail') };
    };
    expect(await spawnHerdrAgent({ kind: 'zcode', cwd: '/ws', name: 'my_agent' })).toMatchObject({
      ok: false,
      error: 'Failed to launch zcode in pane',
    });

    // zcode ok (workspace omitted, agent matched by name fallback)
    execHandler = (args) => {
      if (args[0] === 'workspace') {
        return { stdout: JSON.stringify({ result: { root_pane: { pane_id: 'p1' } } }) };
      }
      if (args[0] === 'status') return { stdout: JSON.stringify({ server: { running: true } }) };
      if (args[0] === 'api') {
        return {
          stdout: JSON.stringify({
            result: {
              snapshot: {
                agents: [
                  {
                    pane_id: 'other',
                    agent_name: 'zname',
                    workspace_id: 'w1',
                    tab_id: 't1',
                    agent: 'zcode',
                    agent_status: 'idle',
                  },
                ],
              },
            },
          }),
        };
      }
      return { stdout: '{}' };
    };
    expect(await spawnHerdrAgent({ kind: 'zcode', cwd: '/ws', label: 'Z', name: 'zname' })).toMatchObject({
      ok: true,
      paneId: 'p1',
    });

    // non-zcode start ENOENT
    execHandler = (args) => {
      if (args[0] === 'workspace') {
        return {
          stdout: JSON.stringify({
            result: { workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'p1' } },
          }),
        };
      }
      return { err: makeErr('missing', { code: 'ENOENT' }) };
    };
    expect(await spawnHerdrAgent({ kind: 'codex', cwd: '/ws' })).toMatchObject({
      ok: false,
      error: 'herdr CLI not available',
    });

    // non-zcode start fail
    execHandler = (args) => {
      if (args[0] === 'workspace') {
        return {
          stdout: JSON.stringify({
            result: { workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'p1' } },
          }),
        };
      }
      return { err: makeErr('fail') };
    };
    expect(await spawnHerdrAgent({ kind: 'codex', cwd: '/ws' })).toMatchObject({
      ok: false,
      error: 'herdr agent start failed',
    });

    // non-zcode happy path (startRes.ok=true, no json error)
    execHandler = (args) => {
      if (args[0] === 'workspace') {
        return {
          stdout: JSON.stringify({
            result: { workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'p1' } },
          }),
        };
      }
      if (args[0] === 'agent') return { stdout: '{}' };
      if (args[0] === 'status') return { stdout: JSON.stringify({ server: { running: false } }) };
      return { stdout: '{}' };
    };
    expect(await spawnHerdrAgent({ kind: 'claude', cwd: '/ws' })).toMatchObject({ ok: true, paneId: 'p1' });

    // non-zcode agent_not_ready via startRes.stdout still returns ok: true
    execHandler = (args) => {
      if (args[0] === 'workspace') {
        return {
          stdout: JSON.stringify({
            result: { workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'p1' } },
          }),
        };
      }
      if (args[0] === 'agent') return { err: makeErr('not ready', { stdout: 'agent_not_ready' }) };
      if (args[0] === 'status') return { stdout: JSON.stringify({ server: { running: false } }) };
      return { stdout: '{}' };
    };
    expect(await spawnHerdrAgent({ kind: 'codex', cwd: '/ws' })).toMatchObject({ ok: true, paneId: 'p1' });

    // spawnHerdrShell
    execHandler = () => ({ err: makeErr('missing', { code: 'ENOENT' }) });
    expect(await spawnHerdrShell({ cwd: '/' })).toMatchObject({
      ok: false,
      error: 'herdr CLI not available',
    });

    execHandler = () => ({ err: makeErr('fail') });
    expect(await spawnHerdrShell({ cwd: '/ws' })).toMatchObject({
      ok: false,
      error: 'Failed to create Herdr shell workspace',
    });

    execHandler = () => ({ stdout: '{bad' });
    expect(await spawnHerdrShell({ cwd: '/ws' })).toMatchObject({
      ok: false,
      error: 'Malformed JSON from herdr workspace create',
    });

    execHandler = () => ({ stdout: JSON.stringify({ result: { root_pane: { pane_id: 'p1' } } }) });
    expect(await spawnHerdrShell({ cwd: '/ws' })).toMatchObject({
      ok: false,
      error: 'herdr workspace create did not return a terminal_id',
    });

    execHandler = () => ({
      stdout: JSON.stringify({
        result: {
          workspace: { workspace_id: 'w1', label: 'sh' },
          root_pane: { pane_id: 'p1', terminal_id: 't1' },
        },
      }),
    });
    expect(await spawnHerdrShell({ cwd: '/ws', label: 'custom' })).toMatchObject({
      ok: true,
      terminalId: 't1',
      label: 'sh',
    });

    execHandler = () => ({
      stdout: JSON.stringify({ result: { root_pane: { terminal_id: 't2' } } }),
    });
    expect(await spawnHerdrShell({ cwd: '/ws' })).toMatchObject({ ok: true, terminalId: 't2', label: 'ws' });

    // closeHerdrPane
    expect(await closeHerdrPane('-bad')).toEqual({ ok: false, error: 'Invalid pane ID' });
    execHandler = () => ({ err: makeErr('missing', { code: 'ENOENT' }) });
    expect(await closeHerdrPane('p1')).toEqual({ ok: false, error: 'herdr CLI not available' });
    execHandler = () => ({ err: makeErr('fail') });
    expect(await closeHerdrPane('p1')).toEqual({ ok: false, error: 'herdr pane close failed' });
    execHandler = () => ({ stdout: '{}' });
    expect(await closeHerdrPane('p1')).toEqual({ ok: true });

    // startHerdrWatcher: unavailable, throw, overlap guard, listener error, pane removal, working->idle
    let step = 0;
    const stop = startHerdrWatcher(
      () => {
        throw new Error('listener boom');
      },
      25,
      async (): Promise<HerdrStatus> => {
        step += 1;
        if (step === 1) {
          await new Promise((r) => setTimeout(r, 45));
          return { available: false, running: false, sessions: [], workspaces: [], agents: [], panes: [] };
        }
        if (step === 2) throw new Error('poll boom');
        if (step === 3) {
          return {
            available: true,
            running: true,
            sessions: [],
            workspaces: [],
            panes: [],
            agents: [
              {
                paneId: '',
                workspaceId: 'w1',
                tabId: 't1',
                agent: 'claude',
                agentStatus: 'working',
                cwd: '/ws',
                focused: false,
              },
              {
                paneId: 'p1',
                workspaceId: 'w1',
                tabId: 't1',
                agent: 'claude',
                agentStatus: 'working',
                cwd: '/ws',
                focused: false,
              },
              {
                paneId: 'p2',
                workspaceId: 'w1',
                tabId: 't2',
                agent: 'claude',
                agentStatus: 'idle',
                cwd: '/ws',
                focused: false,
              },
            ],
          };
        }
        return {
          available: true,
          running: true,
          sessions: [],
          workspaces: [],
          panes: [],
          agents: [
            {
              paneId: 'p1',
              workspaceId: 'w1',
              tabId: 't1',
              agent: 'claude',
              agentStatus: step === 4 ? 'blocked' : 'idle',
              cwd: '/ws',
              focused: false,
            },
          ],
        };
      },
    );
    await new Promise((r) => setTimeout(r, 220));
    stop();
    expect(step).toBeGreaterThanOrEqual(4);
  });
});

describe('sqlite-ro.ts full branch coverage', () => {
  it('covers missing DB, empty schema, v1/v2 edge cases, circular values, errors, and close failures', () => {
    const root = makeTempDir('pd-sql-cov-');
    expect(openSqliteReadOnly('')).toBeNull();
    expect(openSqliteReadOnly(path.join(root, 'missing.db'))).toBeNull();

    // Invalid (non-SQLite) file
    const badFile = path.join(root, 'bad.db');
    fs.writeFileSync(badFile, 'not a sqlite db');
    const badDb = openSqliteReadOnly(badFile);
    if (badDb) {
      expect(sqliteTableExists(badDb, 'session')).toBe(false);
      badDb.close();
    }

    // Empty SQLite DB (no tables)
    const emptyDbPath = path.join(root, 'empty.db');
    new DatabaseSync(emptyDbPath).close();
    expect(discoverSqliteNativeSessions('opencode', [emptyDbPath], 10)).toEqual([]);
    expect(readSqliteTranscriptEvents([emptyDbPath], 's1')).toEqual({ found: false, events: [] });
    expect(peekSqliteTranscriptSummary([emptyDbPath], 's1')).toEqual({});
    expect(resolveZcodeSessionId([emptyDbPath], { pids: [1], cwd: '/ws' })).toBeUndefined();

    // v1 DB exercising all branches
    const v1Path = path.join(root, 'v1.sqlite');
    const db1 = new DatabaseSync(v1Path);
    db1.exec(`
      CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT, path TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, time_deleted INTEGER);
      CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER);
      CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER);
      CREATE TABLE session_runtime_presence (session_id TEXT, process_id INTEGER);
    `);
    db1
      .prepare('INSERT INTO session VALUES (?, NULL, NULL, ?, ?, ?, ?, NULL, NULL)')
      .run('s_skip', '/p', '', 1000, 1000);
    db1
      .prepare('INSERT INTO session VALUES (?, NULL, NULL, ?, ?, ?, ?, NULL, NULL)')
      .run('s_ok', '/p', 'A'.repeat(120), 0, 500);
    db1
      .prepare('INSERT INTO session VALUES (?, NULL, NULL, ?, ?, ?, ?, NULL, NULL)')
      .run('s_ok', '/p', 'Dup', 0, 0);
    db1
      .prepare('INSERT INTO session VALUES (?, NULL, NULL, ?, NULL, ?, ?, NULL, NULL)')
      .run('s_notitle', '/p', 1000, 2000);
    db1
      .prepare('INSERT INTO session VALUES (?, NULL, NULL, ?, ?, ?, ?, NULL, NULL)')
      .run('s_think', '/p2', 'Think', 1000, 2000);
    db1
      .prepare('INSERT INTO session VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, NULL)')
      .run('s_empty_preview', '/p3', '/p3', 'Empty', 1000, 2000);
    db1.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run('', 's_ok', 0, '{}', 0);
    db1
      .prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
      .run('m_notitle', 's_notitle', 1000, JSON.stringify({ role: 'user', text: 'Direct text' }), 0);
    db1
      .prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
      .run('m_u', 's_ok', 1000, JSON.stringify({ role: 'user', text: 'Fallback user' }), 0);
    db1.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run('m_u_empty', 's_ok', 1001, 'bad-json', 1);
    db1
      .prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
      .run('m_a', 's_ok', 2000, JSON.stringify({ role: 'assistant', error: { message: 'boom' } }), 2);
    db1
      .prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
      .run('m_a2', 's_ok', 2001, JSON.stringify({ role: 'assistant', error: 'str-err' }), 3);
    db1.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run('p0', '', 's_ok', 1000, '{}', 0);
    db1.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run('pu_bad', 'm_u', 's_ok', 1000, '   ', 0);
    db1
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run('p1', 'm_a', 's_ok', 0, JSON.stringify({ type: 'reasoning', thinking: 'hmm' }), 0);
    db1
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run('p2', 'm_a', 's_ok', 2000, JSON.stringify({ type: 'text', text: 'hello' }), 1);
    db1
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run('p3', 'm_a', 's_ok', 2001, JSON.stringify({ type: 'text', text: 'syn', synthetic: true }), 2);
    db1
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        'p4',
        'm_a',
        's_ok',
        2002,
        JSON.stringify({ type: 'tool', state: { status: 'running', input: 'x' } }),
        3,
      );
    db1
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        'p5',
        'm_a',
        's_ok',
        2003,
        JSON.stringify({ type: 'tool', callId: 'c5', name: 'run', state: { status: 'error', error: 'bad' } }),
        4,
      );
    db1
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run('p6', 'm_a', 's_ok', 2004, JSON.stringify({ type: 'tool', state: { status: 'pending' } }), 5);
    db1.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run('p7', 'm_a', 's_ok', 2005, 'not-json', 6);
    db1
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run('pt1', 'm_a', 's_think', 3000, JSON.stringify({ type: 'thinking', thinking: 'deep thought' }), 0);
    db1
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        'pt2',
        'm_a',
        's_think',
        3001,
        JSON.stringify({ type: 'tool', name: 'sh', state: { status: 'pending' } }),
        1,
      );
    db1.prepare('INSERT INTO session_runtime_presence VALUES (?, ?)').run('', 55);
    db1.close();

    const discovered = discoverSqliteNativeSessions('zcode', [path.join(root, 'missing.db'), v1Path], 10);
    expect(discovered.some((d) => d.nativeSessionId === 's_skip')).toBe(false);
    expect(discovered.find((d) => d.nativeSessionId === 's_ok')?.title.endsWith('…')).toBe(true);
    expect(discovered.find((d) => d.nativeSessionId === 's_notitle')?.title).toContain('ZCODE');

    const evs = readSqliteTranscriptEvents([path.join(root, 'missing.db'), v1Path], 's_ok', 0);
    expect(evs.found).toBe(true);
    expect(evs.events.some((e) => e.payload.type === 'system_note')).toBe(true);
    expect(readSqliteTranscriptEvents([v1Path], 'nonexistent')).toEqual({ found: false, events: [] });
    const evsAfter = readSqliteTranscriptEvents([v1Path], 's_ok', 2);
    expect(evsAfter.events.every((e) => e.seq > 2)).toBe(true);

    const peekOk = peekSqliteTranscriptSummary([path.join(root, 'missing.db'), v1Path], 's_ok');
    expect(peekOk.activeTool).toBeUndefined();
    expect(peekOk.lastPreview).toBe('hello');
    const peekThink = peekSqliteTranscriptSummary([v1Path], 's_think');
    expect(peekThink.lastPreview).toContain('思考：deep thought');
    expect(peekThink.activeTool).toBe('sh');
    expect(peekSqliteTranscriptSummary([v1Path], 's_empty_preview').lastPreview).toBeUndefined();
    expect(peekSqliteTranscriptSummary([v1Path], 'missing_id')).toEqual({});

    expect(
      resolveZcodeSessionId([path.join(root, 'missing.db'), v1Path], { pids: [55, -2], cwd: '/p' }),
    ).toBe('s_notitle');
    expect(resolveZcodeSessionId([v1Path], { pids: [], cwd: '' })).toBeUndefined();

    // v2 DB exercising call_id, text fallback, and catch/close guards
    const v2Path = path.join(root, 'v2.db');
    const db2 = new DatabaseSync(v2Path);
    db2.exec(`
      CREATE TABLE session_v2 (id TEXT, parent_id TEXT, directory TEXT, path TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
      CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, data TEXT);
    `);
    db2
      .prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, NULL, ?, NULL, NULL, NULL)')
      .run('v2_1', '/d', 'Title');
    db2
      .prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
      .run('um1', 'v2_1', 'user', 0, 1000, JSON.stringify({ role: 'user' }));
    db2
      .prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('um1', 'v2_1', 0, 'text', null, 1000, JSON.stringify({ text: 'hi' }));
    db2
      .prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
      .run('am1', 'v2_1', 'assistant', 1, 1001, JSON.stringify({ role: 'assistant' }));
    db2
      .prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(
        'am1',
        'v2_1',
        0,
        'tool',
        'cid1',
        1001,
        JSON.stringify({ tool: 't', state: { status: 'completed', input: { a: 1 }, output: null } }),
      );
    db2
      .prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('am1', 'v2_1', 1, 'reasoning', null, 1002, JSON.stringify({ text: 'r' }));
    db2
      .prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('am1', 'v2_1', 2, 'text', null, 1003, JSON.stringify({ text: 'done' }));
    db2.close();
    expect(readSqliteTranscriptEvents([v2Path], 'v2_1').events.map((e) => e.payload.type)).toEqual([
      'user_message',
      'tool_start',
      'tool_result',
      'thinking_delta',
      'text_delta',
    ]);
    expect(peekSqliteTranscriptSummary([v2Path], 'v2_1').lastPreview).toBe('done');
    expect(discoverSqliteNativeSessions('opencode', [v2Path], 10)[0]?.title).toBe('Title');
    // Both lastText and activeTool in recentParts triggers early break
    const breakDb = path.join(root, 'break.sqlite');
    const bdb = new DatabaseSync(breakDb);
    bdb.exec(`
      CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT, path TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, time_deleted INTEGER);
      CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER);
      CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER);
    `);
    bdb
      .prepare('INSERT INTO session VALUES (?, NULL, ?, ?, ?, 1000, 2000, NULL, NULL)')
      .run('sb', '/d', '/d', 'Break');
    bdb
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        'bp1',
        'bm1',
        'sb',
        2001,
        JSON.stringify({ type: 'tool', tool: 'bash', state: { status: 'running' } }),
        1,
      );
    bdb
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
      .run('bp2', 'bm1', 'sb', 2000, JSON.stringify({ type: 'text', text: 'working' }), 0);
    bdb.close();
    expect(peekSqliteTranscriptSummary([breakDb], 'sb')).toMatchObject({
      lastPreview: 'working',
      activeTool: 'bash',
    });
  });

  it('covers node:sqlite query/close catch blocks and missing DatabaseSync fallback', async () => {
    const fakePath = path.join(makeTempDir('pd-sql-mock-'), 'fake.db');
    fs.writeFileSync(fakePath, '');

    const throwingDb: SqliteDatabaseLike = {
      prepare: (sql: string) => {
        if (sql.includes('sqlite_master')) {
          return {
            all: () => [],
            get: () => ({ name: 'ok' }),
          };
        }
        throw new Error('query fail');
      },
      close: () => {
        throw new Error('close fail');
      },
    };
    const alwaysThrowDb: SqliteDatabaseLike = {
      prepare: () => {
        throw new Error('master fail');
      },
      close: () => {},
    };
    expect(sqliteTableExists(alwaysThrowDb, 'session')).toBe(false);

    vi.resetModules();
    vi.doMock('node:module', () => ({
      createRequire: () => () => ({
        DatabaseSync: class {
          prepare = throwingDb.prepare;
          close = throwingDb.close;
        },
      }),
    }));
    const modThrow = await import('../adapters/sqlite-ro.js');
    expect(modThrow.discoverSqliteNativeSessions('zcode', [fakePath], 5)).toEqual([]);
    expect(modThrow.readSqliteTranscriptEvents([fakePath], 's1')).toEqual({ found: false, events: [] });
    expect(modThrow.resolveZcodeSessionId([fakePath], { pids: [1], cwd: '/ws' })).toBeUndefined();
    expect(modThrow.peekSqliteTranscriptSummary([fakePath], 's1')).toEqual({});

    // Custom mock where COUNT(*) returns undefined (covers cntRow?.cnt ?? 0)
    vi.resetModules();
    vi.doMock('node:module', () => ({
      createRequire: () => () => ({
        DatabaseSync: class {
          prepare(sql: string) {
            if (sql.includes('sqlite_master')) return { all: () => [], get: () => ({ name: 'ok' }) };
            if (sql.includes('COUNT(*)')) return { all: () => [], get: () => undefined };
            return {
              all: () => [
                { id: 's_nocnt', directory: '/d', title: 'T', time_created: 1000, time_updated: 2000 },
              ],
              get: () => undefined,
            };
          }
          close() {}
        },
      }),
    }));
    const modNoCnt = await import('../adapters/sqlite-ro.js');
    expect(modNoCnt.discoverSqliteNativeSessions('zcode', [fakePath], 5)[0]?.messageCount).toBe(0);

    vi.resetModules();
    vi.doMock('node:module', () => ({
      createRequire: () => () => ({}),
    }));
    const modNoFn = await import('../adapters/sqlite-ro.js');
    expect(modNoFn.openSqliteReadOnly(fakePath)).toBeNull();

    vi.resetModules();
    vi.doMock('node:module', () => ({
      createRequire: () => () => {
        throw new Error('no sqlite');
      },
    }));
    const modNoMod = await import('../adapters/sqlite-ro.js');
    expect(modNoMod.openSqliteReadOnly(fakePath)).toBeNull();

    vi.resetModules();
    vi.doUnmock('node:module');
  });

  it('covers openSqliteReadOnly constructor throwing', async () => {
    const fakePath = path.join(makeTempDir('pd-sql-ctor-'), 'boom.db');
    fs.writeFileSync(fakePath, '');
    vi.resetModules();
    vi.doMock('node:module', () => ({
      createRequire: () => () => ({
        DatabaseSync: class {
          constructor() {
            throw new Error('open fail');
          }
        },
      }),
    }));
    const mod = await import('../adapters/sqlite-ro.js');
    expect(mod.openSqliteReadOnly(fakePath)).toBeNull();
    vi.resetModules();
    vi.doUnmock('node:module');
  });
});

describe('transcripts.ts full branch coverage', () => {
  it('covers safety checks, defaults, watch paths, caching, and extractLatestTurnReply', async () => {
    expect(await readNativeTranscriptEvents('agy', '..', 0)).toEqual([]);
    expect(await readNativeTranscriptEvents('agy', 'bad\0id', 0)).toEqual([]);
    expect(await readNativeTranscriptEvents('pi', '/a/../b.jsonl', 0)).toEqual([]);
    expect(resolveNativeTranscriptWatchPath('opencode', 'id')).toBeNull();
    expect(resolveNativeTranscriptWatchPath('zcode', 'id')).toBeNull();
    expect(resolveNativeTranscriptWatchPath('agy', '..')).toBeNull();
    expect(resolveCanonicalAgySession('..')).toEqual({
      sessionId: '..',
      wasSubagent: false,
      subagentIds: [],
    });
    expect(resolveCanonicalClaudeSession('..')).toEqual({
      sessionId: '..',
      wasSubagent: false,
      subagentIds: [],
    });
    expect(resolveCanonicalCodexSession('..')).toEqual({
      sessionId: '..',
      wasSubagent: false,
      subagentIds: [],
    });
    expect(detectActiveAgySubagents('..')).toEqual({ activeCount: 0 });
    expect(detectActiveClaudeSubagents('..')).toEqual({ activeCount: 0 });
    expect(detectActiveCodexSubagents('..')).toEqual({ activeCount: 0 });
    expect(peekNativeTranscriptSummary('agy', '..')).toEqual({});
    expect(peekNativeTranscriptSummary('opencode', 'missing', { opencodeDbPaths: [] })).toEqual({});
    expect(resolveZcodeNativeSessionId({ cwd: '/none' }, { zcodeDbPaths: [] })).toBeUndefined();

    // extractLatestTurnReply
    expect(extractLatestTurnReply([])).toEqual({ text: '', toolCount: 0, isThinking: false });
    const sampleEvents: ChatEvent[] = [
      { seq: 1, sessionId: 's', timestamp: 't', payload: { type: 'user_message', text: 'q' } },
      {
        seq: 2,
        sessionId: 's',
        timestamp: 't',
        payload: {
          type: 'tool_start',
          turnId: 't1',
          toolId: '1',
          toolName: 'default_api:read_file',
          input: '{}',
        },
      },
      {
        seq: 3,
        sessionId: 's',
        timestamp: 't',
        payload: { type: 'text_delta', turnId: 't1', text: 'part1' },
      },
      {
        seq: 4,
        sessionId: 's',
        timestamp: 't',
        payload: { type: 'thinking_delta', turnId: 't1', text: 'hmm' },
      },
    ];
    expect(extractLatestTurnReply(sampleEvents)).toEqual({
      text: 'part1',
      toolCount: 1,
      lastToolName: 'read_file',
      isThinking: true,
    });
    expect(
      extractLatestTurnReply([
        { seq: 1, sessionId: 's', timestamp: 't', payload: { type: 'text_delta', turnId: 't1', text: 'hi' } },
      ]),
    ).toEqual({ text: 'hi', toolCount: 0, lastToolName: undefined, isThinking: false });

    // Default roots call (uses fake homedir)
    const fakeHome = makeTempDir('pd-home-');
    const origHome = os.homedir;
    vi.spyOn(os, 'homedir').mockReturnValue(fakeHome);
    const agyFp = writeJsonl(
      path.join(
        fakeHome,
        '.gemini',
        'antigravity',
        'brain',
        'def-agy',
        '.system_generated',
        'logs',
        'transcript.jsonl',
      ),
      [{ type: 'USER_INPUT', content: 'hi' }],
    );
    expect(resolveNativeTranscriptWatchPath('agy', 'def-agy')).toBe(agyFp);
    // Cache hit & stale cache eviction
    expect(resolveNativeTranscriptWatchPath('agy', 'def-agy')).toBe(agyFp);
    const e1 = await readNativeTranscriptEvents('agy', 'def-agy', 0);
    const e2 = await readNativeTranscriptEvents('agy', 'def-agy', 10);
    expect(e1).toHaveLength(1);
    expect(e2).toEqual([]);
    const p1 = peekNativeTranscriptSummary('agy', 'def-agy');
    const p2 = peekNativeTranscriptSummary('agy', 'def-agy');
    expect(p1).toEqual(p2);
    // Delete file to trigger cache deletion path
    fs.unlinkSync(agyFp);
    expect(resolveNativeTranscriptWatchPath('agy', 'def-agy')).toBeNull();
    expect(origHome).toBeTypeOf('function');
  });

  it('covers AGY subagents, hydration, parent tail commands, and all record variants', async () => {
    const root = makeTempDir('pd-agy-cov-');
    const geminiDir = path.join(root, '.gemini');
    const brain = path.join(geminiDir, 'antigravity-cli', 'brain');
    const roots = { geminiDir, claudeDirs: [], codexDirs: [] };
    const nowSec = Math.floor(Date.now() / 1000);

    const parentId = 'agy-parent-cov';
    const childSentId = 'agy-child-sent';
    const childKilledId = 'agy-child-killed';
    const childGenericId = 'agy-child-generic';
    const childSysId = 'agy-child-sys';
    const childEmptyId = 'agy-child-empty';
    const childUserId = 'agy-child-user';
    const childRunningId = 'agy-child-run';

    // Huge single-line JSON tail test (>64KB without preceding newline)
    const parentFile = writeJsonl(
      path.join(brain, parentId, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        'bad-json',
        JSON.stringify({ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'no sender' }),
        JSON.stringify({ type: 'USER_INPUT', content: '<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>Ask' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          thought: 'thinking...',
          response: 'resp',
          tool_calls: [
            null,
            { name: 'send_message', args: { Recipient: `"${childSentId}"` } },
            {
              name: 'manage_subagents',
              args: { Action: '"kill"', ConversationIds: JSON.stringify([childKilledId]) },
            },
            { name: 'manage_subagents', args: { Action: '"kill"', ConversationIds: `"${childKilledId}"` } },
            { name: 'manage_subagents', args: { Action: '"kill"', ConversationIds: [childKilledId] } },
            { name: 'manage_subagents', args: { Action: '"kill"', ConversationIds: childKilledId } },
            { name: 'manage_subagents', args: { Action: '"kill"', ConversationIds: '' } },
            { name: 'manage_subagents', args: { Action: '"kill"', ConversationIds: 123 } },
            { name: 'manage_subagents', args: { Action: '"kill_all"' } },
            { name: 'send_message', args: { Recipient: `"${childGenericId}"` } },
            { name: 'send_message', args: { Recipient: '"bad\\\\unclosed' } },
          ],
        }),
        JSON.stringify({ type: 'GENERIC', content: `{"conversationId": "${childSysId}"}` }),
        JSON.stringify({ type: 'GENERIC', content: `{"conversationId": "${childRunningId}"}` }),
        JSON.stringify({ type: 'ERROR_MESSAGE', error: 'tool fail' }),
        JSON.stringify({ type: 'ERROR_MESSAGE', message: 'standalone err' }),
        JSON.stringify({ type: 'user', message: { content: ['fallback user'] } }),
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'fallback asst' }] },
        }),
        JSON.stringify({ type: 'TOOL_RESULT' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'x'.repeat(70000) }),
      ],
      nowSec - 1,
    );

    // Line-index hydration (no step_index) + invalid line in full transcript
    const hydId = 'agy-hyd-line';
    const hydDir = path.join(brain, hydId, '.system_generated', 'logs');
    writeJsonl(path.join(hydDir, 'transcript.jsonl'), [
      { type: 'USER_INPUT', content: 'normal' },
      { type: 'PLANNER_RESPONSE', content: '<truncated 10 bytes>' },
    ]);
    writeJsonl(path.join(hydDir, 'transcript_full.jsonl'), [
      '{bad',
      { type: 'PLANNER_RESPONSE', content: 'hydrated full content' },
    ]);
    const hydEvents = await readNativeTranscriptEvents('agy', hydId, 0, roots);
    expect(hydEvents[1]?.payload).toMatchObject({ type: 'text_delta', text: 'hydrated full content' });

    writeJsonl(
      path.join(brain, childSentId, '.system_generated', 'logs', 'transcript.jsonl'),
      [{ type: 'GENERIC', content: `Message sent to "${parentId}"` }],
      nowSec - 30,
    );
    writeJsonl(
      path.join(brain, childGenericId, '.system_generated', 'logs', 'transcript.jsonl'),
      [{ type: 'GENERIC', content: 'still working' }],
      nowSec - 1,
    );
    writeJsonl(
      path.join(brain, childSysId, '.system_generated', 'logs', 'transcript.jsonl'),
      [{ type: 'SYSTEM_MESSAGE', content: 'woke up' }],
      nowSec - 1,
    );
    writeJsonl(
      path.join(brain, childEmptyId, '.system_generated', 'logs', 'transcript.jsonl'),
      ['{bad'],
      nowSec - 1,
    );
    writeJsonl(
      path.join(brain, childUserId, '.system_generated', 'logs', 'transcript.jsonl'),
      [{ type: 'USER_INPUT', content: 'not a subagent' }],
      nowSec - 1,
    );
    writeJsonl(
      path.join(brain, childRunningId, '.system_generated', 'logs', 'transcript.jsonl'),
      [{ type: 'PLANNER_RESPONSE', status: 'STREAMING' }],
      nowSec - 1,
    );

    const active = detectActiveAgySubagents(parentId, {
      hintedSubagentIds: [childEmptyId, childUserId, 'missing-child'],
      roots,
      nowMs: nowSec * 1000,
    });
    expect(active.activeCount).toBe(3);

    const parentEvents = await readNativeTranscriptEvents('agy', parentId, 0, roots);
    expect(parentEvents.some((e) => e.payload.type === 'tool_result' && e.payload.isError)).toBe(true);
    expect(parentEvents.some((e) => e.payload.type === 'text_delta')).toBe(true);
    const errOnlyId = 'agy-err-only';
    writeJsonl(path.join(brain, errOnlyId, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'ERROR_MESSAGE', message: 'standalone err' },
    ]);
    const errOnlyEvents = await readNativeTranscriptEvents('agy', errOnlyId, 0, roots);
    expect(errOnlyEvents[0]?.payload).toMatchObject({
      type: 'system_note',
      level: 'error',
      text: 'standalone err',
    });
    expect(parentFile).toBeTruthy();

    // Parent transcript metadata: subagent-only & empty transcripts skipped
    writeJsonl(path.join(brain, 'agy-sub-only', '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'SYSTEM_MESSAGE', content: `[Message] sender=${parentId}` },
    ]);
    writeJsonl(path.join(brain, 'agy-empty', '.system_generated', 'logs', 'transcript.jsonl'), ['{bad']);
    const discovered = await discoverNativeSessions(10, roots);
    expect(discovered.some((s) => s.nativeSessionId === 'agy-sub-only')).toBe(false);
    expect(discovered.some((s) => s.nativeSessionId === 'agy-empty')).toBe(false);
    // Re-read childUserId parentId for cache hit + PLANNER_RESPONSE break
    writeJsonl(path.join(brain, 'agy-pr-first', '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'PLANNER_RESPONSE', content: 'no sender' },
    ]);
    expect(resolveCanonicalAgySession('agy-pr-first', roots).wasSubagent).toBe(false);
    expect(resolveCanonicalAgySession('missing-agy', roots).wasSubagent).toBe(false);
  });

  it('covers Claude, Codex, Pi/OMP discovery, fallback prefix lookup, and edge cases', async () => {
    const root = makeTempDir('pd-multi-cov-');
    const claudeDir = path.join(root, '.claude');
    const codexDir = path.join(root, '.codex');
    const piDir = path.join(root, '.pi', 'agent');
    const ompDir = path.join(root, '.omp', 'agent');
    const nowSec = Math.floor(Date.now() / 1000);

    // Claude: filename != sessionId, string assistant content, last-prompt fallback, subagent without parent
    const claudeProj = path.join(claudeDir, 'projects', 'p1');
    writeJsonl(path.join(claudeProj, 'renamed.jsonl'), [
      '{bad',
      { type: 'last-prompt', sessionId: 'cl-by-sid', lastPrompt: 'Last prompt title' },
      { type: 'assistant', sessionId: 'cl-by-sid', message: { content: 'plain string reply' } },
      {
        type: 'user',
        sessionId: 'cl-by-sid',
        message: { content: [{ type: 'tool_result', content: 'ok' }, null] },
      },
    ]);
    writeJsonl(path.join(claudeProj, 'empty.jsonl'), ['{bad']);
    // Subagent whose meta.json is invalid JSON & whose parent does not exist
    writeJsonl(
      path.join(claudeProj, 'missing-parent', 'subagents', 'agent-orphan.jsonl'),
      [{ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }], stop_reason: 'max_tokens' } }],
      nowSec - 1,
    );
    fs.writeFileSync(path.join(claudeProj, 'missing-parent', 'subagents', 'agent-orphan.meta.json'), '{bad');
    // Subagent whose filename matches dir parentId fallback
    writeJsonl(
      path.join(claudeProj, 'cl-by-sid', 'subagents', 'agent-dir-fb.jsonl'),
      [
        '{bad',
        {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' },
        },
      ],
      nowSec - 1,
    );
    fs.writeFileSync(path.join(claudeProj, 'cl-by-sid', 'subagents', 'agent-dir-fb.meta.json'), 'null');

    // Codex: prefix lookup, cycle, top-level parent_thread_id, empty reasoning/content, legacy item.completed
    const cxDir = path.join(codexDir, 'sessions', '2026');
    writeJsonl(path.join(cxDir, 'renamed-cx.jsonl'), [
      { type: 'session_meta', payload: { id: 'cx-by-sid', cwd: '/cx' } },
      { type: 'thread.started', thread_id: 'cx-by-sid' },
      {
        type: 'response_item',
        payload: { type: 'reasoning', content: [{ type: 'text', text: 'from content' }] },
      },
      { type: 'response_item', payload: { type: 'reasoning', text: 'direct reasoning' } },
      {
        type: 'response_item',
        payload: { type: 'local_shell_call', call_id: 'sh1', action: { command: ['ls', '-la'] } },
      },
      {
        type: 'response_item',
        payload: { type: 'local_shell_call', call_id: 'sh2', action: { command: 'pwd' } },
      },
      { type: 'response_item', payload: { type: 'web_search_call', call_id: 'ws0' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'ev user' } },
      { type: 'event_msg', payload: { type: 'agent_message', message: 'ev agent' } },
      { type: 'item.completed', item: { type: 'agent_message', text: 'legacy msg' } },
      { type: 'item.completed', item: { type: 'reasoning', text: 'legacy reason' } },
      {
        type: 'item.completed',
        item: {
          type: 'command_execution',
          id: 'lc1',
          command: 'echo',
          aggregated_output: 'ok',
          exit_code: 1,
        },
      },
    ]);
    writeJsonl(
      path.join(cxDir, 'cx-cyc-a.jsonl'),
      [
        {
          type: 'session_meta',
          payload: { id: 'cx-cyc-a', source: 'subagent', parent_thread_id: 'cx-cyc-b' },
        },
      ],
      nowSec - 1,
    );
    writeJsonl(
      path.join(cxDir, 'cx-cyc-b.jsonl'),
      [
        {
          type: 'session_meta',
          payload: { id: 'cx-cyc-b', source: 'subagent', parent_thread_id: 'cx-cyc-a' },
        },
        { type: 'response_item', payload: { type: 'local_shell_call' } },
        { type: 'response_item', payload: { type: 'tool_search_call' } },
        { type: 'response_item', payload: { type: 'tool_search_output' } },
      ],
      nowSec - 1,
    );
    writeJsonl(path.join(cxDir, 'cx-empty.jsonl'), ['{bad']);

    // Pi/OMP: compaction, errorMessage, string assistant content, prefix lookup, no-underscore filename
    const piFile = writeJsonl(path.join(piDir, 'sessions', 'no-underscore.jsonl'), [
      '{bad',
      { type: 'session', id: 'pi-inner-id', cwd: '/pi' },
      { type: 'message', message: { role: 'user', timestamp: 1700000000000, content: 'hi' } },
      { type: 'message', message: { role: 'assistant', content: 'string pi', errorMessage: 'pi err' } },
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'pithink' },
            { type: 'tool_use', id: 'ptu', name: 'grep', input: { q: 1 } },
          ],
        },
      },
      {
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'ptu', details: { ok: true }, isError: true },
      },
      { type: 'compaction', summary: 'compact summary' },
      { type: 'compaction' },
    ]);
    writeJsonl(path.join(ompDir, 'sessions', 'omp-empty.jsonl'), ['{bad']);
    // Pi absolute path that doesn't exist inside sessionsDir
    const outsidePi = path.join(root, 'outside.jsonl');
    fs.writeFileSync(outsidePi, '{}\n');

    const roots = {
      geminiDir: path.join(root, '.gemini'),
      claudeDirs: [claudeDir],
      codexDirs: [codexDir],
      piDirs: [piDir],
      ompDirs: [ompDir],
      opencodeDbPaths: [],
      zcodeDbPaths: [],
    };

    const sessions = await discoverNativeSessions(50, roots);
    expect(sessions.find((s) => s.nativeSessionId === 'cl-by-sid')?.title).toBe('Last prompt title');
    expect(sessions.find((s) => s.nativeSessionId === 'cx-by-sid')?.title).toBe('ev user');
    expect(sessions.find((s) => s.nativeSessionId === 'pi-inner-id')).toBeTruthy();

    // Prefix lookup paths
    const clEvs = await readNativeTranscriptEvents('claude', 'cl-by-sid', 0, roots);
    expect(
      clEvs.some((e) => e.payload.type === 'text_delta' && e.payload.text === 'plain string reply'),
    ).toBe(true);
    expect(await readNativeTranscriptEvents('claude', 'missing-cl', 0, roots)).toEqual([]);

    expect(resolveCanonicalClaudeSession('agent-orphan', roots).wasSubagent).toBe(false);
    expect(resolveCanonicalClaudeSession('agent-dir-fb', roots)).toEqual({
      sessionId: 'cl-by-sid',
      wasSubagent: true,
      subagentIds: ['agent-dir-fb'],
    });
    expect(resolveCanonicalClaudeSession('nonexistent-sub', roots).wasSubagent).toBe(false);

    const cxEvs = await readNativeTranscriptEvents('codex', 'cx-by-sid', 0, roots);
    expect(cxEvs.some((e) => e.payload.type === 'thinking_delta' && e.payload.text === 'from content')).toBe(
      true,
    );
    expect(
      cxEvs.some((e) => e.payload.type === 'thinking_delta' && e.payload.text === 'direct reasoning'),
    ).toBe(true);
    expect(cxEvs.some((e) => e.payload.type === 'tool_start' && e.payload.toolName === 'shell')).toBe(true);
    expect(cxEvs.some((e) => e.payload.type === 'tool_result' && e.payload.isError)).toBe(true);
    expect(await readNativeTranscriptEvents('codex', 'missing-cx', 0, roots)).toEqual([]);
    expect(resolveCanonicalCodexSession('cx-cyc-a', roots).sessionId).toBe('cx-cyc-b');
    expect(detectActiveCodexSubagents('cx-cyc-a', { roots, nowMs: nowSec * 1000 }).activeCount).toBe(1);
    expect(peekNativeTranscriptSummary('codex', 'cx-by-sid', roots).lastPreview).toBe('legacy msg');

    const piEvs = await readNativeTranscriptEvents('pi', 'pi-inner-id', 0, roots);
    expect(piEvs.some((e) => e.payload.type === 'system_note' && e.payload.level === 'error')).toBe(true);
    expect(piEvs.filter((e) => e.payload.type === 'system_note' && e.payload.level === 'info')).toHaveLength(
      2,
    );
    expect(peekNativeTranscriptSummary('pi', piFile, roots).lastPreview).toBe('string pi');
    const piThinkFile = writeJsonl(path.join(piDir, 'sessions', 'think-only.jsonl'), [
      { type: 'session', id: 'pi-think-id', cwd: '/pi' },
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'pithink' }] },
      },
    ]);
    expect(peekNativeTranscriptSummary('pi', piThinkFile, roots).lastPreview).toBe('思考：pithink');
    expect(await readNativeTranscriptEvents('pi', outsidePi, 0, roots)).toEqual([]);
    expect(await readNativeTranscriptEvents('pi', 'missing-pi', 0, roots)).toEqual([]);

    // Active claude subagent returns 0 when parent missing or finished
    expect(detectActiveClaudeSubagents('missing-cl', { roots })).toEqual({ activeCount: 0 });
    expect(detectActiveClaudeSubagents('cl-by-sid', { roots, nowMs: nowSec * 1000 })).toEqual({
      activeCount: 0,
    });
  });

  it('covers LRU eviction, readBoundedTail retries, empty usage, codex/claude/agy edge paths, and fs error catches', async () => {
    const root = makeTempDir('pd-edge-cov-');
    const geminiDir = path.join(root, '.gemini');
    const brain = path.join(geminiDir, 'antigravity-cli', 'brain');
    const claudeDir = path.join(root, '.claude');
    const codexDir = path.join(root, '.codex');
    const nowSec = Math.floor(Date.now() / 1000);
    const roots = { geminiDir, claudeDirs: [claudeDir], codexDirs: [codexDir] };

    // 1. isSafeNativeLookup final return false
    expect(await readNativeTranscriptEvents('agy', '../escape', 0, roots)).toEqual([]);

    // 2. readBoundedTail retry (>64KB single final line, and >512KB single final line)
    const retry64Id = 'agy-tail-retry-64';
    writeJsonl(path.join(brain, retry64Id, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', content: 'head' },
      { type: 'PLANNER_RESPONSE', content: `mid ${'a'.repeat(80000)}` },
    ]);
    expect(peekNativeTranscriptSummary('agy', retry64Id, roots).lastPreview?.endsWith('…')).toBe(true);

    const retry512Id = 'agy-tail-retry-512';
    writeJsonl(path.join(brain, retry512Id, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'PLANNER_RESPONSE', content: 'b'.repeat(540000) },
    ]);
    expect(peekNativeTranscriptSummary('agy', retry512Id, roots).lastPreview).toBeUndefined();

    // 3. AGY child with Message sent to parent (>15s ago) via hintedSubagentIds
    const agyP = 'agy-hint-p';
    const agySent = 'agy-hint-sent';
    writeJsonl(path.join(brain, agyP, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', content: 'hi' },
      { type: 'PLANNER_RESPONSE', content: 'ok' },
    ]);
    writeJsonl(
      path.join(brain, agySent, '.system_generated', 'logs', 'transcript.jsonl'),
      [{ type: 'GENERIC', content: `Message sent to "${agyP}"` }],
      nowSec - 30,
    );
    expect(
      detectActiveAgySubagents(agyP, { hintedSubagentIds: [agySent], roots, nowMs: nowSec * 1000 })
        .activeCount,
    ).toBe(0);

    // 4. AGY parent tail cache hit + invalid unquoteAgyArg + AGY user/assistant fallback & empty tool/content
    const agyMisc = 'agy-misc-1';
    writeJsonl(path.join(brain, agyMisc, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', content: 'ask' },
      { type: 'PLANNER_RESPONSE', content: 'plain content', tool_calls: [{ name: 'read' }] },
      { type: 'GENERIC', content: 'ok' },
      { type: 'user', content: 'fallback str user' },
      { type: 'assistant', content: 'fallback str asst' },
      { type: 'PLANNER_RESPONSE', content: 'after fallback' },
    ]);
    expect((await readNativeTranscriptEvents('agy', agyMisc, 0, roots)).length).toBeGreaterThanOrEqual(5);
    expect(peekNativeTranscriptSummary('agy', agyMisc, roots).lastPreview).toBe('after fallback');
    // Second call hits agyParentTailCache
    expect(detectActiveAgySubagents(agyMisc, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);

    // 5. AGY inspectMetadata with Claude-style user record + cwd
    writeJsonl(path.join(brain, 'agy-meta-user', '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'user', cwd: '/ws/meta', message: { content: 'meta prompt' } },
    ]);

    // 6. Claude: user array text blocks, empty usage {}, compact_boundary without content/meta, subagent max_tokens/end_turn/turn_duration
    const clEdge = 'cl-edge-1';
    const clProj = path.join(claudeDir, 'projects', 'pe');
    writeJsonl(path.join(clProj, `${clEdge}.jsonl`), [
      {
        type: 'user',
        sessionId: clEdge,
        message: { role: 'user', content: [{ type: 'text', text: 'blk prompt' }] },
      },
      {
        type: 'assistant',
        sessionId: clEdge,
        message: { content: [{ type: 'text', text: 'reply' }], usage: {} },
      },
      { type: 'system', subtype: 'compact_boundary' },
      { type: 'system', subtype: 'turn_duration', durationMs: 10 },
    ]);
    writeJsonl(
      path.join(clProj, clEdge, 'subagents', 'agent-td.jsonl'),
      [
        '{bad',
        {
          type: 'assistant',
          message: { content: [{ type: 'tool_use', name: 'Bash' }], stop_reason: 'tool_use' },
        },
        { type: 'system', subtype: 'turn_duration', durationMs: 10 },
      ],
      nowSec - 1,
    );
    writeJsonl(
      path.join(clProj, clEdge, 'subagents', 'agent-mt.jsonl'),
      [{ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }], stop_reason: 'max_tokens' } }],
      nowSec - 1,
    );
    const clEdgeEvs = await readNativeTranscriptEvents('claude', clEdge, 0, roots);
    expect(clEdgeEvs.map((e) => e.payload.type)).toEqual([
      'user_message',
      'text_delta',
      'system_note',
      'turn_end',
    ]);
    expect(clEdgeEvs[2]?.payload).toMatchObject({ type: 'system_note', text: '[上下文已压缩]' });
    expect(detectActiveClaudeSubagents(clEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);
    expect(peekNativeTranscriptSummary('claude', clEdge, roots).activeTool).toBeUndefined();

    // 7. Codex: event_msg agent_reasoning, empty token_usage {}, web_search_call empty action, thread.started header lookup, peek AgentMessage & Reasoning
    const cxEdge = 'cx-edge-1';
    const cxDir = path.join(codexDir, 'sessions', '2026');
    writeJsonl(path.join(cxDir, 'rollout-header-only.jsonl'), [
      { type: 'thread.started', thread_id: cxEdge },
      { type: 'token_usage_record', payload: { usage: {} } },
      { type: 'event_msg', payload: { type: 'agent_reasoning', text: 'ev reason' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: {} } } },
      { type: 'response_item', payload: { type: 'web_search_call', call_id: 'ws_e', action: {} } },
      {
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'Reasoning', raw_content: [{ type: 'text', text: 'raw r' }] },
        },
      },
      {
        type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'Reasoning', summary_text: ['sum r'] } },
      },
      {
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'AgentMessage', content: [{ type: 'text', text: 'am txt' }] },
        },
      },
    ]);
    const cxEdgeEvs = await readNativeTranscriptEvents('codex', cxEdge, 0, roots);
    expect(cxEdgeEvs.some((e) => e.payload.type === 'thinking_delta' && e.payload.text === 'ev reason')).toBe(
      true,
    );
    expect(
      cxEdgeEvs.some((e) => e.payload.type === 'tool_start' && e.payload.toolName === 'web_search'),
    ).toBe(true);
    expect(peekNativeTranscriptSummary('codex', cxEdge, roots).lastPreview).toBe('am txt');

    // Codex subagent with task_complete & tool_search_output clears isRunning/tool
    const cxDoneChild = 'cx-done-child';
    writeJsonl(
      path.join(cxDir, `rollout-${cxDoneChild}.jsonl`),
      [
        {
          type: 'session_meta',
          payload: { id: cxDoneChild, source: { subagent: { thread_spawn: { parent_thread_id: cxEdge } } } },
        },
        '{bad',
        { type: 'event_msg', payload: { type: 'task_started' } },
        { type: 'response_item', payload: { type: 'tool_search_call' } },
        { type: 'response_item', payload: { type: 'tool_search_output' } },
        { type: 'event_msg', payload: { type: 'task_complete' } },
      ],
      nowSec - 1,
    );
    expect(detectActiveCodexSubagents(cxEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);

    // 8. discoverNativeSessions limit cap + dedup + LRU eviction (>200 entries)
    const fakeHomeLru = makeTempDir('pd-lru-');
    vi.spyOn(os, 'homedir').mockReturnValue(fakeHomeLru);
    const lruBrain = path.join(fakeHomeLru, '.gemini', 'antigravity-cli', 'brain');
    for (let i = 0; i < 205; i += 1) {
      const id = `lru-${i}`;
      writeJsonl(path.join(lruBrain, id, '.system_generated', 'logs', 'transcript.jsonl'), [
        { type: 'USER_INPUT', content: `m${i}` },
      ]);
      peekNativeTranscriptSummary('agy', id);
    }
    expect(
      (
        await discoverNativeSessions(3, {
          geminiDir: path.join(fakeHomeLru, '.gemini'),
          claudeDirs: [],
          codexDirs: [],
        })
      ).length,
    ).toBe(3);

    // 9. fs error catch paths (readdirSync / readFileSync / statSync throwing)
    const origStat = fs.statSync;
    vi.spyOn(fs, 'statSync').mockImplementation((p, opts) => {
      if (String(p).includes('agy-hint-p')) throw new Error('stat fail');
      return origStat(p as fs.PathLike, opts as never);
    });
    expect(resolveCanonicalAgySession(agyP, roots).wasSubagent).toBe(false);
    expect(peekNativeTranscriptSummary('agy', agyP, roots)).toEqual({});
    const agyStatHome = makeTempDir('pd-stathome-');
    writeJsonl(
      path.join(
        agyStatHome,
        '.gemini',
        'antigravity-cli',
        'brain',
        agyP,
        '.system_generated',
        'logs',
        'transcript.jsonl',
      ),
      [{ type: 'USER_INPUT', content: 'hi' }],
    );
    vi.spyOn(os, 'homedir').mockReturnValue(agyStatHome);
    expect(await readNativeTranscriptEvents('agy', agyP, 0)).toEqual([]);
    expect(detectActiveAgySubagents(agyP, { roots })).toEqual({ activeCount: 0 });
    vi.restoreAllMocks();

    const origReadFile = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
      if (String(p).includes('agy-hint-p') || String(p).includes('transcript_full.jsonl')) {
        throw new Error('read fail');
      }
      return origReadFile(p as fs.PathLike, enc as never);
    });
    expect(await readNativeTranscriptEvents('agy', agyP, 0, roots)).toEqual([]);
    expect(peekNativeTranscriptSummary('agy', agyP, roots).lastActivityAt).toBeTruthy();
    expect(
      detectActiveAgySubagents(agyP, { hintedSubagentIds: [agyP], roots, nowMs: nowSec * 1000 }).activeCount,
    ).toBe(0);
    expect((await discoverNativeSessions(10, roots)).some((s) => s.nativeSessionId === agyP)).toBe(false);
    vi.restoreAllMocks();

    const origReaddir = fs.readdirSync;
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, opts?: unknown) => {
      if (String(p).includes('subagents') || String(p).includes('pe')) {
        throw new Error('dir fail');
      }
      return origReaddir(p, opts as never);
    }) as typeof fs.readdirSync);
    expect(detectActiveClaudeSubagents(clEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);
    expect(resolveCanonicalClaudeSession('agent-missing', roots).wasSubagent).toBe(false);
    vi.restoreAllMocks();

    // 10. Remaining transcripts.ts statements: standalone GENERIC, AGY TOOL_RESULT peek,
    // Claude string assistant peek, Pi text block peek, unquoteAgyArg malformed quote,
    // Codex subagent web_search_call completed, empty JSON/fs edge catches
    const agyPeekId = 'agy-peek-extra';
    writeJsonl(path.join(brain, agyPeekId, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'GENERIC', content: 'standalone generic text', source: 'USER' },
      { type: 'PLANNER_RESPONSE', content: 'early', tool_calls: [{ name: 'read' }] },
      { type: 'TOOL_RESULT', content: 'done' },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { Recipient: '"bad' } }] },
    ]);
    const agyPeekEvs = await readNativeTranscriptEvents('agy', agyPeekId, 0, roots);
    expect(
      agyPeekEvs.some((e) => e.payload.type === 'text_delta' && e.payload.text === 'standalone generic text'),
    ).toBe(true);
    expect(peekNativeTranscriptSummary('agy', agyPeekId, roots).activeTool).toBe('send_message');

    // AGY readAgySubagentParentId >24 lines & PLANNER_RESPONSE break & malformed JSON
    const agyLongHdr = 'agy-long-hdr';
    writeJsonl(path.join(brain, agyLongHdr, '.system_generated', 'logs', 'transcript.jsonl'), [
      '{bad',
      ...Array.from({ length: 26 }, () => ({ type: 'GENERIC', content: 'pad' })),
    ]);
    expect(resolveCanonicalAgySession(agyLongHdr, roots).wasSubagent).toBe(false);

    // Claude string assistant in peek + text block in peek
    const clPeekStr = 'cl-peek-str';
    writeJsonl(path.join(clProj, `${clPeekStr}.jsonl`), [
      { type: 'assistant', sessionId: clPeekStr, message: { content: 'cl string peek' } },
    ]);
    expect(peekNativeTranscriptSummary('claude', clPeekStr, roots).lastPreview).toBe('cl string peek');

    // Pi text block in peek
    const piDir = path.join(root, '.pi', 'agent');
    const piTxtFp = writeJsonl(path.join(piDir, 'sessions', 'txt-blk.jsonl'), [
      { type: 'session', id: 'pi-txt-blk', cwd: '/pi' },
      { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'pi block text' }] } },
    ]);
    expect(peekNativeTranscriptSummary('pi', piTxtFp, { ...roots, piDirs: [piDir] }).lastPreview).toBe(
      'pi block text',
    );

    // Codex subagent with completed web_search_call clears fileTool
    const cxWsDone = 'cx-ws-done';
    writeJsonl(
      path.join(cxDir, `rollout-${cxWsDone}.jsonl`),
      [
        {
          type: 'session_meta',
          payload: { id: cxWsDone, source: { subagent: { thread_spawn: { parent_thread_id: cxEdge } } } },
        },
        { type: 'event_msg', payload: { type: 'task_started' } },
        { type: 'response_item', payload: { type: 'web_search_call', status: 'in_progress' } },
        { type: 'response_item', payload: { type: 'web_search_call', status: 'completed' } },
      ],
      nowSec - 1,
    );
    expect(detectActiveCodexSubagents(cxEdge, { roots, nowMs: nowSec * 1000 }).activeTool).toBeUndefined();

    // 11. Cover remaining transcripts.ts catch/guard statements cleanly
    const origReaddir2 = fs.readdirSync;
    const origStat2 = fs.statSync;
    const origRead2 = fs.readFileSync;
    const origExists2 = fs.existsSync;

    // unquoteAgyArg with both leading & trailing quote that fails JSON.parse (e.g. "a\q")
    const agyUnqId = 'agy-unquote-bad';
    writeJsonl(path.join(brain, agyUnqId, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { Recipient: '"a\\q"' } }] },
    ]);
    expect(detectActiveAgySubagents(agyUnqId, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);

    // geminiDir readdirSync error + brain/claude/codex/pi/omp statSync/readdirSync errors
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, opts?: unknown) => {
      const s = String(p);
      if (s === geminiDir || s.endsWith(`${path.sep}brain`) || s.endsWith(`${path.sep}projects`)) {
        throw new Error('readdir boom');
      }
      return origReaddir2(p, opts as never);
    }) as typeof fs.readdirSync);
    expect(await discoverNativeSessions(5, { ...roots, codexDirs: [], piDirs: [], ompDirs: [] })).toEqual([]);
    vi.restoreAllMocks();

    // statSync throwing on discovered files, subagent checks, and tail reads
    vi.spyOn(fs, 'statSync').mockImplementation((p, opts) => {
      const s = String(p);
      if (
        s.includes('agy-peek-extra') ||
        s.includes('cl-edge-1') ||
        s.includes('cx-edge-1') ||
        s.includes('cx-ws-done') ||
        s.includes('agent-td') ||
        s.includes('rollout-header-only') ||
        s.includes('txt-blk') ||
        s.includes('transcript_full.jsonl')
      ) {
        throw new Error('stat boom');
      }
      return origStat2(p as fs.PathLike, opts as never);
    });
    expect(
      await discoverNativeSessions(50, {
        ...roots,
        piDirs: [piDir],
        ompDirs: [path.join(root, '.omp', 'agent')],
      }),
    ).toBeDefined();
    expect(detectActiveClaudeSubagents(clEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);
    expect(detectActiveCodexSubagents(cxEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);
    expect(resolveCanonicalCodexSession(cxWsDone, roots).wasSubagent).toBe(false);
    expect(
      detectActiveAgySubagents(agyP, { hintedSubagentIds: ['agy-peek-extra'], roots, nowMs: nowSec * 1000 })
        .activeCount,
    ).toBe(0);
    vi.restoreAllMocks();

    // readFileSync throwing across metadata, subagent meta/tails, prefix scans, and hydration
    vi.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
      const s = String(p);
      if (
        s.includes('agent-td') ||
        s.includes('agent-orphan') ||
        s.includes('cl-peek-str') ||
        s.includes('rollout-header-only') ||
        s.includes('cx-ws-done') ||
        s.includes('txt-blk') ||
        s.includes('agy-peek-extra') ||
        s.includes('agy-unquote-bad') ||
        s.includes('transcript_full.jsonl')
      ) {
        throw new Error('read boom');
      }
      return origRead2(p as fs.PathLike, enc as never);
    });
    expect(resolveCanonicalAgySession(agyUnqId, roots).wasSubagent).toBe(false);
    expect(resolveCanonicalCodexSession(cxWsDone, roots).wasSubagent).toBe(false);
    expect(resolveCanonicalClaudeSession('agent-orphan', roots).wasSubagent).toBe(false);
    expect(detectActiveClaudeSubagents(clEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);
    expect(detectActiveCodexSubagents(cxEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);
    expect(
      detectActiveAgySubagents(agyP, { hintedSubagentIds: ['agy-peek-extra'], roots, nowMs: nowSec * 1000 })
        .activeCount,
    ).toBe(0);
    expect(await discoverNativeSessions(50, { ...roots, piDirs: [piDir], ompDirs: [] })).toBeDefined();
    expect(await readNativeTranscriptEvents('claude', 'missing-prefix-err', 0, roots)).toEqual([]);
    expect(await readNativeTranscriptEvents('codex', 'missing-prefix-err', 0, roots)).toEqual([]);
    expect(
      await readNativeTranscriptEvents('pi', 'missing-prefix-err', 0, { ...roots, piDirs: [piDir] }),
    ).toEqual([]);
    vi.restoreAllMocks();

    // Non-existent full transcript file + oversized mock full transcript file + invalid JSON in codex subagent header
    const cxBadHdr = path.join(cxDir, 'rollout-bad-hdr.jsonl');
    writeJsonl(cxBadHdr, [`not-json-${cxEdge}`], nowSec - 1);
    expect(detectActiveCodexSubagents(cxEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(1);
    // Cover isSafeNativeLookup false in findTranscriptPath via malformed JSON in hydrateAgyRecordsFromFull
    const agyHydBad = 'agy-hyd-bad';
    const hydBadDir = path.join(brain, agyHydBad, '.system_generated', 'logs');
    writeJsonl(path.join(hydBadDir, 'transcript.jsonl'), [
      { step_index: 1, type: 'PLANNER_RESPONSE', content: '<truncated 5 bytes>' },
    ]);
    writeJsonl(path.join(hydBadDir, 'transcript_full.jsonl'), [
      '{"type":"PLANNER_RESPONSE","bad":',
      'null',
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'ok' },
    ]);
    expect((await readNativeTranscriptEvents('agy', agyHydBad, 0, roots))[0]?.payload).toMatchObject({
      text: 'ok',
    });

    // Oversized transcript_full.jsonl skipped cleanly
    vi.spyOn(fs, 'statSync').mockImplementation((p, opts) => {
      if (String(p).includes('agy-hyd-bad') && String(p).includes('transcript_full.jsonl')) {
        return { isFile: () => true, size: 70 * 1024 * 1024, mtimeMs: 1 } as fs.Stats;
      }
      return origStat2(p as fs.PathLike, opts as never);
    });
    expect((await readNativeTranscriptEvents('agy', agyHydBad, 0, roots))[0]?.payload).toMatchObject({
      type: 'text_delta',
    });
    vi.restoreAllMocks();

    // Invalid JSON in discoverNativeSessions claude/codex/pi + existsSync false for walkJsonlFiles
    vi.spyOn(fs, 'existsSync').mockImplementation((p) => {
      if (String(p).includes('nonexistent-sub')) return false;
      return origExists2(p as fs.PathLike);
    });
    expect(await readNativeTranscriptEvents('claude', 'nonexistent-sub', 0, roots)).toEqual([]);
    vi.restoreAllMocks();

    // 12. Hit every remaining catch block in transcripts.ts cleanly (100% Stmts/Funcs/Lines)
    const cxFresh = 'cx-fresh-err';
    const cxFreshFp = writeJsonl(
      path.join(cxDir, `${cxFresh}.jsonl`),
      [
        {
          type: 'session_meta',
          payload: { id: cxFresh, source: { subagent: { thread_spawn: { parent_thread_id: cxEdge } } } },
        },
        { type: 'event_msg', payload: { type: 'task_started' } },
      ],
      nowSec - 1,
    );
    const agyFreshP = 'agy-fresh-parent';
    writeJsonl(path.join(brain, agyFreshP, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', content: 'hi' },
    ]);
    const clFreshSub = 'agent-fresh-sub';
    writeJsonl(
      path.join(clProj, clEdge, 'subagents', `${clFreshSub}.jsonl`),
      [{ type: 'assistant', message: { content: [{ type: 'text', text: 'x' }] } }],
      nowSec - 1,
    );
    fs.writeFileSync(path.join(clProj, clEdge, 'subagents', `${clFreshSub}.meta.json`), '{"finished":false}');

    // Codex subagent with bad JSON line inside readNativeTranscriptEvents
    const cxBadLineId = 'cx-bad-json';
    writeJsonl(path.join(cxDir, `${cxBadLineId}.jsonl`), [
      '{bad-codex',
      { type: 'session_meta', payload: { id: cxBadLineId } },
    ]);
    await readNativeTranscriptEvents('codex', cxBadLineId, 0, roots);

    // L397: statSync throws on codex file in readCodexSubagentParentId
    vi.spyOn(fs, 'statSync').mockImplementation((p, opts) => {
      if (String(p) === cxFreshFp) throw new Error('cx stat');
      return origStat2(p as fs.PathLike, opts as never);
    });
    expect(resolveCanonicalCodexSession(cxFresh, roots).wasSubagent).toBe(false);
    vi.restoreAllMocks();

    // L413 & L825 & L535 & L562 & L1085: readFileSync throws in codex parent, agy parent tail, claude subagent/meta, codex tail
    let cxPrefixReads = 0;
    vi.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
      const s = String(p);
      if (s === cxFreshFp) {
        cxPrefixReads += 1;
        throw new Error('cx read');
      }
      if (s.includes(agyFreshP)) throw new Error('agy read');
      if (s.includes(`${clFreshSub}.jsonl`) || s.includes(`${clFreshSub}.meta.json`))
        throw new Error('cl read');
      return origRead2(p as fs.PathLike, enc as never);
    });
    expect(resolveCanonicalCodexSession(cxFresh, roots).wasSubagent).toBe(false);
    expect(detectActiveAgySubagents(agyFreshP, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);
    expect(resolveCanonicalClaudeSession(clFreshSub, roots).wasSubagent).toBe(true);
    expect(detectActiveClaudeSubagents(clEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);
    expect(cxPrefixReads).toBeGreaterThan(0);
    vi.restoreAllMocks();

    // L1085: Codex subagent prefix succeeds (small read via readFileSync) then readBoundedTail throws (big >128KB via openSync/readSync)
    const cxBigSub = 'cx-big-tail-err';
    writeJsonl(
      path.join(cxDir, `rollout-${cxBigSub}.jsonl`),
      [
        {
          type: 'session_meta',
          payload: { id: cxBigSub, source: { subagent: { thread_spawn: { parent_thread_id: cxEdge } } } },
        },
        { type: 'event_msg', payload: { type: 'task_started', pad: 'z'.repeat(140000) } },
      ],
      nowSec - 1,
    );
    const origOpen2 = fs.openSync;
    vi.spyOn(fs, 'openSync').mockImplementation((p, flags) => {
      if (String(p).includes(cxBigSub)) {
        // Allow prefix read (first call), fail tail read (second call)
        if (
          (fs.openSync as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((c) =>
            String(c[0]).includes(cxBigSub),
          ).length >= 2
        ) {
          throw new Error('open tail boom');
        }
      }
      return origOpen2(p as fs.PathLike, flags as never);
    });
    detectActiveCodexSubagents(cxEdge, { roots, nowMs: nowSec * 1000 });
    vi.restoreAllMocks();

    // L466, L937, L1538: readdirSync throws on projectsDir, subagents dir, and brainDir
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, opts?: unknown) => {
      const s = String(p);
      if (s.endsWith(`${path.sep}brain`) || s.endsWith(`${path.sep}subagents`)) throw new Error('dir boom');
      return origReaddir2(p, opts as never);
    }) as typeof fs.readdirSync);
    expect(
      await discoverNativeSessions(5, { ...roots, claudeDirs: [], codexDirs: [], piDirs: [], ompDirs: [] }),
    ).toEqual([]);
    expect(detectActiveClaudeSubagents(clEdge, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);
    vi.restoreAllMocks();
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, opts?: unknown) => {
      if (String(p).endsWith(`${path.sep}projects`)) throw new Error('proj boom');
      return origReaddir2(p, opts as never);
    }) as typeof fs.readdirSync);
    expect(resolveCanonicalClaudeSession('agent-proj-err', roots).wasSubagent).toBe(false);
    vi.restoreAllMocks();

    // L1316: statSync throws on second call (tail ai-title check) for a >512KB Claude file
    const clBigTailErr = 'cl-big-tail-err';
    writeJsonl(path.join(clProj, `${clBigTailErr}.jsonl`), [
      { type: 'user', sessionId: clBigTailErr, message: { role: 'user', content: 'big' } },
      ...Array.from({ length: 280 }, () => ({
        type: 'attachment',
        pad: 'x'.repeat(2000),
        sessionId: clBigTailErr,
      })),
    ]);
    let clBigStatCalls = 0;
    vi.spyOn(fs, 'statSync').mockImplementation((p, opts) => {
      if (String(p).includes(clBigTailErr)) {
        clBigStatCalls += 1;
        if (clBigStatCalls >= 3) throw new Error('tail stat boom');
      }
      return origStat2(p as fs.PathLike, opts as never);
    });
    await discoverNativeSessions(50, {
      geminiDir: path.join(root, '.empty-g'),
      claudeDirs: [claudeDir],
      codexDirs: [],
    });
    vi.restoreAllMocks();

    // L2040: hydrateAgyRecordsFromFull catch block (readFileSync throws on transcript_full.jsonl)
    const agyHydErr = 'agy-hyd-readerr';
    const hydErrDir = path.join(brain, agyHydErr, '.system_generated', 'logs');
    writeJsonl(path.join(hydErrDir, 'transcript.jsonl'), [
      { step_index: 1, type: 'PLANNER_RESPONSE', content: '<truncated 5 bytes>' },
    ]);
    writeJsonl(path.join(hydErrDir, 'transcript_full.jsonl'), [
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'full' },
    ]);
    vi.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
      if (String(p).includes(agyHydErr) && String(p).includes('transcript_full.jsonl')) {
        throw new Error('full read boom');
      }
      return origRead2(p as fs.PathLike, enc as never);
    });
    expect((await readNativeTranscriptEvents('agy', agyHydErr, 0, roots))[0]?.payload).toMatchObject({
      type: 'text_delta',
    });
    vi.restoreAllMocks();

    // Non-existent directories in resolveRoots / default listHomePrefixedDirs throw
    vi.spyOn(os, 'homedir').mockReturnValue('/nonexistent-pd-home-xyz');
    expect(await discoverNativeSessions(5)).toEqual([]);
    vi.restoreAllMocks();
  });

  it('covers all remaining fallback and edge branches in transcripts.ts', async () => {
    const root = makeTempDir('pd-br-cov-');
    const geminiDir = path.join(root, '.gemini');
    const brain = path.join(geminiDir, 'antigravity-cli', 'brain');
    const claudeDir = path.join(root, '.claude');
    const claudeDir2 = path.join(root, '.claude-2');
    const codexDir = path.join(root, '.codex');
    const piDir = path.join(root, '.pi', 'agent');
    const ompDir = path.join(root, '.omp', 'agent');
    const nowSec = Math.floor(Date.now() / 1000);
    const roots = {
      geminiDir,
      claudeDirs: [claudeDir, claudeDir2],
      codexDirs: [codexDir],
      piDirs: [piDir],
      ompDirs: [ompDir],
      opencodeDbPaths: [],
      zcodeDbPaths: [],
    };

    // 1. sliceEventsAfterSeq empty events + afterSeq > 0 (L168)
    writeJsonl(path.join(brain, 'br-empty-ev', '.system_generated', 'logs', 'transcript.jsonl'), ['null']);
    expect(await readNativeTranscriptEvents('agy', 'br-empty-ev', 5, roots)).toEqual([]);

    // 2. extractTextFromBlocks, stringifyAny, unquoteAgyArg, extractAgyIdsFromArg edge inputs
    const brHelpers = 'br-helpers';
    writeJsonl(path.join(brain, brHelpers, '.system_generated', 'logs', 'transcript.jsonl'), [
      'null',
      { type: '' },
      { type: 'USER_INPUT' },
      {
        type: 'user',
        message: { content: [123, { type: 'text', content: 'from-content' }, { type: 'text' }] },
      },
      {
        type: 'PLANNER_RESPONSE',
        content: 'hi',
        tool_calls: [{ name: 't', args: { a: [123, 's', { content: 'c' }, { x: 1 }] } }],
      },
      { type: 'GENERIC' },
      { type: 'GENERIC', output: 'from-output' },
      { type: 'GENERIC', text: 'from-text' },
      { type: 'GENERIC', source: 'SYSTEM', content: 'skip-sys' },
      { type: 'ERROR_MESSAGE' },
      { type: 'ERROR_MESSAGE', content: 'err-from-content' },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ tool_name: 'alt_name' }, {}] },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ function: { name: 'fn_name' } }] },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { recipient: 123 } }] },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { recipient: '   ' } }] },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { recipient: '"   "' } }] },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { recipient: '"\\"' } }] },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { recipient: '123' } }] },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'manage_subagents', args: { action: '"kill"', conversationIds: '!' } }],
      },
      {
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'manage_subagents', args: { action: '"kill"', conversationIds: ['br-kid-1'] } }],
      },
      { type: 'SYSTEM_MESSAGE', source: 'SYSTEM' },
      { type: 'SYSTEM_MESSAGE', content: '[Message] sender=br-kid-2' },
    ]);
    // Ensure a trailing-no-newline >64KB file hits firstNl < 0 in readBoundedTail (L2815)
    const noNlId = 'br-no-nl';
    const noNlFp = path.join(brain, noNlId, '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(noNlFp), { recursive: true });
    fs.writeFileSync(noNlFp, 'z'.repeat(70000));
    expect(peekNativeTranscriptSummary('agy', noNlId, roots).lastPreview).toBeUndefined();

    expect((await readNativeTranscriptEvents('agy', brHelpers, 0, roots)).length).toBeGreaterThan(5);
    expect(peekNativeTranscriptSummary('agy', brHelpers, roots).activeTool).toBe('manage_subagents');
    expect(detectActiveAgySubagents(brHelpers, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);

    // AGY readAgySubagentParentId empty line, null JSON, missing content, missing parentPath (L322,331,341,584)
    const brOrphanAgy = 'br-agy-orphan';
    writeJsonl(path.join(brain, brOrphanAgy, '.system_generated', 'logs', 'transcript.jsonl'), [
      '   ',
      'null',
      { type: 'SYSTEM_MESSAGE' },
      { type: 'SYSTEM_MESSAGE', content: '[Message] sender=missing-parent-9999' },
    ]);
    expect(resolveCanonicalAgySession(brOrphanAgy, roots).wasSubagent).toBe(false);

    // AGY child tail null JSON, missing type, fn.name fallback, empty GENERIC content, epoch-0 mtime (L655,658,670,673,894,895)
    const brAgyEpP = 'br-agy-ep-p';
    const brAgyEpC = 'br-agy-ep-c';
    writeJsonl(
      path.join(brain, brAgyEpP, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        { type: 'USER_INPUT', content: 'p' },
        { type: 'GENERIC', content: `{"conversationId": "${brAgyEpC}"}` },
      ],
      0,
    );
    writeJsonl(
      path.join(brain, brAgyEpC, '.system_generated', 'logs', 'transcript.jsonl'),
      ['null', {}, { type: 'PLANNER_RESPONSE', tool_calls: [{ function: { name: 'fn_tool' } }] }],
      0,
    );
    expect(detectActiveAgySubagents(brAgyEpP, { roots, nowMs: 1000 })).toMatchObject({
      activeCount: 1,
      activeTool: 'fn_tool',
      latestMtimeMs: undefined,
      latestActivityAt: undefined,
    });
    // Non-directory & dotfile in brain dir (L1537)
    fs.writeFileSync(path.join(brain, 'stray-file.txt'), 'x');
    fs.mkdirSync(path.join(brain, '.hidden'), { recursive: true });
    // AGY metadata with null JSON, no sid, user fallback with content, dotfile, empty USER_INPUT (L1186,1193,1206,1207,1212,2156)
    writeJsonl(path.join(brain, 'br-agy-meta', '.system_generated', 'logs', 'transcript.jsonl'), [
      'null',
      { type: 'SYSTEM_MESSAGE' },
      { type: 'USER_INPUT' },
      { type: 'user', content: 'direct-user-content' },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ function: { name: 'fn_peek' } }] },
    ]);
    // AGY peek with null JSON, empty USER_INPUT, fn.name without name (L2899,2904,2920)
    writeJsonl(path.join(brain, 'br-agy-peek', '.system_generated', 'logs', 'transcript.jsonl'), [
      'null',
      { type: 'USER_INPUT' },
      { type: 'PLANNER_RESPONSE', tool_calls: [{}] },
    ]);
    expect(peekNativeTranscriptSummary('agy', 'br-agy-peek', roots).activeTool).toBeUndefined();
    // AGY hydration with null parsed record in full transcript (L2021)
    const brHyd = 'br-agy-hyd';
    const brHydDir = path.join(brain, brHyd, '.system_generated', 'logs');
    writeJsonl(path.join(brHydDir, 'transcript.jsonl'), [
      'null',
      { step_index: 5, type: 'PLANNER_RESPONSE', content: '<truncated 2 bytes>' },
    ]);
    writeJsonl(path.join(brHydDir, 'transcript_full.jsonl'), [
      'null',
      { step_index: 5, type: 'PLANNER_RESPONSE', content: 'ok' },
    ]);
    expect((await readNativeTranscriptEvents('agy', brHyd, 0, roots))[0]?.payload).toMatchObject({
      text: 'ok',
    });

    // 3. Claude branches: dedup across 2 claudeDirs, non-dir in projects, unsafe dirParentId, meta without boolean finished,
    // subagent stale/empty/null/unnamed tool/epoch-0, partial usage merge, missing block fields, peek null/thinking.text (L465,483,522,555,947,970,982,985,1147,1267,1559,1640,1688,1887-1891,2253,2299,2308,2311,2317,2318,2320,2344,2935,2940,2941)
    const clBr = 'br-cl-1';
    const clProj1 = path.join(claudeDir, 'projects', 'p1');
    const clProj2 = path.join(claudeDir2, 'projects', 'p2');
    fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'projects', 'not-a-dir'), 'x');
    fs.mkdirSync(path.join(clProj1, '..unsafe', 'subagents'), { recursive: true });
    writeJsonl(path.join(clProj1, '..unsafe', 'subagents', 'agent-unsafe.jsonl'), ['null']);
    writeJsonl(path.join(clProj1, `${clBr}.jsonl`), [
      'null',
      {
        type: 'assistant',
        sessionId: clBr,
        message: { content: [null, { type: 'thinking', text: 't-from-text' }, { type: 'tool_use' }] },
      },
      {
        type: 'assistant',
        sessionId: clBr,
        message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1 } },
      },
      {
        type: 'assistant',
        sessionId: clBr,
        message: {
          content: [{ type: 'text', text: 'ok2' }],
          usage: { cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 },
        },
      },
      { type: 'system', subtype: 'turn_duration' },
      { type: 'assistant', sessionId: clBr, message: { content: [{ type: 'thinking', text: 'th2' }] } },
    ]);
    writeJsonl(path.join(clProj2, `${clBr}.jsonl`), [
      { type: 'user', sessionId: clBr, message: { content: 'dup-cl' } },
    ]);
    // Subagent with null JSON, non-boolean finished, tool_use without name, stale file, epoch-0 mtime
    writeJsonl(
      path.join(clProj1, clBr, 'subagents', 'agent-br-ep.jsonl'),
      [
        'null',
        {
          type: 'assistant',
          message: {
            content: [null, { type: 'tool_use', name: 'Bash' }, { type: 'tool_use' }],
            stop_reason: 'tool_use',
          },
        },
      ],
      0,
    );
    fs.writeFileSync(path.join(clProj1, clBr, 'subagents', 'agent-br-ep.meta.json'), '{"finished":"no"}');
    writeJsonl(path.join(clProj1, clBr, 'subagents', 'agent-br-stale.jsonl'), ['{}'], 0);
    expect(resolveCanonicalClaudeSession('agent-unsafe', roots).wasSubagent).toBe(false);
    expect(resolveCanonicalClaudeSession('agent-br-ep', roots).wasSubagent).toBe(true);
    expect(detectActiveClaudeSubagents(clBr, { roots, nowMs: 1000 })).toMatchObject({
      activeCount: 1,
      activeTool: 'Bash',
      latestMtimeMs: undefined,
      latestActivityAt: undefined,
    });
    expect(detectActiveClaudeSubagents(clBr, { roots, nowMs: 99999999 })).toEqual({ activeCount: 0 });
    expect(
      (await readNativeTranscriptEvents('claude', clBr, 0, roots)).some((e) => e.payload.type === 'turn_end'),
    ).toBe(true);
    expect(peekNativeTranscriptSummary('claude', clBr, roots).lastPreview).toBe('ok2');

    // Empty-title Claude session with empty assistant block
    writeJsonl(path.join(clProj1, 'br-cl-notitle.jsonl'), [
      { type: 'assistant', sessionId: 'br-cl-notitle', message: { content: [] } },
    ]);

    // 4. Codex branches: missing payload, missing parent, non-UUID name, cwd from turn_context, threadId, event_msg text fallback,
    // prefix scan null meta/threadId, partial token usage, empty reasoning/user message, unnamed tool/shell/ws/ts/output,
    // item_completed fallbacks (L367,403,437,1042,1058,1068,1094,1101,1109,1147-1148,1335,1365,1378,1380,1385,1761,1763,1771,1897,1911-1915,1927,2455,2462,2489,2500,2507,2523-2751,3016,3040,3046,3071)
    const cxBrDir = path.join(codexDir, 'sessions', '2026');
    const cxOrph = 'cx-orphan-sub';
    writeJsonl(path.join(cxBrDir, `${cxOrph}.jsonl`), [
      {
        type: 'session_meta',
        payload: {
          id: cxOrph,
          source: { subagent: { thread_spawn: { parent_thread_id: 'missing-cx-parent' } } },
        },
      },
    ]);
    expect(resolveCanonicalCodexSession(cxOrph, roots).wasSubagent).toBe(false);

    const cxEpP = 'cx-ep-parent';
    const cxEpC = 'cx-ep-child';
    writeJsonl(
      path.join(cxBrDir, `${cxEpP}.jsonl`),
      [
        { type: 'session_meta' },
        { type: 'thread.started', threadId: cxEpP },
        { type: 'turn_context', payload: { cwd: '/cx/tc' } },
        { type: 'event_msg', payload: { type: 'user_message', text: 'from-text' } },
        { type: 'event_msg', payload: { type: 'agent_message', text: 'ag-from-text' } },
        { type: 'event_msg', payload: { type: 'agent_reasoning', message: 're-from-msg' } },
        { type: 'event_msg', payload: { type: 'user_message' } },
        { type: 'event_msg', payload: { type: 'agent_message' } },
        { type: 'event_msg', payload: { type: 'agent_reasoning' } },
        {
          type: 'event_msg',
          payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 5 } } },
        },
        { type: 'event_msg', payload: { type: 'turn_aborted' } },
        { type: 'event_msg', payload: { type: 'task_complete' } },
        { type: 'event_msg', payload: { type: 'item_completed' } },
        { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution' } } },
        { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall' } } },
        { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange' } } },
        {
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'AgentMessage', content: [{ type: 'text', text: 'am' }] },
          },
        },
        { type: 'item.completed' },
        { type: 'item.completed', item: { type: 'agent_message' } },
        { type: 'item.completed', item: { type: 'reasoning' } },
        { type: 'item.completed', item: { type: 'command_execution' } },
      ],
      0,
    );
    writeJsonl(
      path.join(cxBrDir, `${cxEpC}.jsonl`),
      [
        {
          type: 'session_meta',
          payload: { id: cxEpC, source: { subagent: { thread_spawn: { parent_thread_id: cxEpP } } } },
        },
        'null',
        { type: 'event_msg', payload: { type: 'task_started' } },
        { type: 'response_item', payload: { type: 'function_call', name: 'rg' } },
        { type: 'response_item', payload: { type: 'function_call' } },
        { type: 'event_msg', payload: { type: 'turn_aborted' } },
        { type: 'event_msg', payload: { type: 'task_started' } },
        { type: 'response_item', payload: { type: 'function_call', name: 'sh' } },
      ],
      0,
    );
    expect(detectActiveCodexSubagents(cxEpP, { roots, nowMs: 1000 })).toMatchObject({
      activeCount: 1,
      activeTool: 'sh',
      latestMtimeMs: undefined,
      latestActivityAt: undefined,
    });
    expect(detectActiveCodexSubagents(cxEpP, { roots })).toEqual({ activeCount: 0 });

    // Codex response_item fallback ids/inputs/outputs, null records, threadId header lookup, peek fallbacks
    const cxResp = 'cx-resp-br';
    writeJsonl(path.join(cxBrDir, 'rollout-hdr-tid.jsonl'), [
      { type: 'thread.started', threadId: cxResp },
      'null',
      { type: 'compacted' },
      { type: 'token_usage_record', payload: { model: 'm1', usage: { output_tokens: 7 } } },
      {
        type: 'token_usage_record',
        payload: { usage: { cache_write_input_tokens: 2, cached_input_tokens: 1 } },
      },
      { type: 'turn_context', payload: {} },
      { type: 'response_item' },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [] } },
      {
        type: 'response_item',
        payload: { type: 'reasoning', summary: [null, { content: 'sum-content' }, { other: 1 }, '   '] },
      },
      { type: 'response_item', payload: { type: 'function_call' } },
      { type: 'response_item', payload: { type: 'function_call_output' } },
      { type: 'response_item', payload: { type: 'local_shell_call' } },
      { type: 'response_item', payload: { type: 'web_search_call' } },
      { type: 'response_item', payload: { type: 'tool_search_call' } },
      { type: 'response_item', payload: { type: 'tool_search_output', status: 'failed' } },
      { type: 'response_item', payload: { type: 'tool_search_output', output: 'ts-out' } },
      { type: 'event_msg', payload: { type: 'turn_aborted', reason: 'stop' } },
    ]);
    // Also a header-null file containing cxResp string for prefix scan `if (!meta) continue;` (L1763)
    writeJsonl(path.join(cxBrDir, 'rollout-null-hdr.jsonl'), ['null', `"${cxResp}"`]);
    writeJsonl(path.join(cxBrDir, 'rollout-null-sub.jsonl'), ['null', `"${cxEpP}"`]);
    expect((await readNativeTranscriptEvents('codex', cxResp, 0, roots)).length).toBeGreaterThan(8);
    expect(peekNativeTranscriptSummary('codex', cxResp, roots).activeTool).toBeUndefined();
    expect(peekNativeTranscriptSummary('codex', cxEpP, roots).lastPreview).toBe('am');
    // Codex peek with unnamed function_call (L3016)
    writeJsonl(path.join(cxBrDir, 'cx-peek-fn.jsonl'), [
      { type: 'session_meta', payload: { id: 'cx-peek-fn' } },
      { type: 'response_item', payload: { type: 'function_call' } },
    ]);
    expect(peekNativeTranscriptSummary('codex', 'cx-peek-fn', roots).activeTool).toBe('tool');

    // 5. Pi branches: null JSON, fallback title, missing msg/block, thinking.text, toolCall without id/name/args,
    // toolResult with tool_call_id/is_error/no content/details, peek null/thinking.text/toolResult (L1479,1509,2370,2377,2395,2398,2405,2406,2408,2421,2422,2424,2431,2965,2981,2986,2987,2993)
    const piBr = 'br-pi-1';
    writeJsonl(path.join(piDir, 'sessions', `${piBr}.jsonl`), [
      'null',
      { type: 'session', id: piBr },
      { type: 'message' },
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [null, { type: 'thinking', text: 'pt' }, { type: 'toolCall' }],
        },
      },
      { type: 'message', message: { role: 'tool_result', tool_call_id: 'tc_alt', is_error: true } },
      { type: 'message', message: { role: 'tool_result' } },
      { type: 'message', message: { role: 'assistant', content: [null, { type: 'thinking', text: 'pt2' }] } },
    ]);
    expect((await readNativeTranscriptEvents('pi', piBr, 0, roots)).length).toBe(5);
    expect(peekNativeTranscriptSummary('pi', piBr, roots).lastPreview).toBe('思考：pt2');

    // 6. discoverNativeSessions dedup for SQLite + cleanToolDisplayName whitespace + extractLatestTurnReply fallback (L1652,1819,3141)
    const dupDb = path.join(root, 'dup-oc.db');
    const ddb = new DatabaseSync(dupDb);
    ddb.exec(`
      CREATE TABLE session_v2 (id TEXT, parent_id TEXT, directory TEXT, path TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
      CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, data TEXT);
    `);
    ddb
      .prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, ?, 1000, 2000, NULL)')
      .run('oc_dup', '/d', '/d', 'DupOC');
    ddb.close();
    const disc = await discoverNativeSessions(50, { ...roots, opencodeDbPaths: [dupDb, dupDb] });
    expect(disc.filter((d) => d.nativeSessionId === 'oc_dup')).toHaveLength(1);

    expect(
      extractLatestTurnReply([
        {
          seq: 1,
          sessionId: 's',
          timestamp: 't',
          payload: { type: 'tool_start', turnId: 't1', toolId: '1', toolName: '   ', input: '{}' },
        },
      ]),
    ).toEqual({ text: '', toolCount: 1, lastToolName: '   ', isThinking: false });

    // 7. Final surgical pass covering the last remaining branch sites in transcripts.ts
    // L237, L241, L243: stringifyAny with array items (non-string, object w/o text/content, primitive) & Claude tool_result w/o content
    const brArrAgy = 'br-arr-agy';
    writeJsonl(path.join(brain, brArrAgy, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 't', args: [123, 's', { content: 'c' }, { x: 1 }] }] },
      { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'send_message', args: { recipient: '"\n"' } }] },
    ]);
    await readNativeTranscriptEvents('agy', brArrAgy, 0, roots);
    expect(detectActiveAgySubagents(brArrAgy, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(0);

    // L673: AGY child tail ending with GENERIC without content
    const brGenP = 'br-gen-p';
    const brGenC = 'br-gen-c';
    writeJsonl(
      path.join(brain, brGenP, '.system_generated', 'logs', 'transcript.jsonl'),
      [
        { type: 'USER_INPUT', content: 'p' },
        { type: 'GENERIC', content: `{"conversationId": "${brGenC}"}` },
      ],
      nowSec - 1,
    );
    writeJsonl(
      path.join(brain, brGenC, '.system_generated', 'logs', 'transcript.jsonl'),
      [{ type: 'GENERIC' }],
      nowSec - 1,
    );
    expect(detectActiveAgySubagents(brGenP, { roots, nowMs: nowSec * 1000 }).activeCount).toBe(1);

    // L1193: discoverNativeSessions on agy with no sid + with explicit conversation_id
    writeJsonl(path.join(brain, 'br-agy-sid-src', '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', conversation_id: 'br-agy-explicit-sid', content: 'hi sid' },
    ]);
    const agyDisc = await discoverNativeSessions(100, { geminiDir, claudeDirs: [], codexDirs: [] });
    expect(agyDisc.some((s) => s.nativeSessionId === 'br-agy-meta')).toBe(true);
    expect(agyDisc.some((s) => s.nativeSessionId === 'br-agy-explicit-sid')).toBe(true);

    // L2021: hydrateAgyRecordsFromFull where wantedLineIndices line is JSON null
    const brHydNull = 'br-hyd-null';
    const brHydNullDir = path.join(brain, brHydNull, '.system_generated', 'logs');
    writeJsonl(path.join(brHydNullDir, 'transcript.jsonl'), [
      { type: 'PLANNER_RESPONSE', content: '<truncated 2 bytes>' },
    ]);
    writeJsonl(path.join(brHydNullDir, 'transcript_full.jsonl'), ['null']);
    expect((await readNativeTranscriptEvents('agy', brHydNull, 0, roots)).length).toBe(1);

    // L237, L1887-1890: Claude tool_result without content + separate partial turn_duration usage records
    const clPart = 'br-cl-partial';
    writeJsonl(path.join(clProj1, `${clPart}.jsonl`), [
      {
        type: 'user',
        sessionId: clPart,
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu1' }] },
      },
      {
        type: 'assistant',
        sessionId: clPart,
        message: { content: [{ type: 'text', text: 'a' }], usage: { input_tokens: 5 } },
      },
      { type: 'system', subtype: 'turn_duration', durationMs: 5 },
      {
        type: 'assistant',
        sessionId: clPart,
        message: { content: [{ type: 'text', text: 'b' }], usage: { output_tokens: 2 } },
      },
      { type: 'system', subtype: 'turn_duration', durationMs: 5 },
    ]);
    expect(
      (await readNativeTranscriptEvents('claude', clPart, 0, roots)).filter(
        (e) => e.payload.type === 'turn_end',
      ),
    ).toHaveLength(2);

    // L1335: Codex filename with full UUID
    const cxUuid = '11111111-2222-4333-8444-555555555555';
    writeJsonl(path.join(cxBrDir, `rollout-${cxUuid}.jsonl`), [
      { type: 'session_meta', payload: { id: cxUuid, cwd: '/cx' } },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'u' }] },
      },
    ]);
    expect(
      (
        await discoverNativeSessions(50, {
          geminiDir: path.join(root, '.no-g'),
          claudeDirs: [],
          codexDirs: [codexDir],
        })
      ).some((s) => s.nativeSessionId === cxUuid),
    ).toBe(true);

    // L1763: Codex prefix scan skips file whose first line is JSON null
    const cxNullTarget = 'cx-null-target';
    writeJsonl(path.join(cxBrDir, '00-null-first.jsonl'), ['null', `"${cxNullTarget}"`]);
    expect(await readNativeTranscriptEvents('codex', cxNullTarget, 0, roots)).toEqual([]);

    // L1897, L1927, L2583-L2751: readNativeTranscriptEvents on cxEpP + extra Codex fallback shapes
    writeJsonl(path.join(cxBrDir, 'cx-ev-extra.jsonl'), [
      { type: 'session_meta', payload: { id: 'cx-ev-extra' } },
      { type: 'token_usage_record', payload: {} },
      { type: 'response_item', payload: { type: 'reasoning', summary: [{}] } },
      { type: 'event_msg', payload: { type: 'token_count' } },
      {
        type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'McpToolCall', server: 'only_srv' } },
      },
      {
        type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'FileChange', stderr: 'only-err' } },
      },
      {
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'CommandExecution', command: 'echo hi', aggregated_output: 'hi' },
        },
      },
      {
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'McpToolCall', tool: 'tk', arguments: { a: 1 }, result: 'ok' },
        },
      },
      {
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: { type: 'FileChange', changes: { f: 1 }, stdout: 'patched' },
        },
      },
      { type: 'event_msg', payload: { type: 'turn_aborted', reason: 'r' } },
      {
        type: 'item.completed',
        item: { type: 'agent_message', content: [{ type: 'text', text: 'from-content' }] },
      },
    ]);
    expect((await readNativeTranscriptEvents('codex', cxEpP, 0, roots)).length).toBeGreaterThan(5);
    expect((await readNativeTranscriptEvents('codex', 'cx-ev-extra', 0, roots)).length).toBeGreaterThan(5);

    // L1652: SQLite cross-DB dedup across two distinct opencode DB files
    const dupDb2 = path.join(root, 'dup-oc-2.db');
    fs.copyFileSync(dupDb, dupDb2);
    const disc2 = await discoverNativeSessions(50, { ...roots, opencodeDbPaths: [dupDb, dupDb2] });
    expect(disc2.filter((d) => d.nativeSessionId === 'oc_dup')).toHaveLength(1);
  });
});
