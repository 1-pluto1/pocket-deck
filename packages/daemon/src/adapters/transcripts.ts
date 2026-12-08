import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentEngine, ChatEvent, ChatEventPayload, NativeSessionEntry } from '@pocket-deck/shared';
import { isPathWithinRoot } from '../config.js';
import { cleanTruncationMarkers, hasAgyTruncationMarker, trimIncompleteUtf8Tail } from '../text-clean.js';

export interface NativeTranscriptRoots {
  geminiDir?: string;
  claudeDirs?: string[];
  codexDirs?: string[];
}

const SAFE_NATIVE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const MAX_DISCOVERY_READ_BYTES = 512 * 1024;

function isSafeNativeSessionId(id: string): boolean {
  return Boolean(id) && SAFE_NATIVE_ID_RE.test(id) && !id.includes('..');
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
} {
  const geminiDir = roots?.geminiDir ?? path.join(os.homedir(), '.gemini');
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
  return { agyDirs, claudeDirs, codexDirs };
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
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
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
      messageCount += 1;
      if (!title) {
        const raw =
          type === 'USER_INPUT'
            ? unwrapAgyUserInput(asString(d.content) ?? '')
            : extractTextFromBlocks(asRecord(d.message)?.content ?? d.content);
        title = cleanSnippet(raw);
      }
    } else if (type === 'PLANNER_RESPONSE' || type === 'assistant') {
      messageCount += 1;
    }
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

  const finalTitle = title || aiTitle || lastPrompt;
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

export async function discoverNativeSessions(
  limit = 40,
  roots?: NativeTranscriptRoots,
): Promise<NativeSessionEntry[]> {
  const safeLimit = Math.max(1, Math.min(limit, 200));
  const { agyDirs, claudeDirs, codexDirs } = resolveRoots(roots);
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
      if (fp.includes(`${path.sep}subagents${path.sep}`)) continue;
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
    } else {
      parsed = inspectCodexMetadata(cand.filePath, cand.fallbackSessionId, cand.mtimeMs);
    }
    if (!parsed) continue;
    const dedupKey = `${parsed.engine}:${parsed.nativeSessionId}`;
    if (seenKey.has(dedupKey)) continue;
    seenKey.add(dedupKey);
    entries.push(parsed);
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return entries.slice(0, safeLimit).map(({ mtimeMs: _mtime, ...rest }) => rest);
}

function findTranscriptPath(
  engine: Exclude<AgentEngine, 'shell'>,
  nativeSessionId: string,
  roots?: NativeTranscriptRoots,
): string | null {
  if (!isSafeNativeSessionId(nativeSessionId)) {
    return null;
  }

  const { agyDirs, claudeDirs, codexDirs } = resolveRoots(roots);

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
        if (fp.includes(`${path.sep}subagents${path.sep}`)) continue;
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
      if (prefix.includes(`"${nativeSessionId}"`)) {
        return fp;
      }
    } catch {
      // Ignore unreadable file
    }
  }
  return null;
}

function cleanToolDisplayName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let name = raw.trim();
  if (!name) return undefined;
  // Strip default_api: or mcp_<server>_ prefixes for readable mobile badges
  name = name.replace(/^default_api:/, '');
  const mcpMatch = name.match(/^mcp_[a-zA-Z0-9-]+_([a-zA-Z0-9-]+)_(.+)$/);
  if (mcpMatch?.[2]) {
    name = mcpMatch[2];
  } else {
    name = name.replace(/^mcp_[^_]+_/, '');
  }
  return name;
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

