import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ChatEvent,
  DailyTpsPoint,
  LocalSpeedSummary,
  ModelSpeedEntry,
  ModelSpeedHarnessStat,
  RecentSpeedSample,
  UsageDashboardResponse,
  UsageFeedSnapshot,
  UsageMachineFeed,
  UsageRow,
} from '@pocket-deck/shared';
import {
  estimateCostUsd,
  getModelPriceRates,
  normalizeAgyDisplayModel,
  normalizeModelName,
} from './usage-pricing.js';

export const USAGE_TIMEZONE = 'Asia/Shanghai';
export const SPEED_FILTER_RULE = {
  minDurationMs: 2_000,
  minOutputTokens: 150,
  maxDurationMs: 600_000,
} as const;

const MAX_EFFECTIVE_TPS = 1_500;
const MAX_RECENT_SAMPLES = 40;
const ONE_HOUR_MS = 3_600_000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DEFAULT_REMOTE_CACHE_TTL_MS = 60_000;
const DEFAULT_REMOTE_TIMEOUT_MS = 8_000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const AGY_MODEL_SELECT_RE =
  /The user changed setting `Model Selection` from .+? to (.+?)\.(?:\s+No need to comment|\s|$)/g;

interface ParsedUsageRecord {
  date: string;
  tsMs: number;
  harness: string;
  model: string;
  sessionId: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
  turns: number;
}

interface ValidatedSpeedSample {
  tsMs: number;
  timestamp: string;
  date: string;
  harness: string;
  model: string;
  outputTokens: number;
  durationMs: number;
  effectiveTps: number;
  ttftMs?: number;
  decodeTps?: number;
  source: 'local-log' | 'managed-stream';
}

interface CachedFileResult {
  mtimeMs: number;
  size: number;
  usageRecords: ParsedUsageRecord[];
  speedSamples: ValidatedSpeedSample[];
}

interface CachedRemoteFeed {
  url: string;
  fetchedAt: number;
  snapshot: Omit<UsageFeedSnapshot, 'source' | 'feedUrlConfigured' | 'feedError'>;
}

export interface UsageAnalyticsOptions {
  homeDir?: string;
  dataDir: string;
  machineName?: string | (() => string);
  getFeedUrl: () => string;
  fetchImpl?: typeof fetch;
  remoteCacheTtlMs?: number;
  remoteTimeoutMs?: number;
  now?: () => number;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function asNonEmptyString(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function nonNegInt(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function nonNegFloat(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function round4(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

export function toShanghaiDate(ms: number): string {
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  const d = new Date(safeMs + SHANGHAI_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseTimestampMs(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val > 1e12) return Math.round(val);
    if (val > 1e9) return Math.round(val * 1000);
    return null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return parseTimestampMs(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const clamped = Math.max(0, Math.min(1, p));
  const idx = clamped * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  const frac = idx - lo;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * frac;
}

function buildValidatedSpeedSample(input: {
  tsMs: number;
  harness: string;
  model: string;
  outputTokens: number;
  durationMs: number;
  ttftMs?: number;
  decodeTps?: number;
  source: 'local-log' | 'managed-stream';
}): ValidatedSpeedSample | null {
  if (
    !Number.isFinite(input.durationMs) ||
    input.durationMs < SPEED_FILTER_RULE.minDurationMs ||
    input.durationMs > SPEED_FILTER_RULE.maxDurationMs
  ) {
    return null;
  }
  if (!Number.isFinite(input.outputTokens) || input.outputTokens < SPEED_FILTER_RULE.minOutputTokens) {
    return null;
  }
  const effectiveTps = (input.outputTokens * 1000) / input.durationMs;
  if (!Number.isFinite(effectiveTps) || effectiveTps <= 0 || effectiveTps > MAX_EFFECTIVE_TPS) {
    return null;
  }

  const safeTtft =
    input.ttftMs !== undefined &&
    Number.isFinite(input.ttftMs) &&
    input.ttftMs >= 0 &&
    input.ttftMs <= input.durationMs
      ? Math.round(input.ttftMs)
      : undefined;

  const safeDecodeTps =
    input.decodeTps !== undefined &&
    Number.isFinite(input.decodeTps) &&
    input.decodeTps > 0 &&
    input.decodeTps <= MAX_EFFECTIVE_TPS
      ? round1(input.decodeTps)
      : undefined;

  return {
    tsMs: input.tsMs,
    timestamp: new Date(input.tsMs).toISOString(),
    date: toShanghaiDate(input.tsMs),
    harness: input.harness,
    model: input.model,
    outputTokens: Math.round(input.outputTokens),
    durationMs: Math.round(input.durationMs),
    effectiveTps: round1(effectiveTps),
    ...(safeTtft !== undefined ? { ttftMs: safeTtft } : {}),
    ...(safeDecodeTps !== undefined ? { decodeTps: safeDecodeTps } : {}),
    source: input.source,
  };
}

function safeReaddir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function safeStat(filePath: string): fs.Stats | null {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function walkJsonlFiles(dir: string, out: string[] = [], visitedDirs = new Set<string>()): string[] {
  const realDir = safeRealpath(dir);
  if (visitedDirs.has(realDir)) return out;
  visitedDirs.add(realDir);

  for (const entry of safeReaddir(dir)) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsonlFiles(full, out, visitedDirs);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      out.push(full);
    } else if (entry.isSymbolicLink()) {
      const st = safeStat(full);
      if (st?.isDirectory()) {
        walkJsonlFiles(full, out, visitedDirs);
      } else if (st?.isFile() && entry.name.endsWith('.jsonl')) {
        out.push(full);
      }
    }
  }
  return out;
}

function pickBestByKey(
  items: { key: string; filePath: string; stat: fs.Stats }[],
): { key: string; filePath: string; stat: fs.Stats }[] {
  const best = new Map<string, { key: string; filePath: string; stat: fs.Stats }>();
  for (const item of items) {
    const prev = best.get(item.key);
    if (
      !prev ||
      item.stat.size > prev.stat.size ||
      (item.stat.size === prev.stat.size && item.stat.mtimeMs > prev.stat.mtimeMs)
    ) {
      best.set(item.key, item);
    }
  }
  return Array.from(best.values());
}

function parseAntigravityFile(
  filePath: string,
  convId: string,
  fileMtimeMs: number,
): {
  usageRecords: ParsedUsageRecord[];
  speedSamples: ValidatedSpeedSample[];
} {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { usageRecords: [], speedSamples: [] };
  }

  interface AgyEventLite {
    type: string;
    tsMs: number | null;
    model: string;
    selectedModel: string;
    inputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    outputTokens: number;
    hasToolCalls: boolean;
  }

  const events: AgyEventLite[] = [];
  for (const line of rawText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown> | null;
    try {
      obj = asRecord(JSON.parse(trimmed));
    } catch {
      continue;
    }
    if (!obj) continue;

    const type = asNonEmptyString(obj.type) ?? '';
    const tsMs = parseTimestampMs(obj.created_at) ?? parseTimestampMs(obj.timestamp);
    let selectedModel = '';
    if ((type === 'USER_INPUT' || type === 'SYSTEM_MESSAGE') && trimmed.includes('Model Selection')) {
      for (const field of ['content', 'text'] as const) {
        const val = obj[field];
        if (typeof val === 'string' && val.includes('Model Selection')) {
          AGY_MODEL_SELECT_RE.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = AGY_MODEL_SELECT_RE.exec(val)) !== null) {
            const slug = normalizeAgyDisplayModel(m[1]!);
            if (slug) selectedModel = slug;
          }
        }
      }
    }

    const toolCalls = obj.tool_calls;
    const hasToolCalls = Array.isArray(toolCalls) && toolCalls.length > 0;

    events.push({
      type,
      tsMs,
      model: asNonEmptyString(obj.model) ?? '',
      selectedModel,
      inputTokens: nonNegInt(obj.input_tokens),
      cacheReadTokens: nonNegInt(obj.cache_read_tokens),
      cacheWriteTokens: nonNegInt(obj.cache_creation_tokens),
      outputTokens: nonNegInt(obj.output_tokens),
      hasToolCalls,
    });
  }

  const usageRecords: ParsedUsageRecord[] = [];
  const speedSamples: ValidatedSpeedSample[] = [];
  let lastModel = '';
  let selectedModel = '';

  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    if (ev.selectedModel) {
      selectedModel = ev.selectedModel;
    }
    if (ev.type !== 'PLANNER_RESPONSE' && ev.type !== 'CHECKPOINT') {
      continue;
    }

    let rawModel: string;
    if (ev.type === 'PLANNER_RESPONSE') {
      if (ev.model) {
        lastModel = ev.model;
        rawModel = ev.model;
      } else {
        rawModel = selectedModel || lastModel || 'unknown';
      }
    } else {
      rawModel = ev.model || lastModel || selectedModel || 'unknown';
    }

    const normModel = normalizeModelName(rawModel);
    if (!normModel) continue;

    const total = ev.inputTokens + ev.cacheReadTokens + ev.cacheWriteTokens + ev.outputTokens;
    if (total === 0) continue;

    const tsMs = ev.tsMs ?? fileMtimeMs;
    const costUsd = estimateCostUsd(
      normModel,
      ev.inputTokens,
      ev.cacheReadTokens,
      ev.cacheWriteTokens,
      ev.outputTokens,
    );

    usageRecords.push({
      date: toShanghaiDate(tsMs),
      tsMs,
      harness: 'Antigravity',
      model: normModel,
      sessionId: convId,
      inputTokens: ev.inputTokens,
      cacheReadTokens: ev.cacheReadTokens,
      cacheWriteTokens: ev.cacheWriteTokens,
      outputTokens: ev.outputTokens,
      costUsd,
      turns: 1,
    });

    if (ev.type === 'PLANNER_RESPONSE' && ev.tsMs !== null) {
      const next = events[i + 1];
      if (
        next &&
        next.tsMs !== null &&
        next.type !== 'USER_INPUT' &&
        !(next.type === 'SYSTEM_MESSAGE' && !ev.hasToolCalls)
      ) {
        const durationMs = next.tsMs - ev.tsMs;
        const sample = buildValidatedSpeedSample({
          tsMs: ev.tsMs,
          harness: 'Antigravity',
          model: normModel,
          outputTokens: ev.outputTokens,
          durationMs,
          source: 'local-log',
        });
        if (sample) {
          speedSamples.push(sample);
        }
      }
    }
  }

  return { usageRecords, speedSamples };
}

function parseClaudeFile(
  filePath: string,
  fileMtimeMs: number,
): {
  usageRecords: ParsedUsageRecord[];
  speedSamples: ValidatedSpeedSample[];
} {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { usageRecords: [], speedSamples: [] };
  }

  interface ClaudeMsgAgg {
    sessionId: string;
    model: string;
    inputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    outputTokens: number;
    scoreOut: number;
    scoreIn: number;
    scoreIdx: number;
    firstChunkTsMs: number | null;
    lastChunkTsMs: number | null;
    chunkCount: number;
    prevEventTsMs: number | null;
    prevEventType: string;
  }

  const normalizedPath = filePath.split(path.sep).join('/');
  const isSubagent = normalizedPath.includes('/subagents/');
  const fileStem = path.basename(filePath, '.jsonl');
  const parentParentName = path.basename(path.dirname(path.dirname(filePath)));

  const byMsg = new Map<string, ClaudeMsgAgg>();
  let lastEventTsMs: number | null = null;
  let lastEventType = '';

  const lines = rawText.split('\n');
  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx]!.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown> | null;
    try {
      obj = asRecord(JSON.parse(trimmed));
    } catch {
      continue;
    }
    if (!obj) continue;

