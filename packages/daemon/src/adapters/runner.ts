import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type {
  AgentMode,
  AttachmentRef,
  ChatEvent,
  ChatEventPayload,
  ChatSession,
  SendPromptRequest,
  UsageInfo,
} from '@pocket-deck/shared';
import type { SessionStore } from '../store.js';
import { NdjsonStreamParser } from './parsers.js';

export interface AgentRunnerHooks {
  onEvent?: (event: ChatEvent, session: ChatSession) => void;
  onSessionUpdate?: (session: ChatSession) => void;
  onTurnComplete?: (
    session: ChatSession,
    result: {
      status: 'completed' | 'aborted' | 'error';
      durationMs: number;
      preview?: string;
      error?: string;
    },
  ) => void;
}

interface RunningTask {
  turnId: string;
  child: ChildProcess;
  aborted: boolean;
  killTimer?: ReturnType<typeof setTimeout>;
}

const SAFE_SHELL_ARG_RE = /^[a-zA-Z0-9._:/@-]+$/;

function shellQuote(value: string): string {
  if (SAFE_SHELL_ARG_RE.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function isImageAttachment(att: AttachmentRef): boolean {
  const mime = typeof att.mimeType === 'string' ? att.mimeType.toLowerCase() : '';
  return mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(att.path);
}

function assertSafeNativeSessionId(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('-')) {
    throw new Error('Invalid nativeSessionId: cannot start with "-"');
  }
  return trimmed;
}

function formatAttachmentsBlock(attachments: AttachmentRef[]): string {
  if (attachments.length === 0) return '';
  const lines = attachments.map(
    (att) => `- ${att.name} (${att.mimeType || 'application/octet-stream'}): ${att.path}`,
  );
  return `\n\n[Attached files]\n${lines.join('\n')}`;
}

function mapClaudePermissionMode(mode: AgentMode): string | undefined {
  switch (mode) {
    case 'plan':
      return 'plan';
    case 'accept-edits':
      return 'acceptEdits';
    case 'auto':
      return 'auto';
    default:
      return undefined;
  }
}

function mapAgyMode(mode: AgentMode): string | undefined {
  switch (mode) {
    case 'plan':
      return 'plan';
    case 'accept-edits':
      return 'accept-edits';
    case 'auto':
      return 'auto';
    default:
      return undefined;
  }
}

function mapCodexSandbox(mode: AgentMode): 'read-only' | 'workspace-write' | undefined {
  switch (mode) {
    case 'plan':
      return 'read-only';
    case 'accept-edits':
    case 'auto':
      return 'workspace-write';
    default:
      return undefined;
  }
}

const CODEX_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

function splitModelEffort(
  raw: string | undefined,
  allowed: readonly string[],
): { model: string | undefined; effort: string | undefined } {
  if (!raw) return { model: undefined, effort: undefined };
  const idx = raw.lastIndexOf(':');
  if (idx > 0) {
    const base = raw.slice(0, idx).trim();
    const suffix = raw
      .slice(idx + 1)
      .trim()
      .toLowerCase();
    if (base && allowed.includes(suffix)) {
      return { model: base, effort: suffix };
    }
  }
  return { model: raw, effort: undefined };
}

function killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child kill
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Process already exited
  }
}

export class AgentRunner {
  private readonly running = new Map<string, RunningTask>();

  constructor(
    private readonly store: SessionStore,
    private readonly hooks?: AgentRunnerHooks,
  ) {}

  isRunning(sessionId: string): boolean {
    return this.running.has(sessionId);
  }

  private emit(sessionId: string, payload: ChatEventPayload): ChatEvent | undefined {
    if (!this.store.getSession(sessionId)) return undefined;
    const event = this.store.appendEvent(sessionId, payload);
    const updated = this.store.getSession(sessionId);
    if (updated) {
      this.hooks?.onEvent?.(event, updated);
    }
    return event;
  }

