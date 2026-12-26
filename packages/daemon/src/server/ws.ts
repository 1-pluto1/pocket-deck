import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type {
  AgentEngine,
  ChatWsServerMsg,
  HerdrTranscriptWsServerMsg,
  TerminalClientMsg,
} from '@pocket-deck/shared';
import { WebSocket, WebSocketServer } from 'ws';
import {
  type NativeTranscriptRoots,
  resolveCanonicalAgySession,
  resolveCanonicalClaudeSession,
  resolveCanonicalCodexSession,
  resolveNativeTranscriptWatchPath,
} from '../adapters/transcripts.js';
import type { DaemonConfig } from '../config.js';
import type { SessionStore } from '../store.js';
import { PtySession, type TerminalAttachRequest } from '../terminal.js';
import type { AuthCheckResult } from './auth.js';
import { parseRequestUrl, wsSend } from './http-utils.js';

const MAX_WS_PAYLOAD_BYTES = 1024 * 1024;
const MAX_ACTIVE_PTYS = 32;
const HERDR_TARGET_RE = /^[a-zA-Z0-9:._-]+$/;
const HERDR_WATCH_DEBOUNCE_MS = 120;
const SUPPORTED_HERDR_ENGINES = new Set<Exclude<AgentEngine, 'shell'>>([
  'agy',
  'claude',
  'codex',
  'opencode',
  'pi',
  'omp',
  'zcode',
]);

function sendHerdrTranscriptMsg(ws: WebSocket, msg: HerdrTranscriptWsServerMsg): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(msg));
}

function normalizeHerdrEngine(raw: string): Exclude<AgentEngine, 'shell'> | null {
  const lower = raw.trim().toLowerCase();
  const normalized =
    lower === 'antigravity' || lower === 'antigravity_cli'
      ? 'agy'
      : lower === 'claude-code' || lower === 'claude_code'
        ? 'claude'
        : lower === 'codex-cli' || lower === 'codex_cli'
          ? 'codex'
          : lower === 'oh-my-pi'
            ? 'omp'
            : lower;
  return SUPPORTED_HERDR_ENGINES.has(normalized as Exclude<AgentEngine, 'shell'>)
    ? (normalized as Exclude<AgentEngine, 'shell'>)
    : null;
}

interface DirWatchSubscriber {
  onChange: (filename: string) => void;
  onError: () => void;
}

interface DirWatchEntry {
  watcher: fs.FSWatcher;
  subscribers: Set<DirWatchSubscriber>;
}

export interface WebSocketSubsystem {
  broadcastChat: (sessionId: string, msg: ChatWsServerMsg) => void;
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  close: () => Promise<void>;
}