    const tsMs = parseTimestampMs(obj.timestamp);
    const evType = asNonEmptyString(obj.type) ?? '';

    const msg = asRecord(obj.message);
    const usage = msg ? asRecord(msg.usage) : null;
    if (msg && usage) {
      const rawModel = asNonEmptyString(msg.model) ?? '';
      const normModel = normalizeModelName(rawModel);
      const msgId = asNonEmptyString(msg.id) ?? asNonEmptyString(obj.requestId) ?? asNonEmptyString(obj.uuid);

      if (normModel && msgId) {
        const inp = nonNegInt(usage.input_tokens);
        const cr = nonNegInt(usage.cache_read_input_tokens);
        const cw = nonNegInt(usage.cache_creation_input_tokens);
        const out = nonNegInt(usage.output_tokens);
        if (inp + cr + cw + out > 0) {
          const objSessionId = asNonEmptyString(obj.sessionId);
          const rootSid = isSubagent ? (objSessionId ?? parentParentName) : (objSessionId ?? fileStem);

          const scoreIn = inp + cr + cw;
          const existing = byMsg.get(msgId);
          if (!existing) {
            byMsg.set(msgId, {
              sessionId: rootSid,
              model: normModel,
              inputTokens: inp,
              cacheReadTokens: cr,
              cacheWriteTokens: cw,
              outputTokens: out,
              scoreOut: out,
              scoreIn,
              scoreIdx: idx,
              firstChunkTsMs: tsMs,
              lastChunkTsMs: tsMs,
              chunkCount: 1,
              prevEventTsMs: lastEventTsMs,
              prevEventType: lastEventType,
            });
          } else {
            existing.chunkCount += 1;
            if (tsMs !== null) {
              if (existing.firstChunkTsMs === null || tsMs < existing.firstChunkTsMs) {
                existing.firstChunkTsMs = tsMs;
              }
              if (existing.lastChunkTsMs === null || tsMs > existing.lastChunkTsMs) {
                existing.lastChunkTsMs = tsMs;
              }
            }
            const isBetter =
              out > existing.scoreOut ||
              (out === existing.scoreOut && scoreIn > existing.scoreIn) ||
              (out === existing.scoreOut && scoreIn === existing.scoreIn && idx > existing.scoreIdx);
            if (isBetter) {
              existing.model = normModel;
              existing.inputTokens = inp;
              existing.cacheReadTokens = cr;
              existing.cacheWriteTokens = cw;
              existing.outputTokens = out;
              existing.scoreOut = out;
              existing.scoreIn = scoreIn;
              existing.scoreIdx = idx;
            }
          }
        }
      }
    }

