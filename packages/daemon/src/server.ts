import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import { AgentRunner } from './adapters/index.js';
import type { DaemonConfig } from './config.js';
import { WorkspaceFileError } from './files.js';
import { dispatchNotification } from './notify.js';
import { AuthRateLimiter, createAuthGuard, isLoopbackAddress, resolveClientIp } from './server/auth.js';
import {
  buildPairingInfo,
  getNodeLabel,
  HttpError,
  parseRequestUrl,
  sendJson,
  sendText,
  setCorsHeaders,
} from './server/http-utils.js';
import { notifySessionTurnComplete, startHerdrNotificationWatcher } from './server/notifications.js';
import { NotifyInbox } from './server/notify-inbox.js';
import type { ApiRouteContext, ApiRouteHandler } from './server/routes/context.js';
import { handleHerdrRoutes } from './server/routes/herdr.js';
import { handleQuickChatRoutes } from './server/routes/quick-chat.js';
import { handleSessionRoutes } from './server/routes/sessions.js';
import { handleSystemRoutes } from './server/routes/system.js';
import { handleWorkspaceRoutes } from './server/routes/workspace.js';
import { createStaticHandler, resolveWebDistDir } from './server/static.js';
import { createWebSocketSubsystem } from './server/ws.js';
import { SessionStore } from './store.js';
import { UsageAnalyticsService } from './usage.js';
import { DAEMON_VERSION } from './version.js';

export { AuthRateLimiter, buildPairingInfo, HttpError, isLoopbackAddress, resolveClientIp };

export interface PocketDeckServerHandle {
  server: http.Server;
  start: () => Promise<{ port: number; host: string }>;
  close: () => Promise<void>;
  store: SessionStore;
  runner: AgentRunner;
  usageAnalytics: UsageAnalyticsService;
}

const API_ROUTE_HANDLERS: ApiRouteHandler[] = [
  handleSystemRoutes,
  handleSessionRoutes,
  handleHerdrRoutes,
  handleWorkspaceRoutes,
  handleQuickChatRoutes,
];

export function createPocketDeckServer(
  config: DaemonConfig,
  options?: { usageHomeDir?: string; usageFetch?: typeof fetch },
): PocketDeckServerHandle {
  const store = new SessionStore(config.dataDir);
  const usageAnalytics = new UsageAnalyticsService({
    homeDir: options?.usageHomeDir,
    dataDir: config.dataDir,
    machineName: () => getNodeLabel(config),
    getFeedUrl: () => config.usage?.feedUrl ?? '',
    fetchImpl: options?.usageFetch,
  });
  const authRateLimiter = new AuthRateLimiter();
  const notifyInbox = new NotifyInbox();
  const checkAuthWithRateLimit = createAuthGuard(config, authRateLimiter);
  const serveStaticAsset = createStaticHandler(resolveWebDistDir());
  const wsSubsystem = createWebSocketSubsystem({
    config,
    store,
    checkAuth: checkAuthWithRateLimit,
  });

  let boundPort = config.port;

  const runner = new AgentRunner(store, {
    onEvent: (event, session) => {
      wsSubsystem.broadcastChat(session.id, { type: 'event', event, session });
    },
    onSessionUpdate: (session) => {
      wsSubsystem.broadcastChat(session.id, { type: 'session_update', session });
    },
    onTurnComplete: (session, result) => {
      notifySessionTurnComplete(config, session, result);
    },
  });

  const stopHerdrWatcher = startHerdrNotificationWatcher(config);

  const routeCtx: ApiRouteContext = {
    config,
    store,
    runner,
    usageAnalytics,
    authRateLimiter,
    notifyInbox,
    homeDir: options?.usageHomeDir ?? os.homedir(),
    getBoundPort: () => boundPort,
    broadcastChat: wsSubsystem.broadcastChat,
    notifyAll: (payload) => dispatchNotification(config.notify, payload),
  };

  async function handleApiRequest(req: IncomingMessage, res: ServerResponse, reqUrl: URL): Promise<void> {
    const method = (req.method || 'GET').toUpperCase();
    const pathname = reqUrl.pathname;

    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        version: DAEMON_VERSION,
        hostname: os.hostname(),
        ...(config.nodeName?.trim() ? { alias: config.nodeName.trim() } : {}),
      });
      return;
    }

    const authCheck = checkAuthWithRateLimit(req, reqUrl);
    if (!authCheck.ok) {
      sendJson(res, authCheck.status, { error: authCheck.message });
      return;
    }

    for (const handler of API_ROUTE_HANDLERS) {
      if (await handler(req, res, reqUrl, method, pathname, routeCtx)) {
        return;
      }
    }

    sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
  }

  const server = http.createServer((req, res) => {
    const reqUrl = parseRequestUrl(req.url);
    if (!reqUrl) {
      sendJson(res, 400, { error: 'Malformed request URL' });
      return;
    }
    if (req.method?.toUpperCase() === 'OPTIONS') {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (reqUrl.pathname.startsWith('/api/')) {
      void handleApiRequest(req, res, reqUrl).catch((err) => {
        if (err instanceof WorkspaceFileError || err instanceof HttpError) {
          sendJson(res, err.statusCode, { error: err.message });
          return;
        }
        sendJson(res, 500, { error: (err as Error).message || 'Internal server error' });
      });
      return;
    }

    if (reqUrl.pathname.startsWith('/ws/')) {
      sendJson(res, 426, { error: 'WebSocket upgrade required' });
      return;
    }

    try {
      serveStaticAsset(req, res, reqUrl);
    } catch (err) {
      if (err instanceof HttpError) {
        sendText(res, err.statusCode, err.message);
        return;
      }
      sendText(res, 500, 'Failed to serve static asset');
    }
  });

  // Keep origin keep-alive longer than cloudflared's 60s pool timeout to prevent 502 resets,
  // and disable Nagle buffering for instant interactive terminal / streaming token delivery.
  server.keepAliveTimeout = 95_000;
  server.headersTimeout = 100_000;
  server.requestTimeout = 120_000;
  server.on('connection', (socket) => {
    socket.setNoDelay(true);
  });
  server.on('upgrade', wsSubsystem.handleUpgrade);

  async function start(): Promise<{ port: number; host: string }> {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('error', onError);
        reject(err);
      };
      server.once('error', onError);
      server.listen(config.port, config.host, () => {
        server.off('error', onError);
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          boundPort = addr.port;
        }
        resolve();
      });
    });
    return { port: boundPort, host: config.host };
  }

  async function close(): Promise<void> {
    stopHerdrWatcher();

    for (const session of store.listSessions()) {
      if (runner.isRunning(session.id)) {
        runner.abort(session.id);
      }
    }

    await wsSubsystem.close();
    store.flush();

    await new Promise<void>((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      const forceTimer = setTimeout(() => {
        server.closeAllConnections?.();
        resolve();
      }, 2500);
      forceTimer.unref();
      server.close(() => {
        clearTimeout(forceTimer);
        resolve();
      });
      // Immediately close idle HTTP Keep-Alive sockets (e.g. cloudflared pool) so restarts don't hang 90s
      server.closeIdleConnections?.();
    });
  }

  return {
    server,
    start,
    close,
    store,
    runner,
    usageAnalytics,
  };
}
