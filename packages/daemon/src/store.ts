import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ChatEvent,
  ChatEventPayload,
  ChatSession,
  CreateSessionRequest,
  SessionStatus,
  UpdateSessionRequest,
} from '@pocket-deck/shared';

const DEFAULT_STREAM_PERSIST_DEBOUNCE_MS = 400;
const TAIL_RECONCILE_BYTES = 64 * 1024;

function applyEventToSessionMeta(session: ChatSession, event: ChatEvent): ChatSession {
  const { payload } = event;
  let preview = session.lastPreview;
  if (payload.type === 'user_message' && payload.text.trim()) {
    preview = payload.text.trim().slice(0, 120);
  } else if (payload.type === 'text_delta' && payload.text.trim()) {
    preview = payload.text.trim().slice(0, 120);
  }

  let nativeSessionId = session.nativeSessionId;
  if ((payload.type === 'system_note' || payload.type === 'turn_end') && payload.nativeSessionId) {
    nativeSessionId = payload.nativeSessionId;
  }

  return {
    ...session,
    lastSeq: event.seq,
    updatedAt: event.timestamp || session.updatedAt,
    lastPreview: preview,
    nativeSessionId,
  };
}

export class SessionStore {
  private readonly sessionsFile: string;
  private readonly eventsDir: string;
  private readonly persistDebounceMs: number;
  private sessions = new Map<string, ChatSession>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionsDirty = false;

  constructor(dataDir: string, options?: { persistDebounceMs?: number }) {
    this.sessionsFile = path.join(dataDir, 'sessions.json');
    this.eventsDir = path.join(dataDir, 'events');
    this.persistDebounceMs = Math.max(0, options?.persistDebounceMs ?? DEFAULT_STREAM_PERSIST_DEBOUNCE_MS);
    fs.mkdirSync(this.eventsDir, { recursive: true, mode: 0o700 });
    this.loadSessions();
  }

