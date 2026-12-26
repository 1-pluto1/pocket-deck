import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  HerdrAgentInfo,
  HerdrAgentStatus,
  HerdrPaneInfo,
  HerdrStatus,
  HerdrWorkspaceInfo,
  SpawnHerdrAgentRequest,
  SpawnHerdrAgentResponse,
  SpawnHerdrShellRequest,
  SpawnHerdrShellResponse,
} from '@pocket-deck/shared';
import { stripTerminalEscapes } from '../text-clean.js';
import {
  detectActiveAgySubagents,
  detectActiveClaudeSubagents,
  detectActiveCodexSubagents,
  type NativeTranscriptRoots,
  peekNativeTranscriptSummary,
  resolveCanonicalAgySession,
  resolveCanonicalClaudeSession,
  resolveCanonicalCodexSession,
  resolveZcodeNativeSessionId,
} from './transcripts.js';

const execFileAsync = promisify(execFile);

const HERDR_TARGET_RE = /^[a-zA-Z0-9:._-]+$/;

function normalizeStatus(raw: unknown): HerdrAgentStatus {
  if (raw === 'idle' || raw === 'working' || raw === 'blocked' || raw === 'done') {
    return raw;
  }
  return 'unknown';
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function asString(val: unknown): string | undefined {
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function asNumber(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

async function execHerdr(
  args: string[],
  timeoutMs = 3000,
): Promise<{ ok: boolean; stdout: string; stderr: string; notFound?: boolean }> {
  try {
    const { stdout, stderr } = await execFileAsync('herdr', args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: process.env,
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    return {
      ok: false,
      stdout: (e.stdout ?? '').trim(),
      stderr: (e.stderr ?? '').trim(),
      notFound: e.code === 'ENOENT',
    };
  }
}

export function extractJsonError(raw: string): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { error?: { code?: string; message?: string } | string };
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.error) {
      if (typeof parsed.error === 'string') return parsed.error;
      if (typeof parsed.error === 'object') {
        if (typeof parsed.error.message === 'string' && parsed.error.message) return parsed.error.message;
        if (typeof parsed.error.code === 'string' && parsed.error.code) return parsed.error.code;
      }
      return 'herdr returned error';
    }
  } catch {
    // Not JSON
  }
  return undefined;
}

export function extractHerdrError(stdout: string, stderr: string, ok = false): string | undefined {
  const jsonErr = extractJsonError(stdout) ?? extractJsonError(stderr);
  if (jsonErr) return jsonErr;
  if (ok) return undefined;
  return stderr || stdout || undefined;
}

function validateTarget(target: string): string | null {
  const trimmed = target.trim();
  if (!trimmed || trimmed.startsWith('-') || !HERDR_TARGET_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function parseHerdrSnapshotPayload(raw: unknown): {
  version?: string;
  workspaces: HerdrWorkspaceInfo[];
  agents: HerdrAgentInfo[];
  panes: HerdrPaneInfo[];
} {
  const root = asRecord(raw);
  const result = asRecord(root?.result) ?? root;
  const snapshot = asRecord(result?.snapshot) ?? result;
  if (!snapshot) {
    return { workspaces: [], agents: [], panes: [] };
  }

  const version = asString(snapshot.version);
  const workspaceLabels = new Map<string, string>();
  const workspaces: HerdrWorkspaceInfo[] = [];

  if (Array.isArray(snapshot.workspaces)) {
    for (const item of snapshot.workspaces) {
      const w = asRecord(item);
      if (!w) continue;
      const workspaceId = asString(w.workspace_id) || asString(w.workspaceId) || '';
      const label = asString(w.label) || workspaceId;
      if (workspaceId && label) {
        workspaceLabels.set(workspaceId, label);
      }
      workspaces.push({
        workspaceId,
        label,
        number: asNumber(w.number) ?? 0,
        paneCount: asNumber(w.pane_count) ?? asNumber(w.paneCount) ?? 0,
        tabCount: asNumber(w.tab_count) ?? asNumber(w.tabCount) ?? 0,
        focused: Boolean(w.focused),
        agentStatus: normalizeStatus(w.agent_status ?? w.agentStatus),
      });
    }
  }

  const agents: HerdrAgentInfo[] = [];
  if (Array.isArray(snapshot.agents)) {
    for (const item of snapshot.agents) {
      const a = asRecord(item);
      if (!a) continue;
      const workspaceId = asString(a.workspace_id) || asString(a.workspaceId) || '';
      const sessionRec = asRecord(a.agent_session) ?? asRecord(a.agentSession);
      agents.push({
        paneId: asString(a.pane_id) || asString(a.paneId) || '',
        workspaceId,
        workspaceLabel:
          workspaceLabels.get(workspaceId) || asString(a.workspace_label) || asString(a.workspaceLabel),
        tabId: asString(a.tab_id) || asString(a.tabId) || '',
        terminalId: asString(a.terminal_id) || asString(a.terminalId),
        terminalTitle:
          asString(a.terminal_title_stripped) || asString(a.terminal_title) || asString(a.terminalTitle),
        agent: asString(a.agent) || 'unknown',
        agentName: asString(a.agent_name) || asString(a.agentName),
        agentStatus: normalizeStatus(a.agent_status ?? a.agentStatus),
        cwd: asString(a.foreground_cwd) || asString(a.cwd) || '',
        focused: Boolean(a.focused),
        nativeSessionId:
          (sessionRec ? asString(sessionRec.value) : undefined) ||
          asString(a.native_session_id) ||
          asString(a.nativeSessionId),
        sessionSource: sessionRec ? asString(sessionRec.source) : asString(a.sessionSource),
        stateChangeSeq: asNumber(a.state_change_seq) ?? asNumber(a.stateChangeSeq),
      });
    }
  }

  const panes: HerdrPaneInfo[] = [];
  if (Array.isArray(snapshot.panes)) {
    for (const item of snapshot.panes) {
      const p = asRecord(item);
      if (!p) continue;
      const workspaceId = asString(p.workspace_id) || asString(p.workspaceId) || '';
      const sessionRec = asRecord(p.agent_session) ?? asRecord(p.agentSession);
      panes.push({
        paneId: asString(p.pane_id) || asString(p.paneId) || '',
        workspaceId,
        workspaceLabel:
          workspaceLabels.get(workspaceId) || asString(p.workspace_label) || asString(p.workspaceLabel),
        tabId: asString(p.tab_id) || asString(p.tabId) || '',
        terminalId: asString(p.terminal_id) || asString(p.terminalId),
        cwd: asString(p.foreground_cwd) || asString(p.cwd) || '',
        focused: Boolean(p.focused),
        agent: asString(p.agent),
        agentStatus: normalizeStatus(p.agent_status ?? p.agentStatus),
        terminalTitle:
          asString(p.terminal_title_stripped) || asString(p.terminal_title) || asString(p.terminalTitle),
        nativeSessionId:
          (sessionRec ? asString(sessionRec.value) : undefined) ||
          asString(p.native_session_id) ||
          asString(p.nativeSessionId),
      });
    }
  }

  return { version, workspaces, agents, panes };
}

let herdrStatusCache: { ts: number; value: HerdrStatus } | null = null;
let herdrStatusInFlight: Promise<HerdrStatus> | null = null;
const HERDR_STATUS_CACHE_TTL_MS = 1500;

function formatActiveSubagentTool(activeCount: number, activeTool?: string): string {
  if (activeCount > 1) {
    return activeTool ? `子代理(${activeCount}) · ${activeTool}` : `${activeCount} 个子代理运行中`;
  }
  return activeTool ? `子代理 · ${activeTool}` : '子代理运行中';
}

function pickNewerIsoTimestamp(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  const tsA = Date.parse(a);
  const tsB = Date.parse(b);
  if (!Number.isFinite(tsA)) return b;
  if (!Number.isFinite(tsB)) return a;
  return tsB > tsA ? b : a;
}

export function enrichHerdrSnapshotAgents(
  agents: HerdrAgentInfo[],
  panes: HerdrPaneInfo[] = [],
  workspaces: HerdrWorkspaceInfo[] = [],
  options?: { roots?: NativeTranscriptRoots; nowMs?: number },
): void {
  const roots = options?.roots;
  const nowMs = options?.nowMs;
  const paneById = new Map<string, HerdrPaneInfo>();
  for (const pane of panes) {
    if (pane.paneId) paneById.set(pane.paneId, pane);
  }
  const upgradedWorkspaces = new Set<string>();

  for (const agent of agents) {
    if (!agent.nativeSessionId) continue;
    const eng = agent.agent.toLowerCase();
    if (
      eng !== 'agy' &&
      eng !== 'claude' &&
      eng !== 'codex' &&
      eng !== 'opencode' &&
      eng !== 'pi' &&
      eng !== 'omp' &&
      eng !== 'zcode'
    ) {
      continue;
    }

    let hintedSubagentIds: string[] = [];
    if (eng === 'agy') {
      const resolved = resolveCanonicalAgySession(agent.nativeSessionId, roots);
      if (resolved.wasSubagent) {
        agent.nativeSessionId = resolved.sessionId;
      }
      hintedSubagentIds = resolved.subagentIds;
    } else if (eng === 'claude') {
      const resolved = resolveCanonicalClaudeSession(agent.nativeSessionId, roots);
      if (resolved.wasSubagent) {
        agent.nativeSessionId = resolved.sessionId;
      }
    } else if (eng === 'codex') {
      const resolved = resolveCanonicalCodexSession(agent.nativeSessionId, roots);
      if (resolved.wasSubagent) {
        agent.nativeSessionId = resolved.sessionId;
      }
    }

    const peek = peekNativeTranscriptSummary(eng, agent.nativeSessionId, roots);
    if (peek.lastPreview) agent.lastPreview = peek.lastPreview;

    let latestActivityAt = peek.lastActivityAt;
    let upgradedForSubagent = false;
    let subagentToolLabel: string | undefined;

    const sub =
      eng === 'agy'
        ? detectActiveAgySubagents(agent.nativeSessionId, {
            hintedSubagentIds,
            roots,
            nowMs,
          })
        : eng === 'claude'
          ? detectActiveClaudeSubagents(agent.nativeSessionId, { roots, nowMs })
          : eng === 'codex'
            ? detectActiveCodexSubagents(agent.nativeSessionId, { roots, nowMs })
            : { activeCount: 0 };

    if (sub.activeCount > 0) {
      latestActivityAt = pickNewerIsoTimestamp(latestActivityAt, sub.latestActivityAt);
      subagentToolLabel = formatActiveSubagentTool(sub.activeCount, sub.activeTool);
      if (agent.agentStatus === 'done' || agent.agentStatus === 'idle' || agent.agentStatus === 'unknown') {
        agent.agentStatus = 'working';
        upgradedForSubagent = true;
        if (agent.workspaceId) upgradedWorkspaces.add(agent.workspaceId);
      }
    }

    if (agent.agentStatus === 'working') {
      if (upgradedForSubagent && subagentToolLabel) {
        agent.activeTool = subagentToolLabel;
      } else if (peek.activeTool) {
        agent.activeTool = peek.activeTool;
      } else if (subagentToolLabel) {
        agent.activeTool = subagentToolLabel;
      }
    }
    if (latestActivityAt) agent.lastActivityAt = latestActivityAt;

    const matchingPane = agent.paneId ? paneById.get(agent.paneId) : undefined;
    if (matchingPane) {
      matchingPane.nativeSessionId = agent.nativeSessionId;
      if (upgradedForSubagent) {
        matchingPane.agentStatus = agent.agentStatus;
      }
    }
  }

  for (const ws of workspaces) {
    if (
      ws.workspaceId &&
      upgradedWorkspaces.has(ws.workspaceId) &&
      (ws.agentStatus === 'done' || ws.agentStatus === 'idle' || ws.agentStatus === 'unknown')
    ) {
      ws.agentStatus = 'working';
    }
  }
}

export function invalidateHerdrStatusCache(): void {
  herdrStatusCache = null;
}

function isPaneFallbackHerdrError(err: string | undefined): boolean {
  return Boolean(
    err && /not[_ ]?found|no[_ ]?agent|unsupported|not an active named agent|named agent/i.test(err),
  );
}

export async function getHerdrPaneProcessPids(paneId: string): Promise<number[]> {
  const safePane = validateTarget(paneId);
  if (!safePane) return [];
  const res = await execHerdr(['pane', 'process-info', '--pane', safePane], 1500);
  if (!res.ok || !res.stdout) return [];
  try {
    const parsed = JSON.parse(res.stdout) as {
      result?: {
        process_info?: {
          foreground_processes?: Array<{ pid?: unknown }>;
          shell_pid?: unknown;
        };
      };
    };
    const info = parsed.result?.process_info;
    const pids: number[] = [];
    for (const proc of info?.foreground_processes ?? []) {
      if (typeof proc?.pid === 'number' && Number.isInteger(proc.pid) && proc.pid > 0) {
        pids.push(proc.pid);
      }
    }
    if (typeof info?.shell_pid === 'number' && Number.isInteger(info.shell_pid) && info.shell_pid > 0) {
      pids.push(info.shell_pid);
    }
    return pids;
  } catch {
    return [];
  }
}

export async function resolveHerdrZcodeSessionId(
  paneId: string,
  cwd?: string,
  roots?: NativeTranscriptRoots,
): Promise<string | undefined> {
  const pids = await getHerdrPaneProcessPids(paneId);
  return resolveZcodeNativeSessionId({ pids, cwd }, roots);
}

async function resolveMissingZcodeSessions(
  agents: HerdrAgentInfo[],
  panes: HerdrPaneInfo[],
  roots?: NativeTranscriptRoots,
): Promise<void> {
  const missing = agents.filter((a) => a.agent.toLowerCase() === 'zcode' && !a.nativeSessionId && a.paneId);
  if (missing.length === 0) return;
  const paneById = new Map(panes.map((p) => [p.paneId, p]));
  await Promise.all(
    missing.map(async (agent) => {
      const sid = await resolveHerdrZcodeSessionId(agent.paneId, agent.cwd, roots);
      if (!sid) return;
      agent.nativeSessionId = sid;
      const pane = paneById.get(agent.paneId);
      if (pane && !pane.nativeSessionId) {
        pane.nativeSessionId = sid;
      }
    }),
  );
}

async function fetchHerdrStatusUncached(): Promise<HerdrStatus> {
  const empty: HerdrStatus = {
    available: false,
    running: false,
    sessions: [],
    workspaces: [],
    agents: [],
    panes: [],
  };

  const statusRes = await execHerdr(['status', '--json'], 2500);
  if (statusRes.notFound) {
    return empty;
  }

  let available = statusRes.ok;
  let running = false;
  let version: string | undefined;

  if (statusRes.stdout) {
    try {
      const statusJson = JSON.parse(statusRes.stdout) as {
        client?: { version?: string };
        server?: { running?: boolean; status?: string; version?: string };
      };
      available = true;
      running = Boolean(statusJson.server?.running || statusJson.server?.status === 'running');
      version = statusJson.server?.version || statusJson.client?.version;
    } catch {
      // Fallback: check binary presence via --version
    }
  }

  if (!available) {
    const verRes = await execHerdr(['--version'], 1500);
    if (verRes.notFound || !verRes.ok) {
      return empty;
    }
    available = true;
    version = verRes.stdout.split(/\s+/).pop();
  }

  const [sessionsRes, snapshotRes] = await Promise.all([
    execHerdr(['session', 'list', '--json'], 2500),
    running ? execHerdr(['api', 'snapshot'], 3000) : Promise.resolve({ ok: false, stdout: '', stderr: '' }),
  ]);

  const sessions: { name: string; status: string; socket?: string }[] = [];
  if (sessionsRes.ok && sessionsRes.stdout) {
    try {
      const sj = JSON.parse(sessionsRes.stdout) as {
        sessions?: Array<{
          name?: string;
          status?: string;
          running?: boolean;
          socket_path?: string;
          socket?: string;
        }>;
      };
      for (const s of sj.sessions ?? []) {
        if (!s.name) continue;
        const isRunning = Boolean(s.running || s.status === 'running');
        if (isRunning) running = true;
        sessions.push({
          name: s.name,
          status: isRunning ? 'running' : s.status || 'stopped',
          socket: s.socket_path || s.socket,
        });
      }
    } catch {
      // Ignore malformed session list
    }
  }

  let workspaces: HerdrWorkspaceInfo[] = [];
  let agents: HerdrAgentInfo[] = [];
  let panes: HerdrPaneInfo[] = [];

  if (snapshotRes.ok && snapshotRes.stdout) {
    try {
      const parsed = parseHerdrSnapshotPayload(JSON.parse(snapshotRes.stdout));
      workspaces = parsed.workspaces;
      agents = parsed.agents;
      panes = parsed.panes;
      version = version || parsed.version;
    } catch {
      // Ignore malformed snapshot
    }
  } else if (running) {
    const agentListRes = await execHerdr(['agent', 'list'], 2500);
    if (agentListRes.ok && agentListRes.stdout) {
      try {
        const parsed = parseHerdrSnapshotPayload(JSON.parse(agentListRes.stdout));
        agents = parsed.agents;
      } catch {
        // Ignore malformed agent list
      }
    }
  }

  await resolveMissingZcodeSessions(agents, panes);
  enrichHerdrSnapshotAgents(agents, panes, workspaces);

  return {
    available,
    running,
    version,
    sessions,
    workspaces,
    agents,
    panes,
  };
}

export async function getHerdrStatus(force = false): Promise<HerdrStatus> {
  if (!force) {
    if (herdrStatusCache && Date.now() - herdrStatusCache.ts < HERDR_STATUS_CACHE_TTL_MS) {
      return herdrStatusCache.value;
    }
    if (herdrStatusInFlight) {
      return herdrStatusInFlight;
    }
  }

  const run = fetchHerdrStatusUncached();
  herdrStatusInFlight = run;
  try {
    const value = await run;
    herdrStatusCache = { ts: Date.now(), value };
    return value;
  } finally {
    if (herdrStatusInFlight === run) {
      herdrStatusInFlight = null;
    }
  }
}

export async function sendHerdrPrompt(
  target: string,
  text: string,
): Promise<{ ok: boolean; output: string; error?: string }> {
  const safeTarget = validateTarget(target);
  if (!safeTarget) {
    return { ok: false, output: '', error: 'Invalid Herdr target' };
  }
  if (!text.trim()) {
    return { ok: false, output: '', error: 'Prompt text cannot be empty' };
  }

  // herdr uses a positional-first parser (does not accept `--` before <TARGET>/<TEXT>)
  const res = await execHerdr(['agent', 'prompt', safeTarget, text], 5000);
  if (res.notFound) {
    return { ok: false, output: '', error: 'herdr CLI not available' };
  }
  const jsonErr = extractJsonError(res.stdout) ?? extractJsonError(res.stderr);
  if (!res.ok || jsonErr) {
    const err = jsonErr || extractHerdrError(res.stdout, res.stderr, res.ok);
    if (isPaneFallbackHerdrError(err)) {
      const textRes = await execHerdr(['pane', 'send-text', safeTarget, text], 4000);
      if (textRes.ok && !extractJsonError(textRes.stdout)) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        const enterRes = await execHerdr(['pane', 'send-keys', safeTarget, 'enter'], 4000);
        if (enterRes.ok && !extractJsonError(enterRes.stdout)) {
          invalidateHerdrStatusCache();
          return { ok: true, output: textRes.stdout };
        }
      }
    }
    return { ok: false, output: res.stdout, error: err || 'herdr agent prompt failed' };
  }
  invalidateHerdrStatusCache();
  return { ok: true, output: res.stdout };
}

const NAMED_HERDR_KEYS = new Set([
  'enter',
  'esc',
  'tab',
  'space',
  'up',
  'down',
  'left',
  'right',
  'backspace',
  'delete',
  'home',
  'end',
  'pageup',
  'pagedown',
  'insert',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
]);

export function normalizeHerdrKey(raw: string): string {
  if (raw === ' ') return 'space';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const lower = trimmed.toLowerCase();
  if (lower === 'escape') return 'esc';
  if (lower === 'return') return 'enter';
  if (lower === 'spacebar') return 'space';
  if (lower === 'bs') return 'backspace';
  if (lower === 'arrowup') return 'up';
  if (lower === 'arrowdown') return 'down';
  if (lower === 'arrowleft') return 'left';
  if (lower === 'arrowright') return 'right';
  if (lower === 'backtab' || lower === 's-tab') return 'shift+tab';

  const ctrlMatch = lower.match(/^(?:ctrl|control)\+([a-z0-9[\]\\/^_])$/) || lower.match(/^c-([a-z0-9])$/);
  if (ctrlMatch) {
    return `ctrl+${ctrlMatch[1]}`;
  }

  const shiftMatch = lower.match(/^(?:shift|s)\+(tab|up|down|left|right|enter|space)$/);
  if (shiftMatch) {
    return `shift+${shiftMatch[1]}`;
  }

  const altMatch = lower.match(/^(?:alt|meta)\+([a-z0-9]|tab|enter|backspace|esc)$/);
  if (altMatch) {
    return `alt+${altMatch[1]}`;
  }

  if (NAMED_HERDR_KEYS.has(lower)) {
    return lower;
  }

  return trimmed;
}

export async function sendHerdrKeys(
  target: string,
  keys: string[],
): Promise<{ ok: boolean; output: string; error?: string }> {
  const safeTarget = validateTarget(target);
  if (!safeTarget) {
    return { ok: false, output: '', error: 'Invalid Herdr target' };
  }
  const cleaned = keys.map(normalizeHerdrKey).filter(Boolean);
  if (cleaned.length === 0) {
    return { ok: false, output: '', error: 'At least one key is required' };
  }

  const res = await execHerdr(['agent', 'send-keys', safeTarget, ...cleaned], 4000);
  if (res.notFound) {
    return { ok: false, output: '', error: 'herdr CLI not available' };
  }
  const jsonErr = extractJsonError(res.stdout) ?? extractJsonError(res.stderr);
  if (!res.ok || jsonErr) {
    const err = jsonErr || extractHerdrError(res.stdout, res.stderr, res.ok);
    if (isPaneFallbackHerdrError(err)) {
      const paneRes = await execHerdr(['pane', 'send-keys', safeTarget, ...cleaned], 4000);
      if (paneRes.ok && !extractJsonError(paneRes.stdout)) {
        invalidateHerdrStatusCache();
        return { ok: true, output: paneRes.stdout };
      }
    }
    return { ok: false, output: res.stdout, error: err || 'herdr agent send-keys failed' };
  }
  invalidateHerdrStatusCache();
  return { ok: true, output: res.stdout };
}

export async function sendHerdrText(
  target: string,
  text: string,
): Promise<{ ok: boolean; output: string; error?: string }> {
  const safeTarget = validateTarget(target);
  if (!safeTarget) {
    return { ok: false, output: '', error: 'Invalid Herdr target' };
  }
  if (!text) {
    return { ok: false, output: '', error: 'Text cannot be empty' };
  }

  const res = await execHerdr(['pane', 'send-text', safeTarget, text], 4000);
  if (res.notFound) {
    return { ok: false, output: '', error: 'herdr CLI not available' };
  }
  const jsonErr = extractJsonError(res.stdout) ?? extractJsonError(res.stderr);
  if (!res.ok || jsonErr) {
    const err = jsonErr || extractHerdrError(res.stdout, res.stderr, res.ok);
    return { ok: false, output: res.stdout, error: err || 'herdr pane send-text failed' };
  }
  invalidateHerdrStatusCache();
  return { ok: true, output: res.stdout };
}

export async function readHerdrAgentOutput(
  target: string,
  lines = 120,
  source: 'visible' | 'recent' = 'recent',
): Promise<{ ok: boolean; text: string; source: 'visible' | 'recent'; error?: string }> {
  const safeTarget = validateTarget(target);
  if (!safeTarget) {
    return { ok: false, text: '', source, error: 'Invalid Herdr target' };
  }
  const safeLines = Math.max(1, Math.min(Math.floor(lines) || 120, 2000));
  const res = await execHerdr(
    ['agent', 'read', safeTarget, '--source', source, '--lines', String(safeLines)],
    4000,
  );
  if (res.notFound) {
    return { ok: false, text: '', source, error: 'herdr CLI not available' };
  }
  const jsonErr = extractJsonError(res.stdout) ?? extractJsonError(res.stderr);
  if (!res.ok || jsonErr) {
    const err = jsonErr || extractHerdrError(res.stdout, res.stderr, res.ok);
    if (isPaneFallbackHerdrError(err)) {
      const paneRes = await execHerdr(
        ['pane', 'read', safeTarget, '--source', source, '--lines', String(safeLines)],
        4000,
      );
      if (paneRes.ok && !extractJsonError(paneRes.stdout)) {
        return { ok: true, text: stripTerminalEscapes(paneRes.stdout), source };
      }
    }
    if (source === 'visible') {
      return readHerdrAgentOutput(target, safeLines, 'recent');
    }
    return { ok: false, text: '', source, error: err || 'herdr agent read failed' };
  }
  return { ok: true, text: stripTerminalEscapes(res.stdout), source };
}

const VALID_HERDR_KINDS = new Set(['agy', 'claude', 'codex', 'opencode', 'pi', 'omp', 'zcode']);

function sanitizeHerdrAgentName(raw: string | undefined, kind: string): string {
  const suffix = crypto.randomBytes(2).toString('hex');
  const candidate = (raw || `pd_${kind}_${suffix}`)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 32);
  if (/^[a-z][a-z0-9_-]{0,31}$/.test(candidate)) {
    return candidate;
  }
  return `pd_${kind}_${suffix}`.slice(0, 32);
}

export async function spawnHerdrAgent(req: SpawnHerdrAgentRequest): Promise<SpawnHerdrAgentResponse> {
  if (!VALID_HERDR_KINDS.has(req.kind)) {
    return { ok: false, error: `Unsupported Herdr agent kind: ${req.kind}` };
  }
  const label = (req.label?.trim() || path.basename(req.cwd) || req.kind).slice(0, 40);
  const createRes = await execHerdr(
    ['workspace', 'create', '--cwd', req.cwd, '--label', label, '--no-focus'],
    8000,
  );
  if (createRes.notFound) {
    return { ok: false, error: 'herdr CLI not available' };
  }
  const createJsonErr = extractJsonError(createRes.stdout) ?? extractJsonError(createRes.stderr);
  if (!createRes.ok || createJsonErr) {
    const createErr = createJsonErr || extractHerdrError(createRes.stdout, createRes.stderr, createRes.ok);
    return { ok: false, error: createErr || 'Failed to create Herdr workspace' };
  }

  let paneId = '';
  let workspaceId = '';
  try {
    const parsed = JSON.parse(createRes.stdout) as {
      result?: {
        workspace?: { workspace_id?: string };
        root_pane?: { pane_id?: string };
      };
    };
    paneId = parsed.result?.root_pane?.pane_id || '';
    workspaceId = parsed.result?.workspace?.workspace_id || '';
  } catch {
    return { ok: false, error: 'Malformed JSON from herdr workspace create' };
  }
  if (!paneId) {
    return { ok: false, error: 'herdr workspace create did not return a pane_id' };
  }

  const agentName = sanitizeHerdrAgentName(req.name, req.kind);
  if (req.kind === 'zcode') {
    const runRes = await execHerdr(['pane', 'run', paneId, 'zcode'], 8000);
    if (runRes.notFound) {
      return { ok: false, paneId, workspaceId, agentName, error: 'herdr CLI not available' };
    }
    const runJsonErr = extractJsonError(runRes.stdout) ?? extractJsonError(runRes.stderr);
    const runErr = runJsonErr || extractHerdrError(runRes.stdout, runRes.stderr, runRes.ok);
    if (!runRes.ok || runJsonErr) {
      return {
        ok: false,
        paneId,
        workspaceId,
        agentName,
        error: runErr || 'Failed to launch zcode in pane',
      };
    }
    await execHerdr(
      [
        'pane',
        'report-agent',
        '--source',
        'pocket-deck:zcode',
        '--agent',
        'zcode',
        '--state',
        'idle',
        paneId,
        '--',
        'zcode',
      ],
      4000,
    );
    invalidateHerdrStatusCache();
    const status = await getHerdrStatus(true);
    const agent = status.agents.find((a) => a.paneId === paneId || a.agentName === agentName);
    return {
      ok: true,
      paneId,
      workspaceId,
      agentName,
      agent,
    };
  }

  const startRes = await execHerdr(
    ['agent', 'start', agentName, '--kind', req.kind, '--pane', paneId, '--timeout', '35000'],
    40000,
  );
  if (startRes.notFound) {
    return { ok: false, paneId, workspaceId, agentName, error: 'herdr CLI not available' };
  }
  const startJsonErr = extractJsonError(startRes.stdout) ?? extractJsonError(startRes.stderr);
  const startErr = startJsonErr || extractHerdrError(startRes.stdout, startRes.stderr, startRes.ok);
  const isNotReady =
    startRes.stdout.includes('agent_not_ready') || startRes.stderr.includes('agent_not_ready');
  if ((!startRes.ok || startJsonErr) && !isNotReady) {
    return {
      ok: false,
      paneId,
      workspaceId,
      agentName,
      error: startErr || 'herdr agent start failed',
    };
  }

  invalidateHerdrStatusCache();
  const status = await getHerdrStatus(true);
  const agent = status.agents.find((a) => a.paneId === paneId || a.agentName === agentName);
  return {
    ok: true,
    paneId,
    workspaceId,
    agentName,
    agent,
  };
}

export async function spawnHerdrShell(
  req: SpawnHerdrShellRequest & { cwd: string },
): Promise<SpawnHerdrShellResponse> {
  const label = (req.label?.trim() || path.basename(req.cwd) || 'shell').slice(0, 40);
  const createRes = await execHerdr(
    ['workspace', 'create', '--cwd', req.cwd, '--label', label, '--no-focus'],
    8000,
  );
  if (createRes.notFound) {
    return { ok: false, error: 'herdr CLI not available' };
  }
  const createJsonErr = extractJsonError(createRes.stdout) ?? extractJsonError(createRes.stderr);
  if (!createRes.ok || createJsonErr) {
    const createErr = createJsonErr || extractHerdrError(createRes.stdout, createRes.stderr, createRes.ok);
    return { ok: false, error: createErr || 'Failed to create Herdr shell workspace' };
  }

  try {
    const parsed = JSON.parse(createRes.stdout) as {
      result?: {
        workspace?: { workspace_id?: string; label?: string };
        root_pane?: { pane_id?: string; terminal_id?: string };
      };
    };
    const paneId = parsed.result?.root_pane?.pane_id || '';
    const terminalId = parsed.result?.root_pane?.terminal_id || '';
    const workspaceId = parsed.result?.workspace?.workspace_id || '';
    if (!terminalId) {
      return { ok: false, error: 'herdr workspace create did not return a terminal_id' };
    }
    invalidateHerdrStatusCache();
    return {
      ok: true,
      paneId,
      workspaceId,
      terminalId,
      label: parsed.result?.workspace?.label || label,
      cwd: req.cwd,
    };
  } catch {
    return { ok: false, error: 'Malformed JSON from herdr workspace create' };
  }
}

export async function closeHerdrPane(paneId: string): Promise<{ ok: boolean; error?: string }> {
  const safePane = validateTarget(paneId);
  if (!safePane) {
    return { ok: false, error: 'Invalid pane ID' };
  }
  const res = await execHerdr(['pane', 'close', safePane], 5000);
  if (res.notFound) {
    return { ok: false, error: 'herdr CLI not available' };
  }
  const jsonErr = extractJsonError(res.stdout) ?? extractJsonError(res.stderr);
  if (!res.ok || jsonErr) {
    const err = jsonErr || extractHerdrError(res.stdout, res.stderr, res.ok);
    return { ok: false, error: err || 'herdr pane close failed' };
  }
  invalidateHerdrStatusCache();
  return { ok: true };
}

export interface HerdrTransitionInfo {
  agent: HerdrAgentInfo;
  prevStatus: HerdrAgentStatus;
  nextStatus: HerdrAgentStatus;
}

export function startHerdrWatcher(
  onTransition: (info: HerdrTransitionInfo) => void,
  intervalMs = 4000,
  fetchStatus: () => Promise<HerdrStatus> = getHerdrStatus,
): () => void {
  const prevStates = new Map<string, HerdrAgentStatus>();
  let initialized = false;
  let stopped = false;
  let polling = false;

  const poll = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      const status = await fetchStatus();
      if (stopped || !status.available || !status.running) {
        return;
      }

      const activeIds = new Set<string>();
      for (const agent of status.agents) {
        if (!agent.paneId) continue;
        activeIds.add(agent.paneId);
        const prev = prevStates.get(agent.paneId);
        const next = agent.agentStatus;

        if (initialized && prev !== undefined && prev !== next) {
          const fromWorkingDone =
            prev === 'working' && (next === 'idle' || next === 'done' || next === 'blocked');
          const intoBlocked = prev !== 'blocked' && next === 'blocked';
          if (fromWorkingDone || intoBlocked) {
            try {
              onTransition({ agent, prevStatus: prev, nextStatus: next });
            } catch {
              // Keep watcher alive across listener errors
            }
          }
        }
        prevStates.set(agent.paneId, next);
      }

      for (const key of prevStates.keys()) {
        if (!activeIds.has(key)) {
          prevStates.delete(key);
        }
      }
      initialized = true;
    } catch {
      // Ignore transient herdr poll errors
    } finally {
      polling = false;
    }
  };

  void poll();
  const timer = setInterval(
    () => {
      void poll();
    },
    Math.max(25, intervalMs),
  );
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
