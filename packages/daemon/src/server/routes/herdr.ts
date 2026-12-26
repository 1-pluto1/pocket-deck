import path from 'node:path';
import type {
  AgentEngine,
  AttachmentRef,
  SpawnHerdrAgentRequest,
  SpawnHerdrShellRequest,
} from '@pocket-deck/shared';
import {
  closeHerdrPane,
  getHerdrStatus,
  readHerdrAgentOutput,
  readNativeTranscriptEvents,
  resolveCanonicalAgySession,
  resolveCanonicalClaudeSession,
  resolveCanonicalCodexSession,
  resolveHerdrZcodeSessionId,
  sendHerdrKeys,
  sendHerdrPrompt,
  spawnHerdrAgent,
  spawnHerdrShell,
} from '../../adapters/index.js';
import { isPathWithinRoot } from '../../config.js';
import { resolveWorkspaceCwd } from '../../files.js';
import { HttpError, readJsonBody, safeDecodeURIComponent, sendJson } from '../http-utils.js';
import type { ApiRouteHandler } from './context.js';

const HERDR_TARGET_RE = /^[a-zA-Z0-9:._-]+$/;

function assertValidHerdrTarget(raw: string, label = 'Herdr target'): string {
  const target = safeDecodeURIComponent(raw);
  if (!HERDR_TARGET_RE.test(target) || target.startsWith('-')) {
    throw new HttpError(`Invalid ${label}: ${target}`, 400);
  }
  return target;
}