  private reconcileSessionTail(session: ChatSession): ChatSession {
    const fp = this.eventPath(session.id);
    if (!fs.existsSync(fp)) return session;
    let current = session;
    try {
      const fd = fs.openSync(fp, 'r');
      try {
        const stat = fs.fstatSync(fd);
        if (stat.size <= 0) return session;
        const readLen = Math.min(stat.size, TAIL_RECONCILE_BYTES);
        const offset = stat.size - readLen;
        const buf = Buffer.alloc(readLen);
        const bytesRead = fs.readSync(fd, buf, 0, readLen, offset);
        const raw = buf.subarray(0, bytesRead).toString('utf8');
        const lines = raw.split('\n');
        const startIdx = offset > 0 ? 1 : 0;
        for (let i = startIdx; i < lines.length; i += 1) {
          const line = lines[i]?.trim();
          if (!line) continue;
          try {
            const ev = JSON.parse(line) as ChatEvent;
            if (typeof ev?.seq === 'number' && ev.seq > current.lastSeq && ev.payload) {
              current = applyEventToSessionMeta(current, ev);
            }
          } catch {
            // Ignore partial/corrupted line if daemon crashed mid-write
          }
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // Fall back to sessions.json snapshot if event file is unreadable
    }
    return current;
  }

  private loadSessions(): void {
    if (!fs.existsSync(this.sessionsFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.sessionsFile, 'utf8')) as ChatSession[];
      for (const s of raw) {
        // Recover any sessions left as 'running' across daemon restarts and replay any
        // debounced streaming metadata from the durable events JSONL tail.
        const recovered: ChatSession = s.status === 'running' ? { ...s, status: 'idle' } : s;
        this.sessions.set(recovered.id, this.reconcileSessionTail(recovered));
      }
    } catch {
      this.sessions.clear();
    }
  }

  private persistSessions(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.sessionsDirty = false;
    const list = this.listSessions();
    const tmp = `${this.sessionsFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.sessionsFile);
  }

  private schedulePersistSessions(): void {
    this.sessionsDirty = true;
    if (this.persistDebounceMs === 0) {
      this.persistSessions();
      return;
    }
    if (this.persistTimer !== null) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      if (!this.sessionsDirty) return;
      try {
        if (!fs.existsSync(path.dirname(this.sessionsFile))) {
          this.sessionsDirty = false;
          return;
        }
        this.persistSessions();
      } catch {
        // Ignore deferred flush errors if dataDir was removed externally (e.g. test teardown)
        this.sessionsDirty = false;
      }
    }, this.persistDebounceMs);
    this.persistTimer.unref?.();
  }

  flush(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.sessionsDirty) {
      this.persistSessions();
    }
  }

  private eventPath(sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(this.eventsDir, `${safe}.jsonl`);
  }

  listSessions(): ChatSession[] {
    return Array.from(this.sessions.values()).sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
  }

  getSession(id: string): ChatSession | undefined {
    return this.sessions.get(id);
  }

  createSession(req: CreateSessionRequest, defaultCwd: string): ChatSession {
    const now = new Date().toISOString();
    const id = `s_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const resolvedCwd = path.resolve(req.cwd || defaultCwd);
    const title =
      req.title?.trim() || `${req.engine.toUpperCase()} · ${path.basename(resolvedCwd) || 'root'}`;
    const session: ChatSession = {
      id,
      title,
      engine: req.engine,
      cwd: resolvedCwd,
      mode: req.mode ?? 'accept-edits',
      model: req.model?.trim() || undefined,
      nativeSessionId: req.nativeSessionId?.trim() || undefined,
      status: 'idle',
      createdAt: now,
      updatedAt: now,
      lastSeq: 0,
    };
    this.sessions.set(id, session);
    this.persistSessions();
    return session;
  }

  updateSession(
    id: string,
    patch: UpdateSessionRequest & { status?: SessionStatus; nativeSessionId?: string; lastPreview?: string },
  ): ChatSession | undefined {
    const existing = this.sessions.get(id);
    if (!existing) return undefined;
    const updated: ChatSession = {
      ...existing,
      title: patch.title !== undefined ? patch.title.trim() || existing.title : existing.title,
      mode: patch.mode ?? existing.mode,
      model: patch.model !== undefined ? patch.model.trim() || undefined : existing.model,
      cwd: patch.cwd !== undefined && patch.cwd.trim() ? path.resolve(patch.cwd) : existing.cwd,
      status: patch.status ?? existing.status,
      nativeSessionId: patch.nativeSessionId ?? existing.nativeSessionId,
      lastPreview: patch.lastPreview ?? existing.lastPreview,
      updatedAt: new Date().toISOString(),
    };
    this.sessions.set(id, updated);
    this.persistSessions();
    return updated;
  }

  deleteSession(id: string): boolean {
    if (!this.sessions.has(id)) return false;
    this.sessions.delete(id);
    this.persistSessions();
    const fp = this.eventPath(id);
    if (fs.existsSync(fp)) {
      try {
        fs.unlinkSync(fp);
      } catch {
        // Ignore ENOENT race if already removed
      }
    }
    return true;
  }

  appendEvent(sessionId: string, payload: ChatEventPayload): ChatEvent {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const seq = session.lastSeq + 1;
    const timestamp = new Date().toISOString();
    const event: ChatEvent = { seq, sessionId, timestamp, payload };

    fs.appendFileSync(this.eventPath(sessionId), `${JSON.stringify(event)}\n`, { mode: 0o600 });

    const updated = applyEventToSessionMeta(session, event);
    this.sessions.set(sessionId, updated);
    // Persist immediately at turn boundaries / session-id attachment, and debounce high-frequency
    // streaming deltas (events/<id>.jsonl is already durably appended above).
    const isCriticalBoundary =
      payload.type === 'user_message' ||
      payload.type === 'turn_start' ||
      payload.type === 'turn_end' ||
      (payload.type === 'system_note' && payload.level === 'error') ||
      updated.nativeSessionId !== session.nativeSessionId;
    if (isCriticalBoundary) {
      this.persistSessions();
    } else {
      this.schedulePersistSessions();
    }
    return event;
  }

  getEvents(sessionId: string, afterSeq = 0, limit = 2000): ChatEvent[] {
    if (limit <= 0) return [];
    const fp = this.eventPath(sessionId);
    if (!fs.existsSync(fp)) return [];
    const lines = fs.readFileSync(fp, 'utf8').split('\n');
    const out: ChatEvent[] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line) as ChatEvent;
        if (ev.seq > afterSeq) {
          out.push(ev);
          if (afterSeq > 0 && out.length >= limit) break;
        }
      } catch {
        // Ignore partial line if daemon was killed mid-write
      }
    }
    if (afterSeq === 0 && out.length > limit) {
      return out.slice(out.length - limit);
    }
    return out;
  }
}