export function createWebSocketSubsystem(deps: {
  config: DaemonConfig;
  store: SessionStore;
  checkAuth: (req: IncomingMessage, reqUrl: URL) => AuthCheckResult;
  transcriptRoots?: NativeTranscriptRoots;
}): WebSocketSubsystem {
  const { config, store, checkAuth, transcriptRoots } = deps;
  const chatSubscribers = new Map<string, Set<WebSocket>>();
  const activePtys = new Set<PtySession>();
  const dirWatchers = new Map<string, DirWatchEntry>();
  const herdrWatchCleanups = new Set<() => void>();
  let pendingPtySpawns = 0;

  const chatWss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
  const terminalWss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
  const herdrTranscriptWss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
  const wsAlive = new WeakMap<WebSocket, boolean>();

  const subscribeDirWatch = (dir: string, subscriber: DirWatchSubscriber): (() => void) => {
    let entry = dirWatchers.get(dir);
    if (!entry) {
      const subscribers = new Set<DirWatchSubscriber>();
      const watcher = fs.watch(dir, { persistent: false }, (_event, filename) => {
        const changed = filename ? filename.toString() : '';
        for (const sub of Array.from(subscribers)) {
          sub.onChange(changed);
        }
      });
      entry = { watcher, subscribers };
      dirWatchers.set(dir, entry);
      const currentEntry = entry;
      watcher.on('error', () => {
        if (dirWatchers.get(dir) === currentEntry) {
          dirWatchers.delete(dir);
        }
        try {
          watcher.close();
        } catch {
          // Ignore already-closed watcher
        }
        for (const sub of Array.from(currentEntry.subscribers)) {
          sub.onError();
        }
        currentEntry.subscribers.clear();
      });
    }
    entry.subscribers.add(subscriber);
    const currentEntry = entry;
    let unsubscribed = false;
    return () => {
      /* v8 ignore next -- idempotent unsubscribe guard */
      if (unsubscribed) return;
      unsubscribed = true;
      currentEntry.subscribers.delete(subscriber);
      if (currentEntry.subscribers.size === 0 && dirWatchers.get(dir) === currentEntry) {
        dirWatchers.delete(dir);
        try {
          currentEntry.watcher.close();
        } catch {
          // Ignore already-closed watcher
        }
      }
    };
  };

  const registerWsHeartbeat = (ws: WebSocket) => {
    wsAlive.set(ws, true);
    ws.on('pong', () => {
      wsAlive.set(ws, true);
    });
  };

  // Server-side 25s protocol ping/pong keeps WS alive across Cloudflare's 100s idle timeout
  // and reaps zombie mobile sockets cleanly.
  const wsHeartbeatTimer = setInterval(() => {
    const sweep = (wss: WebSocketServer) => {
      for (const ws of wss.clients) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        if (wsAlive.get(ws) === false) {
          ws.terminate();
          continue;
        }
        wsAlive.set(ws, false);
        try {
          ws.ping();
        } catch {
          ws.terminate();
        }
      }
    };
    sweep(chatWss);
    sweep(terminalWss);
    sweep(herdrTranscriptWss);
  }, 25_000);
  wsHeartbeatTimer.unref();

  chatWss.on('connection', (ws: WebSocket, _req: IncomingMessage, reqUrl: URL) => {
    registerWsHeartbeat(ws);
    const sessionId = reqUrl.searchParams.get('sessionId')?.trim() || '';
    const afterSeqRaw = Number(reqUrl.searchParams.get('afterSeq') ?? '0');
    const afterSeq = Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? Math.floor(afterSeqRaw) : 0;

    const session = store.getSession(sessionId);
    if (!session) {
      wsSend(ws, { type: 'error', message: `Session not found: ${sessionId}` });
      ws.close(4404, 'Session not found');
      return;
    }

    let subs = chatSubscribers.get(sessionId);
    if (!subs) {
      subs = new Set<WebSocket>();
      chatSubscribers.set(sessionId, subs);
    }
    subs.add(ws);

    wsSend(ws, {
      type: 'snapshot',
      session,
      events: store.getEvents(sessionId, afterSeq),
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as { type?: string } | null;
        if (msg && typeof msg === 'object' && msg.type === 'ping') {
          wsSend(ws, { type: 'pong' });
        }
      } catch {
        // Ignore non-JSON ping frames
      }
    });

    const cleanup = () => {
      const set = chatSubscribers.get(sessionId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) {
          chatSubscribers.delete(sessionId);
        }
      }
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  terminalWss.on('connection', (ws: WebSocket) => {
    registerWsHeartbeat(ws);
    let currentPty: PtySession | null = null;
    let attachGen = 0;
    let socketClosed = false;

    const detachPty = () => {
      attachGen += 1;
      if (currentPty) {
        const pty = currentPty;
        currentPty = null;
        activePtys.delete(pty);
        pty.close();
      }
    };

    const handleSocketClose = () => {
      socketClosed = true;
      detachPty();
    };

    ws.on('message', (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString('utf8'));
      } catch {
        wsSend(ws, { type: 'error', message: 'Invalid JSON terminal message' });
        return;
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        wsSend(ws, { type: 'error', message: 'Invalid terminal message payload' });
        return;
      }

      const msg = parsed as Partial<TerminalClientMsg>;

      try {
        if (msg.type === 'ping') {
          wsSend(ws, { type: 'pong' });
          return;
        }

        if (msg.type === 'input') {
          if (typeof msg.data === 'string') {
            currentPty?.writeInput(msg.data);
          }
          return;
        }

        if (msg.type === 'resize') {
          currentPty?.resize(msg.cols as number, msg.rows as number);
          return;
        }

        if (msg.type === 'attach') {
          detachPty();
          if (activePtys.size + pendingPtySpawns >= MAX_ACTIVE_PTYS) {
            wsSend(ws, {
              type: 'error',
              message: `Too many active terminal sessions (limit: ${MAX_ACTIVE_PTYS})`,
            });
            return;
          }
          const myGen = attachGen;
          const attachReq = msg as TerminalAttachRequest;
          let ptyRef: PtySession | null = null;
          pendingPtySpawns += 1;
          void PtySession.spawn(attachReq, config.defaultCwd, config.allowedRoot, {
            onOutput: (data) => {
              if (myGen !== attachGen) return;
              wsSend(ws, { type: 'output', data });
            },
            onExit: (code) => {
              if (ptyRef) activePtys.delete(ptyRef);
              if (currentPty === ptyRef) {
                currentPty = null;
              }
              if (myGen === attachGen) {
                wsSend(ws, { type: 'exit', code });
              }
            },
            onError: (message) => {
              if (myGen !== attachGen) return;
              wsSend(ws, { type: 'error', message });
            },
          })
            .then((pty) => {
              ptyRef = pty;
              if (socketClosed || ws.readyState !== WebSocket.OPEN || myGen !== attachGen) {
                pty.close();
                return;
              }
              currentPty = pty;
              activePtys.add(pty);
              wsSend(ws, {
                type: 'ready',
                ptyId: pty.id,
                backend: pty.resolved.backend,
                target: pty.resolved.target,
                tmuxSession: pty.resolved.tmuxSession,
                cwd: pty.resolved.cwd,
              });
            })
            .catch((err) => {
              if (myGen === attachGen) {
                wsSend(ws, { type: 'error', message: (err as Error).message });
              }
            })
            .finally(() => {
              pendingPtySpawns = Math.max(0, pendingPtySpawns - 1);
            });
        }
      } catch (err) {
        wsSend(ws, { type: 'error', message: (err as Error).message || 'Invalid terminal message' });
      }
    });

    ws.on('close', handleSocketClose);
    ws.on('error', handleSocketClose);
  });

  herdrTranscriptWss.on('connection', (ws: WebSocket, _req: IncomingMessage, reqUrl: URL) => {
    registerWsHeartbeat(ws);

    const target = (reqUrl.searchParams.get('target') ?? reqUrl.searchParams.get('paneId') ?? '').trim();
    if (!HERDR_TARGET_RE.test(target) || target.startsWith('-')) {
      sendHerdrTranscriptMsg(ws, { type: 'error', message: `Invalid Herdr target: ${target}` });
      ws.close(4400, 'Invalid target');
      return;
    }

    const rawEngine = (reqUrl.searchParams.get('engine') ?? '').trim();
    const engine = normalizeHerdrEngine(rawEngine);
    if (!engine) {
      sendHerdrTranscriptMsg(ws, { type: 'error', message: `Unsupported engine: ${rawEngine}` });
      ws.close(4400, 'Unsupported engine');
      return;
    }

    let nativeSessionId = (reqUrl.searchParams.get('nativeSessionId') ?? '').trim();
    if (engine === 'agy' && nativeSessionId) {
      nativeSessionId = resolveCanonicalAgySession(nativeSessionId, transcriptRoots).sessionId;
    } else if (engine === 'claude' && nativeSessionId) {
      nativeSessionId = resolveCanonicalClaudeSession(nativeSessionId, transcriptRoots).sessionId;
    } else if (engine === 'codex' && nativeSessionId) {
      nativeSessionId = resolveCanonicalCodexSession(nativeSessionId, transcriptRoots).sessionId;
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as { type?: string } | null;
        if (msg && typeof msg === 'object' && msg.type === 'ping') {
          sendHerdrTranscriptMsg(ws, { type: 'pong' });
        }
      } catch {
        // Ignore non-JSON ping frames
      }
    });

    const watchPath = nativeSessionId
      ? resolveNativeTranscriptWatchPath(engine, nativeSessionId, transcriptRoots)
      : null;

    if (!watchPath) {
      sendHerdrTranscriptMsg(ws, { type: 'ready', watching: false });
      return;
    }

    const watchDir = path.dirname(watchPath);
    const watchBase = path.basename(watchPath);
    let closed = false;
    let reportedUnwatching = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribeWatches: Array<() => void> = [];
    const watchedSubDirs = new Set<string>();

    const detachWatch = () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      watchedSubDirs.clear();
      while (unsubscribeWatches.length > 0) {
        unsubscribeWatches.pop()!();
      }
    };

    const cleanup = () => {
      closed = true;
      herdrWatchCleanups.delete(cleanup);
      detachWatch();
    };
    herdrWatchCleanups.add(cleanup);

    const scheduleDirty = () => {
      /* v8 ignore next -- defensive guard if fs.watch emits concurrently with cleanup */
      if (closed) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (closed || ws.readyState !== WebSocket.OPEN) return;
        sendHerdrTranscriptMsg(ws, {
          type: 'dirty',
          paneId: target,
          engine,
          nativeSessionId,
        });
      }, HERDR_WATCH_DEBOUNCE_MS);
      debounceTimer.unref();
    };

    const syncClaudeSubagentWatches = (): boolean => {
      if (engine !== 'claude' || closed) return false;
      let added = false;
      const candidates = [
        path.join(watchDir, nativeSessionId, 'subagents'),
        path.join(watchDir, 'subagents'),
      ];
      for (const subDir of candidates) {
        if (watchedSubDirs.has(subDir) || !fs.existsSync(subDir)) continue;
        try {
          const unsub = subscribeDirWatch(subDir, {
            onChange: (changed) => {
              if (!changed || changed.endsWith('.jsonl')) {
                scheduleDirty();
              }
            },
            onError: () => {
              watchedSubDirs.delete(subDir);
            },
          });
          watchedSubDirs.add(subDir);
          unsubscribeWatches.push(unsub);
          added = true;
        } catch {
          // Ignore unwatcheable optional subagents dir
        }
      }
      return added;
    };

    try {
      unsubscribeWatches.push(
        subscribeDirWatch(watchDir, {
          onChange: (changed) => {
            if (
              !changed ||
              changed === watchBase ||
              (engine === 'agy' && changed === 'transcript_full.jsonl')
            ) {
              scheduleDirty();
            } else if (
              engine === 'claude' &&
              (changed === nativeSessionId || changed === 'subagents') &&
              syncClaudeSubagentWatches()
            ) {
              scheduleDirty();
            }
          },
          onError: () => {
            detachWatch();
            if (!closed && !reportedUnwatching) {
              reportedUnwatching = true;
              sendHerdrTranscriptMsg(ws, { type: 'ready', watching: false });
            }
          },
        }),
      );
      syncClaudeSubagentWatches();
      sendHerdrTranscriptMsg(ws, { type: 'ready', watching: true });
    } catch {
      cleanup();
      reportedUnwatching = true;
      sendHerdrTranscriptMsg(ws, { type: 'ready', watching: false });
    }

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  function broadcastChat(sessionId: string, msg: ChatWsServerMsg): void {
    const subs = chatSubscribers.get(sessionId);
    if (!subs || subs.size === 0) return;
    const raw = JSON.stringify(msg);
    for (const ws of subs) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
  }

  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if ('setNoDelay' in socket && typeof socket.setNoDelay === 'function') {
      socket.setNoDelay(true);
    }
    const reqUrl = parseRequestUrl(req.url);
    if (!reqUrl) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const authCheck = checkAuth(req, reqUrl);
    if (!authCheck.ok) {
      const statusText = authCheck.status === 429 ? '429 Too Many Requests' : '401 Unauthorized';
      socket.write(`HTTP/1.1 ${statusText}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }

    if (reqUrl.pathname === '/ws/chat') {
      chatWss.handleUpgrade(req, socket, head, (ws) => {
        chatWss.emit('connection', ws, req, reqUrl);
      });
      return;
    }

    if (reqUrl.pathname === '/ws/terminal') {
      terminalWss.handleUpgrade(req, socket, head, (ws) => {
        terminalWss.emit('connection', ws, req);
      });
      return;
    }

    if (reqUrl.pathname === '/ws/herdr-transcript') {
      herdrTranscriptWss.handleUpgrade(req, socket, head, (ws) => {
        herdrTranscriptWss.emit('connection', ws, req, reqUrl);
      });
      return;
    }

    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
  }

  async function close(): Promise<void> {
    clearInterval(wsHeartbeatTimer);

    for (const cleanup of Array.from(herdrWatchCleanups)) {
      cleanup();
    }
    herdrWatchCleanups.clear();

    /* v8 ignore start -- defensive guard; herdrWatchCleanups above already unsubscribes all dirWatchers */
    for (const entry of dirWatchers.values()) {
      try {
        entry.watcher.close();
      } catch {
        // Ignore already-closed watcher
      }
    }
    /* v8 ignore stop */
    dirWatchers.clear();

    for (const pty of Array.from(activePtys)) {
      pty.close();
    }
    activePtys.clear();

    for (const ws of chatWss.clients) {
      ws.terminate();
    }
    for (const ws of terminalWss.clients) {
      ws.terminate();
    }
    for (const ws of herdrTranscriptWss.clients) {
      ws.terminate();
    }

    await new Promise<void>((resolve) => {
      chatWss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      terminalWss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      herdrTranscriptWss.close(() => resolve());
    });
  }

  return { broadcastChat, handleUpgrade, close };
}
