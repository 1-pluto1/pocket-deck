import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { ChatEvent, ChatEventPayload, NativeSessionEntry } from '@pocket-deck/shared';
import { cleanTruncationMarkers } from '../text-clean.js';

export interface SqliteStatementLike {
  all: (...params: unknown[]) => Record<string, unknown>[];
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
}

export interface SqliteDatabaseLike {
  prepare: (sql: string) => SqliteStatementLike;
  close: () => void;
}

type DatabaseSyncCtor = new (
  path: string,
  options?: { readOnly?: boolean; timeout?: number },
) => SqliteDatabaseLike;

const require = createRequire(import.meta.url);
let cachedDbCtor: DatabaseSyncCtor | null | undefined;

function getDatabaseSyncCtor(): DatabaseSyncCtor | null {
  if (cachedDbCtor !== undefined) return cachedDbCtor;
  try {
    const mod = require('node:sqlite') as { DatabaseSync?: DatabaseSyncCtor };
    cachedDbCtor = typeof mod.DatabaseSync === 'function' ? mod.DatabaseSync : null;
  } catch {
    cachedDbCtor = null;
  }
  return cachedDbCtor;
}

export function openSqliteReadOnly(dbPath: string): SqliteDatabaseLike | null {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  const Ctor = getDatabaseSyncCtor();
  if (!Ctor) return null;
  try {
    return new Ctor(dbPath, { readOnly: true, timeout: 1000 });
  } catch {
    return null;
  }
}

export function sqliteTableExists(db: SqliteDatabaseLike, tableName: string): boolean {
  try {
    const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName);
    return Boolean(row?.name);
  } catch {
    return false;
  }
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

