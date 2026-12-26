import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentEngine,
  ChatEvent,
  ChatEventPayload,
  NativeSessionEntry,
  UsageInfo,
} from '@pocket-deck/shared';
import { isPathWithinRoot } from '../config.js';
import { cleanTruncationMarkers, hasAgyTruncationMarker, trimIncompleteUtf8Tail } from '../text-clean.js';
import {
  discoverSqliteNativeSessions,
  peekSqliteTranscriptSummary,
  readSqliteTranscriptEvents,
  resolveZcodeSessionId,
} from './sqlite-ro.js';

export interface NativeTranscriptRoots {
  geminiDir?: string;
  claudeDirs?: string[];
  codexDirs?: string[];
  piDirs?: string[];
  ompDirs?: string[];
  opencodeDbPaths?: string[];
  zcodeDbPaths?: string[];
}

const SAFE_NATIVE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const MAX_DISCOVERY_READ_BYTES = 512 * 1024;
const MAX_SUBAGENT_HEADER_BYTES = 64 * 1024;
const MAX_SUBAGENT_PARENT_TAIL_BYTES = 256 * 1024;
const MAX_SUBAGENT_CHILD_TAIL_BYTES = 128 * 1024;
const MAX_SUBAGENT_RESOLVE_DEPTH = 5;
const DEFAULT_SUBAGENT_ACTIVE_MAX_AGE_MS = 10 * 60 * 1000;
const AGY_SUBAGENT_SENDER_RE = /\[Message\][^\n]*?\bsender=([a-zA-Z0-9][a-zA-Z0-9._-]{3,127})\b/;
const AGY_SUBAGENT_SPAWN_RE = /"conversationId"\s*:\s*"([a-zA-Z0-9][a-zA-Z0-9._-]{3,127})"/;
const AGY_SUBAGENT_SENDER_GLOBAL_RE = new RegExp(AGY_SUBAGENT_SENDER_RE.source, 'g');
const AGY_SUBAGENT_SPAWN_GLOBAL_RE = new RegExp(AGY_SUBAGENT_SPAWN_RE.source, 'g');

function isSafeNativeSessionId(id: string): boolean {
  return Boolean(id) && id !== '.' && id !== '..' && SAFE_NATIVE_ID_RE.test(id) && !id.includes('..');
}

function isSafeNativeLookup(engine: Exclude<AgentEngine, 'shell'>, id: string): boolean {
  if (!id || id === '.' || id === '..' || id.includes('\0')) return false;
  if (isSafeNativeSessionId(id)) return true;
  if ((engine === 'pi' || engine === 'omp') && path.isAbsolute(id) && id.endsWith('.jsonl')) {
    return !id.split(/[\\/]/).includes('..');
  }
  return false;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function asString(val: unknown): string | undefined {
  return typeof val === 'string' ? val : undefined;
}

function listHomePrefixedDirs(prefix: string): string[] {
  const home = os.homedir();
  const dirs: string[] = [];
  try {
    for (const entry of fs.readdirSync(home, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(prefix)) {
        dirs.push(path.join(home, entry.name));
      }
    }
  } catch {
    // Ignore unreadable home
  }
  return dirs;
}

function resolveRoots(roots?: NativeTranscriptRoots): {
  agyDirs: string[];
  claudeDirs: string[];
  codexDirs: string[];
  piDirs: string[];
  ompDirs: string[];
  opencodeDbPaths: string[];
  zcodeDbPaths: string[];
} {
  const home = os.homedir();
  const geminiDir = roots?.geminiDir ?? path.join(home, '.gemini');
  const agyDirs: string[] = [];
  try {
    if (fs.existsSync(geminiDir)) {
      for (const entry of fs.readdirSync(geminiDir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith('antigravity')) {
          agyDirs.push(path.join(geminiDir, entry.name));
        }
      }
    }
  } catch {
    // Ignore missing .gemini
  }

  const claudeDirs = roots?.claudeDirs ?? listHomePrefixedDirs('.claude');
  const codexDirs = roots?.codexDirs ?? listHomePrefixedDirs('.codex');
  const isCustomRoots = roots !== undefined;
  const piDirs =
    roots?.piDirs ?? (isCustomRoots ? [] : listHomePrefixedDirs('.pi').map((dir) => path.join(dir, 'agent')));
  const ompDirs =
    roots?.ompDirs ??
    (isCustomRoots ? [] : listHomePrefixedDirs('.omp').map((dir) => path.join(dir, 'agent')));
  const opencodeDbPaths =
    roots?.opencodeDbPaths ??
    (isCustomRoots ? [] : [path.join(home, '.local', 'share', 'opencode', 'opencode.db')]);
  const zcodeDbPaths =
    roots?.zcodeDbPaths ?? (isCustomRoots ? [] : [path.join(home, '.zcode', 'cli', 'db', 'db.sqlite')]);
  return { agyDirs, claudeDirs, codexDirs, piDirs, ompDirs, opencodeDbPaths, zcodeDbPaths };
}

function walkJsonlFiles(dir: string, options?: { skipDirName?: string }): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (options?.skipDirName && entry.isDirectory() && entry.name === options.skipDirName) {
        continue;
      }
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        results.push(full);
      }
    }
  }
  return results;
}

function lruGet<K, V>(map: Map<K, V>, key: K): V | undefined {
  const val = map.get(key);
  if (val === undefined) return undefined;
  map.delete(key);
  map.set(key, val);
  return val;
}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function sliceEventsAfterSeq(events: ChatEvent[], afterSeq: number): ChatEvent[] {
  if (afterSeq <= 0) return events;
  const lastSeq = events[events.length - 1]?.seq ?? 0;
  if (afterSeq >= lastSeq) return [];
  return events.filter((ev) => ev.seq > afterSeq);
}