export const handleHerdrRoutes: ApiRouteHandler = async (req, res, reqUrl, method, pathname, ctx) => {
  const { config } = ctx;

  if (method === 'GET' && pathname === '/api/herdr/status') {
    const fresh = reqUrl.searchParams.get('fresh') === '1';
    const status = await getHerdrStatus(fresh);
    sendJson(res, 200, { ...status, notifyEventSeq: ctx.notifyInbox.latestId });
    return true;
  }

  const herdrTranscriptMatch = /^\/api\/herdr\/agents\/([^/]+)\/transcript$/.exec(pathname);
  if (herdrTranscriptMatch?.[1] && method === 'GET') {
    const target = assertValidHerdrTarget(herdrTranscriptMatch[1]);
    const explicitEngine = reqUrl.searchParams.get('engine')?.trim().toLowerCase() || '';
    const afterSeqRaw = Number(reqUrl.searchParams.get('afterSeq') ?? '0');
    const afterSeq = Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? Math.floor(afterSeqRaw) : 0;
    const beforeSeqRaw = Number(reqUrl.searchParams.get('beforeSeq') ?? '0');
    const beforeSeq =
      afterSeq === 0 && Number.isFinite(beforeSeqRaw) && beforeSeqRaw > 0 ? Math.floor(beforeSeqRaw) : 0;
    const limitRaw = Number(reqUrl.searchParams.get('limit') ?? '0');
    const limit =
      afterSeq === 0
        ? Number.isFinite(limitRaw) && limitRaw > 0
          ? Math.min(2000, Math.max(20, Math.floor(limitRaw)))
          : beforeSeq > 0
            ? 250
            : 0
        : 0;

    let nativeSessionId = reqUrl.searchParams.get('nativeSessionId')?.trim() || '';
    let detectedAgentName = explicitEngine || '';
    let matchedCwd: string | undefined;
    if (!nativeSessionId || !explicitEngine) {
      const herdr = await getHerdrStatus();
      const matchAgent = herdr.agents.find(
        (a) => a.paneId === target || a.agentName === target || a.terminalId === target,
      );
      matchedCwd = matchAgent?.cwd;
      if (!nativeSessionId) {
        nativeSessionId = matchAgent?.nativeSessionId ?? '';
      }
      if (!detectedAgentName && matchAgent?.agent) {
        detectedAgentName = matchAgent.agent.toLowerCase();
      }
    }

    const SUPPORTED_TRANSCRIPT_ENGINES = new Set<Exclude<AgentEngine, 'shell'>>([
      'agy',
      'claude',
      'codex',
      'opencode',
      'pi',
      'omp',
      'zcode',
    ]);
    const normalizedDetected =
      detectedAgentName === 'antigravity' || detectedAgentName === 'antigravity_cli'
        ? 'agy'
        : detectedAgentName === 'claude-code' || detectedAgentName === 'claude_code'
          ? 'claude'
          : detectedAgentName === 'codex-cli' || detectedAgentName === 'codex_cli'
            ? 'codex'
            : detectedAgentName === 'oh-my-pi'
              ? 'omp'
              : detectedAgentName;
    const engine: Exclude<AgentEngine, 'shell'> = SUPPORTED_TRANSCRIPT_ENGINES.has(
      normalizedDetected as Exclude<AgentEngine, 'shell'>,
    )
      ? (normalizedDetected as Exclude<AgentEngine, 'shell'>)
      : 'agy';

    if (engine === 'agy' && nativeSessionId) {
      nativeSessionId = resolveCanonicalAgySession(nativeSessionId).sessionId;
    } else if (engine === 'claude' && nativeSessionId) {
      nativeSessionId = resolveCanonicalClaudeSession(nativeSessionId).sessionId;
    } else if (engine === 'codex' && nativeSessionId) {
      nativeSessionId = resolveCanonicalCodexSession(nativeSessionId).sessionId;
    } else if (engine === 'zcode' && !nativeSessionId) {
      nativeSessionId = (await resolveHerdrZcodeSessionId(target, matchedCwd)) ?? '';
    }

    const allEvents = nativeSessionId
      ? await readNativeTranscriptEvents(engine, nativeSessionId, afterSeq)
      : [];
    if (limit > 0) {
      const pool = beforeSeq > 0 ? allEvents.filter((ev) => ev.seq < beforeSeq) : allEvents;
      if (pool.length > limit) {
        let startIdx = pool.length - limit;
        // Snap back slightly to avoid splitting the first visible turn mid-turn.
        const minSnapIdx = Math.max(0, startIdx - 60);
        for (let i = startIdx; i >= minSnapIdx; i -= 1) {
          const t = pool[i]?.payload.type;
          if (t === 'user_message') {
            startIdx = i;
            break;
          }
          if (t === 'turn_start') {
            // Keep an immediately preceding user_message with its turn so turns aren't split.
            startIdx = i > 0 && pool[i - 1]?.payload.type === 'user_message' ? i - 1 : i;
            break;
          }
        }
        sendJson(res, 200, {
          events: pool.slice(startIdx),
          totalCount: allEvents.length,
          truncated: startIdx > 0,
          earliestSeq: pool[startIdx]?.seq ?? 0,
        });
        return true;
      }
      sendJson(res, 200, {
        events: pool,
        totalCount: allEvents.length,
        truncated: false,
        earliestSeq: pool[0]?.seq ?? 0,
      });
      return true;
    }
    sendJson(res, 200, { events: allEvents });
    return true;
  }

  const herdrPromptMatch = /^\/api\/herdr\/agents\/([^/]+)\/prompt$/.exec(pathname);
  if (herdrPromptMatch?.[1] && method === 'POST') {
    const target = assertValidHerdrTarget(herdrPromptMatch[1]);
    const body = await readJsonBody<{ text?: string; attachments?: AttachmentRef[] }>(req);
    const baseText = typeof body.text === 'string' ? body.text.trim() : '';
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (!baseText && attachments.length === 0) {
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
    const attBlock =
      attachments.length > 0
        ? `\n\nAttached files:\n${attachments.map((a) => `- ${a.name}: ${a.path}`).join('\n')}`
        : '';
    const fullText = `${baseText}${attBlock}`.trim();
    const result = await sendHerdrPrompt(target, fullText);
    sendJson(res, 200, result);
    return true;
  }

  const herdrKeysMatch = /^\/api\/herdr\/agents\/([^/]+)\/keys$/.exec(pathname);
  if (herdrKeysMatch?.[1] && method === 'POST') {
    const target = assertValidHerdrTarget(herdrKeysMatch[1]);
    const body = await readJsonBody<{ keys?: unknown }>(req);
    if (!Array.isArray(body.keys) || body.keys.length === 0) {
      throw new HttpError('keys array is required', 400);
    }
    const keys = body.keys.map((k) => String(k));
    const result = await sendHerdrKeys(target, keys);
    sendJson(res, 200, result);
    return true;
  }

  const herdrScreenMatch = /^\/api\/herdr\/agents\/([^/]+)\/screen$/.exec(pathname);
  if (herdrScreenMatch?.[1] && method === 'GET') {
    const target = assertValidHerdrTarget(herdrScreenMatch[1]);
    const linesRaw = Number(reqUrl.searchParams.get('lines') ?? '30');
    const lines = Number.isFinite(linesRaw) ? Math.max(5, Math.min(200, Math.floor(linesRaw))) : 30;
    const sourceParam = reqUrl.searchParams.get('source') === 'recent' ? 'recent' : 'visible';
    const [screen, herdr] = await Promise.all([
      readHerdrAgentOutput(target, lines, sourceParam),
      getHerdrStatus(),
    ]);
    const matchAgent = herdr.agents.find(
      (a) => a.paneId === target || a.agentName === target || a.terminalId === target,
    );
    sendJson(res, 200, {
      ...screen,
      status: matchAgent?.agentStatus,
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/herdr/agents/spawn') {
    const body = await readJsonBody<Partial<SpawnHerdrAgentRequest>>(req);
    const kind = body.kind;
    if (!kind || !['agy', 'claude', 'codex', 'opencode', 'pi', 'omp', 'zcode'].includes(kind)) {
      throw new HttpError('Invalid kind (must be agy, claude, codex, opencode, pi, omp, or zcode)', 400);
    }
    const cwd = resolveWorkspaceCwd(body.cwd?.trim() || config.defaultCwd, config.allowedRoot);
    const result = await spawnHerdrAgent({
      kind,
      cwd,
      label: body.label?.trim() || undefined,
      name: body.name?.trim() || undefined,
    });
    sendJson(res, result.ok ? 201 : 500, result);
    return true;
  }

  if (method === 'POST' && pathname === '/api/herdr/shells/spawn') {
    const body = await readJsonBody<Partial<SpawnHerdrShellRequest>>(req);
    const cwd = resolveWorkspaceCwd(body.cwd?.trim() || config.defaultCwd, config.allowedRoot);
    const result = await spawnHerdrShell({
      cwd,
      label: body.label?.trim() || undefined,
    });
    sendJson(res, result.ok ? 201 : 500, result);
    return true;
  }

  const herdrPaneCloseMatch = /^\/api\/herdr\/panes\/([^/]+)\/close$/.exec(pathname);
  if (herdrPaneCloseMatch?.[1] && method === 'POST') {
    const paneId = assertValidHerdrTarget(herdrPaneCloseMatch[1], 'pane ID');
    const result = await closeHerdrPane(paneId);
    sendJson(res, result.ok ? 200 : 500, result);
    return true;
  }

  return false;
};