    if (tsMs !== null) {
      lastEventTsMs = tsMs;
      lastEventType = evType;
    }
  }

  const usageRecords: ParsedUsageRecord[] = [];
  const speedSamples: ValidatedSpeedSample[] = [];

  for (const rec of byMsg.values()) {
    const tsMs = rec.lastChunkTsMs ?? rec.firstChunkTsMs ?? fileMtimeMs;
    const costUsd = estimateCostUsd(
      rec.model,
      rec.inputTokens,
      rec.cacheReadTokens,
      rec.cacheWriteTokens,
      rec.outputTokens,
    );

    usageRecords.push({
      date: toShanghaiDate(tsMs),
      tsMs,
      harness: 'Claude Code',
      model: rec.model,
      sessionId: rec.sessionId,
      inputTokens: rec.inputTokens,
      cacheReadTokens: rec.cacheReadTokens,
      cacheWriteTokens: rec.cacheWriteTokens,
      outputTokens: rec.outputTokens,
      costUsd,
      turns: 1,
    });

    let durationMs: number | null = null;
    if (rec.prevEventType === 'api-request' && rec.prevEventTsMs !== null && rec.lastChunkTsMs !== null) {
      const dt = rec.lastChunkTsMs - rec.prevEventTsMs;
      if (dt >= SPEED_FILTER_RULE.minDurationMs && dt <= SPEED_FILTER_RULE.maxDurationMs) {
        durationMs = dt;
      }
    }

    if (
      durationMs === null &&
      rec.chunkCount > 1 &&
      rec.firstChunkTsMs !== null &&
      rec.lastChunkTsMs !== null
    ) {
      const span = rec.lastChunkTsMs - rec.firstChunkTsMs;
      if (span >= SPEED_FILTER_RULE.minDurationMs && span <= SPEED_FILTER_RULE.maxDurationMs) {
        durationMs = span;
      }
    }

    if (
      durationMs === null &&
      rec.prevEventTsMs !== null &&
      rec.lastChunkTsMs !== null &&
      rec.prevEventType !== 'assistant'
    ) {
      const dt = rec.lastChunkTsMs - rec.prevEventTsMs;
      if (dt >= SPEED_FILTER_RULE.minDurationMs && dt <= SPEED_FILTER_RULE.maxDurationMs) {
        durationMs = dt;
      }
    }

    if (durationMs !== null) {
      const sample = buildValidatedSpeedSample({
        tsMs,
        harness: 'Claude Code',
        model: rec.model,
        outputTokens: rec.outputTokens,
        durationMs,
        source: 'local-log',
      });
      if (sample) {
        speedSamples.push(sample);
      }
    }
  }

  return { usageRecords, speedSamples };
}

function readCodexSessionId(filePath: string): string {
  const fileName = path.basename(filePath);
  const stem = path.basename(filePath, '.jsonl');
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(16 * 1024);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.subarray(0, bytesRead).toString('utf8');
      const lines = head.split('\n').slice(0, 15);
      for (const line of lines) {
        if (!line.includes('"session_meta"')) continue;
        try {
          const obj = asRecord(JSON.parse(line));
          if (obj && obj.type === 'session_meta') {
            const payload = asRecord(obj.payload);
            const id = payload ? asNonEmptyString(payload.id) : undefined;
            if (id) return id;
          }
        } catch {
          // ignore
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // fallback below
  }
  const m = UUID_RE.exec(fileName);
  return m?.[1] ?? stem;
}

function parseCodexFile(
  filePath: string,
  sessionId: string,
  fileMtimeMs: number,
): {
  usageRecords: ParsedUsageRecord[];
  speedSamples: ValidatedSpeedSample[];
} {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { usageRecords: [], speedSamples: [] };
  }

  const recordUsage: ParsedUsageRecord[] = [];
  const recordSpeed: ValidatedSpeedSample[] = [];
  const countUsage: ParsedUsageRecord[] = [];
  const countSpeed: ValidatedSpeedSample[] = [];
  const seenResponseIds = new Set<string>();

  let currentModel = 'unknown';
  let prevTot: [number, number, number, number] = [0, 0, 0, 0];
  let cntLastTsMs: number | null = null;
  let cntStepStartTsMs: number | null = null;
  let recLastTsMs: number | null = null;
  let recStepStartTsMs: number | null = null;

  const pushCodexEntry = (
    targetUsage: ParsedUsageRecord[],
    targetSpeed: ValidatedSpeedSample[],
    rawModel: string,
    dIn: number,
    dCr: number,
    dCw: number,
    dOut: number,
    tsMs: number | null,
    lastTsMs: number | null,
    stepStartTsMs: number | null,
  ) => {
    const normModel = normalizeModelName(rawModel);
    if (!normModel) return;
    // Codex input_tokens includes cached_input_tokens.
    const uncachedIn = Math.max(0, dIn - dCr);
    const eventTsMs = tsMs ?? lastTsMs ?? fileMtimeMs;
    const costUsd = estimateCostUsd(normModel, uncachedIn, dCr, dCw, dOut);

    targetUsage.push({
      date: toShanghaiDate(eventTsMs),
      tsMs: eventTsMs,
      harness: 'Codex',
      model: normModel,
      sessionId,
      inputTokens: uncachedIn,
      cacheReadTokens: dCr,
      cacheWriteTokens: dCw,
      outputTokens: dOut,
      costUsd,
      turns: 1,
    });

    if (tsMs !== null) {
      let durationMs: number | null = null;
      if (stepStartTsMs !== null) {
        const dt = tsMs - stepStartTsMs;
        if (dt >= SPEED_FILTER_RULE.minDurationMs && dt <= SPEED_FILTER_RULE.maxDurationMs) {
          durationMs = dt;
        }
      }
      if (durationMs === null && lastTsMs !== null) {
        const dt = tsMs - lastTsMs;
        if (dt >= SPEED_FILTER_RULE.minDurationMs && dt <= SPEED_FILTER_RULE.maxDurationMs) {
          durationMs = dt;
        }
      }
      if (durationMs !== null) {
        const sample = buildValidatedSpeedSample({
          tsMs,
          harness: 'Codex',
          model: normModel,
          outputTokens: dOut,
          durationMs,
          source: 'local-log',
        });
        if (sample) {
          targetSpeed.push(sample);
        }
      }
    }
  };

  for (const line of rawText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown> | null;
    try {
      obj = asRecord(JSON.parse(trimmed));
    } catch {
      continue;
    }
    if (!obj) continue;

    const tsMs = parseTimestampMs(obj.timestamp);
    const otype = asNonEmptyString(obj.type) ?? '';
    const payload = asRecord(obj.payload);

    if (otype === 'session_meta' || otype === 'turn_context') {
      const m = payload ? asNonEmptyString(payload.model) : undefined;
      if (m) currentModel = m;
      if (tsMs !== null) {
        cntStepStartTsMs = tsMs;
        cntLastTsMs = tsMs;
        recStepStartTsMs = tsMs;
        recLastTsMs = tsMs;
      }
      continue;
    }

    if (otype === 'token_usage_record' && payload) {
      const responseId = asNonEmptyString(payload.response_id);
      if (responseId) {
        if (seenResponseIds.has(responseId)) continue;
        seenResponseIds.add(responseId);
      }
      const usageObj = asRecord(payload.usage);
      if (usageObj) {
        const dIn = nonNegInt(usageObj.input_tokens);
        const dCr = nonNegInt(usageObj.cached_input_tokens);
        const dCw = nonNegInt(usageObj.cache_write_input_tokens);
        const dOut = nonNegInt(usageObj.output_tokens);
        if (dIn + dCr + dCw + dOut > 0) {
          const recModel = asNonEmptyString(payload.model) ?? currentModel;
          pushCodexEntry(
            recordUsage,
            recordSpeed,
            recModel,
            dIn,
            dCr,
            dCw,
            dOut,
            tsMs,
            recLastTsMs,
            recStepStartTsMs,
          );
        }
      }
      if (tsMs !== null) {
        recStepStartTsMs = tsMs;
        recLastTsMs = tsMs;
      }
      continue;
    }

    if (otype === 'event_msg' && payload && payload.type === 'token_count') {
      const info = asRecord(payload.info);
      const tot = info ? asRecord(info.total_token_usage) : null;
      const last = info ? asRecord(info.last_token_usage) : null;
      if (tot) {
        const cur: [number, number, number, number] = [
          nonNegInt(tot.input_tokens),
          nonNegInt(tot.cached_input_tokens),
          nonNegInt(tot.cache_write_input_tokens),
          nonNegInt(tot.output_tokens),
        ];

        let dIn: number;
        let dCr: number;
        let dCw: number;
        let dOut: number;
        const reset = cur.some((c, i) => c < prevTot[i]!);
        if (reset) {
          if (last) {
            dIn = nonNegInt(last.input_tokens);
            dCr = nonNegInt(last.cached_input_tokens);
            dCw = nonNegInt(last.cache_write_input_tokens);
            dOut = nonNegInt(last.output_tokens);
          } else {
            [dIn, dCr, dCw, dOut] = cur;
          }
        } else {
          dIn = cur[0] - prevTot[0];
          dCr = cur[1] - prevTot[1];
          dCw = cur[2] - prevTot[2];
          dOut = cur[3] - prevTot[3];
        }
        prevTot = cur;

        if (dIn + dCr + dCw + dOut > 0) {
          pushCodexEntry(
            countUsage,
            countSpeed,
            currentModel,
            dIn,
            dCr,
            dCw,
            dOut,
            tsMs,
            cntLastTsMs,
            cntStepStartTsMs,
          );
        }
      }

      if (tsMs !== null) {
        cntStepStartTsMs = tsMs;
        cntLastTsMs = tsMs;
      }
      continue;
    }

    if (
      tsMs !== null &&
      ((otype === 'event_msg' && (payload?.type === 'user_message' || payload?.type === 'task_started')) ||
        (otype === 'response_item' && payload?.type === 'function_call_output'))
    ) {
      cntStepStartTsMs = tsMs;
      recStepStartTsMs = tsMs;
    }
    if (tsMs !== null) {
      cntLastTsMs = tsMs;
      recLastTsMs = tsMs;
    }
  }

  return recordUsage.length > 0
    ? { usageRecords: recordUsage, speedSamples: recordSpeed }
    : { usageRecords: countUsage, speedSamples: countSpeed };
}

