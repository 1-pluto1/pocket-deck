import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChatWsServerMsg } from '@pocket-deck/shared';
import type { AgentRunner } from '../../adapters/index.js';
import type { DaemonConfig } from '../../config.js';
import type { dispatchNotification } from '../../notify.js';
import type { SessionStore } from '../../store.js';
import type { UsageAnalyticsService } from '../../usage.js';
import type { AuthRateLimiter } from '../auth.js';
import type { NotifyInbox } from '../notify-inbox.js';

export interface ApiRouteContext {
  config: DaemonConfig;
  store: SessionStore;
  runner: AgentRunner;
  usageAnalytics: UsageAnalyticsService;
  authRateLimiter: AuthRateLimiter;
  notifyInbox: NotifyInbox;
  homeDir: string;
  getBoundPort: () => number;
  broadcastChat: (sessionId: string, msg: ChatWsServerMsg) => void;
  notifyAll: (payload: Parameters<typeof dispatchNotification>[1]) => ReturnType<typeof dispatchNotification>;
}

/**
 * Returns true if the route handler matched and handled the request, false otherwise.
 */
export type ApiRouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  reqUrl: URL,
  method: string,
  pathname: string,
  ctx: ApiRouteContext,
) => Promise<boolean>;
