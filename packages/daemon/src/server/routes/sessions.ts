import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentEngine,
  AgentMode,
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

const VALID_ENGINES = new Set<AgentEngine>([
  'agy',
  'claude',
  'codex',
  'opencode',
  'pi',
  'omp',
  'zcode',
  'shell',
]);
const VALID_MODES = new Set<AgentMode>(['default', 'plan', 'accept-edits', 'auto']);

export const handleSessionRoutes: ApiRouteHandler = async (req, res, reqUrl, method, pathname, ctx) => {
  const { config, store, runner, broadcastChat } = ctx;

  if (method === 'GET' && pathname === '/api/sessions') {
    sendJson(res, 200, { sessions: store.listSessions() });
    return true;
  }

  if (method === 'POST' && pathname === '/api/sessions') {
    const body = await readJsonBody<Record<string, unknown>>(req);
    if (typeof body.engine !== 'string' || !VALID_ENGINES.has(body.engine as AgentEngine)) {
      throw new HttpError('Invalid or missing engine', 400);
    }
    const createReq: CreateSessionRequest = { engine: body.engine as AgentEngine };
    if (body.title !== undefined) {
      if (typeof body.title !== 'string') throw new HttpError('Invalid title', 400);
      createReq.title = body.title;
    }
    if (body.cwd !== undefined) {
      if (typeof body.cwd !== 'string') throw new HttpError('Invalid cwd', 400);
      if (body.cwd.trim() !== '') {
        createReq.cwd = resolveWorkspaceCwd(body.cwd.trim(), config.allowedRoot);
      }
    }
    if (body.mode !== undefined) {
      if (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode as AgentMode)) {
        throw new HttpError('Invalid mode', 400);
      }
      createReq.mode = body.mode as AgentMode;
    }
    if (body.model !== undefined) {
      if (typeof body.model !== 'string') throw new HttpError('Invalid model', 400);
      createReq.model = body.model;
    }
    if (body.nativeSessionId !== undefined) {
      if (typeof body.nativeSessionId !== 'string') throw new HttpError('Invalid nativeSessionId', 400);
      const trimmedNativeId = body.nativeSessionId.trim();
      if (trimmedNativeId.startsWith('-')) {
        throw new HttpError('Invalid nativeSessionId: cannot start with "-"', 400);
      }
      createReq.nativeSessionId = trimmedNativeId;
    }
    const session = store.createSession(createReq, config.defaultCwd);
    sendJson(res, 201, { session });
    return true;
  }

  const sessionIdMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
  if (sessionIdMatch?.[1]) {
    const id = safeDecodeURIComponent(sessionIdMatch[1]);
    if (method === 'PATCH') {
      const existing = store.getSession(id);
      if (!existing) throw new HttpError(`Session not found: ${id}`, 404);
      const body = await readJsonBody<Record<string, unknown>>(req);
      const patch: UpdateSessionRequest = {};
      if (body.title !== undefined) {
        if (typeof body.title !== 'string') {
          throw new HttpError('Invalid title: expected string', 400);
        }
        patch.title = body.title;
      }
      if (body.cwd !== undefined) {
        if (typeof body.cwd !== 'string' || !body.cwd.trim()) {
          throw new HttpError('Invalid cwd: must be a non-empty string', 400);
        }
        patch.cwd = resolveWorkspaceCwd(body.cwd.trim(), config.allowedRoot);
      }
      if (body.mode !== undefined) {
        if (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode as AgentMode)) {
          throw new HttpError('Invalid mode', 400);
        }
        patch.mode = body.mode as AgentMode;
      }
      if (body.model !== undefined) {
        if (typeof body.model !== 'string') {
          throw new HttpError('Invalid model: expected string', 400);
        }
        patch.model = body.model;
      }
      const session = store.updateSession(id, patch);
      if (!session) throw new HttpError(`Session not found: ${id}`, 404);
      broadcastChat(id, { type: 'session_update', session });
      sendJson(res, 200, { session });
      return true;
    }
    if (method === 'DELETE') {
      if (!store.getSession(id)) throw new HttpError(`Session not found: ${id}`, 404);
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
    resolveWorkspaceCwd(existing.cwd, config.allowedRoot);
    const body = await readJsonBody<SendPromptRequest>(req);
    const text = typeof body.text === 'string' ? body.text : '';
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (!text.trim() && attachments.length === 0) {
      throw new HttpError('Prompt text or attachments required', 400);
    }
    for (const att of attachments) {
      if (!att || typeof att !== 'object' || typeof att.path !== 'string') {
        throw new HttpError('Invalid attachment: path must be a string', 400);
      }
      if (!path.isAbsolute(att.path) || !isPathWithinRoot(att.path, config.allowedRoot)) {
        throw new HttpError('Attachment path is outside allowed root', 403);
      }
    }
    if (body.mode !== undefined && (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode))) {
      throw new HttpError('Invalid mode', 400);
    }
    if (body.model !== undefined && typeof body.model !== 'string') {
      throw new HttpError('Invalid model', 400);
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
    if (session.nativeSessionId?.trim().startsWith('-')) {
      throw new HttpError('Invalid nativeSessionId: cannot start with "-"', 400);
    }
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
    const nativeSessionId = typeof body.nativeSessionId === 'string' ? body.nativeSessionId.trim() : '';
    if (!nativeSessionId || nativeSessionId.startsWith('-')) {
      throw new HttpError('Valid nativeSessionId is required', 400);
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