function resolveSiblingFullTranscript(filePath: string): string | null {
  if (path.basename(filePath) !== 'transcript.jsonl') return null;
  const fullPath = path.join(path.dirname(filePath), 'transcript_full.jsonl');
  if (!isPathWithinRoot(fullPath, path.dirname(filePath))) return null;
  return fs.existsSync(fullPath) ? fullPath : null;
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
  const cacheKey = roots ? '' : `${engine}:${nativeSessionId}`;
  const cached = cacheKey ? eventsCache.get(cacheKey) : undefined;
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
        return afterSeq > 0 ? cached.events.filter((ev) => ev.seq > afterSeq) : cached.events;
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
      if (fullPath && recordNeedsAgyHydration(d)) {
        if (typeof d.step_index === 'number') {
          wantedStepIndices.add(d.step_index);
        } else {
          wantedLineIndices.add(idx);
        }
      }
    }

    const hydrated = fullPath
      ? hydrateAgyRecordsFromFull(fullPath, wantedStepIndices, wantedLineIndices)
      : {
          byStep: new Map<number, Record<string, unknown>>(),
          byLine: new Map<number, Record<string, unknown>>(),
        };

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
            push(ts, { type: 'user_message', text: joined });
          }
        }
      } else if (type === 'assistant') {
        const msg = asRecord(d.message);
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
      }
    }
  } else {
    // codex
    const parsedRecords: Record<string, unknown>[] = [];
    let hasResponseMessages = false;
    let hasResponseReasoning = false;
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const rec = asRecord(JSON.parse(line));
        if (!rec) continue;
        parsedRecords.push(rec);
        if (asString(rec.type) === 'response_item') {
          const p = asRecord(rec.payload);
          const pType = p ? asString(p.type) : undefined;
          if (pType === 'message') hasResponseMessages = true;
          if (pType === 'reasoning') hasResponseReasoning = true;
        }
      } catch {
        // Ignore bad JSON line
      }
    }

    const toolNames = new Map<string, string>();
    for (const d of parsedRecords) {
      const ts = asString(d.timestamp);
      const type = asString(d.type);
      const payload = asRecord(d.payload);

      if (type === 'response_item' && payload) {
        const pType = asString(payload.type);
        if (pType === 'message') {
          const role = asString(payload.role);
          const text = extractTextFromBlocks(payload.content);
          if (!text) continue;
          if (role === 'user') {
            if (!isSyntheticCodexContext(text)) {
              turnCounter += 1;
              push(ts, { type: 'user_message', text });
            }
          } else if (role === 'assistant') {
            push(ts, { type: 'text_delta', turnId: currentTurnId(), text });
          }
        } else if (pType === 'reasoning') {
          const summary = Array.isArray(payload.summary)
            ? payload.summary
                .map((s) => stringifyAny(s))
                .filter(Boolean)
                .join('\n')
            : (asString(payload.text) ?? '');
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
            push(ts, { type: 'user_message', text });
          }
        } else if (pType === 'agent_message' && !hasResponseMessages) {
          const text = asString(payload.message) || asString(payload.text) || '';
          if (text) push(ts, { type: 'text_delta', turnId: currentTurnId(), text });
        } else if (pType === 'agent_reasoning' && !hasResponseReasoning) {
          const text = asString(payload.text) || asString(payload.message) || '';
          if (text) push(ts, { type: 'thinking_delta', turnId: currentTurnId(), text });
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
    if (eventsCache.size > 80) {
      eventsCache.clear();
    }
    eventsCache.set(cacheKey, {
      filePath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      fullSize,
      fullMtimeMs,
      events,
    });
  }

  return afterSeq > 0 ? events.filter((ev) => ev.seq > afterSeq) : events;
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

function readBoundedTail(filePath: string, maxBytes = MAX_PEEK_TAIL_BYTES): string {
  const stat = fs.statSync(filePath);
  if (stat.size <= maxBytes) {
    return fs.readFileSync(filePath, 'utf8');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const read = fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
    const text = trimIncompleteUtf8Tail(buf.subarray(0, read)).toString('utf8');
    // Skip partial first line when reading from middle of file
    const firstNl = text.indexOf('\n');
    return firstNl >= 0 ? text.slice(firstNl + 1) : text;
  } finally {
    fs.closeSync(fd);
  }
}

export function peekNativeTranscriptSummary(
  engine: Exclude<AgentEngine, 'shell'>,
  nativeSessionId: string,
  roots?: NativeTranscriptRoots,
): NativeTranscriptPeek {
  if (!isSafeNativeSessionId(nativeSessionId)) {
    return {};
  }

  const cacheKey = `${engine}:${nativeSessionId}`;
  const cached = peekCache.get(cacheKey);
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
              lastThinkingText = asString(b.thinking) ?? asString(b.text) ?? '';
            } else if (bt === 'tool_use' && asString(b.name)) {
              activeTool = asString(b.name);
            }
          }
        }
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
        } else if (pType === 'function_call' || pType === 'custom_tool_call') {
          activeTool = asString(payload.name) || 'tool';
        } else if (pType === 'local_shell_call') {
          activeTool = 'shell';
        } else if (pType === 'function_call_output' || pType === 'custom_tool_call_output') {
          activeTool = undefined;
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

  if (peekCache.size > 200) {
    peekCache.clear();
  }
  peekCache.set(cacheKey, {
    filePath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    result,
  });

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
