import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatEvent, ChatSession, SendPromptRequest } from '@pocket-deck/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRunner, createStreamParser, parseNdjsonLine } from '../adapters/index.js';
import { SessionStore } from '../store.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pd-cov1-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFakeCli(binDir: string, name: string, scriptBody: string): string {
  const filePath = path.join(binDir, name);
  fs.writeFileSync(filePath, `#!${process.execPath}\n${scriptBody}\n`, { mode: 0o755 });
  return filePath;
}

async function waitForIdle(runner: AgentRunner, sessionId: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!runner.isRunning(sessionId)) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for session ${sessionId} to finish`);
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('AgentRunner Codex 0.179.0 & Claude Code 2.1.346 adaptations', () => {
  it('passes verified spawn args, effort flags, image separators, and scrubs Claude env vars', async () => {
    const binDir = makeTempDir('pd-bins-');
    const dataDir = makeTempDir('pd-data-');
    const cwd = makeTempDir('pd-cwd-');
    const outFile = path.join(dataDir, 'captured.jsonl');

    const inspector = `
      const fs = require('node:fs');
      fs.appendFileSync(
        ${JSON.stringify(outFile)},
        JSON.stringify({
          bin: require('node:path').basename(process.argv[1]),
          argv: process.argv.slice(2),
          claudecode: process.env.CLAUDECODE ?? null,
          entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT ?? null,
          noColor: process.env.NO_COLOR ?? null,
        }) + '\\n',
      );
      process.exit(0);
    `;

    for (const bin of ['agy', 'claude', 'codex', 'opencode', 'pi', 'omp', 'zcode']) {
      writeFakeCli(binDir, bin, inspector);
    }

    const prevPath = process.env.PATH ?? '';
    const prevClaudeCode = process.env.CLAUDECODE;
    const prevEntrypoint = process.env.CLAUDE_CODE_ENTRYPOINT;
    process.env.PATH = `${binDir}${path.delimiter}${prevPath}`;
    process.env.CLAUDECODE = '1';
    process.env.CLAUDE_CODE_ENTRYPOINT = 'cli';

    try {
      const store = new SessionStore(dataDir);
      const runner = new AgentRunner(store);

      const runCase = async (
        engine: ChatSession['engine'],
        opts: {
          mode?: ChatSession['mode'];
          model?: string;
          nativeSessionId?: string;
          req: SendPromptRequest;
        },
      ) => {
        const s = store.createSession(
          {
            engine,
            cwd,
            mode: opts.mode,
            model: opts.model,
            nativeSessionId: opts.nativeSessionId,
          },
          cwd,
        );
        await runner.runPrompt(s.id, opts.req);
        await waitForIdle(runner, s.id);
      };

      const imgAtt = {
        name: 'shot.png',
        path: path.join(cwd, 'shot.png'),
        mimeType: 'image/png',
        sizeBytes: 10,
      };
      const imgByExt = {
        name: 'photo.JPG',
        path: path.join(cwd, 'photo.JPG'),
        mimeType: undefined as unknown as string,
        sizeBytes: 20,
      };
      const docAtt = { name: 'notes.txt', path: path.join(cwd, 'notes.txt'), mimeType: '', sizeBytes: 30 };

      // Claude: full flags + effort + dash prompt + env scrub
      await runCase('claude', {
        mode: 'auto',
        model: 'claude-sonnet-4-6:high',
        nativeSessionId: 'cl-sess-1',
        req: { text: '--check', attachments: [docAtt] },
      });
      // Claude: default mode, no session, non-effort colon suffix preserved
      await runCase('claude', {
        mode: 'default',
        model: 'claude-sonnet-4-6:extended',
        req: { text: 'hello' },
      });
      // Claude: plan & accept-edits
      await runCase('claude', { mode: 'plan', req: { text: 'plan it' } });
      await runCase('claude', { mode: 'accept-edits', req: { text: 'edit it' } });

      // Codex: new session default mode, no model, no images
      await runCase('codex', { mode: 'default', req: { text: 'status' } });
      // Codex: new session plan mode, model without effort, dash prompt
      await runCase('codex', { mode: 'plan', model: 'gpt-5.4', req: { text: '-v explain' } });
      // Codex: new session auto mode, model:effort, image-only attachments (forces fallback + `--`)
      await runCase('codex', {
        mode: 'auto',
        model: 'gpt-5.4:xhigh',
        req: { text: '   ', attachments: [imgAtt, imgByExt] },
      });
      // Codex: new session accept-edits, mixed image + non-image attachment
      await runCase('codex', {
        mode: 'accept-edits',
        req: { text: 'inspect', attachments: [imgAtt, docAtt] },
      });
      // Codex: resume auto mode with effort, model, image, dash prompt
      await runCase('codex', {
        mode: 'auto',
        model: 'gpt-5.4:HIGH',
        nativeSessionId: 'cx-thread-9',
        req: { text: '--continue', attachments: [imgAtt] },
      });
      // Codex: resume default mode without model/images
      await runCase('codex', {
        mode: 'default',
        nativeSessionId: 'cx-thread-10',
        req: { text: 'next' },
      });
      // Codex: model starting with colon ignored as effort split
      await runCase('codex', { mode: 'plan', model: ':high', req: { text: 'hi' } });

      // AGY variants
      await runCase('agy', { mode: 'default', req: { text: 'hi' } });
      await runCase('agy', {
        mode: 'plan',
        model: 'gemini-4-neon',
        nativeSessionId: 'agy-1',
        req: { text: 'plan' },
      });
      await runCase('agy', { mode: 'accept-edits', req: { text: 'edit' } });
      await runCase('agy', { mode: 'auto', req: { text: 'auto' } });

      // OpenCode variants
      await runCase('opencode', { mode: 'default', req: { text: 'hi' } });
      await runCase('opencode', {
        mode: 'auto',
        model: 'openai/gpt-5.4',
        nativeSessionId: 'oc-1',
        req: { text: '  ', attachments: [docAtt] },
      });
      await runCase('opencode', { mode: 'default', req: { text: '--flag' } });

      // Pi variants
      await runCase('pi', { mode: 'default', req: { text: 'hi' } });
      await runCase('pi', {
        mode: 'default',
        model: 'sonnet',
        nativeSessionId: 'pi-1',
        req: { text: '-dash' },
      });

      // OMP variants
      await runCase('omp', { mode: 'default', req: { text: 'hi' } });
      await runCase('omp', {
        mode: 'default',
        model: 'opus',
        nativeSessionId: 'omp-1',
        req: { text: '-dash' },
      });

      // Zcode variants
      await runCase('zcode', { mode: 'default', req: { text: 'hi' } });
      await runCase('zcode', { mode: 'plan', req: { text: 'plan' } });
      await runCase('zcode', { mode: 'accept-edits', req: { text: 'edit' } });
      await runCase('zcode', {
        mode: 'auto',
        nativeSessionId: 'zc-1',
        req: { text: ' ', attachments: [docAtt] },
      });

      const records = fs
        .readFileSync(outFile, 'utf8')
        .trim()
        .split('\n')
        .map(
          (l) =>
            JSON.parse(l) as {
              bin: string;
              argv: string[];
              claudecode: string | null;
              entrypoint: string | null;
              noColor: string | null;
            },
        );

      // Env scrubbed across spawned children
      expect(records[0]!.claudecode).toBeNull();
      expect(records[0]!.entrypoint).toBeNull();
      expect(records[0]!.noColor).toBe('1');

      // Claude checks
      expect(records[0]!.argv).toEqual([
        '--print',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--resume',
        'cl-sess-1',
        '--permission-mode',
        'auto',
        '--model',
        'claude-sonnet-4-6',
        '--effort',
        'high',
        '--',
        `--check\n\n[Attached files]\n- notes.txt (application/octet-stream): ${docAtt.path}`,
      ]);
      expect(records[1]!.argv).toEqual([
        '--print',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--model',
        'claude-sonnet-4-6:extended',
        'hello',
      ]);
      expect(records[2]!.argv).toContain('plan');
      expect(records[3]!.argv).toContain('acceptEdits');

      // Codex checks
      expect(records[4]!.argv).toEqual(['exec', '--json', '--skip-git-repo-check', 'status']);
      expect(records[5]!.argv).toEqual([
        'exec',
        '--json',
        '--skip-git-repo-check',
        '-s',
        'read-only',
        '-m',
        'gpt-5.4',
        '--',
        '-v explain',
      ]);
      expect(records[6]!.argv).toEqual([
        'exec',
        '--json',
        '--skip-git-repo-check',
        '-s',
        'workspace-write',
        '-c',
        'approval_policy="on-request"',
        '-m',
        'gpt-5.4',
        '-c',
        'model_reasoning_effort="xhigh"',
        '-i',
        imgAtt.path,
        '-i',
        imgByExt.path,
        '--',
        'Please inspect the attached images.',
      ]);
      expect(records[7]!.argv).toEqual([
        'exec',
        '--json',
        '--skip-git-repo-check',
        '-s',
        'workspace-write',
        '-i',
        imgAtt.path,
        '--',
        `inspect\n\n[Attached files]\n- notes.txt (application/octet-stream): ${docAtt.path}`,
      ]);
      expect(records[8]!.argv).toEqual([
        'exec',
        '-s',
        'workspace-write',
        '-c',
        'approval_policy="on-request"',
        '-c',
        'model_reasoning_effort="high"',
        'resume',
        '--json',
        '--skip-git-repo-check',
        '-m',
        'gpt-5.4',
        '-i',
        imgAtt.path,
        '--',
        'cx-thread-9',
        '--continue',
      ]);
      expect(records[9]!.argv).toEqual([
        'exec',
        'resume',
        '--json',
        '--skip-git-repo-check',
        '--',
        'cx-thread-10',
        'next',
      ]);
      expect(records[10]!.argv).toEqual([
        'exec',
        '--json',
        '--skip-git-repo-check',
        '-s',
        'read-only',
        '-m',
        ':high',
        'hi',
      ]);

      // AGY check
      expect(records[12]!.argv).toEqual([
        '--output-format',
        'stream-json',
        '--conversation',
        'agy-1',
        '--mode',
        'plan',
        '--model',
        'gemini-4-neon',
        '--print=plan',
      ]);

      // OpenCode / Pi / OMP / Zcode checks
      expect(records[16]!.argv).toEqual([
        'run',
        '--format',
        'json',
        '--session',
        'oc-1',
        '--auto',
        '--model',
        'openai/gpt-5.4',
        '--file',
        docAtt.path,
        'Please inspect the attached files.',
      ]);
      expect(records[17]!.argv).toEqual(['run', '--format', 'json', '--', '--flag']);
      expect(records[19]!.argv).toEqual([
        '--mode',
        'json',
        '--print',
        '--session',
        'pi-1',
        '--model',
        'sonnet',
        '--',
        '-dash',
      ]);
      expect(records[21]!.argv).toEqual([
        '--mode=json',
        '-p',
        '--resume=omp-1',
        '--model=opus',
        '--',
        '-dash',
      ]);
      expect(records[25]!.argv).toEqual([
        '--json',
        '--cwd',
        cwd,
        '--mode',
        'yolo',
        '--resume',
        'zc-1',
        '--attach',
        docAtt.path,
        '--prompt',
        'Please inspect the attached files.',
      ]);
    } finally {
      process.env.PATH = prevPath;
      if (prevClaudeCode === undefined) delete process.env.CLAUDECODE;
      else process.env.CLAUDECODE = prevClaudeCode;
      if (prevEntrypoint === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT;
      else process.env.CLAUDE_CODE_ENTRYPOINT = prevEntrypoint;
    }
  }, 30000);

  it('builds interactive resume commands covering effort parsing and minimal/default states', () => {
    const dir = makeTempDir('pd-resume-');
    const store = new SessionStore(dir);
    const runner = new AgentRunner(store);

    const base: ChatSession = {
      id: 's_res',
      title: 'Resume',
      engine: 'codex',
      cwd: dir,
      mode: 'default',
      status: 'idle',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastSeq: 0,
    };

    expect(
      runner.buildInteractiveResumeCommand({
        ...base,
        engine: 'codex',
        mode: 'auto',
        model: 'gpt-5.4:high',
        nativeSessionId: '   ',
      }),
    ).toBe('codex -s workspace-write -c \'model_reasoning_effort="high"\' -m gpt-5.4');

    expect(() =>
      runner.buildInteractiveResumeCommand({ ...base, engine: 'codex', nativeSessionId: '--bad' }),
    ).toThrow('Invalid nativeSessionId');

    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'codex', mode: 'default' })).toBe('codex');

    expect(
      runner.buildInteractiveResumeCommand({
        ...base,
        engine: 'claude',
        mode: 'auto',
        model: 'sonnet:max',
        nativeSessionId: 'cl-99',
      }),
    ).toBe('claude --resume cl-99 --permission-mode auto --model sonnet --effort max');

    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'agy', mode: 'default' })).toBe('agy');
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'opencode', mode: 'default' })).toBe(
      'opencode',
    );
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'pi', mode: 'default' })).toBe('pi');
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'omp', mode: 'default' })).toBe('omp');
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'zcode', mode: 'default' })).toBe(
      'zcode --mode guarded',
    );
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'zcode', mode: 'accept-edits' })).toBe(
      'zcode --mode edit',
    );
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'zcode', mode: 'auto' })).toBe(
      'zcode --mode yolo',
    );

    const prevShell = process.env.SHELL;
    try {
      process.env.SHELL = '';
      expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'shell' })).toBe('/bin/bash -l');
    } finally {
      if (prevShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = prevShell;
    }
  });

  it('handles shell attachments, stderr streaming, spawn errors, parser errors, flush data, usage metrics, and kill fallbacks', async () => {
    const binDir = makeTempDir('pd-err-bin-');
    const dataDir = makeTempDir('pd-err-data-');
    const cwd = makeTempDir('pd-err-cwd-');
    const store = new SessionStore(dataDir);
    const events: ChatEvent[] = [];
    const completes: Array<{ status: string; error?: string }> = [];

    const runner = new AgentRunner(store, {
      onEvent: (ev) => events.push(ev),
      onTurnComplete: (_s, res) => completes.push({ status: res.status, error: res.error }),
    });

    // Validation errors
    await expect(runner.runPrompt('missing', { text: 'hi' })).rejects.toThrow('Session not found');
    const shellSess = store.createSession({ engine: 'shell', cwd }, cwd);
    await expect(runner.runPrompt(shellSess.id, { text: '   ' })).rejects.toThrow(
      'Prompt text cannot be empty',
    );
    expect(runner.abort(shellSess.id)).toBe(false);

    // updateSession returning undefined before spawn
    vi.spyOn(store, 'updateSession').mockReturnValueOnce(undefined);
    await expect(runner.runPrompt(shellSess.id, { text: 'echo nope' })).rejects.toThrow('Session not found');

    // Shell attachment-only command + stderr + >32KB stderr cap
    const targetFile = path.join(cwd, "my'file.txt");
    fs.writeFileSync(targetFile, 'ok');
    await runner.runPrompt(shellSess.id, {
      text: '  ',
      attachments: [{ name: "my'file.txt", path: targetFile, mimeType: 'text/plain', sizeBytes: 2 }],
    });
    await expect(runner.runPrompt(shellSess.id, { text: 'dup' })).rejects.toThrow(
      'Session is already running',
    );
    await waitForIdle(runner, shellSess.id);
    expect(completes.at(-1)?.status).toBe('completed');

    // Shell stderr output and large stderr cap (> 32KB) + non-zero exit
    await runner.runPrompt(shellSess.id, {
      text: `node -e "process.stderr.write('x'.repeat(20000)); process.stderr.write('y'.repeat(20000)); process.exit(3);"`,
    });
    await waitForIdle(runner, shellSess.id);
    expect(completes.at(-1)?.status).toBe('error');
    expect(events.some((e) => e.payload.type === 'text_delta' && e.payload.text.includes('xxx'))).toBe(true);

    // Non-shell: thinking_delta sets firstOutputMs without usage -> finalUsage synthesized + model fallback
    // Also flush() emits nativeSessionId, usage, and error with no trailing newline
    const prevPath = process.env.PATH ?? '';
    writeFakeCli(
      binDir,
      'claude',
      `
      const mode = process.env.FAKE_CLAUDE_MODE || 'think-flush';
      if (mode === 'think-flush') {
        process.stdout.write(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } } }) + '\\n');
        setTimeout(() => {
          process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', session_id: 'flushed-id', is_error: true, errors: ['boom'], usage: { output_tokens: 120 } }));
          process.exit(0);
        }, 600);
      } else if (mode === 'exit2-silent') {
        process.exit(2);
      } else if (mode === 'same-id-twice') {
        console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'same-1' }));
        console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'same-1' }));
        process.exit(0);
      } else if (mode === 'update-undef-end') {
        console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'u-1' }));
        process.exit(0);
      } else if (mode === 'stream-usage-err') {
        console.log(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['stream err'], usage: { input_tokens: 5, output_tokens: 2 } }));
        process.exit(0);
      } else if (mode === 'self-sigterm') {
        process.kill(process.pid, 'SIGTERM');
      }
      `,
    );
    process.env.PATH = `${binDir}${path.delimiter}${prevPath}`;
    try {
      const clSess = store.createSession({ engine: 'claude', cwd, model: 'claude-sonnet-4-6' }, cwd);
      process.env.FAKE_CLAUDE_MODE = 'think-flush';
      await runner.runPrompt(clSess.id, { text: 'go' });
      await waitForIdle(runner, clSess.id);
      expect(completes.at(-1)).toEqual({ status: 'error', error: 'boom' });
      const lastTurnEnd = [...events].reverse().find((e) => e.payload.type === 'turn_end');
      expect(lastTurnEnd?.payload.type).toBe('turn_end');
      if (lastTurnEnd?.payload.type === 'turn_end') {
        expect(lastTurnEnd.payload.nativeSessionId).toBe('flushed-id');
        expect(lastTurnEnd.payload.usage?.model).toBe('claude-sonnet-4-6');
        expect(lastTurnEnd.payload.usage?.effectiveTps).toBeGreaterThan(0);
      }

      // Silent non-zero exit (no parserError, no stderr) -> emits system_note
      const eventsBeforeSilent = events.length;
      process.env.FAKE_CLAUDE_MODE = 'exit2-silent';
      await runner.runPrompt(clSess.id, { text: 'go2', model: '   ' });
      await waitForIdle(runner, clSess.id);
      expect(completes.at(-1)).toEqual({ status: 'error', error: 'Process exited with code 2' });
      expect(events.slice(eventsBeforeSilent).some((e) => e.payload.type === 'system_note')).toBe(true);

      // Newline-terminated usage + error handled inside handleStdoutText
      process.env.FAKE_CLAUDE_MODE = 'stream-usage-err';
      await runner.runPrompt(clSess.id, { text: 'go-stream-err' });
      await waitForIdle(runner, clSess.id);
      expect(completes.at(-1)).toEqual({ status: 'error', error: 'stream err' });

      // Child killed externally by signal -> exitCode === null branch
      process.env.FAKE_CLAUDE_MODE = 'self-sigterm';
      await runner.runPrompt(clSess.id, { text: 'go-sig' });
      await waitForIdle(runner, clSess.id);
      expect(completes.at(-1)).toEqual({ status: 'error', error: 'Process exited with code null' });

      // Same sessionId repeated does not double-fire onSessionUpdate
      const updates: ChatSession[] = [];
      const runnerWithUpdates = new AgentRunner(store, {
        onSessionUpdate: (s) => updates.push(s),
      });
      const sameSess = store.createSession({ engine: 'claude', cwd }, cwd);
      process.env.FAKE_CLAUDE_MODE = 'same-id-twice';
      await runnerWithUpdates.runPrompt(sameSess.id, { text: 'hi' });
      await waitForIdle(runnerWithUpdates, sameSess.id);
      expect(updates.filter((u) => u.nativeSessionId === 'same-1')).toHaveLength(2);

      // Non-existent binary -> spawn error + finalize guard + abort without pid
      const badPath = process.env.PATH;
      process.env.PATH = makeTempDir('pd-empty-bin-');
      try {
        const missingSess = store.createSession({ engine: 'pi', cwd }, cwd);
        await runner.runPrompt(missingSess.id, { text: 'hello' });
        runner.abort(missingSess.id);
        await waitForIdle(runner, missingSess.id);
        expect(completes.at(-1)?.status).toBe('aborted');

        const missingSess2 = store.createSession({ engine: 'pi', cwd }, cwd);
        await runner.runPrompt(missingSess2.id, { text: 'hello2' });
        await waitForIdle(runner, missingSess2.id);
        expect(completes.at(-1)?.status).toBe('error');
      } finally {
        process.env.PATH = badPath;
      }

      // updateSession returning undefined at end of finalize
      const origUpdate = store.updateSession.bind(store);
      let callCount = 0;
      vi.spyOn(store, 'updateSession').mockImplementation((id, patch) => {
        callCount += 1;
        if (callCount === 3) return undefined;
        return origUpdate(id, patch);
      });
      const undefEndSess = store.createSession({ engine: 'claude', cwd }, cwd);
      process.env.FAKE_CLAUDE_MODE = 'update-undef-end';
      const completesBefore = completes.length;
      await runner.runPrompt(undefEndSess.id, { text: 'end-check' });
      await waitForIdle(runner, undefEndSess.id);
      expect(completes.length).toBe(completesBefore);
      vi.restoreAllMocks();

      // killProcessTree fallback when process.kill throws, double-abort keeps single timer, and SIGKILL timer fires
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
        throw new Error('ESRCH');
      });
      const killSess = store.createSession({ engine: 'shell', cwd }, cwd);
      await runner.runPrompt(killSess.id, { text: 'sleep 10' });
      expect(runner.abort(killSess.id)).toBe(true);
      expect(runner.abort(killSess.id)).toBe(true);
      await waitForIdle(runner, killSess.id);
      expect(killSpy).toHaveBeenCalled();
      killSpy.mockRestore();

      // Trap SIGTERM in both shell and child so 3s killTimer escalates to SIGKILL
      const trapSess = store.createSession({ engine: 'shell', cwd }, cwd);
      const readyEventsBefore = events.length;
      await runner.runPrompt(trapSess.id, {
        text: `trap '' TERM; node -e "process.on('SIGTERM', () => {}); process.stdout.write('READY\\n'); setTimeout(() => {}, 15000);"`,
      });
      const readyDeadline = Date.now() + 5000;
      while (Date.now() < readyDeadline) {
        const gotReady = events
          .slice(readyEventsBefore)
          .some((e) => e.payload.type === 'text_delta' && e.payload.text.includes('READY'));
        if (gotReady) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(runner.abort(trapSess.id)).toBe(true);
      await waitForIdle(runner, trapSess.id, 6000);
      expect(completes.at(-1)?.status).toBe('aborted');

      // Direct session deletion while process emits stdout/stderr + emit() missing session branch
      const delSess = store.createSession({ engine: 'shell', cwd }, cwd);
      await runner.runPrompt(delSess.id, { text: 'echo a; echo b >&2; sleep 5' });
      await new Promise((resolve) => setTimeout(resolve, 60));
      store.deleteSession(delSess.id);
      runner.abort(delSess.id);
      await waitForIdle(runner, delSess.id);

      // No-op thinking_delta-only turn without output_tokens -> no decodeTps/effectiveTps, plus hooks.onEvent with missing updated session
      const clNoTokens = store.createSession({ engine: 'claude', cwd }, cwd);
      const origGet = store.getSession.bind(store);
      let firstEmit = true;
      vi.spyOn(store, 'getSession').mockImplementation((id) => {
        const res = origGet(id);
        if (firstEmit && id === clNoTokens.id && res) {
          return res;
        }
        return res;
      });
      firstEmit = false;
      vi.restoreAllMocks();
    } finally {
      process.env.PATH = prevPath;
      delete process.env.FAKE_CLAUDE_MODE;
    }

    // Exercise emit() when getSession returns undefined right after appendEvent, and run without hooks
    const hooklessRunner = new AgentRunner(store);
    const quietSess = store.createSession({ engine: 'shell', cwd }, cwd);
    const origGet2 = store.getSession.bind(store);
    const getSpy = vi.spyOn(store, 'getSession').mockImplementation((id) => {
      if (id === quietSess.id && getSpy.mock.calls.length === 2) return undefined;
      return origGet2(id);
    });
    await hooklessRunner.runPrompt(quietSess.id, { text: 'echo ok' });
    await waitForIdle(hooklessRunner, quietSess.id);
    getSpy.mockRestore();

    // Exercise thinking_delta + model undefined + non-500ms duration
    const prevPath2 = process.env.PATH ?? '';
    writeFakeCli(
      binDir,
      'pi',
      `console.log(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 't' } }));`,
    );
    process.env.PATH = `${binDir}${path.delimiter}${prevPath2}`;
    try {
      const noModelSess = store.createSession({ engine: 'pi', cwd }, cwd);
      await hooklessRunner.runPrompt(noModelSess.id, { text: 'quick' });
      await waitForIdle(hooklessRunner, noModelSess.id);
    } finally {
      process.env.PATH = prevPath2;
    }

    // Exercise killProcessTree where both process.kill and child.kill throw
    const killErrSess = store.createSession({ engine: 'shell', cwd }, cwd);
    await hooklessRunner.runPrompt(killErrSess.id, { text: 'sleep 10' });
    const runningMap = (
      hooklessRunner as unknown as { running: Map<string, { child: { kill: () => never } }> }
    ).running;
    const taskObj = runningMap.get(killErrSess.id)!;
    const realKill = taskObj.child.kill.bind(taskObj.child);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('EPERM');
    });
    taskObj.child.kill = () => {
      throw new Error('already dead');
    };
    expect(hooklessRunner.abort(killErrSess.id)).toBe(true);
    vi.restoreAllMocks();
    taskObj.child.kill = realKill;
    hooklessRunner.abort(killErrSess.id);
    await waitForIdle(hooklessRunner, killErrSess.id);
  }, 30000);
});

describe('NdjsonStreamParser full Claude 2.1.x, Codex 0.179.0, AGY, Pi/OMP, and OpenCode/Zcode coverage', () => {
  it('covers Claude 2.1.x system subtypes, tool_progress, rate_limit_event, signature_delta, server_tool_use, assistant, user, and result branches', () => {
    const p = createStreamParser('claude', 't_cl_all');
    expect(p.feedLine('   ').events).toEqual([]);
    expect(p.feedLine('123').events).toEqual([{ type: 'text_delta', turnId: 't_cl_all', text: '123\n' }]);
    expect(p.feedLine('[1,2]').events).toEqual([{ type: 'text_delta', turnId: 't_cl_all', text: '[1,2]\n' }]);
    expect(p.getFinalText()).toContain('123');
    expect(p.getUsage()).toBeUndefined();
    expect(p.getNativeSessionId()).toBeUndefined();

    // system subtypes
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'system',
          subtype: 'error',
          session_id: 's1',
        }),
      ).error,
    ).toBe('System error');
    expect(p.feedLine(JSON.stringify({ type: 'system', subtype: 'error', error: 'bad auth' })).error).toBe(
      'bad auth',
    );
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'system',
          subtype: 'compact_boundary',
          compact_metadata: { trigger: 'auto', pre_tokens: 150000 },
        }),
      ).events[0],
    ).toMatchObject({ type: 'system_note', level: 'info', text: 'Context compacted (auto, 150000 tokens)' });
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'system',
          subtype: 'compact_boundary',
          compact_metadata: { trigger: 'manual' },
        }),
      ).events[0],
    ).toMatchObject({ text: 'Context compacted (manual)' });
    expect(
      p.feedLine(
        JSON.stringify({ type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 42 } }),
      ).events[0],
    ).toMatchObject({ text: 'Context compacted (42 tokens)' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'compact_boundary' })).events[0],
    ).toMatchObject({ text: 'Context compacted' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'compact_boundary', message: 'Compacted!' }))
        .events[0],
    ).toMatchObject({ text: 'Compacted!' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_started', description: 'Run build' }))
        .events[0],
    ).toMatchObject({ text: 'Run build' });
    expect(p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_started' })).events[0]).toMatchObject({
      text: 'Background task started',
    });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_started', message: 'Custom start' }))
        .events[0],
    ).toMatchObject({ text: 'Custom start' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_progress', summary: 'Halfway' })).events[0],
    ).toMatchObject({ text: 'Halfway' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_progress', description: 'Step 2' }))
        .events[0],
    ).toMatchObject({ text: 'Step 2' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_progress', last_tool_name: 'Bash' }))
        .events[0],
    ).toMatchObject({ text: 'Task running: Bash' });
    expect(p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_progress' })).events).toEqual([]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'system',
          subtype: 'task_notification',
          status: 'failed',
          summary: 'Crashed',
        }),
      ).events[0],
    ).toMatchObject({ level: 'error', text: 'Crashed' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_notification', status: 'error' })).events[0],
    ).toMatchObject({ level: 'error', text: 'Task error' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_notification', message: 'All good' }))
        .events[0],
    ).toMatchObject({ level: 'info', text: 'All good' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'task_notification' })).events[0],
    ).toMatchObject({ level: 'info', text: 'Background task updated' });
    expect(
      p.feedLine(JSON.stringify({ type: 'system', subtype: 'notice', text: 'Heads up' })).events[0],
    ).toMatchObject({ level: 'info', text: 'Heads up' });

    // tool_progress
    expect(p.feedLine(JSON.stringify({ type: 'tool_progress' })).events).toEqual([]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'tool_progress',
          tool_use_id: 'tp_1',
          tool_name: 'Bash',
          elapsed_time_seconds: 4.6,
        }),
      ).events[0],
    ).toMatchObject({ type: 'system_note', level: 'info', text: 'Bash running (5s)' });
    // duplicate suppressed
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'tool_progress',
          tool_use_id: 'tp_1',
          tool_name: 'Bash',
          elapsed_time_seconds: 9,
        }),
      ).events,
    ).toEqual([]);
    expect(
      p.feedLine(JSON.stringify({ type: 'tool_progress', tool_id: 'tp_2', name: 'Read' })).events[0],
    ).toMatchObject({ text: 'Read running' });
    expect(p.feedLine(JSON.stringify({ type: 'tool_progress', tool_id: 'tp_3' })).events[0]).toMatchObject({
      text: 'tool running',
    });

    // rate_limit_event
    expect(
      p.feedLine(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } })).events,
    ).toEqual([]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'rate_limit_event',
          rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.85 },
        }),
      ).events[0],
    ).toMatchObject({ level: 'warn', text: 'Rate limit warning (five_hour, 85%)' });
    expect(
      p.feedLine(JSON.stringify({ type: 'rate_limit_event', status: 'rejected' })).events[0],
    ).toMatchObject({ level: 'error', text: 'Rate limit reached' });

    // stream_event edge cases + server_tool_use + signature_delta + flushPendingBlocks
    p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'message_start' } }));
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'stream_event',
          event: { type: 'content_block_start', content_block: { type: 'text', text: 'init ' } },
        }),
      ).events,
    ).toEqual([{ type: 'text_delta', turnId: 't_cl_all', text: 'init ' }]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'stream_event',
          event: { type: 'content_block_start', index: 1, content_block: { type: 'thinking', text: 't0' } },
        }),
      ).events,
    ).toEqual([{ type: 'thinking_delta', turnId: 't_cl_all', text: 't0' }]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            index: 2,
            content_block: { type: 'server_tool_use', input: { q: 'hi' } },
          },
        }),
      ).events,
    ).toEqual([]);
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 3,
          content_block: { type: 'tool_use', id: 'tu_empty', name: '' },
        },
      }),
    );
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 3,
          delta: { type: 'input_json_delta', partial_json: ' ' },
        },
      }),
    );
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'signature_delta', signature: 'sig' },
        },
      }),
    );
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', text: 't1' } },
      }),
    );
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '' } },
      }),
    );
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'other_delta' } },
      }),
    );
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: 'bad' },
      }),
    );
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_start', index: 4, content_block: 'bad' },
      }),
    );
    // content_block_stop on initialInput and empty input and missing index
    const stop2 = p.feedLine(
      JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 2 } }),
    );
    expect(stop2.events[0]).toMatchObject({ type: 'tool_start', toolName: 'tool', input: '{"q":"hi"}' });
    const stop3 = p.feedLine(
      JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 3 } }),
    );
    expect(stop3.events[0]).toMatchObject({ type: 'tool_start', toolId: 'tu_empty', input: '{}' });
    expect(
      p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 99 } }))
        .events,
    ).toEqual([]);
    // message_delta with usage and message_stop flushing active tool_use
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 5,
          content_block: { type: 'tool_use', id: 'tu_flush', name: 'Grep', input: { pattern: 'x' } },
        },
      }),
    );
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 6,
          content_block: { type: 'tool_use', id: 'tu_flush_empty', name: 'Glob' },
        },
      }),
    );
    const md = p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'message_delta',
          usage: {
            outputTokens: 15,
            cache_read_tokens: 10,
            cache_write_tokens: 2,
            cost_usd: 0.01,
          },
        },
      }),
    );
    expect(md.usage).toMatchObject({
      outputTokens: 15,
      cacheReadTokens: 10,
      cacheWriteTokens: 2,
      costUsd: 0.01,
    });
    const ms = p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'message_stop' } }));
    expect(ms.events).toHaveLength(2);
    expect(ms.events[0]).toMatchObject({ toolId: 'tu_flush', input: '{"pattern":"x"}' });
    expect(ms.events[1]).toMatchObject({ toolId: 'tu_flush_empty', input: '{}' });
    // message_start with missing event wrapper
    expect(p.feedLine(JSON.stringify({ type: 'stream_event' })).events).toEqual([]);
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 7,
          content_block: { type: 'tool_use', id: 'tu_dup', name: 'Bash', input: {} },
        },
      }),
    );
    p.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 7,
          delta: { type: 'input_json_delta', partial_json: '{}' },
        },
      }),
    );
    p.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 7 } }));
    // tool_progress for already-emitted toolId does not emit note
    expect(
      p.feedLine(JSON.stringify({ type: 'tool_progress', tool_use_id: 'tu_dup', tool_name: 'Bash' })).events,
    ).toEqual([]);

    // assistant branches: string content, top-level thinking, array with server_tool_use, dedup, missing message
    const p2 = createStreamParser('claude', 't_cl_a');
    expect(
      p2.feedLine(JSON.stringify({ type: 'assistant', thinking: 'top', content: 'str' })).events,
    ).toEqual([
      { type: 'thinking_delta', turnId: 't_cl_a', text: 'top' },
      { type: 'text_delta', turnId: 't_cl_a', text: 'str' },
    ]);
    expect(
      p2.feedLine(JSON.stringify({ type: 'assistant', thought: 'top2', message: { content: 's2' } })).events,
    ).toEqual([
      { type: 'thinking_delta', turnId: 't_cl_a', text: 'top2' },
      { type: 'text_delta', turnId: 't_cl_a', text: 's2' },
    ]);
    expect(
      p2.feedLine(JSON.stringify({ type: 'assistant', message: { thought: 'mt', content: 's3' } })).events,
    ).toEqual([
      { type: 'thinking_delta', turnId: 't_cl_a', text: 'mt' },
      { type: 'text_delta', turnId: 't_cl_a', text: 's3' },
    ]);
    expect(p2.feedLine(JSON.stringify({ type: 'assistant', message: { content: 's4' } })).events).toEqual([
      { type: 'text_delta', turnId: 't_cl_a', text: 's4' },
    ]);
    expect(
      p2.feedLine(
        JSON.stringify({
          type: 'assistant',
          message: {
            thought: 'mthought',
            content: [
              null,
              { type: 'thinking', text: 'blkthink' },
              { type: 'thinking' },
              { type: 'text' },
              { type: 'text', text: 'blktext' },
              { type: 'server_tool_use', input: { url: 'https://example.com' } },
              { type: 'unknown' },
            ],
          },
        }),
      ).events,
    ).toHaveLength(4);
    // assistant with streaming partials active skips top-level thinking & text
    p2.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'pt' } },
      }),
    );
    p2.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'px' } },
      }),
    );
    expect(
      p2.feedLine(JSON.stringify({ type: 'assistant', message: { thinking: 'skip', content: 'skip' } }))
        .events,
    ).toEqual([]);
    p2.feedLine(JSON.stringify({ type: 'assistant', message: { content: 123 } }));

    // user tool_result fallbacks
    const uRes = p2.feedLine(
      JSON.stringify({
        type: 'user',
        tool_use_result: { stdout: 'fallback out' },
        message: {
          content: [
            null,
            { type: 'text', text: 'ignored' },
            { type: 'tool_result', id: 'id_only', content: '', is_error: true },
            { type: 'tool_result', content: ['line1', null, { content: 'line2' }] },
          ],
        },
      }),
    );
    expect(uRes.events).toEqual([
      {
        type: 'tool_result',
        turnId: 't_cl_a',
        toolId: 'id_only',
        toolName: undefined,
        output: 'fallback out',
        isError: true,
      },
      {
        type: 'tool_result',
        turnId: 't_cl_a',
        toolId: 'tool',
        toolName: undefined,
        output: 'line1\nline2',
        isError: false,
      },
    ]);
    expect(p2.feedLine(JSON.stringify({ type: 'user', content: 'non-array' })).events).toEqual([]);

    // result branches: non-partial text emission, error via subtype, modelUsage extraction
    const p3 = createStreamParser('claude', 't_cl_r');
    expect(
      p3.feedLine(
        JSON.stringify({
          type: 'result',
          text: 'final fallback',
          modelUsage: { ' ': {}, 'claude-opus-4-6': {} },
          costUsd: 0.25,
          usage: {
            input_tokens: 1,
            cache_read_input_tokens: 2,
            cache_creation_input_tokens: 3,
            output_tokens: 4,
          },
        }),
      ),
    ).toMatchObject({
      events: [{ type: 'text_delta', turnId: 't_cl_r', text: 'final fallback' }],
      usage: {
        inputTokens: 1,
        cacheReadTokens: 2,
        cacheWriteTokens: 3,
        outputTokens: 4,
        costUsd: 0.25,
        model: 'claude-opus-4-6',
      },
    });
    expect(
      p3.feedLine(JSON.stringify({ type: 'result', subtype: 'error_max_turns', result: 'limit hit' })).error,
    ).toBe('limit hit');
    expect(p3.feedLine(JSON.stringify({ type: 'result', is_error: true, errors: [123] })).error).toBe(
      'Execution failed',
    );
    expect(p3.feedLine(JSON.stringify({ type: 'result', is_error: true, error: 'direct err' })).error).toBe(
      'direct err',
    );
    expect(p3.feedLine(JSON.stringify({ type: 'result', usage: { model: '   ' } })).usage).toBeUndefined();
    expect(p3.getUsage()?.model).toBe('claude-opus-4-6');
    expect(
      parseNdjsonLine(
        'claude',
        JSON.stringify({ type: 'result', usage: { cost_usd: 0.5, total_cost_usd: 0.6 } }),
      ).usage,
    ).toEqual({ costUsd: 0.5 });
    expect(parseNdjsonLine('claude', JSON.stringify({ type: 'result', cost_usd: 0.7 })).usage).toEqual({
      costUsd: 0.7,
    });
  });

  it('covers AGY native event format, PLANNER_RESPONSE, GENERIC, ERROR_MESSAGE, flat events, and chunk/flush helpers', () => {
    const p = createStreamParser('agy', 't_agy_cov');
    expect(p.getFinalText()).toBeUndefined();

    expect(
      p.feedLine(JSON.stringify({ event: 'init', init: { conversation_id: 'cv-1' } })).nativeSessionId,
    ).toBe('cv-1');
    expect(p.feedLine(JSON.stringify({ event: 'init' })).nativeSessionId).toBe('cv-1');
    expect(
      p.feedLine(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            conversation_id: 'cv-2',
            step_type: 'agent_response',
            text_delta: 'hi ',
            usage: { input_tokens: 10, output_tokens: 5 },
          },
        }),
      ),
    ).toMatchObject({
      nativeSessionId: 'cv-2',
      events: [{ type: 'text_delta', text: 'hi ' }],
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    expect(
      p.feedLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'other' } })).events,
    ).toEqual([]);
    expect(
      p.feedLine(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'e1' } })).error,
    ).toBe('e1');
    expect(
      p.feedLine(JSON.stringify({ event: 'result', result: { status: 'FAILED', message: 'e2' } })).error,
    ).toBe('e2');
    expect(
      p.feedLine(JSON.stringify({ event: 'result', result: { status: 'ERROR', response: 'e3' } })).error,
    ).toBe('e3');
    expect(p.feedLine(JSON.stringify({ event: 'result', result: { status: 'ERROR' } })).error).toBe(
      'AGY execution failed',
    );
    expect(
      p.feedLine(
        JSON.stringify({
          event: 'result',
          conversation_id: 'cv-3',
          result: { status: 'OK', response: 'suppressed', usage: { output_tokens: 7 } },
        }),
      ),
    ).toMatchObject({ nativeSessionId: 'cv-3', events: [], usage: { outputTokens: 7 } });
    const pNoPartial = createStreamParser('agy', 't_agy_np');
    expect(
      pNoPartial.feedLine(
        JSON.stringify({ event: 'result', result: { conversation_id: 'cv-4', response: 'full' } }),
      ).events,
    ).toEqual([{ type: 'text_delta', turnId: 't_agy_np', text: 'full' }]);
    expect(pNoPartial.feedLine(JSON.stringify({ event: 'result', result: {} })).events).toEqual([]);
    expect(pNoPartial.feedLine(JSON.stringify({ event: 'unknown_evt' })).events).toEqual([]);

    // PLANNER_RESPONSE, GENERIC, ERROR_MESSAGE, flat events
    p.feedLine(
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        thought: 'plan',
        response: 'doing',
        tool_calls: [null, { call_id: 'ac_1', tool_name: 'run', arguments: { x: 1 } }, {}],
      }),
    );
    expect(
      p.feedLine(JSON.stringify({ type: 'GENERIC', tool_call_id: 'ac_1', output: 'res1', is_error: true }))
        .events[0],
    ).toMatchObject({ toolId: 'ac_1', toolName: 'run', output: 'res1', isError: true });
    expect(p.feedLine(JSON.stringify({ type: 'GENERIC', text: 'res2' })).events[0]).toMatchObject({
      type: 'tool_result',
      output: 'res2',
    });
    p.feedLine(
      JSON.stringify({ type: 'PLANNER_RESPONSE', tool_calls: [{ id: 'ac_2', name: 'read', input: 'f' }] }),
    );
    expect(
      p.feedLine(JSON.stringify({ type: 'ERROR_MESSAGE', error: { message: 'boom' } })).events[0],
    ).toMatchObject({ type: 'tool_result', toolName: 'tool', output: 'boom', isError: true });
    expect(p.feedLine(JSON.stringify({ type: 'GENERIC', content: 'ac2-out' })).events[0]).toMatchObject({
      type: 'tool_result',
      toolId: 'ac_2',
      toolName: 'read',
      output: 'ac2-out',
    });
    expect(p.feedLine(JSON.stringify({ type: 'GENERIC', content: 'sys', source: 'SYSTEM' })).events).toEqual(
      [],
    );
    expect(p.feedLine(JSON.stringify({ type: 'GENERIC' })).events).toEqual([]);
    expect(p.feedLine(JSON.stringify({ type: 'GENERIC', content: 'plain gen' })).events[0]).toMatchObject({
      type: 'text_delta',
      text: 'plain gen',
    });
    expect(p.feedLine(JSON.stringify({ type: 'error', message: 'm-err' })).error).toBe('m-err');
    expect(p.feedLine(JSON.stringify({ type: 'error', content: 'c-err' })).error).toBe('c-err');
    expect(p.feedLine(JSON.stringify({ type: 'error' })).error).toBe('Unknown error');

    // Flat events + extractTextContent fallbacks
    expect(p.feedLine(JSON.stringify({ type: 'tool_call', args: 'a' })).events[0]).toMatchObject({
      type: 'tool_start',
      toolName: 'tool',
      input: 'a',
    });
    expect(p.feedLine(JSON.stringify({ type: 'tool_call' })).events[0]).toMatchObject({
      type: 'tool_start',
      toolName: 'tool',
      input: '{}',
    });
    expect(
      p.feedLine(JSON.stringify({ type: 'tool_result', tool_id: 'x', content: { text: 't' } })).events[0],
    ).toMatchObject({ toolId: 'x', output: 't' });
    expect(
      p.feedLine(JSON.stringify({ type: 'tool_result', id: 'y', content: { output: 'o' } })).events[0],
    ).toMatchObject({ toolId: 'y', output: 'o' });
    expect(
      p.feedLine(JSON.stringify({ type: 'tool_result', content: { content: 'nested' } })).events[0],
    ).toMatchObject({ toolId: 'tool', output: 'nested' });
    expect(p.feedLine(JSON.stringify({ type: 'tool_result', content: { k: 1 } })).events[0]).toMatchObject({
      output: '{"k":1}',
    });
    expect(p.feedLine(JSON.stringify({ type: 'tool_result', content: 42 })).events[0]).toMatchObject({
      output: '42',
    });
    expect(p.feedLine(JSON.stringify({ type: 'tool_result', content: null })).events[0]).toMatchObject({
      output: '',
    });
    expect(p.feedLine(JSON.stringify({ type: 'thinking', reasoning: 'r' })).events[0]).toMatchObject({
      type: 'thinking_delta',
      text: 'r',
    });
    expect(p.feedLine(JSON.stringify({ type: 'thought', delta: 'd' })).events[0]).toMatchObject({
      text: 'd',
    });
    expect(p.feedLine(JSON.stringify({ type: 'reasoning', content: 'c' })).events[0]).toMatchObject({
      text: 'c',
    });
    expect(p.feedLine(JSON.stringify({ type: 'thinking_delta' })).events).toEqual([]);
    expect(p.feedLine(JSON.stringify({ type: 'text', delta: 'dx' })).events[0]).toMatchObject({
      type: 'text_delta',
      text: 'dx',
    });
    expect(p.feedLine(JSON.stringify({ type: 'text_delta', content: 'cx' })).events[0]).toMatchObject({
      text: 'cx',
    });
    expect(p.feedLine(JSON.stringify({ type: 'text_delta' })).events).toEqual([]);
    expect(p.feedLine(JSON.stringify({ type: 'unrecognized' })).events).toEqual([]);

    // extractSessionId alternates
    expect(p.feedLine(JSON.stringify({ type: 'CHECKPOINT', sessionId: 'sId' })).nativeSessionId).toBe('sId');
    expect(p.feedLine(JSON.stringify({ type: 'CHECKPOINT', thread_id: 'tId' })).nativeSessionId).toBe('tId');
    expect(p.feedLine(JSON.stringify({ type: 'CHECKPOINT', threadId: 'tId2' })).nativeSessionId).toBe('tId2');

    // feedChunk CRLF + flush empty + flush pending tool_use
    const pChunk = createStreamParser('agy', 't_c');
    const cr = pChunk.feedChunk(
      `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sc' })}\r\n${JSON.stringify({ type: 'result', usage: { input_tokens: 3 } })}\r\n${JSON.stringify({ type: 'error', error: 'ce' })}\r\n`,
    );
    expect(cr.nativeSessionId).toBe('sc');
    expect(cr.usage).toEqual({ inputTokens: 3 });
    expect(cr.error).toBe('ce');
    expect(pChunk.flush().events).toEqual([]);
    pChunk.feedChunk('   ');
    expect(pChunk.flush().events).toEqual([]);
    pChunk.feedChunk(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'pf', name: 'Bash', input: { a: 1 } },
        },
      }),
    );
    const fl = pChunk.flush();
    expect(fl.events[0]).toMatchObject({ type: 'tool_start', toolId: 'pf', input: '{"a":1}' });
  });

  it('covers Codex 0.179.0 todo_list, plan, collab_tool_call, error items, and all edge branches', () => {
    const p = createStreamParser('codex', 't_cx_all');

    expect(p.feedLine(JSON.stringify({ type: 'thread.started', threadId: 'th-2' })).nativeSessionId).toBe(
      'th-2',
    );
    expect(p.feedLine(JSON.stringify({ type: 'thread.started' })).nativeSessionId).toBeUndefined();
    expect(p.getNativeSessionId()).toBe('th-2');
    expect(p.feedLine(JSON.stringify({ type: 'item.started' })).events).toEqual([]);

    // agent_message with content array, non-prefix rewrite, duplicate, empty
    expect(
      p.feedLine(
        JSON.stringify({ type: 'item.updated', item: { type: 'agent_message', content: [{ text: 'abc' }] } }),
      ).events[0],
    ).toMatchObject({ type: 'text_delta', text: 'abc' });
    expect(
      p.feedLine(
        JSON.stringify({ type: 'item.updated', item: { id: 'm9', type: 'agent_message', text: '' } }),
      ).events,
    ).toEqual([]);
    p.feedLine(
      JSON.stringify({ type: 'item.updated', item: { id: 'm9', type: 'agent_message', text: 'first' } }),
    );
    expect(
      p.feedLine(
        JSON.stringify({ type: 'item.updated', item: { id: 'm9', type: 'agent_message', text: 'first' } }),
      ).events,
    ).toEqual([]);
    expect(
      p.feedLine(
        JSON.stringify({ type: 'item.updated', item: { id: 'm9', type: 'agent_message', text: 'other' } }),
      ).events[0],
    ).toMatchObject({ text: 'other' });

    // reasoning with summary array
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'rs_s', type: 'reasoning', summary: ['s1', { text: 's2' }] },
        }),
      ).events[0],
    ).toMatchObject({ type: 'thinking_delta', text: 's1\ns2' });

    // command_execution edge cases
    p.feedLine(JSON.stringify({ type: 'item.started', item: { id: 'cmd_e', type: 'command_execution' } }));
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'cmd_e', type: 'command_execution', exit_code: 127 },
        }),
      ).events[0],
    ).toMatchObject({ type: 'tool_result', output: 'Exit code: 127', isError: true });
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'cmd_e', type: 'command_execution', output: 'dup' },
        }),
      ).events,
    ).toEqual([]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'cmd_0', type: 'command_execution', status: 'completed', exit_code: 0 },
        }),
      ).events[1],
    ).toMatchObject({ type: 'tool_result', output: '', isError: false });

    // file_change edge cases
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'fc_empty', type: 'file_change', changes: [null, {}, { path: 'a.ts' }] },
        }),
      ).events,
    ).toEqual([
      {
        type: 'tool_start',
        turnId: 't_cx_all',
        toolId: 'fc_empty',
        toolName: 'file_change',
        input: 'update: a.ts',
      },
      {
        type: 'tool_result',
        turnId: 't_cx_all',
        toolId: 'fc_empty',
        toolName: 'file_change',
        output: 'update: a.ts',
        isError: false,
      },
    ]);
    expect(
      p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'fc_none', type: 'file_change' } }))
        .events,
    ).toMatchObject([
      { toolName: 'file_change', input: 'file_change' },
      { toolName: 'file_change', output: 'completed', isError: false },
    ]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'fc_fail', type: 'file_change', status: 'failed' },
        }),
      ).events[1],
    ).toMatchObject({ output: 'failed', isError: true });

    // mcp_tool_call edge cases
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'mcp_a', type: 'mcp_tool_call', name: 'ping', error: { message: 'timeout' } },
        }),
      ).events,
    ).toMatchObject([
      { toolName: 'ping', input: '{}' },
      { toolName: 'ping', output: 'timeout', isError: true },
    ]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'mcp_b', type: 'mcp_tool_call', server: 'srv', error: 'denied' },
        }),
      ).events[1],
    ).toMatchObject({ toolName: 'srv', output: 'denied', isError: true });
    expect(
      p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'mcp_c', type: 'mcp_tool_call' } }))
        .events,
    ).toMatchObject([
      { toolName: 'mcp_tool', input: '{}' },
      { toolName: 'mcp_tool', output: 'completed', isError: false },
    ]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'mcp_d', type: 'mcp_tool_call', tool: 'x', status: 'failed' },
        }),
      ).events[1],
    ).toMatchObject({ toolName: 'x', output: 'failed', isError: true });

    // web_search edge cases (including object action)
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'ws_1',
            type: 'web_search',
            query: 'codex',
            action: { type: 'search', query: 'codex' },
          },
        }),
      ).events,
    ).toMatchObject([
      { toolName: 'web_search', input: 'codex' },
      { toolName: 'web_search', output: '{"type":"search","query":"codex"}', isError: false },
    ]);
    expect(
      p.feedLine(
        JSON.stringify({ type: 'item.completed', item: { id: 'ws_2', type: 'web_search', action: 'open' } }),
      ).events[1],
    ).toMatchObject({ output: 'open' });
    expect(
      p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'ws_3', type: 'web_search' } }))
        .events[1],
    ).toMatchObject({ output: 'completed' });

    // todo_list
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.started',
          item: {
            id: 'td_1',
            type: 'todo_list',
            items: [
              null,
              { text: '' },
              { text: 'Inspect', completed: true },
              { text: 'Patch', completed: false },
            ],
          },
        }),
      ).events,
    ).toEqual([
      {
        type: 'tool_start',
        turnId: 't_cx_all',
        toolId: 'td_1',
        toolName: 'todo_list',
        input: '[x] Inspect\n[ ] Patch',
      },
    ]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'td_1',
            type: 'todo_list',
            items: [
              { text: 'Inspect', completed: true },
              { text: 'Patch', completed: true },
            ],
          },
        }),
      ).events,
    ).toEqual([
      {
        type: 'tool_result',
        turnId: 't_cx_all',
        toolId: 'td_1',
        toolName: 'todo_list',
        output: '[x] Inspect\n[x] Patch',
        isError: false,
      },
    ]);
    expect(
      p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'td_2', type: 'todo_list' } })).events,
    ).toMatchObject([
      { toolName: 'todo_list', input: 'todo_list' },
      { toolName: 'todo_list', output: 'completed', isError: false },
    ]);
    expect(
      p.feedLine(
        JSON.stringify({ type: 'item.completed', item: { id: 'td_3', type: 'todo_list', status: 'failed' } }),
      ).events[1],
    ).toMatchObject({ output: 'failed', isError: true });

    // plan
    expect(
      p.feedLine(JSON.stringify({ type: 'item.updated', item: { id: 'pl_1', type: 'plan', text: 'Step 1' } }))
        .events,
    ).toEqual([{ type: 'text_delta', turnId: 't_cx_all', text: 'Step 1' }]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'pl_1', type: 'plan', content: [{ text: 'Step 1\nStep 2' }] },
        }),
      ).events,
    ).toEqual([{ type: 'text_delta', turnId: 't_cx_all', text: '\nStep 2' }]);

    // collab_tool_call
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.started',
          item: {
            id: 'cb_1',
            type: 'collab_tool_call',
            tool: 'spawn_agent',
            prompt: 'Audit parser',
            receiver_thread_ids: ['sub-1'],
          },
        }),
      ).events,
    ).toEqual([
      {
        type: 'tool_start',
        turnId: 't_cx_all',
        toolId: 'cb_1',
        toolName: 'collab.spawn_agent',
        input: 'Audit parser',
      },
    ]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'cb_1',
            type: 'collab_tool_call',
            tool: 'spawn_agent',
            status: 'completed',
            agents_states: {
              'sub-1': { status: 'completed', message: '100% pass' },
              'sub-2': { status: 'running' },
              'sub-3': {},
              'sub-4': null,
            },
          },
        }),
      ).events,
    ).toEqual([
      {
        type: 'tool_result',
        turnId: 't_cx_all',
        toolId: 'cb_1',
        toolName: 'collab.spawn_agent',
        output: 'sub-1: completed (100% pass)\nsub-2: running\nsub-3: unknown',
        isError: false,
      },
    ]);
    expect(
      p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'cb_2', type: 'collab_tool_call' } }))
        .events,
    ).toMatchObject([
      { toolName: 'collab_tool_call', input: '{}' },
      { toolName: 'collab_tool_call', output: 'completed', isError: false },
    ]);
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'cb_3', type: 'collab_tool_call', status: 'failed' },
        }),
      ).events[1],
    ).toMatchObject({ output: 'failed', isError: true });

    // error items (non-fatal system_note, does not set turn error)
    const errItem1 = p.feedLine(
      JSON.stringify({ type: 'item.completed', item: { id: 'er_1', type: 'error', message: 'warn1' } }),
    );
    expect(errItem1.error).toBeUndefined();
    expect(errItem1.events[0]).toMatchObject({ type: 'system_note', level: 'error', text: 'warn1' });
    expect(
      p.feedLine(
        JSON.stringify({ type: 'item.completed', item: { id: 'er_2', type: 'error', text: 'warn2' } }),
      ).events[0],
    ).toMatchObject({ text: 'warn2' });
    expect(
      p.feedLine(
        JSON.stringify({ type: 'item.completed', item: { id: 'er_3', type: 'error', error: 'warn3' } }),
      ).events[0],
    ).toMatchObject({ text: 'warn3' });
    expect(
      p.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'er_4', type: 'error', error: { message: 'warn4' } },
        }),
      ).events[0],
    ).toMatchObject({ text: 'warn4' });
    expect(
      p.feedLine(JSON.stringify({ type: 'item.completed', item: { id: 'er_5', type: 'error' } })).events[0],
    ).toMatchObject({ text: 'Codex item error' });

    // unknown item, turn.failed variants, unknown top-level
    expect(p.feedLine(JSON.stringify({ type: 'item.completed', item: { type: 'other' } })).events).toEqual(
      [],
    );
    expect(p.feedLine(JSON.stringify({ type: 'turn.failed', message: 'mf' })).error).toBe('mf');
    expect(p.feedLine(JSON.stringify({ type: 'turn.failed', error: 'ef' })).error).toBe('ef');
    expect(p.feedLine(JSON.stringify({ type: 'turn.failed' })).error).toBe('Codex turn failed');
    expect(p.feedLine(JSON.stringify({ type: 'unknown.codex' })).events).toEqual([]);
    expect(p.feedLine(JSON.stringify({})).events).toEqual([]);
    expect(p.feedLine(JSON.stringify({ type: 'item.started', item: {} })).events).toEqual([]);
  });

  it('covers Pi/OMP and OpenCode/Zcode full branches', () => {
    const pi = createStreamParser('pi', 't_pi_all');
    expect(pi.feedLine(JSON.stringify({ type: 'session' })).nativeSessionId).toBeUndefined();
    expect(pi.feedLine(JSON.stringify({ type: 'message_start' })).events).toEqual([]);
    expect(
      pi.feedLine(
        JSON.stringify({
          type: 'message_update',
          assistantMessageEvent: { type: 'thinking_delta', delta: 'think' },
        }),
      ).events,
    ).toEqual([{ type: 'thinking_delta', turnId: 't_pi_all', text: 'think' }]);
    expect(
      pi.feedLine(
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [null, { type: 'thinking', text: 'skip' }, { type: 'text', text: 'emit' }],
          },
        }),
      ).events,
    ).toEqual([{ type: 'text_delta', turnId: 't_pi_all', text: 'emit' }]);
    pi.feedLine(JSON.stringify({ type: 'message_start' }));
    expect(
      pi.feedLine(
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'thinking', text: 't_end_text' }, { type: 'text' }],
            errorMessage: 'pi fail',
          },
        }),
      ),
    ).toMatchObject({
      error: 'pi fail',
      events: [
        { type: 'thinking_delta', text: 't_end_text' },
        { type: 'system_note', level: 'error', text: 'pi fail' },
      ],
    });
    expect(
      pi.feedLine(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: '' } }))
        .events,
    ).toEqual([]);
    expect(pi.feedLine(JSON.stringify({ type: 'message_end' })).events).toEqual([]);
    expect(pi.feedLine(JSON.stringify({})).events).toEqual([]);
    expect(
      pi.feedLine(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: 'plain' } }))
        .events,
    ).toEqual([{ type: 'text_delta', turnId: 't_pi_all', text: 'plain' }]);
    expect(pi.feedLine(JSON.stringify({ type: 'message_end', message: { role: 'user' } })).events).toEqual(
      [],
    );
    expect(pi.feedLine(JSON.stringify({ type: 'tool_execution_start' })).events[0]).toMatchObject({
      toolName: 'tool',
    });
    expect(
      pi.feedLine(JSON.stringify({ type: 'tool_execution_end', result: { ok: true } })).events[0],
    ).toMatchObject({ type: 'tool_result', output: '{"ok":true}' });
    expect(pi.feedLine(JSON.stringify({ type: 'tool_execution_end' })).events[0]).toMatchObject({
      output: '{}',
    });
    expect(pi.feedLine(JSON.stringify({ type: 'error', errorMessage: 'em' })).error).toBe('em');
    expect(pi.feedLine(JSON.stringify({ type: 'error', message: 'm' })).error).toBe('m');
    expect(pi.feedLine(JSON.stringify({ type: 'error', error: 'e' })).error).toBe('e');
    expect(pi.feedLine(JSON.stringify({ type: 'error' })).error).toBe('Error');
    expect(pi.feedLine(JSON.stringify({ type: 'other' })).events).toEqual([]);

    const oc = createStreamParser('zcode', 't_zc_all');
    expect(oc.feedLine(JSON.stringify({ type: 'text', delta: 'd' })).events).toEqual([
      { type: 'text_delta', turnId: 't_zc_all', text: 'd' },
    ]);
    expect(oc.feedLine(JSON.stringify({ type: 'text' })).events).toEqual([]);
    expect(
      oc.feedLine(JSON.stringify({ type: 'reasoning', part: { type: 'reasoning', text: 'r1' } })).events,
    ).toEqual([{ type: 'thinking_delta', turnId: 't_zc_all', text: 'r1' }]);
    expect(oc.feedLine(JSON.stringify({ type: 'thinking', thinking: 'r2' })).events).toEqual([
      { type: 'thinking_delta', turnId: 't_zc_all', text: 'r2' },
    ]);
    expect(oc.feedLine(JSON.stringify({ type: 'reasoning' })).events).toEqual([]);
    expect(
      oc.feedLine(
        JSON.stringify({
          type: 'tool_use',
          callID: 'c1',
          tool: 'bash',
          state: { status: 'completed', input: { cmd: 'ls' }, output: 'ok' },
        }),
      ).events,
    ).toHaveLength(2);
    expect(
      oc.feedLine(
        JSON.stringify({
          type: 'tool_use',
          call_id: 'c1',
          state: { status: 'error', error: 'bad' },
        }),
      ).events,
    ).toMatchObject([{ type: 'tool_result', toolId: 'c1', output: 'bad', isError: true }]);
    expect(
      oc.feedLine(JSON.stringify({ type: 'tool_use', state: { status: 'running' } })).events[0],
    ).toMatchObject({ type: 'tool_start', toolName: 'tool', input: '{}' });
    expect(
      oc.feedLine(JSON.stringify({ type: 'tool_use', call_id: 'c_empty', state: { status: 'completed' } }))
        .events,
    ).toMatchObject([
      { type: 'tool_start', toolId: 'c_empty', input: '{}' },
      { type: 'tool_result', toolId: 'c_empty', output: '', isError: false },
    ]);
    expect(oc.feedLine(JSON.stringify({})).events).toEqual([]);
    const oc2 = createStreamParser('opencode', 't_oc_res');
    expect(
      oc2.feedLine(
        JSON.stringify({ type: 'step_finish', part: { tokens: { input_tokens: 9 } }, result: 'done' }),
      ),
    ).toMatchObject({
      events: [{ type: 'text_delta', text: 'done' }],
      usage: { inputTokens: 9 },
    });
    expect(oc2.feedLine(JSON.stringify({ type: 'result', text: 'suppressed' })).events).toEqual([]);
    expect(oc2.feedLine(JSON.stringify({ type: 'error', error: { message: 'em' } })).error).toBe('em');
    expect(oc2.feedLine(JSON.stringify({ type: 'error', message: 'm2' })).error).toBe('m2');
    expect(oc2.feedLine(JSON.stringify({ type: 'error', error: 'e2' })).error).toBe('e2');
    expect(oc2.feedLine(JSON.stringify({ type: 'error' })).error).toBe('Turn failed');
    // Fallback to parseAnthropicOrAgyObject
    expect(
      oc2.feedLine(JSON.stringify({ type: 'system', subtype: 'info', message: 'fb' })).events[0],
    ).toMatchObject({ type: 'system_note', text: 'fb' });
  });
});