function stringifyAny(val: unknown): string {
  if (typeof val === 'string') return val;
  if (val === undefined || val === null) return '';
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

function parseJsonRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

function toIsoTimestamp(ms: unknown, fallback: string): string {
  const num = asNumber(ms);
  if (num !== undefined && num > 0) {
    return new Date(num).toISOString();
  }
  return fallback;
}

function cleanSnippet(raw: string, maxLen = 84): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}…` : normalized;
}

interface SqliteTableLayout {
  sessionTable: 'session_v2' | 'session';
  messageTable: 'session_message' | 'message';
  partTable: 'session_part' | 'part';
  isV2: boolean;
}

function detectLayout(db: SqliteDatabaseLike): SqliteTableLayout | null {
  if (
    sqliteTableExists(db, 'session_v2') &&
    sqliteTableExists(db, 'session_message') &&
    sqliteTableExists(db, 'session_part')
  ) {
    return {
      sessionTable: 'session_v2',
      messageTable: 'session_message',
      partTable: 'session_part',
      isV2: true,
    };
  }
  if (sqliteTableExists(db, 'session') && sqliteTableExists(db, 'message') && sqliteTableExists(db, 'part')) {
    return {
      sessionTable: 'session',
      messageTable: 'message',
      partTable: 'part',
      isV2: false,
    };
  }
  return null;
}

export function discoverSqliteNativeSessions(
  engine: 'opencode' | 'zcode',
  dbPaths: string[],
  limit: number,
): Array<NativeSessionEntry & { mtimeMs: number }> {
  const results: Array<NativeSessionEntry & { mtimeMs: number }> = [];
  const seen = new Set<string>();

  for (const dbPath of dbPaths) {
    const db = openSqliteReadOnly(dbPath);
    if (!db) continue;
    try {
      const layout = detectLayout(db);
      if (!layout) continue;

      const sessionSql = layout.isV2
        ? `SELECT id, directory, path, title, time_created, time_updated
           FROM session_v2
           WHERE time_archived IS NULL AND parent_id IS NULL
           ORDER BY time_updated DESC
           LIMIT ?`
        : `SELECT id, directory, path, title, time_created, time_updated
           FROM session
           WHERE time_deleted IS NULL AND time_archived IS NULL AND parent_id IS NULL
           ORDER BY time_updated DESC
           LIMIT ?`;

      const rows = db.prepare(sessionSql).all(limit);
      const countStmt = db.prepare(`SELECT COUNT(*) AS cnt FROM ${layout.messageTable} WHERE session_id = ?`);

      for (const row of rows) {
        const id = asString(row.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);

        const cntRow = countStmt.get(id);
        const messageCount = Number(cntRow?.cnt ?? 0);
        const rawTitle = asString(row.title);
        if (messageCount === 0 && !rawTitle) continue;

        const cwd = asString(row.directory) ?? asString(row.path);
        const updatedMs = asNumber(row.time_updated) ?? asNumber(row.time_created) ?? Date.now();
        results.push({
          engine,
          nativeSessionId: id,
          title: cleanSnippet(rawTitle || `${engine.toUpperCase()} · ${id.slice(0, 12)}`),
          cwd,
          updatedAt: new Date(updatedMs).toISOString(),
          transcriptPath: dbPath,
          messageCount,
          mtimeMs: updatedMs,
        });
      }
    } catch {
      // Ignore malformed/busy SQLite DB
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }

  return results;
}

export function readSqliteTranscriptEvents(
  dbPaths: string[],
  nativeSessionId: string,
  afterSeq = 0,
): { found: boolean; events: ChatEvent[] } {
  for (const dbPath of dbPaths) {
    const db = openSqliteReadOnly(dbPath);
    if (!db) continue;
    try {
      const layout = detectLayout(db);
      if (!layout) continue;

      const existsRow = db
        .prepare(`SELECT id FROM ${layout.sessionTable} WHERE id = ? LIMIT 1`)
        .get(nativeSessionId);
      if (!existsRow) continue;

      const msgOrderCol = layout.isV2 ? 'seq' : 'sequence';
      const partOrderCol = layout.isV2 ? 'ordinal' : 'sequence';
      const msgRows = db
        .prepare(
          `SELECT id, time_created, data FROM ${layout.messageTable}
           WHERE session_id = ?
           ORDER BY ${msgOrderCol} ASC, time_created ASC`,
        )
        .all(nativeSessionId);

      const partRows = layout.isV2
        ? db
            .prepare(
              `SELECT message_id, type, call_id, time_created, data FROM session_part
               WHERE session_id = ?
               ORDER BY message_id ASC, ${partOrderCol} ASC, time_created ASC`,
            )
            .all(nativeSessionId)
        : db
            .prepare(
              `SELECT message_id, time_created, data FROM part
               WHERE session_id = ?
               ORDER BY message_id ASC, ${partOrderCol} ASC, time_created ASC`,
            )
            .all(nativeSessionId);

      const partsByMsg = new Map<string, Record<string, unknown>[]>();
      for (const prow of partRows) {
        const msgId = asString(prow.message_id);
        if (!msgId) continue;
        const list = partsByMsg.get(msgId) ?? [];
        list.push(prow);
        partsByMsg.set(msgId, list);
      }

      const events: ChatEvent[] = [];
      let seq = 0;
      let turnCounter = 1;
      const fallbackTs = new Date().toISOString();
      const currentTurnId = () => `turn_${turnCounter}`;
      const push = (ts: string | undefined, payload: ChatEventPayload) => {
        seq += 1;
        events.push({
          seq,
          sessionId: nativeSessionId,
          timestamp: ts || fallbackTs,
          payload,
        });
      };

      for (const mrow of msgRows) {
        const msgId = asString(mrow.id);
        if (!msgId) continue;
        const mdata = parseJsonRecord(mrow.data) ?? {};
        const role = asString(mdata.role) ?? asString(mrow.type);
        const msgTs = toIsoTimestamp(mrow.time_created, fallbackTs);
        const parts = partsByMsg.get(msgId) ?? [];

        if (role === 'user') {
          const texts: string[] = [];
          for (const p of parts) {
            const pdata = parseJsonRecord(p.data) ?? {};
            const pType = asString(pdata.type) ?? asString(p.type);
            if (pType === 'text' && !pdata.synthetic) {
              const t = asString(pdata.text);
              if (t) texts.push(t);
            }
          }
          if (texts.length === 0 && asString(mdata.text)) {
            texts.push(asString(mdata.text)!);
          }
          const joined = texts.join('\n').trim();
          if (joined) {
            turnCounter += 1;
            push(msgTs, { type: 'user_message', text: joined });
          }
          continue;
        }

        if (role === 'assistant') {
          for (const p of parts) {
            const pdata = parseJsonRecord(p.data) ?? {};
            const pType = asString(pdata.type) ?? asString(p.type);
            const pTs = toIsoTimestamp(p.time_created, msgTs);

            if (pType === 'reasoning' || pType === 'thinking') {
              const txt = asString(pdata.text) ?? asString(pdata.thinking);
              if (txt) {
                push(pTs, { type: 'thinking_delta', turnId: currentTurnId(), text: txt });
              }
            } else if (pType === 'text') {
              const txt = asString(pdata.text);
              if (txt && !pdata.synthetic) {
                push(pTs, { type: 'text_delta', turnId: currentTurnId(), text: txt });
              }
            } else if (pType === 'tool') {
              const toolId =
                asString(pdata.callID) ??
                asString(pdata.callId) ??
                asString(p.call_id) ??
                `sql_tool_${seq + 1}`;
              const toolName = asString(pdata.tool) ?? asString(pdata.name) ?? 'tool';
              const state = asRecord(pdata.state);
              const input = stringifyAny(state?.input ?? pdata.input ?? {});
              push(pTs, {
                type: 'tool_start',
                turnId: currentTurnId(),
                toolId,
                toolName,
                input,
              });
              const status = asString(state?.status);
              if (status === 'completed' || status === 'error') {
                const output = stringifyAny(state?.output ?? state?.error ?? '');
                push(pTs, {
                  type: 'tool_result',
                  turnId: currentTurnId(),
                  toolId,
                  toolName,
                  output,
                  isError: status === 'error',
                });
              }
            }
          }
          const errObj = asRecord(mdata.error);
          const errMsg = asString(errObj?.message) ?? asString(mdata.error);
          if (errMsg) {
            push(msgTs, {
              type: 'system_note',
              turnId: currentTurnId(),
              level: 'error',
              text: errMsg,
            });
          }
        }
      }

      return {
        found: true,
        events: afterSeq > 0 ? events.filter((ev) => ev.seq > afterSeq) : events,
      };
    } catch {
      // Ignore query errors
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }

  return { found: false, events: [] };
}

export function resolveZcodeSessionId(
  dbPaths: string[],
  options: { pids?: number[]; cwd?: string },
): string | undefined {
  const pids = (options.pids ?? []).filter((p) => Number.isInteger(p) && p > 0);
  const cwd = options.cwd?.trim();

  for (const dbPath of dbPaths) {
    const db = openSqliteReadOnly(dbPath);
    if (!db) continue;
    try {
      if (pids.length > 0 && sqliteTableExists(db, 'session_runtime_presence')) {
        const placeholders = pids.map(() => '?').join(', ');
        const row = db
          .prepare(
            `SELECT session_id FROM session_runtime_presence
             WHERE process_id IN (${placeholders})
             LIMIT 1`,
          )
          .get(...pids);
        const sid = asString(row?.session_id);
        if (sid) return sid;
      }

      if (cwd && sqliteTableExists(db, 'session')) {
        const row = db
          .prepare(
            `SELECT id FROM session
             WHERE (directory = ? OR path = ?) AND time_deleted IS NULL AND parent_id IS NULL
             ORDER BY time_updated DESC
             LIMIT 1`,
          )
          .get(cwd, cwd);
        const sid = asString(row?.id);
        if (sid) return sid;
      }
    } catch {
      // Ignore query errors
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }
  return undefined;
}

export function peekSqliteTranscriptSummary(
  dbPaths: string[],
  nativeSessionId: string,
): { lastPreview?: string; activeTool?: string; lastActivityAt?: string } {
  for (const dbPath of dbPaths) {
    const db = openSqliteReadOnly(dbPath);
    if (!db) continue;
    try {
      const layout = detectLayout(db);
      if (!layout) continue;

      const srow = db
        .prepare(`SELECT time_updated, time_created FROM ${layout.sessionTable} WHERE id = ? LIMIT 1`)
        .get(nativeSessionId);
      if (!srow) continue;

      const updatedMs = asNumber(srow.time_updated) ?? asNumber(srow.time_created) ?? Date.now();
      const partOrderCol = layout.isV2 ? 'ordinal' : 'sequence';
      const recentParts = db
        .prepare(
          `SELECT ${layout.isV2 ? 'type, ' : ''}data, time_created
           FROM ${layout.partTable}
           WHERE session_id = ?
           ORDER BY time_created DESC, ${partOrderCol} DESC
           LIMIT 24`,
        )
        .all(nativeSessionId);

      let lastText = '';
      let lastThinking = '';
      let activeTool: string | undefined;

      for (const p of recentParts) {
        const pdata = parseJsonRecord(p.data) ?? {};
        const pType = asString(pdata.type) ?? asString(p.type);
        if (pType === 'tool' && !activeTool) {
          const state = asRecord(pdata.state);
          const status = asString(state?.status);
          if (status === 'running' || status === 'pending') {
            activeTool = asString(pdata.tool) ?? asString(pdata.name);
          }
        } else if (pType === 'text' && !lastText && !pdata.synthetic) {
          const t = asString(pdata.text);
          if (t) lastText = t;
        } else if ((pType === 'reasoning' || pType === 'thinking') && !lastThinking) {
          const t = asString(pdata.text) ?? asString(pdata.thinking);
          if (t) lastThinking = t;
        }
        if (lastText && activeTool) break;
      }

      const rawPreview = lastText || (lastThinking ? `思考：${lastThinking}` : '');
      const cleanedPreview = cleanTruncationMarkers(rawPreview, 'strip')
        .replace(/```[\s\S]*?```/g, '[代码]')
        .replace(/[#>*_`]/g, ' ');

      return {
        lastPreview: cleanSnippet(cleanedPreview, 110) || undefined,
        activeTool,
        lastActivityAt: new Date(updatedMs).toISOString(),
      };
    } catch {
      // Ignore query errors
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }
  return {};
}