  private buildSpawnSpec(
    session: ChatSession,
    req: SendPromptRequest,
    mode: AgentMode,
    model: string | undefined,
  ): { cmd: string; args: string[]; isShell: boolean } {
    const attachments = req.attachments ?? [];

    if (session.engine === 'shell') {
      const cmdText =
        attachments.length > 0 && !req.text.trim()
          ? `ls -la ${attachments.map((a) => shellQuote(a.path)).join(' ')}`
          : req.text;
      return {
        cmd: '/bin/bash',
        args: ['-lc', cmdText],
        isShell: true,
      };
    }

    const nativeSessionId = assertSafeNativeSessionId(session.nativeSessionId);

    if (session.engine === 'agy') {
      const args = ['--output-format', 'stream-json'];
      if (nativeSessionId) {
        args.push('--conversation', nativeSessionId);
      }
      const agyMode = mapAgyMode(mode);
      if (agyMode) {
        args.push('--mode', agyMode);
      }
      if (model) {
        args.push('--model', model);
      }
      const promptText = `${req.text}${formatAttachmentsBlock(attachments)}`.trim();
      args.push(`--print=${promptText}`);
      return { cmd: 'agy', args, isShell: false };
    }

    if (session.engine === 'claude') {
      const args = ['--print', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
      if (nativeSessionId) {
        args.push('--resume', nativeSessionId);
      }
      const permMode = mapClaudePermissionMode(mode);
      if (permMode) {
        args.push('--permission-mode', permMode);
      }
      const { model: claudeModel, effort: claudeEffort } = splitModelEffort(model, CLAUDE_EFFORTS);
      if (claudeModel) {
        args.push('--model', claudeModel);
      }
      if (claudeEffort) {
        args.push('--effort', claudeEffort);
      }
      const promptText = `${req.text}${formatAttachmentsBlock(attachments)}`.trim();
      if (promptText.startsWith('-')) {
        args.push('--');
      }
      args.push(promptText);
      return { cmd: 'claude', args, isShell: false };
    }

    if (session.engine === 'opencode') {
      const args = ['run', '--format', 'json'];
      if (nativeSessionId) {
        args.push('--session', nativeSessionId);
      }
      if (mode === 'auto') {
        args.push('--auto');
      }
      if (model) {
        args.push('--model', model);
      }
      for (const att of attachments) {
        args.push('--file', att.path);
      }
      const promptText = req.text.trim() || 'Please inspect the attached files.';
      if (promptText.startsWith('-')) {
        args.push('--');
      }
      args.push(promptText);
      return { cmd: 'opencode', args, isShell: false };
    }

    if (session.engine === 'pi') {
      const args = ['--mode', 'json', '--print'];
      if (nativeSessionId) {
        args.push('--session', nativeSessionId);
      }
      if (model) {
        args.push('--model', model);
      }
      const promptText = `${req.text}${formatAttachmentsBlock(attachments)}`.trim();
      if (promptText.startsWith('-')) {
        args.push('--');
      }
      args.push(promptText);
      return { cmd: 'pi', args, isShell: false };
    }

    if (session.engine === 'omp') {
      const args = ['--mode=json', '-p'];
      if (nativeSessionId) {
        args.push(`--resume=${nativeSessionId}`);
      }
      if (model) {
        args.push(`--model=${model}`);
      }
      const promptText = `${req.text}${formatAttachmentsBlock(attachments)}`.trim();
      if (promptText.startsWith('-')) {
        args.push('--');
      }
      args.push(promptText);
      return { cmd: 'omp', args, isShell: false };
    }

    if (session.engine === 'zcode') {
      const zMode =
        mode === 'plan' ? 'plan' : mode === 'accept-edits' ? 'edit' : mode === 'auto' ? 'yolo' : 'guarded';
      const args = ['--json', '--cwd', session.cwd, '--mode', zMode];
      if (nativeSessionId) {
        args.push('--resume', nativeSessionId);
      }
      for (const att of attachments) {
        args.push('--attach', att.path);
      }
      const promptText = req.text.trim() || 'Please inspect the attached files.';
      args.push('--prompt', promptText);
      return { cmd: 'zcode', args, isShell: false };
    }

    // codex
    const imagePaths = attachments.filter(isImageAttachment).map((a) => a.path);
    const otherAttachments = attachments.filter((a) => !isImageAttachment(a));
    const rawPrompt = `${req.text}${formatAttachmentsBlock(otherAttachments)}`.trim();
    const promptText = rawPrompt || 'Please inspect the attached images.';
    const sandbox = mapCodexSandbox(mode);
    const { model: codexModel, effort: codexEffort } = splitModelEffort(model, CODEX_EFFORTS);

    if (nativeSessionId) {
      // Note: codex-cli 0.179.0 expects -s and -c before the `resume` subcommand
      const args = ['exec'];
      if (sandbox) {
        args.push('-s', sandbox);
      }
      if (mode === 'auto') {
        args.push('-c', 'approval_policy="on-request"');
      }
      if (codexEffort) {
        args.push('-c', `model_reasoning_effort="${codexEffort}"`);
      }
      args.push('resume', '--json', '--skip-git-repo-check');
      if (codexModel) {
        args.push('-m', codexModel);
      }
      for (const imgPath of imagePaths) {
        args.push('-i', imgPath);
      }
      args.push('--', nativeSessionId, promptText);
      return { cmd: 'codex', args, isShell: false };
    }

    const args = ['exec', '--json', '--skip-git-repo-check'];
    if (sandbox) {
      args.push('-s', sandbox);
    }
    if (mode === 'auto') {
      args.push('-c', 'approval_policy="on-request"');
    }
    if (codexModel) {
      args.push('-m', codexModel);
    }
    if (codexEffort) {
      args.push('-c', `model_reasoning_effort="${codexEffort}"`);
    }
    for (const imgPath of imagePaths) {
      args.push('-i', imgPath);
    }
    // Always terminate options when -i is present because codex exec defines -i/--image as variadic <FILE>...
    if (imagePaths.length > 0 || promptText.startsWith('-')) {
      args.push('--');
    }
    args.push(promptText);
    return { cmd: 'codex', args, isShell: false };
  }

  async runPrompt(sessionId: string, req: SendPromptRequest): Promise<{ turnId: string }> {
    const existing = this.store.getSession(sessionId);
    if (!existing) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    if (this.running.has(sessionId)) {
      throw new Error(`Session is already running: ${sessionId}`);
    }

    const hasAttachments = Boolean(req.attachments && req.attachments.length > 0);
    if (!req.text.trim() && !hasAttachments) {
      throw new Error('Prompt text cannot be empty');
    }

    const effectiveMode = req.mode ?? existing.mode;
    const effectiveModel = req.model !== undefined ? req.model.trim() || undefined : existing.model;
    const updatedSession = this.store.updateSession(sessionId, {
      mode: effectiveMode,
      model: effectiveModel ?? '',
      status: 'running',
    });
    if (!updatedSession) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    this.hooks?.onSessionUpdate?.(updatedSession);

    const turnId = `turn_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const startMs = Date.now();

    this.emit(sessionId, {
      type: 'user_message',
      text: req.text,
      attachments: req.attachments,
    });

    this.emit(sessionId, {
      type: 'turn_start',
      turnId,
      engine: updatedSession.engine,
      mode: effectiveMode,
      model: effectiveModel,
    });

    const spec = this.buildSpawnSpec(updatedSession, req, effectiveMode, effectiveModel);
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      FORCE_COLOR: '0',
      NO_COLOR: '1',
    };
    delete childEnv.CLAUDECODE;
    delete childEnv.CLAUDE_CODE_ENTRYPOINT;

    const child = spawn(spec.cmd, spec.args, {
      cwd: updatedSession.cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    const task: RunningTask = { turnId, child, aborted: false };
    this.running.set(sessionId, task);

    const parser =
      updatedSession.engine === 'shell' ? null : new NdjsonStreamParser(updatedSession.engine, turnId);

    let capturedSessionId = updatedSession.nativeSessionId;
    let lastUsage: UsageInfo | undefined;
    let firstOutputMs: number | undefined;
    let parserError: string | undefined;
    const stderrChunks: string[] = [];
    let finished = false;
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    const emitParsedEvents = (events: ChatEventPayload[]) => {
      for (const ev of events) {
        if (firstOutputMs === undefined && (ev.type === 'text_delta' || ev.type === 'thinking_delta')) {
          firstOutputMs = Date.now();
        }
        this.emit(sessionId, ev);
      }
    };

    const handleStdoutText = (text: string) => {
      if (!text || !this.store.getSession(sessionId)) return;
      if (!parser) {
        this.emit(sessionId, { type: 'text_delta', turnId, text });
        return;
      }
      const parsed = parser.feedChunk(text);
      if (parsed.nativeSessionId) maybeUpdateNativeSessionId(parsed.nativeSessionId);
      if (parsed.usage) lastUsage = parsed.usage;
      if (parsed.error) parserError = parsed.error;
      emitParsedEvents(parsed.events);
    };

    const handleStderrText = (text: string) => {
      if (!text || !this.store.getSession(sessionId)) return;
      if (stderrChunks.join('').length < 32 * 1024) {
        stderrChunks.push(text);
      }
      if (spec.isShell) {
        this.emit(sessionId, { type: 'text_delta', turnId, text });
      }
    };

    const maybeUpdateNativeSessionId = (nextId: string | undefined) => {
      if (!nextId || nextId === capturedSessionId) return;
      capturedSessionId = nextId;
      const latest = this.store.updateSession(sessionId, { nativeSessionId: nextId });
      if (latest) {
        this.hooks?.onSessionUpdate?.(latest);
      }
    };

    const finalize = (exitCode: number | null, spawnError?: Error) => {
      if (finished) return;
      finished = true;

      if (task.killTimer) {
        clearTimeout(task.killTimer);
        task.killTimer = undefined;
      }
      this.running.delete(sessionId);

      // If the session was deleted while this process was still exiting, stop cleanly without
      // throwing or recreating its event log.
      if (!this.store.getSession(sessionId)) {
        return;
      }

      handleStdoutText(stdoutDecoder.end());
      handleStderrText(stderrDecoder.end());

      if (parser) {
        const flushed = parser.flush();
        if (flushed.nativeSessionId) maybeUpdateNativeSessionId(flushed.nativeSessionId);
        if (flushed.usage) lastUsage = flushed.usage;
        if (flushed.error) parserError = flushed.error;
        emitParsedEvents(flushed.events);
      }

      const stderrText = stderrChunks.join('').trim();
      const durationMs = Math.max(0, Date.now() - startMs);

      let finalUsage: UsageInfo | undefined = lastUsage ? { ...lastUsage } : undefined;
      if (!spec.isShell && (finalUsage || firstOutputMs !== undefined)) {
        finalUsage = finalUsage ?? {};
        const resolvedModel = finalUsage.model || effectiveModel || updatedSession.model;
        if (resolvedModel) {
          finalUsage.model = resolvedModel;
        }
        const outTokens = finalUsage.outputTokens ?? 0;
        if (firstOutputMs !== undefined) {
          const ttftMs = Math.max(0, Math.min(durationMs, firstOutputMs - startMs));
          const decodeMs = Math.max(0, durationMs - ttftMs);
          finalUsage.ttftMs = ttftMs;
          finalUsage.decodeMs = decodeMs;
          if (decodeMs >= 500 && outTokens > 0) {
            finalUsage.decodeTps = Math.round(((outTokens * 1000) / decodeMs) * 10) / 10;
          }
        }
        if (durationMs >= 500 && outTokens > 0) {
          finalUsage.effectiveTps = Math.round(((outTokens * 1000) / durationMs) * 10) / 10;
        }
      }

      let status: 'completed' | 'aborted' | 'error';
      let errMsg: string | undefined;

      if (task.aborted) {
        status = 'aborted';
      } else if (spawnError) {
        status = 'error';
        errMsg = spawnError.message;
      } else if (exitCode === 0 && !parserError) {
        status = 'completed';
      } else {
        status = 'error';
        errMsg = parserError || stderrText || `Process exited with code ${exitCode ?? 'null'}`;
      }

      if (status === 'error' && errMsg && !parserError) {
        this.emit(sessionId, {
          type: 'system_note',
          turnId,
          level: 'error',
          text: errMsg,
          nativeSessionId: capturedSessionId,
        });
      }

      this.emit(sessionId, {
        type: 'turn_end',
        turnId,
        status,
        exitCode,
        durationMs,
        error: errMsg,
        usage: finalUsage,
        nativeSessionId: capturedSessionId,
      });

      const finalSession = this.store.updateSession(sessionId, {
        status: status === 'error' ? 'error' : 'idle',
        nativeSessionId: capturedSessionId,
      });
      if (!finalSession) return;
      this.hooks?.onSessionUpdate?.(finalSession);
      this.hooks?.onTurnComplete?.(finalSession, {
        status,
        durationMs,
        preview: finalSession.lastPreview,
        error: errMsg,
      });
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      handleStdoutText(stdoutDecoder.write(chunk));
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      handleStderrText(stderrDecoder.write(chunk));
    });

    child.on('error', (err) => {
      finalize(null, err);
    });

    child.on('close', (code) => {
      finalize(code);
    });

    return { turnId };
  }

  abort(sessionId: string): boolean {
    const task = this.running.get(sessionId);
    if (!task) return false;
    task.aborted = true;
    killProcessTree(task.child, 'SIGTERM');
    if (!task.killTimer) {
      task.killTimer = setTimeout(() => {
        if (this.running.get(sessionId) === task) {
          killProcessTree(task.child, 'SIGKILL');
        }
      }, 3000);
      task.killTimer.unref?.();
    }
    return true;
  }

  buildInteractiveResumeCommand(session: ChatSession): string {
    if (session.engine === 'shell') {
      return `${shellQuote(process.env.SHELL || '/bin/bash')} -l`;
    }

    const nativeSessionId = assertSafeNativeSessionId(session.nativeSessionId);

    if (session.engine === 'agy') {
      const parts = ['agy'];
      if (nativeSessionId) {
        parts.push('--conversation', shellQuote(nativeSessionId));
      }
      const agyMode = mapAgyMode(session.mode);
      if (agyMode) {
        parts.push('--mode', agyMode);
      }
      if (session.model) {
        parts.push('--model', shellQuote(session.model));
      }
      return parts.join(' ');
    }

    if (session.engine === 'claude') {
      const parts = ['claude'];
      if (nativeSessionId) {
        parts.push('--resume', shellQuote(nativeSessionId));
      }
      const permMode = mapClaudePermissionMode(session.mode);
      if (permMode) {
        parts.push('--permission-mode', permMode);
      }
      const { model: claudeModel, effort: claudeEffort } = splitModelEffort(session.model, CLAUDE_EFFORTS);
      if (claudeModel) {
        parts.push('--model', shellQuote(claudeModel));
      }
      if (claudeEffort) {
        parts.push('--effort', claudeEffort);
      }
      return parts.join(' ');
    }

    if (session.engine === 'opencode') {
      const parts = ['opencode'];
      if (nativeSessionId) parts.push('--session', shellQuote(nativeSessionId));
      if (session.mode === 'auto') parts.push('--auto');
      return parts.join(' ');
    }

    if (session.engine === 'pi') {
      const parts = ['pi'];
      if (nativeSessionId) parts.push('--session', shellQuote(nativeSessionId));
      if (session.model) parts.push('--model', shellQuote(session.model));
      return parts.join(' ');
    }

    if (session.engine === 'omp') {
      const parts = ['omp'];
      if (nativeSessionId) parts.push(`--resume=${shellQuote(nativeSessionId)}`);
      if (session.model) parts.push(`--model=${shellQuote(session.model)}`);
      return parts.join(' ');
    }

    if (session.engine === 'zcode') {
      const zMode =
        session.mode === 'plan'
          ? 'plan'
          : session.mode === 'accept-edits'
            ? 'edit'
            : session.mode === 'auto'
              ? 'yolo'
              : 'guarded';
      const parts = ['zcode', '--mode', zMode];
      if (nativeSessionId) parts.push('--resume', shellQuote(nativeSessionId));
      return parts.join(' ');
    }

    // codex
    const parts = ['codex'];
    if (nativeSessionId) {
      parts.push('resume');
    }
    const sandbox = mapCodexSandbox(session.mode);
    if (sandbox) {
      parts.push('-s', sandbox);
    }
    const { model: codexModel, effort: codexEffort } = splitModelEffort(session.model, CODEX_EFFORTS);
    if (codexEffort) {
      parts.push('-c', shellQuote(`model_reasoning_effort="${codexEffort}"`));
    }
    if (codexModel) {
      parts.push('-m', shellQuote(codexModel));
    }
    if (nativeSessionId) {
      parts.push(shellQuote(nativeSessionId));
    }
    return parts.join(' ');
  }
}