function parseManagedEventsFile(
  filePath: string,
  fileMtimeMs: number,
): {
  usageRecords: ParsedUsageRecord[];
  speedSamples: ValidatedSpeedSample[];
} {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { usageRecords: [], speedSamples: [] };
  }

  const fileStem = path.basename(filePath, '.jsonl');
  const turnStarts = new Map<string, { engine: string; model?: string; tsMs: number | null }>();
  const usageRecords: ParsedUsageRecord[] = [];
  const speedSamples: ValidatedSpeedSample[] = [];

  for (const line of rawText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let ev: ChatEvent;
    try {
      ev = JSON.parse(trimmed) as ChatEvent;
    } catch {
      continue;
    }
    if (!ev || typeof ev !== 'object' || !ev.payload || typeof ev.payload !== 'object') {
      continue;
    }

    const payload = ev.payload;
    if (payload.type === 'turn_start') {
      turnStarts.set(payload.turnId, {
        engine: payload.engine,
        model: payload.model,
        tsMs: parseTimestampMs(ev.timestamp),
      });
      continue;
    }

    if (payload.type !== 'turn_end') continue;

    const start = turnStarts.get(payload.turnId);
    if (start?.engine === 'shell') continue;

    const usage = payload.usage;
    const inp = nonNegInt(usage?.inputTokens);
    const cr = nonNegInt(usage?.cacheReadTokens);
    const cw = nonNegInt(usage?.cacheWriteTokens);
    const out = nonNegInt(usage?.outputTokens);

    const rawModel = (usage?.model || start?.model || '').trim();
    const normModel = normalizeModelName(rawModel) ?? (inp + cr + cw + out > 0 ? 'unknown' : null);
    if (!normModel) continue;

    const tsMs = parseTimestampMs(ev.timestamp) ?? fileMtimeMs;
    const sessionId = asNonEmptyString(ev.sessionId) ?? fileStem;

    if (inp + cr + cw + out > 0) {
      const recordedCost = nonNegFloat(usage?.costUsd);
      const costUsd = recordedCost > 0 ? recordedCost : estimateCostUsd(normModel, inp, cr, cw, out);
      usageRecords.push({
        date: toShanghaiDate(tsMs),
        tsMs,
        harness: 'PocketDeck',
        model: normModel,
        sessionId,
        inputTokens: inp,
        cacheReadTokens: cr,
        cacheWriteTokens: cw,
        outputTokens: out,
        costUsd,
        turns: 1,
      });
    }

    const durationMs = nonNegFloat(payload.durationMs);
    if (durationMs > 0 && out > 0) {
      const ttftMs =
        typeof usage?.ttftMs === 'number' && Number.isFinite(usage.ttftMs) && usage.ttftMs >= 0
          ? usage.ttftMs
          : undefined;
      const decodeMs =
        typeof usage?.decodeMs === 'number' && Number.isFinite(usage.decodeMs) && usage.decodeMs > 0
          ? usage.decodeMs
          : ttftMs !== undefined && durationMs > ttftMs
            ? durationMs - ttftMs
            : undefined;
      const decodeTps =
        typeof usage?.decodeTps === 'number' && Number.isFinite(usage.decodeTps) && usage.decodeTps > 0
          ? usage.decodeTps
          : decodeMs !== undefined && decodeMs >= 500
            ? (out * 1000) / decodeMs
            : undefined;

      const sample = buildValidatedSpeedSample({
        tsMs,
        harness: 'PocketDeck',
        model: normModel,
        outputTokens: out,
        durationMs,
        ttftMs,
        decodeTps,
        source: 'managed-stream',
      });
      if (sample) {
        speedSamples.push(sample);
      }
    }
  }

  return { usageRecords, speedSamples };
}

