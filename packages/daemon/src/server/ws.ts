import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { ChatWsServerMsg, TerminalClientMsg } from '@pocket-deck/shared';
import { WebSocket, WebSocketServer } from 'ws';
import type { DaemonConfig } from '../config.js';
import type { SessionStore } from '../store.js';
import { PtySession, type TerminalAttachRequest } from '../terminal.js';
import type { AuthCheckResult } from './auth.js';
import { parseRequestUrl, wsSend } from './http-utils.js';

const MAX_WS_PAYLOAD_BYTES = 1024 * 1024;
const MAX_ACTIVE_PTYS = 32;

export interface WebSocketSubsystem {
  broadcastChat: (sessionId: string, msg: ChatWsServerMsg) => void;
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  close: () => Promise<void>;
}

export function createWebSocketSubsystem(deps: {
  config: DaemonConfig;
  store: SessionStore;
  checkAuth: (req: IncomingMessage, reqUrl: URL) => AuthCheckResult;
}): WebSocketSubsystem {
  const { config, store, checkAuth } = deps;
  const chatSubscribers = new Map<string, Set<WebSocket>>();
  const activePtys = new Set<PtySession>();
  let pendingPtySpawns = 0;

  const chatWss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
  const terminalWss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
  const wsAlive = new WeakMap<WebSocket, boolean>();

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

    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
  }

  async function close(): Promise<void> {
    clearInterval(wsHeartbeatTimer);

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

    await new Promise<void>((resolve) => {
      chatWss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      terminalWss.close(() => resolve());
    });
  }

  return { broadcastChat, handleUpgrade, close };
}
