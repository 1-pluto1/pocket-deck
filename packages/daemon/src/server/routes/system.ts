import type {
  CliPermissionMutationRequest,
  NotifyConfig,
  NotifyEventSubmitRequest,
  UsageConfig,
} from '@pocket-deck/shared';
import { getHerdrStatus } from '../../adapters/index.js';
import { saveConfig } from '../../config.js';
import { mutateCliPermissionRule, readCliPermissions } from '../../permissions.js';
import { getRemoteSshGpuStatus, getServerInfo, getTmuxSessions } from '../../system.js';
import {
  HttpError,
  assertOptionalHttpUrl,
  buildPairingInfo,
  getNodeLabel,
  readJsonBody,
  safeDecodeURIComponent,
  sendJson,
} from '../http-utils.js';
import type { ApiRouteHandler } from './context.js';

export const handleSystemRoutes: ApiRouteHandler = async (req, res, reqUrl, method, pathname, ctx) => {
  const { config, store, runner, usageAnalytics, authRateLimiter, notifyInbox, getBoundPort, notifyAll } =
    ctx;

  if (method === 'GET' && pathname === '/api/info') {
    const fresh = reqUrl.searchParams.get('fresh') === '1';
    const info = await getServerInfo(config.defaultCwd, config.allowedRoot, config.nodeName, fresh);
    sendJson(res, 200, info);
    return true;
  }

  if ((method === 'PUT' || method === 'PATCH' || method === 'POST') && pathname === '/api/node/alias') {
    const body = await readJsonBody<{ alias?: string }>(req);
    const nextAlias = typeof body.alias === 'string' ? body.alias.trim() : '';
    if (nextAlias.length > 48) {
      throw new HttpError('Alias must be 48 characters or fewer', 400);
    }
    if (nextAlias) {
      config.nodeName = nextAlias;
    } else {
      delete config.nodeName;
    }
    saveConfig(config);
    sendJson(res, 200, { ok: true, alias: config.nodeName ?? '' });
    return true;
  }

  if (method === 'POST' && pathname === '/api/auth/password') {
    const body = await readJsonBody<{ newPassword?: string }>(req);
    const nextPassword = typeof body.newPassword === 'string' ? body.newPassword.trim() : '';
    if (nextPassword.length < 8) {
      throw new HttpError('Password must be at least 8 characters long', 400);
    }
    if (nextPassword.length > 256) {
      throw new HttpError('Password is too long', 400);
    }
    config.authToken = nextPassword;
    saveConfig(config);
    authRateLimiter.clear();
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === 'GET' && pathname === '/api/pairing') {
    const pairing = await buildPairingInfo(config, getBoundPort());
    sendJson(res, 200, pairing);
    return true;
  }

  if (method === 'GET' && pathname === '/api/tmux') {
    const sessions = await getTmuxSessions();
    sendJson(res, 200, { sessions });
    return true;
  }

  const sshGpuMatch = /^\/api\/ssh\/([^/]+)\/gpu$/.exec(pathname);
  if (sshGpuMatch?.[1] && method === 'GET') {
    const alias = safeDecodeURIComponent(sshGpuMatch[1]);
    const fresh = reqUrl.searchParams.get('fresh') === '1';
    const result = await getRemoteSshGpuStatus(alias, fresh);
    sendJson(res, 200, result);
    return true;
  }

  // Notifications config & test
  if (method === 'GET' && pathname === '/api/notify') {
    sendJson(res, 200, { notify: config.notify });
    return true;
  }

  if (method === 'PUT' && pathname === '/api/notify') {
    const rawBody = await readJsonBody<Partial<NotifyConfig> & { notify?: Partial<NotifyConfig> }>(req);
    const body = rawBody.notify && typeof rawBody.notify === 'object' ? rawBody.notify : rawBody;
    const nextNtfyUrl = body.ntfyUrl !== undefined ? String(body.ntfyUrl).trim() : config.notify.ntfyUrl;
    const nextWebhookUrl =
      body.webhookUrl !== undefined ? String(body.webhookUrl).trim() : config.notify.webhookUrl;
    const nextActionBaseUrl =
      body.actionBaseUrl !== undefined ? String(body.actionBaseUrl).trim() : config.notify.actionBaseUrl;

    assertOptionalHttpUrl(nextNtfyUrl, 'ntfyUrl');
    assertOptionalHttpUrl(nextWebhookUrl, 'webhookUrl');
    assertOptionalHttpUrl(nextActionBaseUrl, 'actionBaseUrl');

    config.notify = {
      ntfyUrl: nextNtfyUrl,
      ntfyTopic: body.ntfyTopic !== undefined ? String(body.ntfyTopic).trim() : config.notify.ntfyTopic,
      ntfyToken: body.ntfyToken !== undefined ? String(body.ntfyToken).trim() : config.notify.ntfyToken,
      webhookUrl: nextWebhookUrl,
      serverChanKey:
        body.serverChanKey !== undefined ? String(body.serverChanKey).trim() : config.notify.serverChanKey,
      actionBaseUrl: nextActionBaseUrl,
      notifyOnComplete:
        typeof body.notifyOnComplete === 'boolean' ? body.notifyOnComplete : config.notify.notifyOnComplete,
      notifyOnBlocked:
        typeof body.notifyOnBlocked === 'boolean' ? body.notifyOnBlocked : config.notify.notifyOnBlocked,
      notifyOnError:
        typeof body.notifyOnError === 'boolean' ? body.notifyOnError : config.notify.notifyOnError,
    };
    saveConfig(config);
    sendJson(res, 200, { notify: config.notify });
    return true;
  }

  if (method === 'POST' && pathname === '/api/notify/test') {
    const nodeLabel = getNodeLabel(config);
    const results = await notifyAll({
      title: 'PocketDeck 测试通知',
      body: `来自 ${nodeLabel} 的测试推送，免 GMS 通知通道工作正常。`,
      priority: 'default',
      tags: ['bell', 'pocket-deck'],
      status: 'complete',
      host: nodeLabel,
      source: 'PocketDeck Daemon',
      cwd: config.defaultCwd,
    });
    sendJson(res, 200, {
      ok: results.length > 0 && results.every((r) => r.ok),
      results,
    });
    return true;
  }

  // Generic external notification inbox for local CLI tools & scripts (Bearer-authenticated)
  if (method === 'POST' && pathname === '/api/notify/event') {
    const body = await readJsonBody<Partial<NotifyEventSubmitRequest>>(req);
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!title && !reason) {
      throw new HttpError('Notification title or reason is required', 400);
    }
    const event = notifyInbox.push({
      title: title || reason,
      body: typeof body.body === 'string' ? body.body : '',
      level: body.level,
      source: body.source,
      reason: reason || undefined,
      summary: typeof body.summary === 'string' ? body.summary : undefined,
      agentTarget: body.agentTarget,
    });

    const nodeLabel = getNodeLabel(config);
    const shouldForward = body.dispatchExternal !== false;
    const who =
      event.source && event.reason && event.title !== event.reason
        ? `${event.source} · ${event.title}`
        : event.source || '外部工具';
    const why = event.reason || event.title;
    const formattedTitle = `[${who}] ${why}`;
    const formattedBody = event.summary || event.body || `${who} 触发通知`;

    const external = shouldForward
      ? await notifyAll({
          title: formattedTitle,
          body: formattedBody,
          priority: event.level === 'error' || event.level === 'warn' ? 'high' : 'default',
          status:
            event.level === 'error'
              ? 'error'
              : event.level === 'warn'
                ? 'blocked'
                : event.level === 'ok'
                  ? 'complete'
                  : 'info',
          host: nodeLabel,
          source: event.source || 'external',
          paneId: event.agentTarget,
        }).catch(() => [])
      : [];

    sendJson(res, 201, { ok: true, event, external });
    return true;
  }

  if (method === 'GET' && pathname === '/api/notify/events') {
    const afterRaw = Number(reqUrl.searchParams.get('afterId') ?? '0');
    const afterId = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0;
    sendJson(res, 200, notifyInbox.list(afterId));
    return true;
  }

  // Usage & Model Speed Analytics
  if (method === 'GET' && pathname === '/api/usage') {
    const refreshParam = reqUrl.searchParams.get('refresh');
    const refresh = refreshParam === '1' || refreshParam === 'true';
    const herdr = await getHerdrStatus().catch(() => ({
      available: false,
      running: false,
      sessions: [],
      workspaces: [],
      agents: [],
      panes: [],
    }));
    const agents = herdr.agents ?? [];
    const runningSessions = store
      .listSessions()
      .filter((s) => s.status === 'running' || runner.isRunning(s.id)).length;
    const dashboard = await usageAnalytics.getDashboard({
      refresh,
      live: {
        activeAgents: agents.length,
        workingAgents: agents.filter((a) => a.agentStatus === 'working').length,
        blockedAgents: agents.filter((a) => a.agentStatus === 'blocked').length,
        runningSessions,
      },
    });
    sendJson(res, 200, dashboard);
    return true;
  }

  if (method === 'GET' && pathname === '/api/usage/config') {
    sendJson(res, 200, config.usage ?? { feedUrl: '' });
    return true;
  }

  if (method === 'PUT' && pathname === '/api/usage/config') {
    const body = await readJsonBody<Partial<UsageConfig>>(req);
    if (body.feedUrl !== undefined && typeof body.feedUrl !== 'string') {
      throw new HttpError('Invalid feedUrl: expected string', 400);
    }
    const nextFeedUrl = body.feedUrl !== undefined ? body.feedUrl.trim() : (config.usage?.feedUrl ?? '');
    assertOptionalHttpUrl(nextFeedUrl, 'feedUrl');
    config.usage = { feedUrl: nextFeedUrl };
    saveConfig(config);
    usageAnalytics.invalidateRemoteCache();
    sendJson(res, 200, config.usage);
    return true;
  }

  // Native CLI Permissions (AGY ~/.gemini/antigravity-cli/settings.json & Claude settings)
  if (method === 'GET' && pathname === '/api/cli-permissions') {
    const engine = reqUrl.searchParams.get('engine') ?? '';
    const scope = reqUrl.searchParams.get('scope') ?? undefined;
    const cwd = reqUrl.searchParams.get('cwd') ?? undefined;
    const result = readCliPermissions({
      engine,
      scope,
      cwd,
      allowedRoot: config.allowedRoot,
      homeDir: ctx.homeDir,
    });
    sendJson(res, 200, result);
    return true;
  }

  if ((method === 'POST' || method === 'DELETE') && pathname === '/api/cli-permissions/rule') {
    const body = await readJsonBody<Partial<CliPermissionMutationRequest>>(req);
    const result = mutateCliPermissionRule({
      action: method === 'POST' ? 'add' : 'remove',
      engine: body.engine,
      scope: body.scope,
      cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
      kind: body.kind,
      rule: body.rule,
      allowedRoot: config.allowedRoot,
      homeDir: ctx.homeDir,
    });
    sendJson(res, 200, result);
    return true;
  }

  return false;
};