function parsePiOrOmpUsageFile(
  filePath: string,
  harness: 'Pi' | 'Oh My Pi',
  fileMtimeMs: number,
): {
  usageRecords: ParsedUsageRecord[];
  speedSamples: ValidatedSpeedSample[];
} {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { usageRecords: [], speedSamples: [] };
  }

  const usageRecords: ParsedUsageRecord[] = [];
  const speedSamples: ValidatedSpeedSample[] = [];
  let sessionId = path.basename(filePath, '.jsonl');
  const seenResponseIds = new Set<string>();

  for (const line of rawText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown> | null;
    try {
      obj = asRecord(JSON.parse(trimmed));
    } catch {
      continue;
    }
    if (!obj) continue;

    const otype = asNonEmptyString(obj.type);
    if (otype === 'session') {
      const id = asNonEmptyString(obj.id);
      if (id) sessionId = id;
      continue;
    }

    let modelRaw: string | undefined;
    let usageObj: Record<string, unknown> | null = null;
    let tsMs = parseTimestampMs(obj.timestamp) ?? fileMtimeMs;
    let durationMs: number | undefined;
    let ttftMs: number | undefined;
    let responseKey: string | undefined;

    if (otype === 'message') {
      const msg = asRecord(obj.message);
      if (!msg || msg.role !== 'assistant') continue;
      modelRaw = asNonEmptyString(msg.model);
      usageObj = asRecord(msg.usage);
      tsMs = parseTimestampMs(msg.completedAt) ?? parseTimestampMs(msg.timestamp) ?? tsMs;
      const dur = nonNegFloat(msg.duration);
      if (dur > 0) durationMs = dur;
      const ttft = nonNegFloat(msg.ttft);
      if (ttft > 0) ttftMs = ttft;
      responseKey = asNonEmptyString(msg.responseId) ?? asNonEmptyString(obj.id);
    } else if (otype === 'usage' || otype === 'model_usage') {
      modelRaw = asNonEmptyString(obj.model);
      usageObj = asRecord(obj.usage);
      const dur = nonNegFloat(obj.duration);
      if (dur > 0) durationMs = dur;
      const ttft = nonNegFloat(obj.ttft);
      if (ttft > 0) ttftMs = ttft;
      responseKey = asNonEmptyString(obj.id);
    } else {
      continue;
    }

    if (!usageObj || !modelRaw) continue;
    if (responseKey) {
      if (seenResponseIds.has(responseKey)) continue;
      seenResponseIds.add(responseKey);
    }

    const normModel = normalizeModelName(modelRaw);
    if (!normModel) continue;

    const inp = nonNegInt(usageObj.input);
    const cr = nonNegInt(usageObj.cacheRead);
    const cw = nonNegInt(usageObj.cacheWrite);
    const out = nonNegInt(usageObj.output);
    if (inp + cr + cw + out <= 0) continue;

    const costObj = asRecord(usageObj.cost);
    const recordedCost = nonNegFloat(costObj?.total);
    const costUsd = recordedCost > 0 ? recordedCost : estimateCostUsd(normModel, inp, cr, cw, out);

    usageRecords.push({
      date: toShanghaiDate(tsMs),
      tsMs,
      harness,
      model: normModel,
      sessionId,
      inputTokens: inp,
      cacheReadTokens: cr,
      cacheWriteTokens: cw,
      outputTokens: out,
      costUsd,
      turns: 1,
    });

    if (durationMs && durationMs > 0 && out > 0) {
      const sample = buildValidatedSpeedSample({
        tsMs,
        harness,
        model: normModel,
        outputTokens: out,
        durationMs,
        ttftMs,
        source: 'local-log',
      });
      if (sample) speedSamples.push(sample);
    }
  }

  return { usageRecords, speedSamples };
}

function colIndex(cols: unknown, name: string, fallback: number): number {
  if (Array.isArray(cols)) {
    const idx = cols.indexOf(name);
    if (idx !== -1) return idx;
  }
  return fallback;
}

function unpackCompactRows(
  harnesses: string[],
  models: string[],
  columns: unknown,
  rawRows: unknown[],
): UsageRow[] {
  const iDate = colIndex(columns, 'date', 0);
  const iH = colIndex(columns, 'h', 1);
  const iM = colIndex(columns, 'm', 2);
  const iIn = colIndex(columns, 'in', 3);
  const iCr = colIndex(columns, 'cr', 4);
  const iCw = colIndex(columns, 'cw', 5);
  const iOut = colIndex(columns, 'out', 6);
  const iCost = colIndex(columns, 'cost', 7);
  const iTurns = colIndex(columns, 'turns', 8);
  const iSess = colIndex(columns, 'sessions', 9);

  const out: UsageRow[] = [];
  for (const r of rawRows) {
    if (Array.isArray(r)) {
      const date =
        typeof r[iDate] === 'string' && DATE_RE.test(r[iDate] as string) ? (r[iDate] as string) : null;
      if (!date) continue;
      const hIdx = Number(r[iH]);
      const mIdx = Number(r[iM]);
      const harness =
        Number.isInteger(hIdx) && typeof harnesses[hIdx] === 'string' ? harnesses[hIdx]! : 'Unknown';
      const rawModel = Number.isInteger(mIdx) && typeof models[mIdx] === 'string' ? models[mIdx]! : 'unknown';
      const model = normalizeModelName(rawModel) ?? rawModel;
      out.push({
        date,
        harness,
        model,
        inputTokens: nonNegInt(r[iIn]),
        cacheReadTokens: nonNegInt(r[iCr]),
        cacheWriteTokens: nonNegInt(r[iCw]),
        outputTokens: nonNegInt(r[iOut]),
        costUsd: round4(nonNegFloat(r[iCost])),
        turns: nonNegInt(r[iTurns]),
        sessions: nonNegInt(r[iSess]),
      });
    } else {
      const rec = asRecord(r);
      if (!rec) continue;
      const date = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : null;
      if (!date) continue;
      const harness = asNonEmptyString(rec.harness) ?? 'Unknown';
      const rawModel = asNonEmptyString(rec.model) ?? 'unknown';
      const model = normalizeModelName(rawModel) ?? rawModel;
      out.push({
        date,
        harness,
        model,
        inputTokens: nonNegInt(rec.inputTokens ?? rec.input ?? rec.in),
        cacheReadTokens: nonNegInt(rec.cacheReadTokens ?? rec.cache_read ?? rec.cr),
        cacheWriteTokens: nonNegInt(rec.cacheWriteTokens ?? rec.cache_write ?? rec.cw),
        outputTokens: nonNegInt(rec.outputTokens ?? rec.output ?? rec.out),
        costUsd: round4(nonNegFloat(rec.costUsd ?? rec.cost_usd ?? rec.cost)),
        turns: nonNegInt(rec.turns),
        sessions: nonNegInt(rec.sessions),
      });
    }
  }
  return out;
}

export function unpackRemoteUsageFeed(
  raw: unknown,
  fallbackUpdatedAt: string,
): Omit<UsageFeedSnapshot, 'source' | 'feedUrlConfigured' | 'feedError'> | null {
  const doc = asRecord(raw);
  if (!doc || doc.schema_version !== 1) return null;
  if (!Array.isArray(doc.rows) || !Array.isArray(doc.harnesses) || !Array.isArray(doc.models)) {
    return null;
  }

  const harnesses = doc.harnesses.map((h) => (typeof h === 'string' ? h : String(h ?? 'Unknown')));
  const models = doc.models.map((m) => (typeof m === 'string' ? m : String(m ?? 'unknown')));
  const rows = unpackCompactRows(harnesses, models, doc.columns, doc.rows);
  const updatedAt =
    asNonEmptyString(doc.updated_at) ?? asNonEmptyString(doc.generated_at) ?? fallbackUpdatedAt;
  const timezone = asNonEmptyString(doc.timezone) ?? USAGE_TIMEZONE;

  const machines: UsageMachineFeed[] = [];
  if (Array.isArray(doc.machines)) {
    for (const rawM of doc.machines) {
      const m = asRecord(rawM);
      if (!m) continue;
      const id = asNonEmptyString(m.machine_id) ?? asNonEmptyString(m.id);
      if (!id || !Array.isArray(m.rows)) continue;
      const label = asNonEmptyString(m.label);
      const mUpdated = asNonEmptyString(m.updated_at) ?? asNonEmptyString(m.updatedAt) ?? updatedAt;
      machines.push({
        id,
        ...(label ? { label } : {}),
        updatedAt: mUpdated,
        rows: unpackCompactRows(harnesses, models, doc.columns, m.rows),
      });
    }
  }

  return {
    updatedAt,
    timezone,
    rows,
    machines,
  };
}

function sanitizeMachineId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug || 'local';
}

