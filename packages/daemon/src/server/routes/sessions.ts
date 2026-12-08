import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentEngine,
  CreateSessionRequest,
  SendPromptRequest,
  UpdateSessionRequest,
} from '@pocket-deck/shared';
import { discoverNativeSessions, readNativeTranscriptEvents } from '../../adapters/index.js';
import { isPathWithinRoot } from '../../config.js';
import { resolveWorkspaceCwd } from '../../files.js';
import { handoffToTmux } from '../../terminal.js';
import { HttpError, readJsonBody, safeDecodeURIComponent, sendJson } from '../http-utils.js';
import type { ApiRouteHandler } from './context.js';

const VALID_ENGINES = new Set<AgentEngine>(['agy', 'claude', 'codex', 'shell']);

export const handleSessionRoutes: ApiRouteHandler = async (req, res, reqUrl, method, pathname, ctx) => {
  const { config, store, runner, broadcastChat } = ctx;

  if (method === 'GET' && pathname === '/api/sessions') {
    sendJson(res, 200, { sessions: store.listSessions() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/sessions') {
    const body = await readJsonBody<CreateSessionRequest>(req);
    if (!body.engine || !VALID_ENGINES.has(body.engine)) {
      throw new HttpError('Invalid or missing engine', 400);
    }
    if (body.cwd !== undefined && body.cwd !== '') {
      resolveWorkspaceCwd(body.cwd, config.allowedRoot);
    }
    const session = store.createSession(body, config.defaultCwd);
    sendJson(res, 201, { session });
    return true;
  }

  const sessionIdMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
  if (sessionIdMatch?.[1]) {
    const id = safeDecodeURIComponent(sessionIdMatch[1]);
    if (method === 'PATCH') {
      const existing = store.getSession(id);
      if (!existing) throw new HttpError(`Session not found: ${id}`, 404);
      const body = await readJsonBody<UpdateSessionRequest>(req);
      if (body.cwd !== undefined && body.cwd !== '') {
        resolveWorkspaceCwd(body.cwd, config.allowedRoot);
      }
      const session = store.updateSession(id, body);
      if (!session) throw new HttpError(`Session not found: ${id}`, 404);
      broadcastChat(id, { type: 'session_update', session });
      sendJson(res, 200, { session });
      return true;
    }
    if (method === 'DELETE') {
      if (runner.isRunning(id)) {
        runner.abort(id);
      }
      const ok = store.deleteSession(id);
      if (!ok) throw new HttpError(`Session not found: ${id}`, 404);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  const eventsMatch = /^\/api\/sessions\/([^/]+)\/events$/.exec(pathname);
  if (eventsMatch?.[1] && method === 'GET') {
    const id = safeDecodeURIComponent(eventsMatch[1]);
    const session = store.getSession(id);
    if (!session) throw new HttpError(`Session not found: ${id}`, 404);
    const afterSeqRaw = Number(reqUrl.searchParams.get('afterSeq') ?? '0');
    const afterSeq = Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? Math.floor(afterSeqRaw) : 0;
    sendJson(res, 200, {
      session,
      events: store.getEvents(id, afterSeq),
    });
    return true;
  }

  const promptMatch = /^\/api\/sessions\/([^/]+)\/prompt$/.exec(pathname);
  if (promptMatch?.[1] && method === 'POST') {
    const id = safeDecodeURIComponent(promptMatch[1]);
    const existing = store.getSession(id);
    if (!existing) throw new HttpError(`Session not found: ${id}`, 404);
    const body = await readJsonBody<SendPromptRequest>(req);
    const text = typeof body.text === 'string' ? body.text : '';
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (!text.trim() && attachments.length === 0) {
      throw new HttpError('Prompt text or attachments required', 400);
    }
    for (const att of attachments) {
      if (att?.path && !isPathWithinRoot(att.path, config.allowedRoot)) {
        throw new HttpError('Attachment path is outside allowed root', 403);
      }
    }
    if (runner.isRunning(id)) {
      throw new HttpError('Session is already running a turn', 409);
    }
    const { turnId } = await runner.runPrompt(id, {
      text,
      attachments: attachments.length > 0 ? attachments : undefined,
      mode: body.mode,
      model: body.model,
    });
    sendJson(res, 200, {
      turnId,
      session: store.getSession(id) ?? existing,
    });
    return true;
  }

  const abortMatch = /^\/api\/sessions\/([^/]+)\/abort$/.exec(pathname);
  if (abortMatch?.[1] && method === 'POST') {
    const id = safeDecodeURIComponent(abortMatch[1]);
    const existing = store.getSession(id);
    if (!existing) throw new HttpError(`Session not found: ${id}`, 404);
    const ok = runner.abort(id);
    sendJson(res, 200, { ok });
    return true;
  }

  const handoffMatch = /^\/api\/sessions\/([^/]+)\/handoff-tmux$/.exec(pathname);
  if (handoffMatch?.[1] && method === 'POST') {
    const id = safeDecodeURIComponent(handoffMatch[1]);
    const session = store.getSession(id);
    if (!session) throw new HttpError(`Session not found: ${id}`, 404);
    resolveWorkspaceCwd(session.cwd, config.allowedRoot);
    const resumeCmd = runner.buildInteractiveResumeCommand(session);
    const result = await handoffToTmux(session, resumeCmd);
    sendJson(res, 200, result);
    return true;
  }

  // Native session discovery & import
  if (method === 'GET' && pathname === '/api/native-sessions') {
    const rawLimit = Number(reqUrl.searchParams.get('limit') ?? '40');
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 40;
    const sessions = await discoverNativeSessions(limit);
    sendJson(res, 200, { sessions });
    return true;
  }

  if (method === 'POST' && pathname === '/api/native-sessions/import') {
    const body = await readJsonBody<{
      engine?: Exclude<AgentEngine, 'shell'>;
      nativeSessionId?: string;
      cwd?: string;
      title?: string;
    }>(req);
    if (!body.engine || (body.engine !== 'agy' && body.engine !== 'claude' && body.engine !== 'codex')) {
      throw new HttpError('Invalid native session engine', 400);
    }
    const nativeSessionId = body.nativeSessionId?.trim();
    if (!nativeSessionId) {
      throw new HttpError('nativeSessionId is required', 400);
    }
    const safeCwd = (() => {
      if (!body.cwd) return config.defaultCwd;
      const resolved = path.resolve(body.cwd);
      if (!isPathWithinRoot(resolved, config.allowedRoot)) return config.defaultCwd;
      try {
        return fs.statSync(resolved).isDirectory() ? resolved : config.defaultCwd;
      } catch {
        return config.defaultCwd;
      }
    })();

    const imported = await readNativeTranscriptEvents(body.engine, nativeSessionId, 0);
    const session = store.createSession(
      {
        engine: body.engine,
        nativeSessionId,
        cwd: safeCwd,
        title: body.title,
      },
      config.defaultCwd,
    );
    for (const ev of imported) {
      store.appendEvent(session.id, ev.payload);
    }
    sendJson(res, 201, {
      session: store.getSession(session.id) ?? session,
      importedEvents: imported.length,
    });
    return true;
  }

  return false;
};
