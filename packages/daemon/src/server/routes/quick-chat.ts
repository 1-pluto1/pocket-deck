import { type ChildProcess, spawn } from 'node:child_process';
import os from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import type { QuickChatEngine, QuickChatMessage, QuickChatStreamEvent } from '@pocket-deck/shared';
import { createStreamParser, parseNdjsonLine } from '../../adapters/parsers.js';
import { HttpError, readJsonBody, setCorsHeaders } from '../http-utils.js';
import type { ApiRouteHandler } from './context.js';

export const QUICK_CHAT_SYSTEM_PROMPT =
  'You are in a disposable casual chat window. Answer conversationally and directly in the user’s language. Do not modify files, run shell commands, or invoke coding tools.';

const QUICK_CHAT_ENGINES = new Set<QuickChatEngine>(['agy', 'claude', 'codex']);
const MODEL_NAME_RE = /^[a-zA-Z0-9._:/-]+$/;
const MAX_MODEL_LENGTH = 128;
const MAX_TURNS = 30;
const MAX_TOTAL_CHARS = 64_000;
const MAX_STDERR_BYTES = 8 * 1024;
const KILL_GRACE_MS = 1_500;
const SAFETY_TIMEOUT_MS = 115_000;

interface ValidatedQuickChatRequest {
  engine: QuickChatEngine;
  model?: string;
  messages: QuickChatMessage[];
}

export interface QuickChatSpawnSpec {
  cmd: string;
  args: string[];
}

function validateQuickChatRequest(raw: Record<string, unknown>): ValidatedQuickChatRequest {
  const rawEngine = raw.engine;
  if (typeof rawEngine !== 'string' || !QUICK_CHAT_ENGINES.has(rawEngine as QuickChatEngine)) {
    throw new HttpError('Invalid engine: must be "agy", "claude", or "codex"', 400);
  }
  const engine = rawEngine as QuickChatEngine;

  let model: string | undefined;
  if (raw.model !== undefined) {
    if (typeof raw.model !== 'string') {
      throw new HttpError('Invalid model: must be a string', 400);
    }
    const trimmed = raw.model.trim();
    if (!trimmed) {
      throw new HttpError('Invalid model: cannot be empty', 400);
    }
    if (trimmed.length > MAX_MODEL_LENGTH) {
      throw new HttpError(`Invalid model: must be ${MAX_MODEL_LENGTH} characters or fewer`, 400);
    }
    if (trimmed.startsWith('-')) {
      throw new HttpError('Invalid model: cannot start with "-"', 400);
    }
    if (!MODEL_NAME_RE.test(trimmed)) {
      throw new HttpError('Invalid model: contains disallowed characters', 400);
    }
    model = trimmed;
  }

  if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
    throw new HttpError('Invalid messages: must be a non-empty array', 400);
  }

  const parsed: QuickChatMessage[] = [];
  for (const item of raw.messages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpError('Invalid messages: each item must be an object', 400);
    }
    const rec = item as Record<string, unknown>;
    if (rec.role !== 'user' && rec.role !== 'assistant') {
      throw new HttpError('Invalid messages: role must be "user" or "assistant"', 400);
    }
    if (typeof rec.text !== 'string') {
      throw new HttpError('Invalid messages: text must be a string', 400);
    }
    parsed.push({ role: rec.role, text: rec.text });
  }

  const messages = parsed.slice(-MAX_TURNS);
  let totalChars = 0;
  let hasNonEmptyUserMessage = false;
  for (const msg of messages) {
    totalChars += msg.text.length;
    if (msg.role === 'user' && msg.text.trim().length > 0) {
      hasNonEmptyUserMessage = true;
    }
  }
  if (totalChars > MAX_TOTAL_CHARS) {
    throw new HttpError(`Invalid messages: total text exceeds ${MAX_TOTAL_CHARS} characters`, 400);
  }
  if (!hasNonEmptyUserMessage) {
    throw new HttpError('Invalid messages: at least one non-empty user message is required', 400);
  }

  return { engine, model, messages };
}

export function buildQuickChatPrompt(messages: QuickChatMessage[]): string {
  const active = messages.filter((msg) => msg.text.trim().length > 0);
  const only = active[0];
  if (active.length === 1 && only?.role === 'user') {
    return only.text.trim();
  }
  return active
    .map((msg) => `${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.text.trim()}`)
    .join('\n\n');
}

export function buildQuickChatSpawnSpec(
  engine: QuickChatEngine,
  model: string | undefined,
  prompt: string,
): QuickChatSpawnSpec {
  const trimmedModel = model?.trim() || undefined;

  if (engine === 'claude') {
    const args = [
      '--print',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--tools',
      '',
      '--disable-slash-commands',
      '--strict-mcp-config',
      '--no-session-persistence',
      '--system-prompt',
      QUICK_CHAT_SYSTEM_PROMPT,
    ];
    if (trimmedModel) {
      args.push('--model', trimmedModel);
    }
    if (prompt.startsWith('-')) {
      args.push('--');
    }
    args.push(prompt);
    return { cmd: 'claude', args };
  }

  if (engine === 'agy') {
    const args = ['--output-format', 'stream-json', '--mode', 'plan'];
    if (trimmedModel) {
      args.push('--model', trimmedModel);
    }
    args.push(`--print=${QUICK_CHAT_SYSTEM_PROMPT}\n\n${prompt}`);
    return { cmd: 'agy', args };
  }

  // codex
  const args = [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--ephemeral',
    '--sandbox',
    'read-only',
    '--no-subagents',
    '--color',
    'never',
  ];
  if (trimmedModel) {
    args.push('-m', trimmedModel);
  }
  if (prompt.startsWith('-')) {
    args.push('--');
  }
  args.push(`${QUICK_CHAT_SYSTEM_PROMPT}\n\n${prompt}`);
  return { cmd: 'codex', args };
}

function killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child signal
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Already exited
  }
}

export const handleQuickChatRoutes: ApiRouteHandler = async (req, res, _reqUrl, method, pathname) => {
  if (method !== 'POST' || pathname !== '/api/quick-chat/stream') {
    return false;
  }

  const rawBody = await readJsonBody(req);
  const { engine, model, messages } = validateQuickChatRequest(rawBody);
  const prompt = buildQuickChatPrompt(messages);
  const spec = buildQuickChatSpawnSpec(engine, model, prompt);

  setCorsHeaders(res);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    FORCE_COLOR: '0',
    NO_COLOR: '1',
  };
  delete childEnv.CLAUDECODE;
  delete childEnv.CLAUDE_CODE_ENTRYPOINT;

  const child = spawn(spec.cmd, spec.args, {
    cwd: os.tmpdir(),
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  const turnId = `qc_${Date.now().toString(36)}`;
  const parser = createStreamParser(engine, turnId);
  const stdoutDecoder = new StringDecoder('utf8');
  const stderrDecoder = new StringDecoder('utf8');

  let lineBuf = '';
  let stderrText = '';
  let sentAnyDelta = false;
  let lastError: string | undefined;
  let clientClosed = false;
  let timedOut = false;
  let finished = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;

  const writeSse = (event: QuickChatStreamEvent): void => {
    if (clientClosed || res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  const stopChild = (): void => {
    killProcessTree(child, 'SIGTERM');
    if (!killTimer) {
      killTimer = setTimeout(() => {
        if (!finished) {
          killProcessTree(child, 'SIGKILL');
        }
      }, KILL_GRACE_MS);
      killTimer.unref?.();
    }
  };

  const safetyTimer = setTimeout(() => {
    /* v8 ignore next -- finalize clears safetyTimer before callback runs */
    if (finished) return;
    timedOut = true;
    stopChild();
    writeSse({ type: 'error', message: 'Quick chat timed out' });
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }, SAFETY_TIMEOUT_MS);
  safetyTimer.unref?.();

  const processLine = (line: string): void => {
    const parsed = parseNdjsonLine(engine, line, turnId, parser);
    if (parsed.error) {
      lastError = parsed.error;
    }
    for (const ev of parsed.events) {
      if (ev.type === 'text_delta' && ev.text) {
        sentAnyDelta = true;
        writeSse({ type: 'delta', text: ev.text });
      }
    }
  };

  const handleStdout = (chunk: string): void => {
    if (!chunk) return;
    lineBuf += chunk;
    while (true) {
      const nl = lineBuf.indexOf('\n');
      if (nl === -1) break;
      const line = lineBuf.slice(0, nl).replace(/\r$/, '');
      lineBuf = lineBuf.slice(nl + 1);
      processLine(line);
    }
  };

  const handleStderr = (chunk: string): void => {
    if (!chunk || stderrText.length >= MAX_STDERR_BYTES) return;
    stderrText += chunk.slice(0, MAX_STDERR_BYTES - stderrText.length);
  };

  const onResClose = (): void => {
    if (finished || timedOut) return;
    clientClosed = true;
    clearTimeout(safetyTimer);
    stopChild();
  };

  const onReqAborted = (): void => {
    if (finished || timedOut) return;
    clientClosed = true;
    clearTimeout(safetyTimer);
    stopChild();
  };

  res.once('close', onResClose);
  req.once('aborted', onReqAborted);

  const finalize = (exitCode: number | null, spawnErr?: Error): void => {
    if (finished) return;
    finished = true;
    clearTimeout(safetyTimer);
    if (killTimer) {
      clearTimeout(killTimer);
      killTimer = undefined;
    }
    res.off('close', onResClose);
    req.off('aborted', onReqAborted);

    if (clientClosed || timedOut) {
      return;
    }

    handleStdout(stdoutDecoder.end());
    handleStderr(stderrDecoder.end());

    if (lineBuf.trim()) {
      const trailing = lineBuf.replace(/\r$/, '');
      lineBuf = '';
      processLine(trailing);
    }
    parser.flush();

    const trimmedErr = stderrText.trim();
    const failed = Boolean(spawnErr) || Boolean(lastError) || exitCode !== 0;
    if (failed && !sentAnyDelta) {
      writeSse({
        type: 'error',
        message:
          spawnErr?.message || lastError || trimmedErr || `Process exited with code ${exitCode ?? 'null'}`,
      });
    } else {
      writeSse({ type: 'done' });
    }

    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    handleStdout(stdoutDecoder.write(chunk));
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    handleStderr(stderrDecoder.write(chunk));
  });

  child.once('error', (err) => {
    finalize(null, err);
  });

  child.once('close', (code) => {
    finalize(code);
  });

  return true;
};