function aggregateUsageRows(records: ParsedUsageRecord[]): UsageRow[] {
  interface Bucket {
    date: string;
    harness: string;
    model: string;
    inputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    outputTokens: number;
    costUsd: number;
    turns: number;
    sessions: Set<string>;
  }

  const map = new Map<string, Bucket>();
  for (const r of records) {
    const key = `${r.date}\0${r.harness}\0${r.model}`;
    let b = map.get(key);
    if (!b) {
      b = {
        date: r.date,
        harness: r.harness,
        model: r.model,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        turns: 0,
        sessions: new Set<string>(),
      };
      map.set(key, b);
    }
    b.inputTokens += r.inputTokens;
    b.cacheReadTokens += r.cacheReadTokens;
    b.cacheWriteTokens += r.cacheWriteTokens;
    b.outputTokens += r.outputTokens;
    b.costUsd += r.costUsd;
    b.turns += r.turns;
    if (r.sessionId) b.sessions.add(r.sessionId);
  }

  return Array.from(map.values())
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.harness.localeCompare(b.harness) || a.model.localeCompare(b.model),
    )
    .map((b) => ({
      date: b.date,
      harness: b.harness,
      model: b.model,
      inputTokens: b.inputTokens,
      cacheReadTokens: b.cacheReadTokens,
      cacheWriteTokens: b.cacheWriteTokens,
      outputTokens: b.outputTokens,
      costUsd: round4(b.costUsd),
      turns: b.turns,
      sessions: b.sessions.size,
    }));
}

interface TokenTotals {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
  lastSeenMs: number;
}

function addToTokenTotals(target: TokenTotals, r: ParsedUsageRecord): void {
  target.inputTokens += r.inputTokens;
  target.cacheReadTokens += r.cacheReadTokens;
  target.cacheWriteTokens += r.cacheWriteTokens;
  target.outputTokens += r.outputTokens;
  target.costUsd += r.costUsd;
  if (r.tsMs > target.lastSeenMs) {
    target.lastSeenMs = r.tsMs;
  }
}

function createEmptyTotals(): TokenTotals {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    lastSeenMs: 0,
  };
}

function buildSpeedSummary(
  usageRecords: ParsedUsageRecord[],
  speedSamples: ValidatedSpeedSample[],
  machineName: string,
  nowMs: number,
  scanDurationMs: number,
): LocalSpeedSummary {
  const scannedAt = new Date(nowMs).toISOString();

  // Accumulate full local token/cost stats by model and by (model, harness)
  const modelTokenTotals = new Map<string, TokenTotals>();
  const modelHarnessTokenTotals = new Map<string, TokenTotals>();
  for (const r of usageRecords) {
    let mt = modelTokenTotals.get(r.model);
    if (!mt) {
      mt = createEmptyTotals();
      modelTokenTotals.set(r.model, mt);
    }
    addToTokenTotals(mt, r);

    const mhKey = `${r.model}\0${r.harness}`;
    let mht = modelHarnessTokenTotals.get(mhKey);
    if (!mht) {
      mht = createEmptyTotals();
      modelHarnessTokenTotals.set(mhKey, mht);
    }
    addToTokenTotals(mht, r);
  }

  // Group speed samples by model -> harness, and by date
  const samplesByModel = new Map<string, ValidatedSpeedSample[]>();
  const samplesByDate = new Map<string, ValidatedSpeedSample[]>();
  const allTps: number[] = [];
  const allTtfts: number[] = [];
  const recent1hTps: number[] = [];
  let managedStreamSamples = 0;

  for (const s of speedSamples) {
    allTps.push(s.effectiveTps);
    if (s.ttftMs !== undefined) allTtfts.push(s.ttftMs);
    if (s.source === 'managed-stream') managedStreamSamples += 1;
    if (s.tsMs >= nowMs - ONE_HOUR_MS) {
      recent1hTps.push(s.effectiveTps);
    }

    let mList = samplesByModel.get(s.model);
    if (!mList) {
      mList = [];
      samplesByModel.set(s.model, mList);
    }
    mList.push(s);

    let dList = samplesByDate.get(s.date);
    if (!dList) {
      dList = [];
      samplesByDate.set(s.date, dList);
    }
    dList.push(s);
  }

  allTps.sort((a, b) => a - b);
  recent1hTps.sort((a, b) => a - b);

  const models: ModelSpeedEntry[] = [];
  for (const [model, mSamples] of samplesByModel.entries()) {
    const tpsList = mSamples.map((s) => s.effectiveTps).sort((a, b) => a - b);
    const durationSum = mSamples.reduce((acc, s) => acc + s.durationMs, 0);
    const ttfts = mSamples
      .map((s) => s.ttftMs)
      .filter((v): v is number => v !== undefined)
      .sort((a, b) => a - b);
    const decodeTpsList = mSamples
      .map((s) => s.decodeTps)
      .filter((v): v is number => v !== undefined)
      .sort((a, b) => a - b);

    const byHarness = new Map<string, ValidatedSpeedSample[]>();
    let latestSampleMs = 0;
    for (const s of mSamples) {
      if (s.tsMs > latestSampleMs) latestSampleMs = s.tsMs;
      let hList = byHarness.get(s.harness);
      if (!hList) {
        hList = [];
        byHarness.set(s.harness, hList);
      }
      hList.push(s);
    }

    const harnesses: ModelSpeedHarnessStat[] = [];
    for (const [harness, hSamples] of byHarness.entries()) {
      const hTps = hSamples.map((s) => s.effectiveTps).sort((a, b) => a - b);
      const hDurSum = hSamples.reduce((acc, s) => acc + s.durationMs, 0);
      const hTtfts = hSamples.map((s) => s.ttftMs).filter((v): v is number => v !== undefined);
      const hDecodeTps = hSamples
        .map((s) => s.decodeTps)
        .filter((v): v is number => v !== undefined)
        .sort((a, b) => a - b);

      const hTotals = modelHarnessTokenTotals.get(`${model}\0${harness}`)!;
      const hOutputTokens = hTotals.outputTokens;
      const hTotalTokens =
        hTotals.inputTokens + hTotals.cacheReadTokens + hTotals.cacheWriteTokens + hOutputTokens;
      const hPromptDenom = hTotals.inputTokens + hTotals.cacheReadTokens + hTotals.cacheWriteTokens;
      const hCacheHitRate = hPromptDenom > 0 ? round4(hTotals.cacheReadTokens / hPromptDenom) : 0;

      harnesses.push({
        harness,
        samples: hSamples.length,
        p50Tps: round1(percentile(hTps, 0.5)),
        p90Tps: round1(percentile(hTps, 0.9)),
        avgDurationMs: Math.round(hDurSum / hSamples.length),
        ...(hTtfts.length > 0
          ? { avgTtftMs: Math.round(hTtfts.reduce((a, b) => a + b, 0) / hTtfts.length) }
          : {}),
        ...(hDecodeTps.length > 0
          ? {
              decodeP50Tps: round1(percentile(hDecodeTps, 0.5)),
              decodeSamples: hDecodeTps.length,
            }
          : {}),
        outputTokens: hOutputTokens,
        totalTokens: hTotalTokens,
        cacheHitRate: hCacheHitRate,
        costUsd: round4(hTotals.costUsd),
      });
    }

    harnesses.sort(
      (a, b) => b.samples - a.samples || b.p50Tps - a.p50Tps || a.harness.localeCompare(b.harness),
    );

    const totals = modelTokenTotals.get(model)!;
    const outputTokens = totals.outputTokens;
    const totalTokens = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens + outputTokens;
    const promptDenom = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens;
    const cacheHitRate = promptDenom > 0 ? round4(totals.cacheReadTokens / promptDenom) : 0;
    const outputShare = round4(outputTokens / totalTokens);
    const costUsd = round4(totals.costUsd);
    const usdPer1MOut =
      outputTokens > 0 && totals.costUsd > 0
        ? round2((totals.costUsd / outputTokens) * 1_000_000)
        : undefined;
    const lastSeenMs = Math.max(totals.lastSeenMs, latestSampleMs);

    models.push({
      model,
      samples: mSamples.length,
      p10Tps: round1(percentile(tpsList, 0.1)),
      p50Tps: round1(percentile(tpsList, 0.5)),
      p90Tps: round1(percentile(tpsList, 0.9)),
      avgDurationMs: Math.round(durationSum / mSamples.length),
      ...(decodeTpsList.length > 0 ? { decodeSamples: decodeTpsList.length } : {}),
      ...(ttfts.length > 0
        ? {
            avgTtftMs: Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length),
            p50TtftMs: Math.round(percentile(ttfts, 0.5)),
          }
        : {}),
      ...(decodeTpsList.length > 0 ? { decodeP50Tps: round1(percentile(decodeTpsList, 0.5)) } : {}),
      inputTokens: totals.inputTokens,
      cacheReadTokens: totals.cacheReadTokens,
      cacheWriteTokens: totals.cacheWriteTokens,
      outputTokens,
      totalTokens,
      cacheHitRate,
      outputShare,
      costUsd,
      ...(usdPer1MOut !== undefined ? { usdPer1MOut } : {}),
      lastSeenAt: new Date(lastSeenMs).toISOString(),
      harnesses,
    });
  }

  models.sort((a, b) => b.samples - a.samples || b.p50Tps - a.p50Tps || a.model.localeCompare(b.model));

  const dailyTps: DailyTpsPoint[] = Array.from(samplesByDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, dSamples]) => {
      const dTps = dSamples.map((s) => s.effectiveTps).sort((a, b) => a - b);
      const dTtfts = dSamples.map((s) => s.ttftMs).filter((v): v is number => v !== undefined);
      let outputTokens = 0;
      const modelCounts = new Map<string, { count: number; out: number }>();
      for (const s of dSamples) {
        outputTokens += s.outputTokens;
        const cur = modelCounts.get(s.model) ?? { count: 0, out: 0 };
        cur.count += 1;
        cur.out += s.outputTokens;
        modelCounts.set(s.model, cur);
      }
      let topModel: string | undefined;
      let bestCount = -1;
      let bestOut = -1;
      for (const [m, stats] of modelCounts.entries()) {
        if (stats.count > bestCount || (stats.count === bestCount && stats.out > bestOut)) {
          bestCount = stats.count;
          bestOut = stats.out;
          topModel = m;
        }
      }
      return {
        date,
        samples: dSamples.length,
        p50Tps: round1(percentile(dTps, 0.5)),
        p90Tps: round1(percentile(dTps, 0.9)),
        ...(dTtfts.length > 0
          ? { avgTtftMs: Math.round(dTtfts.reduce((a, b) => a + b, 0) / dTtfts.length) }
          : {}),
        outputTokens,
        topModel: topModel!,
      };
    });

  const recentSamples: RecentSpeedSample[] = [...speedSamples]
    .sort((a, b) => b.tsMs - a.tsMs)
    .slice(0, MAX_RECENT_SAMPLES)
    .map(({ tsMs: _tsMs, ...rest }) => rest);

  return {
    scannedAt,
    scanDurationMs: Math.max(0, Math.round(scanDurationMs)),
    machineName,
    totalSamples: speedSamples.length,
    managedStreamSamples,
    recent1hSamples: recent1hTps.length,
    ...(recent1hTps.length > 0 ? { recent1hP50Tps: round1(percentile(recent1hTps, 0.5)) } : {}),
    ...(allTps.length > 0
      ? {
          overallP50Tps: round1(percentile(allTps, 0.5)),
          overallP90Tps: round1(percentile(allTps, 0.9)),
        }
      : {}),
    ...(allTtfts.length > 0
      ? { overallAvgTtftMs: Math.round(allTtfts.reduce((a, b) => a + b, 0) / allTtfts.length) }
      : {}),
    filterRule: { ...SPEED_FILTER_RULE },
    models,
    dailyTps,
    recentSamples,
  };
}