function readBoundedPrefix(filePath: string, maxBytes = MAX_DISCOVERY_READ_BYTES): string {
  const stat = fs.statSync(filePath);
  if (stat.size <= maxBytes) {
    return fs.readFileSync(filePath, 'utf8');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const read = fs.readSync(fd, buf, 0, maxBytes, 0);
    return trimIncompleteUtf8Tail(buf.subarray(0, read)).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function cleanSnippet(raw: string, maxLen = 84): string {
  const collapsed = cleanTruncationMarkers(raw, 'strip').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1)}…`;
}

function unwrapAgyUserInput(content: string): string {
  const reqMatch = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (reqMatch && reqMatch[1]) {
    return reqMatch[1].trim();
  }
  return content
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .trim();
}

function isSyntheticCodexContext(text: string): boolean {
  const t = text.trim();
  return (
    t.startsWith('<environment_context>') ||
    t.startsWith('<permissions instructions>') ||
    t.startsWith('<user_instructions>') ||
    t.startsWith('# AGENTS.md instructions')
  );
}

function extractTextFromBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const t = asString(rec.type);
    if (t === 'tool_result' || t === 'tool_use' || t === 'thinking') continue;
    const text = asString(rec.text) ?? asString(rec.content);
    if (text) parts.push(text);
  }
  return parts.join('\n').trim();
}

function stringifyAny(val: unknown): string {
  if (typeof val === 'string') return val;
  if (val === undefined || val === null) return '';
  if (Array.isArray(val)) {
    const texts = val
      .map((item) => {
        if (typeof item === 'string') return item;
        const r = asRecord(item);
        return r ? (asString(r.text) ?? asString(r.content) ?? JSON.stringify(r)) : String(item);
      })
      .filter(Boolean);
    return texts.join('\n');
  }
  return JSON.stringify(val);
}

function unquoteAgyArg(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed.trim() || undefined;
    } catch {
      return trimmed.slice(1, -1).trim() || undefined;
    }
  }
  return trimmed;
}

function extractAgyIdsFromArg(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => unquoteAgyArg(item))
      .filter((id): id is string => Boolean(id && isSafeNativeSessionId(id)));
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return extractAgyIdsFromArg(parsed);
      }
      if (typeof parsed === 'string') {
        return extractAgyIdsFromArg(parsed);
      }
    } catch {
      // Fall through to regex extraction
    }
    const matches = trimmed.match(/[a-zA-Z0-9][a-zA-Z0-9._-]{3,127}/g) ?? [];
    return matches.filter((id) => isSafeNativeSessionId(id));
  }
  return [];
}

interface AgyParentCacheEntry {
  size: number;
  mtimeMs: number;
  parentId: string | null;
}

const agyParentCache = new Map<string, AgyParentCacheEntry>();

function readAgySubagentParentId(filePath: string): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  const cached = lruGet(agyParentCache, filePath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.parentId;
  }

  let prefix: string;
  try {
    prefix = readBoundedPrefix(filePath, MAX_SUBAGENT_HEADER_BYTES);
  } catch {
    return null;
  }

  let parentId: string | null = null;
  let inspected = 0;
  for (const line of prefix.split('\n')) {
    if (!line.trim()) continue;
    inspected += 1;
    if (inspected > 24) break;
    let d: Record<string, unknown> | null = null;
    try {
      d = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (!d) continue;

    const type = asString(d.type);
    if (type === 'USER_INPUT' || type === 'user') {
      parentId = null;
      break;
    }
    if (type === 'SYSTEM_MESSAGE') {
      const source = asString(d.source);
      if (!source || source === 'SYSTEM') {
        const match = (asString(d.content) ?? '').match(AGY_SUBAGENT_SENDER_RE);
        if (match?.[1] && isSafeNativeSessionId(match[1])) {
          parentId = match[1];
          break;
        }
      }
    } else if (type === 'PLANNER_RESPONSE' || type === 'assistant') {
      break;
    }
  }

  lruSet(agyParentCache, filePath, { size: stat.size, mtimeMs: stat.mtimeMs, parentId }, 400);
  return parentId;
}

export interface ResolvedNativeSession {
  sessionId: string;
  wasSubagent: boolean;
  subagentIds: string[];
}

export type ResolvedAgySession = ResolvedNativeSession;

function extractCodexSubagentParentFromMeta(meta: Record<string, unknown>): string | null {
  if (asString(meta.type) !== 'session_meta') return null;
  const payload = asRecord(meta.payload);
  if (!payload) return null;
  const source = asRecord(payload.source);
  const subagent = asRecord(source?.subagent);
  const threadSpawn = asRecord(subagent?.thread_spawn);
  const fromSpawn = asString(threadSpawn?.parent_thread_id);
  if (fromSpawn && isSafeNativeSessionId(fromSpawn)) return fromSpawn;
  if (subagent || payload.source === 'subagent') {
    const topParent = asString(payload.parent_thread_id);
    if (topParent && isSafeNativeSessionId(topParent)) return topParent;
  }
  return null;
}

interface CodexParentCacheEntry {
  size: number;
  mtimeMs: number;
  parentId: string | null;
}

const codexParentCache = new Map<string, CodexParentCacheEntry>();

function readCodexSubagentParentId(filePath: string): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  const cached = lruGet(codexParentCache, filePath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.parentId;
  }

  let parentId: string | null = null;
  try {
    const prefix = readBoundedPrefix(filePath, 8192);
    const firstLine = prefix.split('\n')[0]!;
    const meta = asRecord(JSON.parse(firstLine));
    if (meta) {
      parentId = extractCodexSubagentParentFromMeta(meta);
    }
  } catch {
    parentId = null;
  }

  lruSet(codexParentCache, filePath, { size: stat.size, mtimeMs: stat.mtimeMs, parentId }, 400);
  return parentId;
}

/**
 * Resolve a Codex native session ID to its top-level parent thread when
 * `herdr` or a caller points at a spawned subagent rollout.
 */
export function resolveCanonicalCodexSession(
  nativeSessionId: string,
  roots?: NativeTranscriptRoots,
): ResolvedNativeSession {
  if (!isSafeNativeSessionId(nativeSessionId)) {
    return { sessionId: nativeSessionId, wasSubagent: false, subagentIds: [] };
  }

  let currentId = nativeSessionId;
  const visited = new Set<string>([currentId]);
  const subagentIds: string[] = [];

  for (let depth = 0; depth < MAX_SUBAGENT_RESOLVE_DEPTH; depth += 1) {
    const fp = findTranscriptPath('codex', currentId, roots);
    if (!fp) break;
    const parentId = readCodexSubagentParentId(fp);
    if (!parentId || visited.has(parentId)) break;
    if (!findTranscriptPath('codex', parentId, roots)) break;
    subagentIds.push(currentId);
    visited.add(parentId);
    currentId = parentId;
  }

  return {
    sessionId: currentId,
    wasSubagent: currentId !== nativeSessionId,
    subagentIds,
  };
}

function findClaudeSubagentFile(
  subagentId: string,
  roots?: NativeTranscriptRoots,
): { filePath: string; dirParentId?: string } | null {
  const { claudeDirs } = resolveRoots(roots);
  const targetName = `${subagentId}.jsonl`;
  for (const claudeDir of claudeDirs) {
    const projectsDir = path.join(claudeDir, 'projects');
    let projects: fs.Dirent[];
    try {
      projects = fs.readdirSync(projectsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const proj of projects) {
      if (!proj.isDirectory()) continue;
      const projDir = path.join(projectsDir, proj.name);
      const flatCandidate = path.join(projDir, 'subagents', targetName);
      if (isPathWithinRoot(flatCandidate, projectsDir) && fs.existsSync(flatCandidate)) {
        return { filePath: flatCandidate };
      }
      let children: fs.Dirent[];
      try {
        children = fs.readdirSync(projDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const child of children) {
        if (!child.isDirectory() || child.name === 'subagents') continue;
        const nestedCandidate = path.join(projDir, child.name, 'subagents', targetName);
        if (isPathWithinRoot(nestedCandidate, projectsDir) && fs.existsSync(nestedCandidate)) {
          return {
            filePath: nestedCandidate,
            dirParentId: isSafeNativeSessionId(child.name) ? child.name : undefined,
          };
        }
      }
    }
  }
  return null;
}

/**
 * Resolve a Claude Code subagent ID (e.g. `agent-...`) back to its parent session
 * when a live Herdr pane or caller references a subagent transcript.
 */
export function resolveCanonicalClaudeSession(
  nativeSessionId: string,
  roots?: NativeTranscriptRoots,
): ResolvedNativeSession {
  if (!isSafeNativeSessionId(nativeSessionId)) {
    return { sessionId: nativeSessionId, wasSubagent: false, subagentIds: [] };
  }
  if (findTranscriptPath('claude', nativeSessionId, roots)) {
    return { sessionId: nativeSessionId, wasSubagent: false, subagentIds: [] };
  }
  const found = findClaudeSubagentFile(nativeSessionId, roots);
  if (!found) {
    return { sessionId: nativeSessionId, wasSubagent: false, subagentIds: [] };
  }

  let parentId: string | undefined;
  try {
    const prefix = readBoundedPrefix(found.filePath, MAX_SUBAGENT_HEADER_BYTES);
    for (const line of prefix.split('\n')) {
      if (!line.trim()) continue;
      let d: Record<string, unknown> | null = null;
      try {
        d = asRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (!d) continue;
      const sid = asString(d.sessionId) ?? asString(d.session_id);
      if (sid && sid !== nativeSessionId && isSafeNativeSessionId(sid)) {
        parentId = sid;
        break;
      }
    }
  } catch {
    // Fall back to parent directory name below
  }

  if (!parentId && found.dirParentId && found.dirParentId !== nativeSessionId) {
    parentId = found.dirParentId;
  }
  if (!parentId || !findTranscriptPath('claude', parentId, roots)) {
    return { sessionId: nativeSessionId, wasSubagent: false, subagentIds: [] };
  }

  return {
    sessionId: parentId,
    wasSubagent: true,
    subagentIds: [nativeSessionId],
  };
}

function readClaudeSubagentMeta(subagentJsonlPath: string): { finished?: boolean } | null {
  const metaPath = subagentJsonlPath.replace(/\.jsonl$/, '.meta.json');
  if (metaPath === subagentJsonlPath || !fs.existsSync(metaPath)) return null;
  try {
    const raw = fs.readFileSync(metaPath, 'utf8');
    const rec = asRecord(JSON.parse(raw));
    if (!rec) return null;
    return {
      finished: typeof rec.finished === 'boolean' ? rec.finished : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Resolve an AGY native session ID to its top-level parent user conversation
 * when `herdr` or a caller points at a child subagent transcript.
 */
export function resolveCanonicalAgySession(
  nativeSessionId: string,
  roots?: NativeTranscriptRoots,
): ResolvedAgySession {
  if (!isSafeNativeSessionId(nativeSessionId)) {
    return { sessionId: nativeSessionId, wasSubagent: false, subagentIds: [] };
  }

  let currentId = nativeSessionId;
  const visited = new Set<string>([currentId]);
  const subagentIds: string[] = [];

  for (let depth = 0; depth < MAX_SUBAGENT_RESOLVE_DEPTH; depth += 1) {
    const fp = findTranscriptPath('agy', currentId, roots);
    if (!fp) break;
    const parentId = readAgySubagentParentId(fp);
    if (!parentId || visited.has(parentId)) break;
    const parentPath = findTranscriptPath('agy', parentId, roots);
    if (!parentPath) break;
    subagentIds.push(currentId);
    visited.add(parentId);
    currentId = parentId;
  }

  return {
    sessionId: currentId,
    wasSubagent: currentId !== nativeSessionId,
    subagentIds,
  };
}

export interface ActiveAgySubagentInfo {
  activeCount: number;
  activeTool?: string;
  latestActivityAt?: string;
  latestMtimeMs?: number;
}

interface AgyChildTailSummary {
  size: number;
  mtimeMs: number;
  lastType?: string;
  lastStatus?: string;
  lastHasToolCalls: boolean;
  lastToolName?: string;
  lastGenericContent: string;
}

interface AgyParentTailCacheEntry {
  size: number;
  mtimeMs: number;
  states: Array<[string, 'running' | 'done']>;
}

const agyChildTailCache = new Map<string, AgyChildTailSummary>();
const agyParentTailCache = new Map<string, AgyParentTailCacheEntry>();

function readAgyChildTailSummary(childPath: string, stat: fs.Stats): AgyChildTailSummary {
  const cached = lruGet(agyChildTailCache, childPath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached;
  }

  let tail: string;
  try {
    tail = readBoundedTail(childPath, MAX_SUBAGENT_CHILD_TAIL_BYTES);
  } catch {
    return {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      lastHasToolCalls: false,
      lastGenericContent: '',
    };
  }

  let lastType: string | undefined;
  let lastStatus: string | undefined;
  let lastHasToolCalls = false;
  let lastToolName: string | undefined;
  let lastGenericContent = '';

  for (const line of tail.split('\n')) {
    if (!line.trim()) continue;
    let d: Record<string, unknown> | null = null;
    try {
      d = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (!d) continue;

    const type = asString(d.type);
    if (!type) continue;
    lastType = type;
    lastStatus = asString(d.status);
    lastHasToolCalls = false;
    lastToolName = undefined;
    lastGenericContent = '';

    if (type === 'PLANNER_RESPONSE') {
      if (Array.isArray(d.tool_calls) && d.tool_calls.length > 0) {
        lastHasToolCalls = true;
        const lastCall = asRecord(d.tool_calls[d.tool_calls.length - 1]);
        const fn = asRecord(lastCall?.function);
        lastToolName = asString(lastCall?.name) ?? asString(fn?.name);
      }
    } else if (type === 'GENERIC') {
      lastGenericContent = asString(d.content) ?? '';
    }
  }

  const summary: AgyChildTailSummary = {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    lastType,
    lastStatus,
    lastHasToolCalls,
    lastToolName,
    lastGenericContent,
  };
  lruSet(agyChildTailCache, childPath, summary, 400);
  return summary;
}

function inspectAgySubagentRuntimeState(
  childPath: string,
  parentSessionId: string,
  nowMs: number,
  maxAgeMs: number,
): { active: boolean; activeTool?: string; mtimeMs: number } {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(childPath);
  } catch {
    return { active: false, mtimeMs: 0 };
  }
  const ageMs = nowMs - stat.mtimeMs;
  if (ageMs > maxAgeMs) {
    return { active: false, mtimeMs: stat.mtimeMs };
  }

  const { lastType, lastStatus, lastHasToolCalls, lastToolName, lastGenericContent } =
    readAgyChildTailSummary(childPath, stat);

  if (!lastType) {
    return { active: false, mtimeMs: stat.mtimeMs };
  }

  if (lastType === 'PLANNER_RESPONSE') {
    if (lastHasToolCalls) {
      return { active: true, activeTool: cleanToolDisplayName(lastToolName), mtimeMs: stat.mtimeMs };
    }
    if (lastStatus && lastStatus !== 'DONE') {
      return { active: true, mtimeMs: stat.mtimeMs };
    }
    return { active: false, mtimeMs: stat.mtimeMs };
  }

  if (lastType === 'GENERIC' || lastType === 'ERROR_MESSAGE') {
    if (
      lastType === 'GENERIC' &&
      lastGenericContent.includes(`Message sent to "${parentSessionId}"`) &&
      ageMs > 15_000
    ) {
      return { active: false, mtimeMs: stat.mtimeMs };
    }
    return { active: true, mtimeMs: stat.mtimeMs };
  }

  if (lastType === 'SYSTEM_MESSAGE') {
    return { active: true, mtimeMs: stat.mtimeMs };
  }

  return { active: false, mtimeMs: stat.mtimeMs };
}

function readAgyParentSubagentStates(
  parentPath: string,
  parentSessionId: string,
): Array<[string, 'running' | 'done']> {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(parentPath);
  } catch {
    return [];
  }
  const cached = lruGet(agyParentTailCache, parentPath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return cached.states;
  }

  const subagentState = new Map<string, 'running' | 'done'>();
  try {
    const tail = readBoundedTail(parentPath, MAX_SUBAGENT_PARENT_TAIL_BYTES);
    for (const line of tail.split('\n')) {
      if (!line.trim()) continue;
      let d: Record<string, unknown> | null = null;
      try {
        d = asRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (!d) continue;

      const type = asString(d.type);
      if (type === 'PLANNER_RESPONSE' && Array.isArray(d.tool_calls)) {
        for (const rawCall of d.tool_calls) {
          const call = asRecord(rawCall);
          if (!call) continue;
          const fn = asRecord(call.function);
          const toolName = cleanToolDisplayName(asString(call.name) ?? asString(fn?.name));
          const args = asRecord(call.args ?? call.input ?? call.arguments);
          if (toolName === 'send_message' && args) {
            const recipient = unquoteAgyArg(args.Recipient ?? args.recipient);
            if (recipient && recipient !== parentSessionId && isSafeNativeSessionId(recipient)) {
              subagentState.set(recipient, 'running');
            }
          } else if (toolName === 'manage_subagents' && args) {
            const action = unquoteAgyArg(args.Action ?? args.action);
            if (action === 'kill_all') {
              for (const key of subagentState.keys()) {
                subagentState.set(key, 'done');
              }
            } else if (action === 'kill') {
              for (const id of extractAgyIdsFromArg(args.ConversationIds ?? args.conversationIds)) {
                subagentState.set(id, 'done');
              }
            }
          }
        }
      } else if (type === 'GENERIC') {
        const content = asString(d.content) ?? '';
        if (content.includes('conversationId')) {
          for (const match of content.matchAll(AGY_SUBAGENT_SPAWN_GLOBAL_RE)) {
            const spawnedId = match[1];
            if (spawnedId && spawnedId !== parentSessionId && isSafeNativeSessionId(spawnedId)) {
              subagentState.set(spawnedId, 'running');
            }
          }
        }
      } else if (type === 'SYSTEM_MESSAGE') {
        const source = asString(d.source);
        if (!source || source === 'SYSTEM') {
          const content = asString(d.content) ?? '';
          for (const match of content.matchAll(AGY_SUBAGENT_SENDER_GLOBAL_RE)) {
            const senderId = match[1];
            if (senderId && isSafeNativeSessionId(senderId)) {
              subagentState.set(senderId, 'done');
            }
          }
        }
      }
    }
  } catch {
    // Ignore unreadable parent transcript
  }

  const states = Array.from(subagentState.entries());
  lruSet(agyParentTailCache, parentPath, { size: stat.size, mtimeMs: stat.mtimeMs, states }, 200);
  return states;
}

/**
 * Inspect a parent AGY transcript and any hinted child subagent IDs to
 * determine whether child subagents are actively running in the background
 * while the parent turn is idle waiting for reactive wakeup.
 */
export function detectActiveAgySubagents(
  parentSessionId: string,
  options?: {
    hintedSubagentIds?: string[];
    roots?: NativeTranscriptRoots;
    nowMs?: number;
    maxAgeMs?: number;
  },
): ActiveAgySubagentInfo {
  if (!isSafeNativeSessionId(parentSessionId)) {
    return { activeCount: 0 };
  }

  const roots = options?.roots;
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_SUBAGENT_ACTIVE_MAX_AGE_MS;
  const subagentState = new Map<string, 'running' | 'done'>();

  const parentPath = findTranscriptPath('agy', parentSessionId, roots);
  if (parentPath) {
    for (const [id, st] of readAgyParentSubagentStates(parentPath, parentSessionId)) {
      subagentState.set(id, st);
    }
  }

  for (const hintedId of options?.hintedSubagentIds ?? []) {
    if (hintedId && hintedId !== parentSessionId && isSafeNativeSessionId(hintedId)) {
      if (!subagentState.has(hintedId)) {
        subagentState.set(hintedId, 'running');
      }
    }
  }

  let activeCount = 0;
  let latestMtimeMs = 0;
  let activeTool: string | undefined;

  for (const [childId, state] of subagentState.entries()) {
    if (state !== 'running') continue;
    const childPath = findTranscriptPath('agy', childId, roots);
    if (!childPath) continue;
    const runtime = inspectAgySubagentRuntimeState(childPath, parentSessionId, nowMs, maxAgeMs);
    if (!runtime.active) continue;
    activeCount += 1;
    if (runtime.mtimeMs >= latestMtimeMs) {
      latestMtimeMs = runtime.mtimeMs;
      if (runtime.activeTool) {
        activeTool = runtime.activeTool;
      } else if (!activeTool) {
        activeTool = undefined;
      }
    }
  }

  if (activeCount === 0) {
    return { activeCount: 0 };
  }

  return {
    activeCount,
    activeTool,
    latestMtimeMs: latestMtimeMs > 0 ? latestMtimeMs : undefined,
    latestActivityAt: latestMtimeMs > 0 ? new Date(latestMtimeMs).toISOString() : undefined,
  };
}

export function detectActiveClaudeSubagents(
  parentSessionId: string,
  options?: {
    roots?: NativeTranscriptRoots;
    nowMs?: number;
    maxAgeMs?: number;
  },
): ActiveAgySubagentInfo {
  if (!isSafeNativeSessionId(parentSessionId)) {
    return { activeCount: 0 };
  }
  const roots = options?.roots;
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_SUBAGENT_ACTIVE_MAX_AGE_MS;

  const parentPath = findTranscriptPath('claude', parentSessionId, roots);
  if (!parentPath) return { activeCount: 0 };

  const parentDir = path.dirname(parentPath);
  const candidateDirs = [
    path.join(parentDir, parentSessionId, 'subagents'),
    path.join(parentDir, 'subagents'),
  ];
  const subFiles: string[] = [];
  for (const dir of candidateDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          subFiles.push(path.join(dir, entry.name));
        }
      }
    } catch {
      // Ignore unreadable subagents dir
    }
  }

  let activeCount = 0;
  let latestMtimeMs = 0;
  let activeTool: string | undefined;

  for (const fp of subFiles) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fp);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size === 0 || nowMs - stat.mtimeMs > maxAgeMs) continue;

    const meta = readClaudeSubagentMeta(fp);
    if (meta?.finished === true) continue;

    let tail: string;
    try {
      tail = readBoundedTail(fp, MAX_SUBAGENT_CHILD_TAIL_BYTES);
    } catch {
      continue;
    }

    let belongsToParent = fp.includes(`${path.sep}${parentSessionId}${path.sep}`);
    let isActive = false;
    let fileTool: string | undefined;
    for (const line of tail.split('\n')) {
      if (!line.trim()) continue;
      let d: Record<string, unknown> | null = null;
      try {
        d = asRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (!d) continue;
      const sid = asString(d.sessionId) ?? asString(d.session_id);
      if (sid === parentSessionId) belongsToParent = true;
      const type = asString(d.type);
      if (type === 'assistant') {
        const msg = asRecord(d.message);
        const content = msg?.content;
        const stopReason = asString(msg?.stop_reason);
        let hasToolUse = false;
        if (Array.isArray(content)) {
          for (const rawBlk of content) {
            const blk = asRecord(rawBlk);
            if (!blk) continue;
            if (asString(blk.type) === 'tool_use') {
              hasToolUse = true;
              fileTool = asString(blk.name) ?? fileTool;
            }
          }
        }
        if (hasToolUse || stopReason === 'tool_use') {
          isActive = true;
        } else if (
          stopReason === 'end_turn' ||
          stopReason === 'stop_sequence' ||
          stopReason === 'max_tokens'
        ) {
          isActive = false;
          fileTool = undefined;
        } else {
          isActive = true;
        }
      } else if (type === 'system' && asString(d.subtype) === 'turn_duration') {
        isActive = false;
        fileTool = undefined;
      } else if (type === 'user' && !d.isMeta) {
        const msg = asRecord(d.message);
        const content = msg?.content;
        if (Array.isArray(content) && content.some((b) => asString(asRecord(b)?.type) === 'tool_result')) {
          isActive = true;
        }
      }
    }

    if (!belongsToParent || !isActive) continue;
    activeCount += 1;
    if (stat.mtimeMs >= latestMtimeMs) {
      latestMtimeMs = stat.mtimeMs;
      if (fileTool) activeTool = cleanToolDisplayName(fileTool);
    }
  }

  if (activeCount === 0) return { activeCount: 0 };
  return {
    activeCount,
    activeTool,
    latestMtimeMs: latestMtimeMs > 0 ? latestMtimeMs : undefined,
    latestActivityAt: latestMtimeMs > 0 ? new Date(latestMtimeMs).toISOString() : undefined,
  };
}

export function detectActiveCodexSubagents(
  parentSessionId: string,
  options?: {
    roots?: NativeTranscriptRoots;
    nowMs?: number;
    maxAgeMs?: number;
  },
): ActiveAgySubagentInfo {
  if (!isSafeNativeSessionId(parentSessionId)) {
    return { activeCount: 0 };
  }
  const { codexDirs } = resolveRoots(options?.roots);
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_SUBAGENT_ACTIVE_MAX_AGE_MS;

  let activeCount = 0;
  let latestMtimeMs = 0;
  let activeTool: string | undefined;

  for (const codexDir of codexDirs) {
    const files = walkJsonlFiles(path.join(codexDir, 'sessions'));
    for (const fp of files) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fp);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size === 0 || nowMs - stat.mtimeMs > maxAgeMs) continue;

      let prefix: string;
      try {
        prefix = readBoundedPrefix(fp, 8192);
      } catch {
        continue;
      }
      if (!prefix.includes(parentSessionId)) continue;

      const firstLine = prefix.split('\n')[0]!;
      let meta: Record<string, unknown> | null = null;
      try {
        meta = asRecord(JSON.parse(firstLine));
      } catch {
        meta = null;
      }
      if (!meta || extractCodexSubagentParentFromMeta(meta) !== parentSessionId) continue;

      let tail: string;
      try {
        tail = readBoundedTail(fp, MAX_SUBAGENT_CHILD_TAIL_BYTES);
      } catch {
        continue;
      }

      let isRunning = false;
      let fileTool: string | undefined;
      for (const line of tail.split('\n')) {
        if (!line.trim()) continue;
        let d: Record<string, unknown> | null = null;
        try {
          d = asRecord(JSON.parse(line));
        } catch {
          continue;
        }
        if (!d) continue;
        const type = asString(d.type);
        const payload = asRecord(d.payload);
        if (type === 'event_msg' && payload) {
          const pt = asString(payload.type);
          if (pt === 'task_started' || pt === 'user_message') {
            isRunning = true;
          } else if (pt === 'task_complete' || pt === 'turn_aborted') {
            isRunning = false;
            fileTool = undefined;
          }
        } else if (type === 'response_item' && payload) {
          const pt = asString(payload.type);
          if (pt === 'function_call' || pt === 'custom_tool_call') {
            isRunning = true;
            fileTool = asString(payload.name) ?? fileTool;
          } else if (pt === 'local_shell_call') {
            isRunning = true;
            fileTool = 'shell';
          } else if (pt === 'web_search_call') {
            const status = asString(payload.status);
            if (status === 'completed' || status === 'failed') {
              fileTool = undefined;
            } else {
              isRunning = true;
              fileTool = 'web_search';
            }
          } else if (pt === 'tool_search_call') {
            isRunning = true;
            fileTool = 'tool_search';
          } else if (
            pt === 'function_call_output' ||
            pt === 'custom_tool_call_output' ||
            pt === 'tool_search_output'
          ) {
            fileTool = undefined;
          }
        }
      }

      if (!isRunning) continue;
      activeCount += 1;
      if (stat.mtimeMs >= latestMtimeMs) {
        latestMtimeMs = stat.mtimeMs;
        if (fileTool) activeTool = cleanToolDisplayName(fileTool);
      }
    }
  }

  if (activeCount === 0) return { activeCount: 0 };
  return {
    activeCount,
    activeTool,
    latestMtimeMs: latestMtimeMs > 0 ? latestMtimeMs : undefined,
    latestActivityAt: latestMtimeMs > 0 ? new Date(latestMtimeMs).toISOString() : undefined,
  };
}

interface CandidateTranscript {
  engine: Exclude<AgentEngine, 'shell'>;
  filePath: string;
  fallbackSessionId: string;
  mtimeMs: number;
}

function inspectAgyMetadata(
  filePath: string,
  fallbackSessionId: string,
  mtimeMs: number,
): (NativeSessionEntry & { mtimeMs: number }) | null {
  let content: string;
  try {
    content = readBoundedPrefix(filePath);
  } catch {
    return null;
  }

  let title = '';
  let cwd: string | undefined;
  let nativeSessionId = fallbackSessionId;
  let messageCount = 0;
  let sawUserInput = false;
  let hasSubagentSender = false;

  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    let d: Record<string, unknown> | null = null;
    try {
      d = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (!d) continue;

    const sid =
      asString(d.conversation_id) ||
      asString(d.conversationId) ||
      asString(d.session_id) ||
      asString(d.sessionId);
    if (sid) nativeSessionId = sid;

    if (!cwd && asString(d.cwd)) {
      cwd = asString(d.cwd);
    }

    const type = asString(d.type);
    if (type === 'USER_INPUT' || type === 'user') {
      sawUserInput = true;
      messageCount += 1;
      if (!title) {
        const raw =
          type === 'USER_INPUT'
            ? unwrapAgyUserInput(asString(d.content) ?? '')
            : extractTextFromBlocks(asRecord(d.message)?.content ?? d.content);
        title = cleanSnippet(raw);
      }
    } else if (type === 'SYSTEM_MESSAGE' && !sawUserInput && !hasSubagentSender) {
      const source = asString(d.source);
      if ((!source || source === 'SYSTEM') && AGY_SUBAGENT_SENDER_RE.test(asString(d.content) ?? '')) {
        hasSubagentSender = true;
      }
    } else if (type === 'PLANNER_RESPONSE' || type === 'assistant') {
      messageCount += 1;
    }
  }

  if (hasSubagentSender && !sawUserInput) {
    return null;
  }

  if (messageCount === 0 && !title) {
    return null;
  }

  return {
    engine: 'agy',
    nativeSessionId,
    title: title || `AGY · ${nativeSessionId.slice(0, 8)}`,
    cwd,
    updatedAt: new Date(mtimeMs).toISOString(),
    transcriptPath: filePath,
    messageCount,
    mtimeMs,
  };
}

function inspectClaudeMetadata(
  filePath: string,
  fallbackSessionId: string,
  mtimeMs: number,
): (NativeSessionEntry & { mtimeMs: number }) | null {
  let content: string;
  try {
    content = readBoundedPrefix(filePath);
  } catch {
    return null;
  }

  let title = '';
  let aiTitle = '';
  let lastPrompt = '';
  let cwd: string | undefined;
  let nativeSessionId = fallbackSessionId;
  let messageCount = 0;

  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    let d: Record<string, unknown> | null = null;
    try {
      d = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (!d) continue;

    const sid = asString(d.sessionId) || asString(d.session_id);
    if (sid) nativeSessionId = sid;

    if (!cwd && asString(d.cwd)) {
      cwd = asString(d.cwd);
    }

    const type = asString(d.type);
    if (type === 'ai-title' && asString(d.aiTitle)) {
      aiTitle = cleanSnippet(asString(d.aiTitle)!);
    } else if (type === 'last-prompt' && asString(d.lastPrompt)) {
      lastPrompt = cleanSnippet(asString(d.lastPrompt)!);
    } else if (type === 'user' && !d.isMeta) {
      const msg = asRecord(d.message);
      const rawText = extractTextFromBlocks(msg?.content);
      if (rawText) {
        messageCount += 1;
        if (!title) title = cleanSnippet(rawText);
      }
    } else if (type === 'assistant') {
      messageCount += 1;
    }
  }

  if (!aiTitle) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_DISCOVERY_READ_BYTES) {
        const tail = readBoundedTail(filePath, 64 * 1024);
        for (const line of tail.split('\n')) {
          if (!line.includes('"ai-title"')) continue;
          try {
            const d = asRecord(JSON.parse(line));
            if (d && asString(d.type) === 'ai-title' && asString(d.aiTitle)) {
              aiTitle = cleanSnippet(asString(d.aiTitle)!);
            }
          } catch {
            // Ignore partial/invalid line
          }
        }
      }
    } catch {
      // Ignore tail stat/read error
    }
  }

  const finalTitle = aiTitle || title || lastPrompt;
  if (messageCount === 0 && !finalTitle) {
    return null;
  }

  return {
    engine: 'claude',
    nativeSessionId,
    title: finalTitle || `Claude · ${nativeSessionId.slice(0, 8)}`,
    cwd,
    updatedAt: new Date(mtimeMs).toISOString(),
    transcriptPath: filePath,
    messageCount,
    mtimeMs,
  };
}

function extractCodexUuidFromName(filePath: string): string {
  const base = path.basename(filePath, '.jsonl');
  const uuidMatch = base.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  return uuidMatch?.[1] ?? base;
}

function inspectCodexMetadata(
  filePath: string,
  fallbackSessionId: string,
  mtimeMs: number,
): (NativeSessionEntry & { mtimeMs: number }) | null {
  let content: string;
  try {
    content = readBoundedPrefix(filePath);
  } catch {
    return null;
  }

  let title = '';
  let cwd: string | undefined;
  let nativeSessionId = fallbackSessionId;
  let responseMessageCount = 0;
  let eventMessageCount = 0;
  let execMessageCount = 0;

  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    let d: Record<string, unknown> | null = null;
    try {
      d = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (!d) continue;

    const type = asString(d.type);
    const payload = asRecord(d.payload);

    if (type === 'session_meta' && payload) {
      if (extractCodexSubagentParentFromMeta(d)) {
        return null;
      }
      const id = asString(payload.id);
      if (id) nativeSessionId = id;
      if (!cwd && asString(payload.cwd)) cwd = asString(payload.cwd);
    } else if (type === 'turn_context' && payload) {
      if (!cwd && asString(payload.cwd)) cwd = asString(payload.cwd);
    } else if (type === 'thread.started') {
      const id = asString(d.thread_id) || asString(d.threadId);
      if (id) nativeSessionId = id;
    } else if (type === 'event_msg' && payload) {
      const pType = asString(payload.type);
      if (pType === 'user_message') {
        const msg = asString(payload.message) || asString(payload.text) || '';
        if (msg && !isSyntheticCodexContext(msg)) {
          eventMessageCount += 1;
          if (!title) title = cleanSnippet(msg);
        }
      } else if (pType === 'agent_message') {
        eventMessageCount += 1;
      } else if (pType === 'item_completed') {
        const item = asRecord(payload.item);
        const iType = asString(item?.type);
        if (iType === 'UserMessage') {
          const msg = extractTextFromBlocks(item?.content);
          if (msg && !isSyntheticCodexContext(msg)) {
            eventMessageCount += 1;
            if (!title) title = cleanSnippet(msg);
          }
        } else if (iType === 'AgentMessage') {
          eventMessageCount += 1;
        }
      }
    } else if (type === 'response_item' && payload) {
      if (asString(payload.type) === 'message') {
        const role = asString(payload.role);
        const txt = extractTextFromBlocks(payload.content);
        if (role === 'user' && txt && !isSyntheticCodexContext(txt)) {
          responseMessageCount += 1;
          if (!title) title = cleanSnippet(txt);
        } else if (role === 'assistant' && txt) {
          responseMessageCount += 1;
        }
      }
    } else if (type === 'item.completed') {
      const item = asRecord(d.item);
      if (item && asString(item.type) === 'agent_message') {
        execMessageCount += 1;
      }
    }
  }

  const messageCount =
    (responseMessageCount > 0 ? responseMessageCount : eventMessageCount) + execMessageCount;

  if (messageCount === 0 && !title) {
    return null;
  }

  return {
    engine: 'codex',
    nativeSessionId,
    title: title || `Codex · ${nativeSessionId.slice(0, 8)}`,
    cwd,
    updatedAt: new Date(mtimeMs).toISOString(),
    transcriptPath: filePath,
    messageCount,
    mtimeMs,
  };
}

function extractPiUuidFromName(filePath: string): string {
  const base = path.basename(filePath, '.jsonl');
  const idx = base.lastIndexOf('_');
  if (idx >= 0 && idx + 1 < base.length) {
    return base.slice(idx + 1);
  }
  return base;
}

function inspectPiOrOmpMetadata(
  engine: 'pi' | 'omp',
  filePath: string,
  fallbackSessionId: string,
  mtimeMs: number,
): (NativeSessionEntry & { mtimeMs: number }) | null {
  let content: string;
  try {
    content = readBoundedPrefix(filePath);
  } catch {
    return null;
  }

  let title = '';
  let explicitTitle = '';
  let cwd: string | undefined;
  let nativeSessionId = fallbackSessionId;
  let messageCount = 0;

  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    let d: Record<string, unknown> | null = null;
    try {
      d = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (!d) continue;

    const type = asString(d.type);
    if (type === 'title' && asString(d.title)) {
      explicitTitle = cleanSnippet(asString(d.title)!);
    } else if (type === 'session') {
      const id = asString(d.id);
      if (id) nativeSessionId = id;
      if (!cwd && asString(d.cwd)) cwd = asString(d.cwd);
    } else if (type === 'message') {
      const msg = asRecord(d.message);
      const role = asString(msg?.role);
      if (role === 'user') {
        const txt = extractTextFromBlocks(msg?.content);
        if (txt) {
          messageCount += 1;
          if (!title) title = cleanSnippet(txt);
        }
      } else if (role === 'assistant') {
        messageCount += 1;
      }
    }
  }

  const finalTitle = explicitTitle || title;
  if (messageCount === 0 && !finalTitle) return null;

  return {
    engine,
    nativeSessionId,
    title: finalTitle || `${engine.toUpperCase()} · ${nativeSessionId.slice(0, 8)}`,
    cwd,
    updatedAt: new Date(mtimeMs).toISOString(),
    transcriptPath: filePath,
    messageCount,
    mtimeMs,
  };
}

export async function discoverNativeSessions(
  limit = 40,
  roots?: NativeTranscriptRoots,
): Promise<NativeSessionEntry[]> {
  const safeLimit = Math.max(1, Math.min(limit, 200));
  const { agyDirs, claudeDirs, codexDirs, piDirs, ompDirs, opencodeDbPaths, zcodeDbPaths } =
    resolveRoots(roots);
  const candidates: CandidateTranscript[] = [];

  // 1. agy: ~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl
  for (const agyDir of agyDirs) {
    const brainDir = path.join(agyDir, 'brain');
    let convs: fs.Dirent[];
    try {
      convs = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const conv of convs) {
      if (!conv.isDirectory() || conv.name.startsWith('.')) continue;
      const fp = path.join(brainDir, conv.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = fs.statSync(fp);
        if (st.isFile() && st.size > 0) {
          candidates.push({
            engine: 'agy',
            filePath: fp,
            fallbackSessionId: conv.name,
            mtimeMs: st.mtimeMs,
          });
        }
      } catch {
        // Ignore missing transcript
      }
    }
  }

  // 2. claude: ~/.claude*/projects/**/*.jsonl (skip /subagents/)
  for (const claudeDir of claudeDirs) {
    const projectsDir = path.join(claudeDir, 'projects');
    for (const fp of walkJsonlFiles(projectsDir, { skipDirName: 'subagents' })) {
      try {
        const st = fs.statSync(fp);
        if (st.isFile() && st.size > 0) {
          candidates.push({
            engine: 'claude',
            filePath: fp,
            fallbackSessionId: path.basename(fp, '.jsonl'),
            mtimeMs: st.mtimeMs,
          });
        }
      } catch {
        // Ignore stat error
      }
    }
  }

  // 3. codex: ~/.codex*/sessions/**/*.jsonl
  for (const codexDir of codexDirs) {
    const sessionsDir = path.join(codexDir, 'sessions');
    for (const fp of walkJsonlFiles(sessionsDir)) {
      try {
        const st = fs.statSync(fp);
        if (st.isFile() && st.size > 0) {
          candidates.push({
            engine: 'codex',
            filePath: fp,
            fallbackSessionId: extractCodexUuidFromName(fp),
            mtimeMs: st.mtimeMs,
          });
        }
      } catch {
        // Ignore stat error
      }
    }
  }

  // 4. pi & omp: ~/.pi*/agent/sessions/**/*.jsonl & ~/.omp*/agent/sessions/**/*.jsonl
  for (const [eng, dirs] of [
    ['pi', piDirs],
    ['omp', ompDirs],
  ] as const) {
    for (const dir of dirs) {
      const sessionsDir = path.join(dir, 'sessions');
      for (const fp of walkJsonlFiles(sessionsDir)) {
        try {
          const st = fs.statSync(fp);
          if (st.isFile() && st.size > 0) {
            candidates.push({
              engine: eng,
              filePath: fp,
              fallbackSessionId: extractPiUuidFromName(fp),
              mtimeMs: st.mtimeMs,
            });
          }
        } catch {
          // Ignore stat error
        }
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const entries: (NativeSessionEntry & { mtimeMs: number })[] = [];
  const seenKey = new Set<string>();

  for (const cand of candidates) {
    if (entries.length >= safeLimit) break;
    let parsed: (NativeSessionEntry & { mtimeMs: number }) | null = null;
    if (cand.engine === 'agy') {
      parsed = inspectAgyMetadata(cand.filePath, cand.fallbackSessionId, cand.mtimeMs);
    } else if (cand.engine === 'claude') {
      parsed = inspectClaudeMetadata(cand.filePath, cand.fallbackSessionId, cand.mtimeMs);
    } else if (cand.engine === 'codex') {
      parsed = inspectCodexMetadata(cand.filePath, cand.fallbackSessionId, cand.mtimeMs);
    } else if (cand.engine === 'pi' || cand.engine === 'omp') {
      parsed = inspectPiOrOmpMetadata(cand.engine, cand.filePath, cand.fallbackSessionId, cand.mtimeMs);
    }
    if (!parsed) continue;
    const dedupKey = `${parsed.engine}:${parsed.nativeSessionId}`;
    if (seenKey.has(dedupKey)) continue;
    seenKey.add(dedupKey);
    entries.push(parsed);
  }

  // 5. opencode & zcode SQLite sessions (already deduplicated per engine by discoverSqliteNativeSessions)
  for (const [eng, dbPaths] of [
    ['opencode', opencodeDbPaths],
    ['zcode', zcodeDbPaths],
  ] as const) {
    entries.push(...discoverSqliteNativeSessions(eng, dbPaths, safeLimit));
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return entries.slice(0, safeLimit).map(({ mtimeMs: _mtime, ...rest }) => rest);
}

const transcriptPathCache = new Map<string, string>();
const MAX_TRANSCRIPT_PATH_CACHE = 256;

type JsonlTranscriptEngine = 'agy' | 'claude' | 'codex' | 'pi' | 'omp';

function findTranscriptPathUncached(
  engine: JsonlTranscriptEngine,
  nativeSessionId: string,
  roots?: NativeTranscriptRoots,
): string | null {
  const { agyDirs, claudeDirs, codexDirs, piDirs, ompDirs } = resolveRoots(roots);

  if (engine === 'agy') {
    for (const agyDir of agyDirs) {
      const brainDir = path.join(agyDir, 'brain');
      const fp = path.join(brainDir, nativeSessionId, '.system_generated', 'logs', 'transcript.jsonl');
      if (isPathWithinRoot(fp, brainDir) && fs.existsSync(fp)) return fp;
    }
    return null;
  }

  if (engine === 'claude') {
    const allFiles: string[] = [];
    for (const claudeDir of claudeDirs) {
      const files = walkJsonlFiles(path.join(claudeDir, 'projects'), { skipDirName: 'subagents' });
      for (const fp of files) {
        if (path.basename(fp, '.jsonl') === nativeSessionId) {
          return fp;
        }
        allFiles.push(fp);
      }
    }
    for (const fp of allFiles) {
      try {
        const prefix = readBoundedPrefix(fp, 8192);
        if (prefix.includes(`"${nativeSessionId}"`)) {
          return fp;
        }
      } catch {
        // Ignore unreadable file
      }
    }
    return null;
  }

  if (engine === 'pi' || engine === 'omp') {
    const dirs = engine === 'pi' ? piDirs : ompDirs;
    if (path.isAbsolute(nativeSessionId)) {
      const resolved = path.resolve(nativeSessionId);
      for (const dir of dirs) {
        const sessionsDir = path.join(dir, 'sessions');
        if (isPathWithinRoot(resolved, sessionsDir) && fs.existsSync(resolved)) {
          return resolved;
        }
      }
      return null;
    }

    const allPiFiles: string[] = [];
    for (const dir of dirs) {
      const files = walkJsonlFiles(path.join(dir, 'sessions'));
      for (const fp of files) {
        const base = path.basename(fp, '.jsonl');
        if (base === nativeSessionId || extractPiUuidFromName(fp) === nativeSessionId) {
          return fp;
        }
        allPiFiles.push(fp);
      }
    }
    for (const fp of allPiFiles) {
      try {
        const prefix = readBoundedPrefix(fp, 8192);
        if (prefix.includes(`"${nativeSessionId}"`)) {
          return fp;
        }
      } catch {
        // Ignore unreadable file
      }
    }
    return null;
  }

  // codex
  const allCodexFiles: string[] = [];
  for (const codexDir of codexDirs) {
    const files = walkJsonlFiles(path.join(codexDir, 'sessions'));
    for (const fp of files) {
      const base = path.basename(fp, '.jsonl');
      if (extractCodexUuidFromName(fp) === nativeSessionId || base === nativeSessionId) {
        return fp;
      }
      allCodexFiles.push(fp);
    }
  }
  for (const fp of allCodexFiles) {
    try {
      const prefix = readBoundedPrefix(fp, 8192);
      if (!prefix.includes(`"${nativeSessionId}"`)) continue;
      const firstLine = prefix.split('\n')[0]!;
      const meta = asRecord(JSON.parse(firstLine));
      if (!meta) continue;
      const mType = asString(meta.type);
      const payload = asRecord(meta.payload);
      if (mType === 'session_meta' && asString(payload?.id) === nativeSessionId) {
        return fp;
      }
      if (
        mType === 'thread.started' &&
        (asString(meta.thread_id) === nativeSessionId || asString(meta.threadId) === nativeSessionId)
      ) {
        return fp;
      }
    } catch {
      // Ignore unreadable file or invalid JSON header
    }
  }
  return null;
}

function findTranscriptPath(
  engine: JsonlTranscriptEngine,
  nativeSessionId: string,
  roots?: NativeTranscriptRoots,
): string | null {
  const cacheKey = roots ? '' : `${engine}:${nativeSessionId}`;
  if (cacheKey) {
    const cached = lruGet(transcriptPathCache, cacheKey);
    if (cached) {
      if (fs.existsSync(cached)) return cached;
      transcriptPathCache.delete(cacheKey);
    }
  }
  const found = findTranscriptPathUncached(engine, nativeSessionId, roots);
  if (cacheKey && found) {
    lruSet(transcriptPathCache, cacheKey, found, MAX_TRANSCRIPT_PATH_CACHE);
  }
  return found;
}

export function resolveNativeTranscriptWatchPath(
  engine: Exclude<AgentEngine, 'shell'>,
  nativeSessionId: string,
  roots?: NativeTranscriptRoots,
): string | null {
  if (engine === 'opencode' || engine === 'zcode') {
    return null;
  }
  if (!isSafeNativeLookup(engine, nativeSessionId)) {
    return null;
  }
  return findTranscriptPath(engine, nativeSessionId, roots);
}

function cleanToolDisplayName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let name = raw.trim();
  if (!name) return undefined;
  // Strip default_api:, Claude mcp__<server>__<tool>, or mcp_<server>_ prefixes for readable mobile badges
  name = name.replace(/^default_api:/, '');
  const claudeMcpMatch = name.match(/^mcp__(?:.+?)__(.+)$/);
  if (claudeMcpMatch?.[1]) {
    return claudeMcpMatch[1];
  }
  const mcpMatch = name.match(/^mcp_[a-zA-Z0-9-]+_([a-zA-Z0-9-]+)_(.+)$/);
  if (mcpMatch?.[2]) {
    return mcpMatch[2];
  }
  return name.replace(/^mcp_[^_]+_/, '');
}

function asFiniteNumber(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function mapClaudeUsage(raw: unknown, model?: string): UsageInfo | undefined {
  const u = asRecord(raw);
  if (!u) return undefined;
  const inputTokens = asFiniteNumber(u.input_tokens);
  const cacheReadTokens = asFiniteNumber(u.cache_read_input_tokens);
  const cacheWriteTokens = asFiniteNumber(u.cache_creation_input_tokens);
  const outputTokens = asFiniteNumber(u.output_tokens);
  if (
    inputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined &&
    outputTokens === undefined
  ) {
    return undefined;
  }
  return { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, model };
}

function mergeUsageInfo(entries: Iterable<UsageInfo>): UsageInfo | undefined {
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let hasInput = false;
  let hasCacheRead = false;
  let hasCacheWrite = false;
  let hasOutput = false;
  let model: string | undefined;

  for (const u of entries) {
    if (u.inputTokens !== undefined) {
      inputTokens += u.inputTokens;
      hasInput = true;
    }
    if (u.cacheReadTokens !== undefined) {
      cacheReadTokens += u.cacheReadTokens;
      hasCacheRead = true;
    }
    if (u.cacheWriteTokens !== undefined) {
      cacheWriteTokens += u.cacheWriteTokens;
      hasCacheWrite = true;
    }
    if (u.outputTokens !== undefined) {
      outputTokens += u.outputTokens;
      hasOutput = true;
    }
    if (u.model) model = u.model;
  }
  if (!hasInput && !hasCacheRead && !hasCacheWrite && !hasOutput) return undefined;
  return {
    ...(hasInput ? { inputTokens } : {}),
    ...(hasCacheRead ? { cacheReadTokens } : {}),
    ...(hasCacheWrite ? { cacheWriteTokens } : {}),
    ...(hasOutput ? { outputTokens } : {}),
    ...(model ? { model } : {}),
  };
}

function mapCodexTokenUsage(raw: unknown, model?: string): UsageInfo | undefined {
  const u = asRecord(raw);
  if (!u) return undefined;
  const inputTokens = asFiniteNumber(u.input_tokens);
  const cacheReadTokens = asFiniteNumber(u.cached_input_tokens);
  const cacheWriteTokens = asFiniteNumber(u.cache_write_input_tokens);
  const outputTokens = asFiniteNumber(u.output_tokens);
  if (
    inputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined &&
    outputTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(model ? { model } : {}),
  };
}

function extractCodexReasoningText(payload: Record<string, unknown>): string {
  const parts: string[] = [];
  if (Array.isArray(payload.summary)) {
    for (const s of payload.summary) {
      if (typeof s === 'string') {
        if (s.trim()) parts.push(s);
      } else {
        const rec = asRecord(s);
        const text = rec ? (asString(rec.text) ?? asString(rec.content)) : undefined;
        if (text) parts.push(text);
      }
    }
  }
  if (parts.length === 0 && payload.content) {
    const contentText = extractTextFromBlocks(payload.content);
    if (contentText) parts.push(contentText);
  }
  if (parts.length === 0) {
    const direct = asString(payload.text);
    if (direct) parts.push(direct);
  }
  return parts.join('\n').trim();
}

function extractCodexWebSearchInput(payload: Record<string, unknown>): string {
  const action = asRecord(payload.action);
  if (!action) return asString(payload.query) ?? stringifyAny(payload);
  const query = asString(action.query);
  if (query) return query;
  if (Array.isArray(action.queries) && action.queries.length > 0) {
    return action.queries.map(String).join(', ');
  }
  const url = asString(action.url);
  const pattern = asString(action.pattern);
  if (url && pattern) return `${url} (${pattern})`;
  if (url) return url;
  return stringifyAny(action);
}

interface EventsCacheEntry {
  filePath: string;
  size: number;
  mtimeMs: number;
  fullSize: number;
  fullMtimeMs: number;
  events: ChatEvent[];
}

const eventsCache = new Map<string, EventsCacheEntry>();
const MAX_FULL_TRANSCRIPT_BYTES = 64 * 1024 * 1024;

function resolveSiblingFullTranscript(filePath: string): string {
  return path.join(path.dirname(filePath), 'transcript_full.jsonl');
}

function recordNeedsAgyHydration(d: Record<string, unknown>): boolean {
  const type = asString(d.type);
  if (type !== 'USER_INPUT' && type !== 'PLANNER_RESPONSE') return false;
  if (Array.isArray(d.truncated_fields) && d.truncated_fields.length > 0) return true;
  return (
    hasAgyTruncationMarker(asString(d.content)) ||
    hasAgyTruncationMarker(asString(d.thinking)) ||
    hasAgyTruncationMarker(asString(d.thought)) ||
    hasAgyTruncationMarker(asString(d.response)) ||
    hasAgyTruncationMarker(asString(d.text))
  );
}

function hydrateAgyRecordsFromFull(
  fullPath: string,
  wantedStepIndices: Set<number>,
  wantedLineIndices: Set<number>,
): { byStep: Map<number, Record<string, unknown>>; byLine: Map<number, Record<string, unknown>> } {
  const byStep = new Map<number, Record<string, unknown>>();
  const byLine = new Map<number, Record<string, unknown>>();
  if (wantedStepIndices.size === 0 && wantedLineIndices.size === 0) {
    return { byStep, byLine };
  }
  try {
    const fullStat = fs.statSync(fullPath);
    if (!fullStat.isFile() || fullStat.size > MAX_FULL_TRANSCRIPT_BYTES) {
      return { byStep, byLine };
    }
    const rawFull = fs.readFileSync(fullPath, 'utf8');
    const fullLines = rawFull.split('\n');
    for (let idx = 0; idx < fullLines.length; idx += 1) {
      const line = fullLines[idx];
      if (!line || !line.trim()) continue;
      // Fast pre-filter: only parse lines that are either USER_INPUT or PLANNER_RESPONSE
      if (
        !wantedLineIndices.has(idx) &&
        !line.includes('"PLANNER_RESPONSE"') &&
        !line.includes('"USER_INPUT"')
      ) {
        continue;
      }
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = asRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (!parsed) continue;
      const stepIdx = typeof parsed.step_index === 'number' ? parsed.step_index : undefined;
      if (stepIdx !== undefined && wantedStepIndices.has(stepIdx)) {
        byStep.set(stepIdx, parsed);
      }
      if (wantedLineIndices.has(idx)) {
        byLine.set(idx, parsed);
      }
    }
  } catch {
    // Best-effort hydration; fall back cleanly to compact transcript
  }
  return { byStep, byLine };
}

export async function readNativeTranscriptEvents(
  engine: Exclude<AgentEngine, 'shell'>,
  nativeSessionId: string,
  afterSeq = 0,
  roots?: NativeTranscriptRoots,
): Promise<ChatEvent[]> {
  if (!isSafeNativeLookup(engine, nativeSessionId)) {
    return [];
  }

  if (engine === 'opencode' || engine === 'zcode') {
    const { opencodeDbPaths, zcodeDbPaths } = resolveRoots(roots);
    const dbPaths = engine === 'opencode' ? opencodeDbPaths : zcodeDbPaths;
    return readSqliteTranscriptEvents(dbPaths, nativeSessionId, afterSeq).events;
  }

  const cacheKey = roots ? '' : `${engine}:${nativeSessionId}`;
  const cached = cacheKey ? lruGet(eventsCache, cacheKey) : undefined;
  let filePath = cached?.filePath && fs.existsSync(cached.filePath) ? cached.filePath : null;
  if (!filePath) {
    filePath = findTranscriptPath(engine, nativeSessionId, roots);
  }
  if (!filePath) return [];

  const fullPath = engine === 'agy' ? resolveSiblingFullTranscript(filePath) : null;
  let fullSize = 0;
  let fullMtimeMs = 0;
  if (fullPath) {
    try {
      const fstat = fs.statSync(fullPath);
      fullSize = fstat.size;
      fullMtimeMs = fstat.mtimeMs;
    } catch {
      fullSize = 0;
      fullMtimeMs = 0;
    }
  }

  let stat: fs.Stats | null = null;
  if (cacheKey) {
    try {
      stat = fs.statSync(filePath);
      if (
        cached &&
        cached.filePath === filePath &&
        cached.size === stat.size &&
        cached.mtimeMs === stat.mtimeMs &&
        cached.fullSize === fullSize &&
        cached.fullMtimeMs === fullMtimeMs
      ) {
        return sliceEventsAfterSeq(cached.events, afterSeq);
      }
    } catch {
      return [];
    }
  }

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }

  const lines = raw.split('\n');
  const events: ChatEvent[] = [];
  let seq = 0;
  let turnCounter = 1;
  const currentTurnId = () => `turn_${turnCounter}`;
  const fallbackTs = new Date().toISOString();

  const push = (timestamp: string | undefined, payload: ChatEventPayload): void => {
    seq += 1;
    events.push({
      seq,
      sessionId: nativeSessionId,
      timestamp: timestamp || fallbackTs,
      payload,
    });
  };

  if (engine === 'agy') {
    const parsedEntries: Array<{ lineIdx: number; record: Record<string, unknown> }> = [];
    const wantedStepIndices = new Set<number>();
    const wantedLineIndices = new Set<number>();

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      if (!line || !line.trim()) continue;
      let d: Record<string, unknown> | null = null;
      try {
        d = asRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (!d) continue;
      parsedEntries.push({ lineIdx: idx, record: d });
      if (recordNeedsAgyHydration(d)) {
        if (typeof d.step_index === 'number') {
          wantedStepIndices.add(d.step_index);
        } else {
          wantedLineIndices.add(idx);
        }
      }
    }

    const hydrated = hydrateAgyRecordsFromFull(fullPath!, wantedStepIndices, wantedLineIndices);

    const pendingTools: { toolId: string; toolName: string }[] = [];
    for (const { lineIdx, record } of parsedEntries) {
      const stepIdx = typeof record.step_index === 'number' ? record.step_index : undefined;
      const d =
        (stepIdx !== undefined ? hydrated.byStep.get(stepIdx) : undefined) ??
        hydrated.byLine.get(lineIdx) ??
        record;

      const ts = asString(d.created_at) || asString(d.timestamp);
      const type = asString(d.type);

      if (type === 'USER_INPUT') {
        const text = cleanTruncationMarkers(unwrapAgyUserInput(asString(d.content) ?? ''), 'pretty');
        if (text) {
          turnCounter += 1;
          push(ts, { type: 'user_message', text });
        }
      } else if (type === 'PLANNER_RESPONSE') {
        const thinking = asString(d.thinking) ?? asString(d.thought);
        if (thinking) {
          push(ts, {
            type: 'thinking_delta',
            turnId: currentTurnId(),
            text: cleanTruncationMarkers(thinking, 'pretty'),
          });
        }
        const content = asString(d.content) ?? asString(d.response) ?? asString(d.text);
        if (content) {
          push(ts, {
            type: 'text_delta',
            turnId: currentTurnId(),
            text: cleanTruncationMarkers(content, 'pretty'),
          });
        }
        if (Array.isArray(d.tool_calls)) {
          for (const rawCall of d.tool_calls) {
            const call = asRecord(rawCall);
            if (!call) continue;
            const toolId = asString(call.id) || `agy_tool_${seq + 1}`;
            const toolName = asString(call.name) || asString(call.tool_name) || 'tool';
            const input = cleanTruncationMarkers(
              stringifyAny(call.args ?? call.input ?? call.arguments ?? {}),
              'pretty',
            );
            pendingTools.push({ toolId, toolName });
            push(ts, { type: 'tool_start', turnId: currentTurnId(), toolId, toolName, input });
          }
        }
      } else if (type === 'GENERIC') {
        const rawContent = asString(d.content) ?? asString(d.output) ?? asString(d.text) ?? '';
        const content = cleanTruncationMarkers(rawContent, 'pretty');
        if (pendingTools.length > 0) {
          const tool = pendingTools.shift()!;
          push(ts, {
            type: 'tool_result',
            turnId: currentTurnId(),
            toolId: tool.toolId,
            toolName: tool.toolName,
            output: content,
            isError: Boolean(d.is_error),
          });
        } else if (content && asString(d.source) !== 'SYSTEM') {
          push(ts, { type: 'text_delta', turnId: currentTurnId(), text: content });
        }
      } else if (type === 'ERROR_MESSAGE') {
        const errText = cleanTruncationMarkers(
          asString(d.error) || asString(d.message) || asString(d.content) || 'Error',
          'pretty',
        );
        if (pendingTools.length > 0) {
          const tool = pendingTools.shift()!;
          push(ts, {
            type: 'tool_result',
            turnId: currentTurnId(),
            toolId: tool.toolId,
            toolName: tool.toolName,
            output: errText,
            isError: true,
          });
        } else {
          push(ts, { type: 'system_note', turnId: currentTurnId(), level: 'error', text: errText });
        }
      } else if (type === 'user' || type === 'assistant') {
        // Fallback if agy wrote Claude-style user/assistant lines
        const msg = asRecord(d.message) ?? d;
        const c = msg.content;
        if (type === 'user') {
          const t = cleanTruncationMarkers(extractTextFromBlocks(c), 'pretty');
          if (t) {
            turnCounter += 1;
            push(ts, { type: 'user_message', text: t });
          }
        } else {
          const t = cleanTruncationMarkers(extractTextFromBlocks(c), 'pretty');
          if (t) push(ts, { type: 'text_delta', turnId: currentTurnId(), text: t });
        }
      }
    }
  } else if (engine === 'claude') {
    const toolNames = new Map<string, string>();
    const pendingUsageByMsgId = new Map<string, UsageInfo>();
    for (const line of lines) {
      if (!line.trim()) continue;
      let d: Record<string, unknown> | null = null;
      try {
        d = asRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (!d) continue;

      const ts = asString(d.timestamp);
      const type = asString(d.type);

      if (type === 'user' && !d.isMeta) {
        const msg = asRecord(d.message);
        const content = msg?.content;
        if (typeof content === 'string') {
          if (content.trim()) {
            turnCounter += 1;
            pendingUsageByMsgId.clear();
            push(ts, { type: 'user_message', text: content });
          }
        } else if (Array.isArray(content)) {
          const userTexts: string[] = [];
          for (const rawBlock of content) {
            const block = asRecord(rawBlock);
            if (!block) continue;
            const bType = asString(block.type);
            if (bType === 'tool_result') {
              const toolId = asString(block.tool_use_id) || asString(block.id) || `claude_tool_${seq + 1}`;
              const output = stringifyAny(block.content);
              push(ts, {
                type: 'tool_result',
                turnId: currentTurnId(),
                toolId,
                toolName: toolNames.get(toolId),
                output,
                isError: Boolean(block.is_error),
              });
            } else if (bType === 'text' && asString(block.text)) {
              userTexts.push(asString(block.text)!);
            }
          }
          const joined = userTexts.join('\n').trim();
          if (joined) {
            turnCounter += 1;
            pendingUsageByMsgId.clear();
            push(ts, { type: 'user_message', text: joined });
          }
        }
      } else if (type === 'assistant') {
        const msg = asRecord(d.message);
        const usage = mapClaudeUsage(msg?.usage, asString(msg?.model));
        if (usage) {
          const msgKey = asString(msg?.id) || `__seq_${seq}`;
          pendingUsageByMsgId.set(msgKey, usage);
        }
        const content = msg?.content;
        if (typeof content === 'string') {
          if (content) push(ts, { type: 'text_delta', turnId: currentTurnId(), text: content });
        } else if (Array.isArray(content)) {
          for (const rawBlock of content) {
            const block = asRecord(rawBlock);
            if (!block) continue;
            const bType = asString(block.type);
            if (bType === 'thinking') {
              const thinking = asString(block.thinking) ?? asString(block.text);
              if (thinking) push(ts, { type: 'thinking_delta', turnId: currentTurnId(), text: thinking });
            } else if (bType === 'text') {
              const text = asString(block.text);
              if (text) push(ts, { type: 'text_delta', turnId: currentTurnId(), text });
            } else if (bType === 'tool_use') {
              const toolId = asString(block.id) || `claude_tool_${seq + 1}`;
              const toolName = asString(block.name) || 'tool';
              toolNames.set(toolId, toolName);
              const input = stringifyAny(block.input ?? {});
              push(ts, { type: 'tool_start', turnId: currentTurnId(), toolId, toolName, input });
            }
          }
        }
      } else if (type === 'system') {
        const subtype = asString(d.subtype);
        if (subtype === 'compact_boundary' || subtype === 'microcompact_boundary') {
          const label = subtype === 'microcompact_boundary' ? '[上下文已微压缩]' : '[上下文已压缩]';
          const sysContent = asString(d.content);
          const meta = asRecord(d.compactMetadata);
          const preTokens = asFiniteNumber(meta?.preTokens);
          const detail = sysContent
            ? cleanSnippet(sysContent, 160)
            : preTokens !== undefined
              ? `压缩前 ${preTokens} tokens`
              : '';
          push(ts, {
            type: 'system_note',
            turnId: currentTurnId(),
            level: 'info',
            text: detail ? `${label} ${detail}` : label,
          });
        } else if (subtype === 'turn_duration') {
          const durationMs = Math.max(0, asFiniteNumber(d.durationMs) ?? 0);
          const usage = mergeUsageInfo(pendingUsageByMsgId.values());
          pendingUsageByMsgId.clear();
          push(ts, {
            type: 'turn_end',
            turnId: currentTurnId(),
            status: 'completed',
            exitCode: 0,
            durationMs,
            ...(usage ? { usage } : {}),
          });
        }
      }
      // Explicitly ignore non-transcript Claude 2.1.x metadata records:
      // mode, permission-mode, attachment, tools-used, cost-state, ai-title, last-prompt, etc.
    }
  } else if (engine === 'pi' || engine === 'omp') {
    const toolNames = new Map<string, string>();
    for (const line of lines) {
      if (!line.trim()) continue;
      let d: Record<string, unknown> | null = null;
      try {
        d = asRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (!d) continue;

      const ts = asString(d.timestamp);
      const type = asString(d.type);

      if (type === 'message') {
        const msg = asRecord(d.message);
        if (!msg) continue;
        const role = asString(msg.role);
        const content = msg.content;
        const msgTs =
          ts ?? (typeof msg.timestamp === 'number' ? new Date(msg.timestamp).toISOString() : undefined);

        if (role === 'user') {
          const text = extractTextFromBlocks(content);
          if (text) {
            turnCounter += 1;
            push(msgTs, { type: 'user_message', text });
          }
        } else if (role === 'assistant') {
          if (typeof content === 'string') {
            if (content) push(msgTs, { type: 'text_delta', turnId: currentTurnId(), text: content });
          } else if (Array.isArray(content)) {
            for (const rawBlock of content) {
              const block = asRecord(rawBlock);
              if (!block) continue;
              const bType = asString(block.type);
              if (bType === 'thinking') {
                const thinking = asString(block.thinking) ?? asString(block.text);
                if (thinking)
                  push(msgTs, { type: 'thinking_delta', turnId: currentTurnId(), text: thinking });
              } else if (bType === 'text') {
                const text = asString(block.text);
                if (text) push(msgTs, { type: 'text_delta', turnId: currentTurnId(), text });
              } else if (bType === 'toolCall' || bType === 'tool_use') {
                const toolId = asString(block.id) || asString(block.toolCallId) || `pi_tool_${seq + 1}`;
                const toolName = asString(block.name) || 'tool';
                toolNames.set(toolId, toolName);
                const input = stringifyAny(block.arguments ?? block.input ?? {});
                push(msgTs, { type: 'tool_start', turnId: currentTurnId(), toolId, toolName, input });
              }
            }
          }
          if (asString(msg.errorMessage)) {
            push(msgTs, {
              type: 'system_note',
              turnId: currentTurnId(),
              level: 'error',
              text: asString(msg.errorMessage)!,
            });
          }
        } else if (role === 'toolResult' || role === 'tool_result') {
          const toolId = asString(msg.toolCallId) || asString(msg.tool_call_id) || `pi_tool_${seq + 1}`;
          const toolName = asString(msg.toolName) ?? toolNames.get(toolId);
          const output = extractTextFromBlocks(content) || stringifyAny(msg.details ?? content ?? '');
          push(msgTs, {
            type: 'tool_result',
            turnId: currentTurnId(),
            toolId,
            toolName,
            output,
            isError: Boolean(msg.isError ?? msg.is_error),
          });
        }
      } else if (type === 'compaction') {
        const summary = asString(d.summary);
        push(ts, {
          type: 'system_note',
          turnId: currentTurnId(),
          level: 'info',
          text: summary ? `[上下文已压缩] ${cleanSnippet(summary, 160)}` : '[上下文已压缩]',
        });
      }
    }
  } else {
    // codex
    const parsedRecords: Record<string, unknown>[] = [];
    let hasResponseMessages = false;
    let hasResponseReasoning = false;
    let hasResponseTools = false;
    let hasTopLevelCompacted = false;
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const rec = asRecord(JSON.parse(line));
        if (!rec) continue;
        parsedRecords.push(rec);
        const recType = asString(rec.type);
        if (recType === 'compacted') {
          hasTopLevelCompacted = true;
        } else if (recType === 'response_item') {
          const p = asRecord(rec.payload);
          const pType = p ? asString(p.type) : undefined;
          if (pType === 'message') hasResponseMessages = true;
          if (pType === 'reasoning') hasResponseReasoning = true;
          if (
            pType === 'function_call' ||
            pType === 'custom_tool_call' ||
            pType === 'local_shell_call' ||
            pType === 'web_search_call' ||
            pType === 'tool_search_call'
          ) {
            hasResponseTools = true;
          }
        }
      } catch {
        // Ignore bad JSON line
      }
    }

    const toolNames = new Map<string, string>();
    let currentModel: string | undefined;
    let pendingUsage: UsageInfo | undefined;
    for (const d of parsedRecords) {
      const ts = asString(d.timestamp);
      const type = asString(d.type);
      const payload = asRecord(d.payload);

      if (type === 'turn_context' && payload) {
        currentModel = asString(payload.model) || currentModel;
      } else if (type === 'token_usage_record' && payload) {
        const model = asString(payload.model) || currentModel;
        const mapped = mapCodexTokenUsage(payload.usage, model);
        if (mapped) pendingUsage = mapped;
      } else if (type === 'compacted') {
        const msg = asString(payload?.message);
        push(ts, {
          type: 'system_note',
          turnId: currentTurnId(),
          level: 'info',
          text: msg ? `[上下文已压缩] ${cleanSnippet(msg, 160)}` : '[上下文已压缩]',
        });
      } else if (type === 'response_item' && payload) {
        const pType = asString(payload.type);
        if (pType === 'message') {
          const role = asString(payload.role);
          const text = extractTextFromBlocks(payload.content);
          if (!text) continue;
          if (role === 'user') {
            if (!isSyntheticCodexContext(text)) {
              turnCounter += 1;
              pendingUsage = undefined;
              push(ts, { type: 'user_message', text });
            }
          } else if (role === 'assistant') {
            push(ts, { type: 'text_delta', turnId: currentTurnId(), text });
          }
        } else if (pType === 'reasoning') {
          const summary = extractCodexReasoningText(payload);
          if (summary) {
            push(ts, { type: 'thinking_delta', turnId: currentTurnId(), text: summary });
          }
        } else if (pType === 'function_call' || pType === 'custom_tool_call') {
          const toolId = asString(payload.call_id) || asString(payload.id) || `codex_tool_${seq + 1}`;
          const toolName = asString(payload.name) || 'tool';
          const input = stringifyAny(payload.arguments ?? payload.input ?? {});
          toolNames.set(toolId, toolName);
          push(ts, { type: 'tool_start', turnId: currentTurnId(), toolId, toolName, input });
        } else if (pType === 'local_shell_call') {
          const toolId = asString(payload.call_id) || asString(payload.id) || `codex_shell_${seq + 1}`;
          const action = asRecord(payload.action);
          const cmd = Array.isArray(action?.command)
            ? action.command.map(String).join(' ')
            : (asString(action?.command) ?? stringifyAny(payload));
          toolNames.set(toolId, 'shell');
          push(ts, { type: 'tool_start', turnId: currentTurnId(), toolId, toolName: 'shell', input: cmd });
        } else if (pType === 'web_search_call') {
          const toolId = asString(payload.call_id) || asString(payload.id) || `codex_ws_${seq + 1}`;
          const input = extractCodexWebSearchInput(payload);
          toolNames.set(toolId, 'web_search');
          push(ts, { type: 'tool_start', turnId: currentTurnId(), toolId, toolName: 'web_search', input });
          const status = asString(payload.status);
          if (status === 'completed' || status === 'failed') {
            push(ts, {
              type: 'tool_result',
              turnId: currentTurnId(),
              toolId,
              toolName: 'web_search',
              output: status === 'failed' ? 'failed' : 'ok',
              isError: status === 'failed',
            });
          }
        } else if (pType === 'tool_search_call') {
          const toolId = asString(payload.call_id) || asString(payload.id) || `codex_ts_${seq + 1}`;
          const input = stringifyAny(payload.arguments ?? {});
          toolNames.set(toolId, 'tool_search');
          push(ts, { type: 'tool_start', turnId: currentTurnId(), toolId, toolName: 'tool_search', input });
        } else if (pType === 'tool_search_output') {
          const toolId = asString(payload.call_id) || asString(payload.id) || `codex_ts_${seq + 1}`;
          const output = stringifyAny(payload.tools ?? payload.output ?? '');
          push(ts, {
            type: 'tool_result',
            turnId: currentTurnId(),
            toolId,
            toolName: toolNames.get(toolId) ?? 'tool_search',
            output,
            isError: payload.status === 'failed',
          });
        } else if (pType === 'function_call_output' || pType === 'custom_tool_call_output') {
          const toolId = asString(payload.call_id) || asString(payload.id) || `codex_tool_${seq + 1}`;
          const output = stringifyAny(payload.output ?? '');
          push(ts, {
            type: 'tool_result',
            turnId: currentTurnId(),
            toolId,
            toolName: toolNames.get(toolId),
            output,
            isError: Boolean(payload.is_error),
          });
        }
      } else if (type === 'event_msg' && payload) {
        const pType = asString(payload.type);
        if (pType === 'user_message' && !hasResponseMessages) {
          const text = asString(payload.message) || asString(payload.text) || '';
          if (text && !isSyntheticCodexContext(text)) {
            turnCounter += 1;
            pendingUsage = undefined;
            push(ts, { type: 'user_message', text });
          }
        } else if (pType === 'agent_message' && !hasResponseMessages) {
          const text = asString(payload.message) || asString(payload.text) || '';
          if (text) push(ts, { type: 'text_delta', turnId: currentTurnId(), text });
        } else if (pType === 'agent_reasoning' && !hasResponseReasoning) {
          const text = asString(payload.text) || asString(payload.message) || '';
          if (text) push(ts, { type: 'thinking_delta', turnId: currentTurnId(), text });
        } else if (pType === 'token_count') {
          const info = asRecord(payload.info);
          const mapped = mapCodexTokenUsage(info?.last_token_usage, currentModel);
          if (mapped) pendingUsage = mapped;
        } else if (pType === 'task_complete') {
          const errObj = asRecord(payload.error);
          const error = asString(errObj?.message) ?? asString(payload.error);
          const durationMs = Math.max(0, asFiniteNumber(payload.duration_ms) ?? 0);
          const usage = pendingUsage;
          pendingUsage = undefined;
          push(ts, {
            type: 'turn_end',
            turnId: currentTurnId(),
            status: error ? 'error' : 'completed',
            exitCode: error ? 1 : 0,
            durationMs,
            ...(error ? { error } : {}),
            ...(usage ? { usage } : {}),
          });
        } else if (pType === 'turn_aborted') {
          const reason = asString(payload.reason);
          const durationMs = Math.max(0, asFiniteNumber(payload.duration_ms) ?? 0);
          const usage = pendingUsage;
          pendingUsage = undefined;
          push(ts, {
            type: 'turn_end',
            turnId: currentTurnId(),
            status: 'aborted',
            exitCode: null,
            durationMs,
            ...(reason ? { error: reason } : {}),
            ...(usage ? { usage } : {}),
          });
        } else if (pType === 'item_completed') {
          const item = asRecord(payload.item);
          if (!item) continue;
          const iType = asString(item.type);
          const itemId = asString(item.id) || `codex_item_${seq + 1}`;
          if (iType === 'ContextCompaction' && !hasTopLevelCompacted) {
            push(ts, {
              type: 'system_note',
              turnId: currentTurnId(),
              level: 'info',
              text: '[上下文已压缩]',
            });
          } else if (iType === 'UserMessage' && !hasResponseMessages) {
            const text = extractTextFromBlocks(item.content);
            if (text && !isSyntheticCodexContext(text)) {
              turnCounter += 1;
              pendingUsage = undefined;
              push(ts, { type: 'user_message', text });
            }
          } else if (iType === 'AgentMessage' && !hasResponseMessages) {
            const text = extractTextFromBlocks(item.content);
            if (text) push(ts, { type: 'text_delta', turnId: currentTurnId(), text });
          } else if (iType === 'Reasoning' && !hasResponseReasoning) {
            const summaryText = Array.isArray(item.summary_text)
              ? item.summary_text.filter((s): s is string => typeof s === 'string' && s.length > 0).join('\n')
              : '';
            const rawText = Array.isArray(item.raw_content) ? extractTextFromBlocks(item.raw_content) : '';
            const text = (summaryText || rawText).trim();
            if (text) push(ts, { type: 'thinking_delta', turnId: currentTurnId(), text });
          } else if (!hasResponseTools) {
            if (iType === 'CommandExecution') {
              push(ts, {
                type: 'tool_start',
                turnId: currentTurnId(),
                toolId: itemId,
                toolName: 'shell',
                input: asString(item.command) || '',
              });
              push(ts, {
                type: 'tool_result',
                turnId: currentTurnId(),
                toolId: itemId,
                toolName: 'shell',
                output: asString(item.aggregated_output) ?? '',
                isError:
                  item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0),
              });
            } else if (iType === 'McpToolCall') {
              const toolName = asString(item.tool) || asString(item.server) || 'mcp';
              push(ts, {
                type: 'tool_start',
                turnId: currentTurnId(),
                toolId: itemId,
                toolName,
                input: stringifyAny(item.arguments ?? {}),
              });
              push(ts, {
                type: 'tool_result',
                turnId: currentTurnId(),
                toolId: itemId,
                toolName,
                output: stringifyAny(item.result ?? ''),
                isError: item.status === 'failed',
              });
            } else if (iType === 'FileChange') {
              push(ts, {
                type: 'tool_start',
                turnId: currentTurnId(),
                toolId: itemId,
                toolName: 'apply_patch',
                input: stringifyAny(item.changes ?? {}),
              });
              push(ts, {
                type: 'tool_result',
                turnId: currentTurnId(),
                toolId: itemId,
                toolName: 'apply_patch',
                output: asString(item.stdout) || asString(item.stderr) || '',
                isError: item.status === 'failed',
              });
            } else if (iType === 'WebSearch') {
              push(ts, {
                type: 'tool_start',
                turnId: currentTurnId(),
                toolId: itemId,
                toolName: 'web_search',
                input: extractCodexWebSearchInput(item),
              });
              push(ts, {
                type: 'tool_result',
                turnId: currentTurnId(),
                toolId: itemId,
                toolName: 'web_search',
                output: 'ok',
                isError: false,
              });
            }
          }
        }
      } else if (type === 'item.completed') {
        const item = asRecord(d.item);
        if (!item) continue;
        const iType = asString(item.type);
        const itemId = asString(item.id) || `codex_item_${seq + 1}`;
        if (iType === 'agent_message') {
          const text = asString(item.text) ?? extractTextFromBlocks(item.content);
          if (text) push(ts, { type: 'text_delta', turnId: currentTurnId(), text });
        } else if (iType === 'reasoning') {
          const text = asString(item.text) ?? '';
          if (text) push(ts, { type: 'thinking_delta', turnId: currentTurnId(), text });
        } else if (iType === 'command_execution') {
          push(ts, {
            type: 'tool_start',
            turnId: currentTurnId(),
            toolId: itemId,
            toolName: 'shell',
            input: asString(item.command) || '',
          });
          push(ts, {
            type: 'tool_result',
            turnId: currentTurnId(),
            toolId: itemId,
            toolName: 'shell',
            output: asString(item.aggregated_output) ?? '',
            isError: item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0),
          });
        }
      }
    }
  }

  if (cacheKey && stat) {
    lruSet(
      eventsCache,
      cacheKey,
      {
        filePath,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        fullSize,
        fullMtimeMs,
        events,
      },
      80,
    );
  }

  return sliceEventsAfterSeq(events, afterSeq);
}

export interface NativeTranscriptPeek {
  lastPreview?: string;
  activeTool?: string;
  lastActivityAt?: string;
}

interface PeekCacheEntry {
  filePath: string;
  size: number;
  mtimeMs: number;
  result: NativeTranscriptPeek;
}

const peekCache = new Map<string, PeekCacheEntry>();
const MAX_PEEK_TAIL_BYTES = 64 * 1024;
const MAX_TAIL_RETRY_BYTES = 512 * 1024;

function readBoundedTail(filePath: string, maxBytes = MAX_PEEK_TAIL_BYTES): string {
  const stat = fs.statSync(filePath);
  if (stat.size <= maxBytes) {
    return fs.readFileSync(filePath, 'utf8');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    let curBytes = maxBytes;
    const maxRetryBytes = Math.max(maxBytes, MAX_TAIL_RETRY_BYTES);
    while (true) {
      const sizeToRead = Math.min(stat.size, curBytes);
      const offset = stat.size - sizeToRead;
      const buf = Buffer.allocUnsafe(sizeToRead);
      const read = fs.readSync(fd, buf, 0, sizeToRead, offset);
      const text = trimIncompleteUtf8Tail(buf.subarray(0, read)).toString('utf8');
      if (offset === 0) {
        return text;
      }
      // Skip partial first line when reading from middle of file
      const firstNl = text.indexOf('\n');
      const afterFirstNl = firstNl >= 0 ? text.slice(firstNl + 1) : '';
      if (afterFirstNl.trim().length > 0) {
        return afterFirstNl;
      }
      // Final JSONL line exceeded curBytes (no preceding newline inside window); retry up to cap
      if (curBytes >= stat.size || curBytes >= maxRetryBytes) {
        return text;
      }
      curBytes = Math.min(stat.size, Math.min(maxRetryBytes, curBytes * 2));
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function resolveZcodeNativeSessionId(
  options: { pids?: number[]; cwd?: string },
  roots?: NativeTranscriptRoots,
): string | undefined {
  const { zcodeDbPaths } = resolveRoots(roots);
  return resolveZcodeSessionId(zcodeDbPaths, options);
}

export function peekNativeTranscriptSummary(
  engine: Exclude<AgentEngine, 'shell'>,
  nativeSessionId: string,
  roots?: NativeTranscriptRoots,
): NativeTranscriptPeek {
  if (!isSafeNativeLookup(engine, nativeSessionId)) {
    return {};
  }

  if (engine === 'opencode' || engine === 'zcode') {
    const { opencodeDbPaths, zcodeDbPaths } = resolveRoots(roots);
    const dbPaths = engine === 'opencode' ? opencodeDbPaths : zcodeDbPaths;
    return peekSqliteTranscriptSummary(dbPaths, nativeSessionId);
  }

  const cacheKey = roots ? '' : `${engine}:${nativeSessionId}`;
  const cached = cacheKey ? lruGet(peekCache, cacheKey) : undefined;
  let filePath = cached?.filePath && fs.existsSync(cached.filePath) ? cached.filePath : null;
  if (!filePath) {
    filePath = findTranscriptPath(engine, nativeSessionId, roots);
  }
  if (!filePath) return {};

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return {};
  }

  if (
    cacheKey &&
    cached &&
    cached.filePath === filePath &&
    cached.size === stat.size &&
    cached.mtimeMs === stat.mtimeMs
  ) {
    return cached.result;
  }

  let tail: string;
  try {
    tail = readBoundedTail(filePath);
  } catch {
    return { lastActivityAt: new Date(stat.mtimeMs).toISOString() };
  }

  const lines = tail.split('\n');
  let lastAssistantText = '';
  let lastThinkingText = '';
  let lastUserText = '';
  let activeTool: string | undefined;

  for (const line of lines) {
    if (!line.trim()) continue;
    let d: Record<string, unknown> | null = null;
    try {
      d = asRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (!d) continue;

    const type = asString(d.type);
    if (engine === 'agy') {
      if (type === 'USER_INPUT') {
        const u = unwrapAgyUserInput(asString(d.content) ?? '');
        if (u) {
          lastUserText = u;
          activeTool = undefined;
        }
      } else if (type === 'PLANNER_RESPONSE') {
        const th = asString(d.thinking) ?? asString(d.thought);
        if (th) lastThinkingText = th;
        const txt = asString(d.content) ?? asString(d.response) ?? asString(d.text);
        if (txt) {
          lastAssistantText = txt;
          activeTool = undefined;
        }
        if (Array.isArray(d.tool_calls) && d.tool_calls.length > 0) {
          const lastCall = asRecord(d.tool_calls[d.tool_calls.length - 1]);
          const fn = asRecord(lastCall?.function);
          activeTool = asString(lastCall?.name) ?? asString(fn?.name) ?? activeTool;
        }
      } else if (type === 'TOOL_RESULT' || type === 'tool_result') {
        activeTool = undefined;
      }
    } else if (engine === 'claude') {
      if (type === 'assistant') {
        const msg = asRecord(d.message);
        const content = msg?.content;
        if (typeof content === 'string' && content.trim()) {
          lastAssistantText = content;
          activeTool = undefined;
        } else if (Array.isArray(content)) {
          for (const rawBlock of content) {
            const b = asRecord(rawBlock);
            if (!b) continue;
            const bt = asString(b.type);
            if (bt === 'text' && asString(b.text)) {
              lastAssistantText = asString(b.text)!;
              activeTool = undefined;
            } else if (bt === 'thinking' && (asString(b.thinking) || asString(b.text))) {
              lastThinkingText = asString(b.thinking) || asString(b.text)!;
            } else if (bt === 'tool_use' && asString(b.name)) {
              activeTool = asString(b.name);
            }
          }
        }
      } else if (type === 'system' && asString(d.subtype) === 'turn_duration') {
        activeTool = undefined;
      } else if (type === 'user' && !d.isMeta) {
        const msg = asRecord(d.message);
        const content = msg?.content;
        if (Array.isArray(content) && content.some((b) => asString(asRecord(b)?.type) === 'tool_result')) {
          activeTool = undefined;
        } else {
          const txt = extractTextFromBlocks(content);
          if (txt) {
            lastUserText = txt;
            activeTool = undefined;
          }
        }
      }
    } else if (engine === 'pi' || engine === 'omp') {
      if (type === 'message') {
        const msg = asRecord(d.message);
        if (!msg) continue;
        const role = asString(msg.role);
        if (role === 'user') {
          const txt = extractTextFromBlocks(msg.content);
          if (txt) {
            lastUserText = txt;
            activeTool = undefined;
          }
        } else if (role === 'assistant') {
          const content = msg.content;
          if (typeof content === 'string' && content.trim()) {
            lastAssistantText = content;
            activeTool = undefined;
          } else if (Array.isArray(content)) {
            for (const rawBlock of content) {
              const b = asRecord(rawBlock);
              if (!b) continue;
              const bt = asString(b.type);
              if (bt === 'text' && asString(b.text)) {
                lastAssistantText = asString(b.text)!;
                activeTool = undefined;
              } else if (bt === 'thinking' && (asString(b.thinking) || asString(b.text))) {
                lastThinkingText = asString(b.thinking) || asString(b.text)!;
              } else if ((bt === 'toolCall' || bt === 'tool_use') && asString(b.name)) {
                activeTool = asString(b.name);
              }
            }
          }
        } else if (role === 'toolResult' || role === 'tool_result') {
          activeTool = undefined;
        }
      }
    } else {
      // codex
      const payload = asRecord(d.payload);
      if (type === 'response_item' && payload) {
        const pType = asString(payload.type);
        if (pType === 'message') {
          const role = asString(payload.role);
          const txt = extractTextFromBlocks(payload.content);
          if (role === 'assistant' && txt) {
            lastAssistantText = txt;
            activeTool = undefined;
          } else if (role === 'user' && txt && !isSyntheticCodexContext(txt)) {
            lastUserText = txt;
            activeTool = undefined;
          }
        } else if (pType === 'reasoning') {
          const th = extractCodexReasoningText(payload);
          if (th) lastThinkingText = th;
        } else if (pType === 'function_call' || pType === 'custom_tool_call') {
          activeTool = asString(payload.name) || 'tool';
        } else if (pType === 'local_shell_call') {
          activeTool = 'shell';
        } else if (pType === 'web_search_call') {
          const status = asString(payload.status);
          activeTool = status === 'completed' || status === 'failed' ? undefined : 'web_search';
        } else if (pType === 'tool_search_call') {
          activeTool = 'tool_search';
        } else if (
          pType === 'function_call_output' ||
          pType === 'custom_tool_call_output' ||
          pType === 'tool_search_output'
        ) {
          activeTool = undefined;
        }
      } else if (type === 'event_msg' && payload) {
        const pType = asString(payload.type);
        if (pType === 'task_complete') {
          activeTool = undefined;
          const lastMsg = asString(payload.last_agent_message);
          if (lastMsg) lastAssistantText = lastMsg;
        } else if (pType === 'turn_aborted') {
          activeTool = undefined;
        } else if (pType === 'agent_message') {
          const txt = asString(payload.message) || asString(payload.text) || '';
          if (txt) {
            lastAssistantText = txt;
            activeTool = undefined;
          }
        } else if (pType === 'user_message') {
          const txt = asString(payload.message) || asString(payload.text) || '';
          if (txt && !isSyntheticCodexContext(txt)) {
            lastUserText = txt;
            activeTool = undefined;
          }
        } else if (pType === 'item_completed') {
          const item = asRecord(payload.item);
          const iType = asString(item?.type);
          if (iType === 'AgentMessage') {
            const txt = extractTextFromBlocks(item?.content);
            if (txt) {
              lastAssistantText = txt;
              activeTool = undefined;
            }
          } else if (iType === 'Reasoning') {
            const summaryText = Array.isArray(item?.summary_text)
              ? item.summary_text.filter((s): s is string => typeof s === 'string' && s.length > 0).join('\n')
              : '';
            if (summaryText) lastThinkingText = summaryText;
          }
        }
      } else if (type === 'item.completed') {
        const item = asRecord(d.item);
        const iType = asString(item?.type);
        if (iType === 'agent_message') {
          const txt = asString(item?.text) ?? extractTextFromBlocks(item?.content);
          if (txt) {
            lastAssistantText = txt;
            activeTool = undefined;
          }
        }
      }
    }
  }

  const rawPreview =
    lastAssistantText || (lastThinkingText ? `思考：${lastThinkingText}` : '') || lastUserText;
  const cleanedPreview = cleanTruncationMarkers(rawPreview, 'strip')
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/[#>*_`]/g, ' ');
  const result: NativeTranscriptPeek = {
    lastPreview: cleanSnippet(cleanedPreview, 110) || undefined,
    activeTool: cleanToolDisplayName(activeTool),
    lastActivityAt: new Date(stat.mtimeMs).toISOString(),
  };

  if (cacheKey) {
    lruSet(
      peekCache,
      cacheKey,
      {
        filePath,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        result,
      },
      200,
    );
  }

  return result;
}

export interface LatestTurnSummary {
  text: string;
  toolCount: number;
  lastToolName?: string;
  isThinking: boolean;
}

export function extractLatestTurnReply(events: ChatEvent[]): LatestTurnSummary {
  if (events.length === 0) {
    return { text: '', toolCount: 0, isThinking: false };
  }
  let startIdx = 0;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const t = events[i]?.payload.type;
    if (t === 'user_message' || t === 'turn_start') {
      startIdx = i + 1;
      break;
    }
  }
  const slice = events.slice(startIdx);
  const textParts: string[] = [];
  let toolCount = 0;
  let lastToolName: string | undefined;
  let lastKind: string | undefined;

  for (const ev of slice) {
    const p = ev.payload;
    lastKind = p.type;
    if (p.type === 'text_delta' && p.text) {
      textParts.push(p.text);
    } else if (p.type === 'tool_start') {
      toolCount += 1;
      lastToolName = cleanToolDisplayName(p.toolName) || p.toolName;
    }
  }

  return {
    text: textParts.join('\n\n').trim(),
    toolCount,
    lastToolName,
    isThinking: lastKind === 'thinking_delta',
  };
}