export class UsageAnalyticsService {
  private readonly homeDir: string;
  private readonly dataDir: string;
  private readonly getMachineName: () => string;
  private readonly getFeedUrl: () => string;
  private readonly fetchImpl: typeof fetch;
  private readonly remoteCacheTtlMs: number;
  private readonly remoteTimeoutMs: number;
  private readonly now: () => number;

  private readonly fileCache = new Map<string, CachedFileResult>();
  private readonly codexHeaderCache = new Map<string, { mtimeMs: number; size: number; sessionId: string }>();
  private cachedRemote: CachedRemoteFeed | null = null;

  constructor(options: UsageAnalyticsOptions) {
    this.homeDir = options.homeDir ?? os.homedir();
    this.dataDir = options.dataDir;
    const machineNameOpt = options.machineName;
    this.getMachineName =
      typeof machineNameOpt === 'function'
        ? () => machineNameOpt().trim() || os.hostname()
        : () => machineNameOpt?.trim() || os.hostname();
    this.getFeedUrl = options.getFeedUrl;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.remoteCacheTtlMs = options.remoteCacheTtlMs ?? DEFAULT_REMOTE_CACHE_TTL_MS;
    this.remoteTimeoutMs = options.remoteTimeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
    this.now = options.now ?? (() => Date.now());
  }

  invalidateRemoteCache(): void {
    this.cachedRemote = null;
  }

  private getCodexSessionId(filePath: string, stat: fs.Stats): string {
    const cached = this.codexHeaderCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.sessionId;
    }
    const sessionId = readCodexSessionId(filePath);
    this.codexHeaderCache.set(filePath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      sessionId,
    });
    return sessionId;
  }

  private getOrParseFile(
    filePath: string,
    stat: fs.Stats,
    parseFn: () => { usageRecords: ParsedUsageRecord[]; speedSamples: ValidatedSpeedSample[] },
  ): CachedFileResult {
    const cached = this.fileCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached;
    }
    const parsed = parseFn();
    const entry: CachedFileResult = {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      usageRecords: parsed.usageRecords,
      speedSamples: parsed.speedSamples,
    };
    this.fileCache.set(filePath, entry);
    return entry;
  }

  scanLocal(): { rows: UsageRow[]; speed: LocalSpeedSummary } {
    const startMs = this.now();
    const activeFiles = new Set<string>();
    const allUsage: ParsedUsageRecord[] = [];
    const allSpeed: ValidatedSpeedSample[] = [];

    // 1. Antigravity: ~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl
    const agyCandidates: { key: string; filePath: string; stat: fs.Stats }[] = [];
    const geminiDir = path.join(this.homeDir, '.gemini');
    for (const rootEntry of safeReaddir(geminiDir)) {
      if (!rootEntry.name.startsWith('antigravity') || rootEntry.name.startsWith('antigravity-backup')) {
        continue;
      }
      const brainDir = path.join(geminiDir, rootEntry.name, 'brain');
      for (const convEntry of safeReaddir(brainDir)) {
        const transcriptPath = path.join(
          brainDir,
          convEntry.name,
          '.system_generated',
          'logs',
          'transcript.jsonl',
        );
        const st = safeStat(transcriptPath);
        if (st?.isFile()) {
          agyCandidates.push({ key: convEntry.name, filePath: transcriptPath, stat: st });
        }
      }
    }
    for (const item of pickBestByKey(agyCandidates)) {
      activeFiles.add(item.filePath);
      const res = this.getOrParseFile(item.filePath, item.stat, () =>
        parseAntigravityFile(item.filePath, item.key, item.stat.mtimeMs),
      );
      allUsage.push(...res.usageRecords);
      allSpeed.push(...res.speedSamples);
    }

    // 2. Claude Code: ~/.claude*/projects/**/*.jsonl
    const claudeVisitedFiles = new Set<string>();
    for (const entry of safeReaddir(this.homeDir)) {
      if (!entry.name.startsWith('.claude')) continue;
      const projectsDir = path.join(this.homeDir, entry.name, 'projects');
      if (!safeStat(projectsDir)?.isDirectory()) continue;
      for (const fp of walkJsonlFiles(projectsDir)) {
        const real = safeRealpath(fp);
        if (claudeVisitedFiles.has(real)) continue;
        claudeVisitedFiles.add(real);
        const st = safeStat(fp);
        if (!st?.isFile()) continue;
        activeFiles.add(fp);
        const res = this.getOrParseFile(fp, st, () => parseClaudeFile(fp, st.mtimeMs));
        allUsage.push(...res.usageRecords);
        allSpeed.push(...res.speedSamples);
      }
    }

    // 3. Codex: ~/.codex*/(sessions|archived_sessions)/**/*.jsonl
    const codexCandidates: { key: string; filePath: string; stat: fs.Stats }[] = [];
    const seenCodexFiles = new Set<string>();
    for (const entry of safeReaddir(this.homeDir)) {
      if (!entry.name.startsWith('.codex')) continue;
      for (const sub of ['sessions', 'archived_sessions'] as const) {
        const subDir = path.join(this.homeDir, entry.name, sub);
        if (!safeStat(subDir)?.isDirectory()) continue;
        for (const fp of walkJsonlFiles(subDir)) {
          const st = safeStat(fp);
          if (!st?.isFile()) continue;
          seenCodexFiles.add(fp);
          codexCandidates.push({
            key: this.getCodexSessionId(fp, st),
            filePath: fp,
            stat: st,
          });
        }
      }
    }
    for (const item of pickBestByKey(codexCandidates)) {
      activeFiles.add(item.filePath);
      const res = this.getOrParseFile(item.filePath, item.stat, () =>
        parseCodexFile(item.filePath, item.key, item.stat.mtimeMs),
      );
      allUsage.push(...res.usageRecords);
      allSpeed.push(...res.speedSamples);
    }

    // 4. PocketDeck managed sessions: dataDir/events/*.jsonl
    const eventsDir = path.join(this.dataDir, 'events');
    for (const entry of safeReaddir(eventsDir)) {
      if (!entry.name.endsWith('.jsonl')) continue;
      const fp = path.join(eventsDir, entry.name);
      const st = safeStat(fp);
      if (!st?.isFile()) continue;
      activeFiles.add(fp);
      const res = this.getOrParseFile(fp, st, () => parseManagedEventsFile(fp, st.mtimeMs));
      allUsage.push(...res.usageRecords);
      allSpeed.push(...res.speedSamples);
    }

    // 5. Pi & Oh My Pi: ~/.pi*/agent/sessions/**/*.jsonl & ~/.omp*/agent/sessions/**/*.jsonl
    for (const [prefix, harness] of [
      ['.pi', 'Pi'],
      ['.omp', 'Oh My Pi'],
    ] as const) {
      for (const entry of safeReaddir(this.homeDir)) {
        if (!entry.name.startsWith(prefix)) continue;
        const sessionsDir = path.join(this.homeDir, entry.name, 'agent', 'sessions');
        if (!safeStat(sessionsDir)?.isDirectory()) continue;
        for (const fp of walkJsonlFiles(sessionsDir)) {
          const st = safeStat(fp);
          if (!st?.isFile()) continue;
          activeFiles.add(fp);
          const res = this.getOrParseFile(fp, st, () => parsePiOrOmpUsageFile(fp, harness, st.mtimeMs));
          allUsage.push(...res.usageRecords);
          allSpeed.push(...res.speedSamples);
        }
      }
    }

    // Prune stale cache entries for deleted files
    for (const cachedPath of this.fileCache.keys()) {
      if (!activeFiles.has(cachedPath)) {
        this.fileCache.delete(cachedPath);
      }
    }
    for (const cachedPath of this.codexHeaderCache.keys()) {
      if (!seenCodexFiles.has(cachedPath)) {
        this.codexHeaderCache.delete(cachedPath);
      }
    }

    const endMs = this.now();
    const rows = aggregateUsageRows(allUsage);
    const speed = buildSpeedSummary(allUsage, allSpeed, this.getMachineName(), endMs, endMs - startMs);
    return { rows, speed };
  }

  private buildLocalFeed(
    localRows: UsageRow[],
    scannedAt: string,
    feedUrlConfigured: boolean,
    feedError?: string,
  ): UsageFeedSnapshot {
    const machineName = this.getMachineName();
    const machine: UsageMachineFeed = {
      id: sanitizeMachineId(machineName),
      label: machineName,
      updatedAt: scannedAt,
      rows: localRows,
    };
    return {
      source: localRows.length > 0 ? 'local' : 'none',
      feedUrlConfigured,
      ...(feedError ? { feedError } : {}),
      updatedAt: scannedAt,
      timezone: USAGE_TIMEZONE,
      rows: localRows,
      machines: localRows.length > 0 ? [machine] : [],
    };
  }

  private async resolveFeed(
    localRows: UsageRow[],
    scannedAt: string,
    refresh: boolean,
  ): Promise<UsageFeedSnapshot> {
    const feedUrl = (this.getFeedUrl() || '').trim();
    if (!feedUrl) {
      return this.buildLocalFeed(localRows, scannedAt, false);
    }

    const nowMs = this.now();
    if (
      !refresh &&
      this.cachedRemote &&
      this.cachedRemote.url === feedUrl &&
      nowMs - this.cachedRemote.fetchedAt < this.remoteCacheTtlMs
    ) {
      return {
        source: 'remote',
        feedUrlConfigured: true,
        ...this.cachedRemote.snapshot,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.remoteTimeoutMs);
    timer.unref?.();

    try {
      const response = await this.fetchImpl(feedUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const raw = (await response.json()) as unknown;
      clearTimeout(timer);
      const unpacked = unpackRemoteUsageFeed(raw, new Date(this.now()).toISOString());
      if (!unpacked) {
        throw new Error('Invalid usage feed payload (expected schema_version: 1)');
      }

      this.cachedRemote = {
        url: feedUrl,
        fetchedAt: this.now(),
        snapshot: unpacked,
      };

      return {
        source: 'remote',
        feedUrlConfigured: true,
        ...unpacked,
      };
    } catch (err) {
      clearTimeout(timer);
      const reason =
        err instanceof Error
          ? err.name === 'AbortError'
            ? `Feed request timed out after ${Math.round(this.remoteTimeoutMs / 1000)}s`
            : err.message
          : 'Failed to fetch usage feed';

      if (this.cachedRemote && this.cachedRemote.url === feedUrl) {
        return {
          source: 'remote',
          feedUrlConfigured: true,
          feedError: reason,
          ...this.cachedRemote.snapshot,
        };
      }
      return this.buildLocalFeed(localRows, scannedAt, true, reason);
    }
  }

  async getDashboard(options: {
    refresh?: boolean;
    live: UsageDashboardResponse['live'];
  }): Promise<UsageDashboardResponse> {
    const { rows: localRows, speed } = this.scanLocal();
    const feed = await this.resolveFeed(localRows, speed.scannedAt, Boolean(options.refresh));
    const modelNames = new Set<string>();
    for (const r of feed.rows) modelNames.add(r.model);
    for (const m of speed.models) modelNames.add(m.model);
    const pricing = getModelPriceRates(modelNames);
    return {
      generatedAt: new Date(this.now()).toISOString(),
      feed,
      speed,
      live: options.live,
      pricing,
    };
  }
}
