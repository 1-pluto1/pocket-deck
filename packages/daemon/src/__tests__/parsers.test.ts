import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatEvent, ChatSession } from '@pocket-deck/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRunner, createStreamParser, parseNdjsonLine } from '../adapters/index.js';
import { SessionStore } from '../store.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pd-parser-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('NDJSON stream parsers', () => {
  describe('agy parser', () => {
    it('handles system, stream_event SSE chunks, assistant dedup, user tool_result, and result', () => {
      const parser = createStreamParser('agy', 't_agy_1');

      const r1 = parser.feedLine(
        JSON.stringify({ type: 'system', subtype: 'init', conversation_id: 'conv-123' }),
      );
      expect(r1.nativeSessionId).toBe('conv-123');

      const chunks = [
        { type: 'stream_event', event: { type: 'message_start', message: { usage: { input_tokens: 42 } } } },
        {
          type: 'stream_event',
          event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
        },
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'thinking_delta', thinking: 'Plan first' },
          },
        },
        { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
        {
          type: 'stream_event',
          event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
        },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello ' } },
        },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'world' } },
        },
        { type: 'stream_event', event: { type: 'content_block_stop', index: 1 } },
        {
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            index: 2,
            content_block: { type: 'tool_use', id: 'tu_1', name: 'ReadFile', input: {} },
          },
        },
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 2,
            delta: { type: 'input_json_delta', partial_json: '{"path":"a.ts"}' },
          },
        },
        { type: 'stream_event', event: { type: 'content_block_stop', index: 2 } },
      ];

      const collected = chunks.flatMap((c) => parser.feedLine(JSON.stringify(c)).events);
      expect(collected).toEqual([
        { type: 'thinking_delta', turnId: 't_agy_1', text: 'Plan first' },
        { type: 'text_delta', turnId: 't_agy_1', text: 'Hello ' },
        { type: 'text_delta', turnId: 't_agy_1', text: 'world' },
        {
          type: 'tool_start',
          turnId: 't_agy_1',
          toolId: 'tu_1',
          toolName: 'ReadFile',
          input: '{"path":"a.ts"}',
        },
      ]);

      // Assistant snapshot after partials should deduplicate text, thinking, and tool_use
      const dupAssistant = parser.feedLine(
        JSON.stringify({
          type: 'assistant',
          conversationId: 'conv-123',
          message: {
            content: [
              { type: 'thinking', thinking: 'Plan first' },
              { type: 'text', text: 'Hello world' },
              { type: 'tool_use', id: 'tu_1', name: 'ReadFile', input: { path: 'a.ts' } },
            ],
          },
        }),
      );
      expect(dupAssistant.events).toEqual([]);
      expect(dupAssistant.nativeSessionId).toBe('conv-123');

      const toolRes = parser.feedLine(
        JSON.stringify({
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tu_1', content: 'file contents', is_error: false },
            ],
          },
        }),
      );
      expect(toolRes.events).toEqual([
        {
          type: 'tool_result',
          turnId: 't_agy_1',
          toolId: 'tu_1',
          toolName: 'ReadFile',
          output: 'file contents',
          isError: false,
        },
      ]);

      const finalRes = parser.feedLine(
        JSON.stringify({
          type: 'result',
          session_id: 'conv-123',
          result: 'Hello world',
          usage: { input_tokens: 50, output_tokens: 20 },
          total_cost_usd: 0.012,
        }),
      );
      expect(finalRes.events).toEqual([]);
      expect(finalRes.usage).toEqual({ inputTokens: 50, outputTokens: 20, costUsd: 0.012 });
    });

    it('handles PLANNER_RESPONSE, USER_INPUT, GENERIC, and ERROR_MESSAGE variants', () => {
      const parser = createStreamParser('agy', 't_agy_2');

      const u = parser.feedLine(
        JSON.stringify({ type: 'USER_INPUT', conversationId: 'c-99', content: 'Run tests' }),
      );
      expect(u.events).toEqual([]);
      expect(u.nativeSessionId).toBe('c-99');

      const p = parser.feedLine(
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          thinking: 'Checking tests',
          content: 'Running vitest now.',
          input_tokens: 100,
          output_tokens: 25,
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'pnpm test' } }],
        }),
      );
      expect(p.events).toHaveLength(3);
      expect(p.events[0]).toEqual({ type: 'thinking_delta', turnId: 't_agy_2', text: 'Checking tests' });
      expect(p.events[1]).toEqual({ type: 'text_delta', turnId: 't_agy_2', text: 'Running vitest now.' });
      expect(p.events[2]).toMatchObject({
        type: 'tool_start',
        toolName: 'run_command',
        input: '{"CommandLine":"pnpm test"}',
      });
      expect(p.usage).toEqual({ inputTokens: 100, outputTokens: 25 });

      const g = parser.feedLine(JSON.stringify({ type: 'GENERIC', content: 'All 12 tests passed' }));
      expect(g.events).toHaveLength(1);
      expect(g.events[0]).toMatchObject({
        type: 'tool_result',
        toolName: 'run_command',
        output: 'All 12 tests passed',
        isError: false,
      });

      const err = parser.feedLine(JSON.stringify({ type: 'ERROR_MESSAGE', error: 'Quota exceeded' }));
      expect(err.error).toBe('Quota exceeded');
      expect(err.events[0]).toMatchObject({ type: 'system_note', level: 'error', text: 'Quota exceeded' });
    });

    it('emits text_delta cleanly for non-JSON lines and supports split chunks', () => {
      const parser = createStreamParser('agy', 't_chunk');
      const r1 = parser.feedChunk('plain stdout line\n{"type":"text"');
      expect(r1.events).toEqual([{ type: 'text_delta', turnId: 't_chunk', text: 'plain stdout line\n' }]);

      const r2 = parser.feedChunk(',"text":"after split"}\ntrailing text');
      expect(r2.events).toEqual([{ type: 'text_delta', turnId: 't_chunk', text: 'after split' }]);

      const r3 = parser.flush();
      expect(r3.events).toEqual([{ type: 'text_delta', turnId: 't_chunk', text: 'trailing text\n' }]);
    });
  });

  describe('claude parser', () => {
    it('handles system, stream_event, assistant dedup vs non-partial second turn, user tool_result, and result', () => {
      const parser = createStreamParser('claude', 't_claude_1');

      const sys = parser.feedLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'cl-1' }));
      expect(sys.nativeSessionId).toBe('cl-1');

      // Step 1 with streaming partials
      parser.feedLine(JSON.stringify({ type: 'stream_event', event: { type: 'message_start' } }));
      const d1 = parser.feedLine(
        JSON.stringify({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'Inspecting ' },
          },
        }),
      );
      expect(d1.events).toEqual([{ type: 'text_delta', turnId: 't_claude_1', text: 'Inspecting ' }]);

      const a1 = parser.feedLine(
        JSON.stringify({
          type: 'assistant',
          session_id: 'cl-1',
          message: {
            content: [
              { type: 'text', text: 'Inspecting ' },
              { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } },
            ],
          },
        }),
      );
      // Text deduplicated; tool_use not streamed so emitted now
      expect(a1.events).toEqual([
        {
          type: 'tool_start',
          turnId: 't_claude_1',
          toolId: 'toolu_1',
          toolName: 'Bash',
          input: '{"command":"ls"}',
        },
      ]);

      const u1 = parser.feedLine(
        JSON.stringify({
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_1',
                content: [{ type: 'text', text: 'README.md' }],
                is_error: false,
              },
            ],
          },
        }),
      );
      expect(u1.events).toEqual([
        {
          type: 'tool_result',
          turnId: 't_claude_1',
          toolId: 'toolu_1',
          toolName: 'Bash',
          output: 'README.md',
          isError: false,
        },
      ]);

      // Step 2 without stream_event partials should emit normally
      const a2 = parser.feedLine(
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Done!' }] },
        }),
      );
      expect(a2.events).toEqual([{ type: 'text_delta', turnId: 't_claude_1', text: 'Done!' }]);

      const res = parser.feedLine(
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          session_id: 'cl-1',
          result: 'Done!',
          usage: { input_tokens: 120, output_tokens: 30 },
          total_cost_usd: 0.0045,
        }),
      );
      expect(res.events).toEqual([]);
      expect(res.usage).toEqual({ inputTokens: 120, outputTokens: 30, costUsd: 0.0045 });
    });

    it('surfaces claude result errors cleanly', () => {
      const out = parseNdjsonLine(
        'claude',
        JSON.stringify({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['Auth failed'],
        }),
        't_err',
      );
      expect(out.error).toBe('Auth failed');
      expect(out.events).toEqual([
        {
          type: 'system_note',
          turnId: 't_err',
          level: 'error',
          text: 'Auth failed',
          nativeSessionId: undefined,
        },
      ]);
    });
  });

  describe('codex parser', () => {
    it('handles thread.started, incremental items, tools, turn.completed, and errors', () => {
      const parser = createStreamParser('codex', 't_codex_1');

      const t = parser.feedLine(JSON.stringify({ type: 'thread.started', thread_id: 'th-abc' }));
      expect(t.nativeSessionId).toBe('th-abc');

      parser.feedLine(JSON.stringify({ type: 'turn.started' }));

      const r1 = parser.feedLine(
        JSON.stringify({ type: 'item.updated', item: { id: 'rs_1', type: 'reasoning', text: 'Think' } }),
      );
      const r2 = parser.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'rs_1', type: 'reasoning', text: 'Think deeper' },
        }),
      );
      expect(r1.events).toEqual([{ type: 'thinking_delta', turnId: 't_codex_1', text: 'Think' }]);
      expect(r2.events).toEqual([{ type: 'thinking_delta', turnId: 't_codex_1', text: ' deeper' }]);

      const cStart = parser.feedLine(
        JSON.stringify({
          type: 'item.started',
          item: { id: 'cmd_1', type: 'command_execution', command: 'pytest -q', status: 'in_progress' },
        }),
      );
      expect(cStart.events).toEqual([
        { type: 'tool_start', turnId: 't_codex_1', toolId: 'cmd_1', toolName: 'shell', input: 'pytest -q' },
      ]);

      const cDone = parser.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'cmd_1',
            type: 'command_execution',
            command: 'pytest -q',
            aggregated_output: '1 failed',
            exit_code: 1,
            status: 'failed',
          },
        }),
      );
      expect(cDone.events).toEqual([
        {
          type: 'tool_result',
          turnId: 't_codex_1',
          toolId: 'cmd_1',
          toolName: 'shell',
          output: '1 failed',
          isError: true,
        },
      ]);

      const fc = parser.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'fc_1',
            type: 'file_change',
            changes: [{ path: 'src/a.ts', kind: 'modify' }],
            status: 'completed',
          },
        }),
      );
      expect(fc.events).toEqual([
        {
          type: 'tool_start',
          turnId: 't_codex_1',
          toolId: 'fc_1',
          toolName: 'file_change',
          input: 'modify: src/a.ts',
        },
        {
          type: 'tool_result',
          turnId: 't_codex_1',
          toolId: 'fc_1',
          toolName: 'file_change',
          output: 'modify: src/a.ts',
          isError: false,
        },
      ]);

      const mcpStart = parser.feedLine(
        JSON.stringify({
          type: 'item.started',
          item: {
            id: 'mcp_1',
            type: 'mcp_tool_call',
            server: 'github',
            tool: 'get_issue',
            arguments: { number: 7 },
            status: 'in_progress',
          },
        }),
      );
      const mcpDone = parser.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'mcp_1',
            type: 'mcp_tool_call',
            server: 'github',
            tool: 'get_issue',
            result: { content: [{ text: 'Issue #7' }] },
            status: 'completed',
          },
        }),
      );
      expect(mcpStart.events[0]).toMatchObject({
        type: 'tool_start',
        toolName: 'github.get_issue',
        input: '{"number":7}',
      });
      expect(mcpDone.events[0]).toMatchObject({
        type: 'tool_result',
        toolName: 'github.get_issue',
        output: 'Issue #7',
        isError: false,
      });

      const m1 = parser.feedLine(
        JSON.stringify({ type: 'item.updated', item: { id: 'msg_1', type: 'agent_message', text: 'Fixed' } }),
      );
      const m2 = parser.feedLine(
        JSON.stringify({
          type: 'item.completed',
          item: { id: 'msg_1', type: 'agent_message', text: 'Fixed!' },
        }),
      );
      expect(m1.events).toEqual([{ type: 'text_delta', turnId: 't_codex_1', text: 'Fixed' }]);
      expect(m2.events).toEqual([{ type: 'text_delta', turnId: 't_codex_1', text: '!' }]);

      const tc = parser.feedLine(
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 200, output_tokens: 45 } }),
      );
      expect(tc.usage).toEqual({ inputTokens: 200, outputTokens: 45 });

      const tf = parser.feedLine(
        JSON.stringify({ type: 'turn.failed', error: { message: 'Sandbox killed' } }),
      );
      expect(tf.error).toBe('Sandbox killed');
      expect(tf.events[0]).toMatchObject({ type: 'system_note', level: 'error', text: 'Sandbox killed' });

      const fallback = parser.feedLine('raw stderr/stdout fallback');
      expect(fallback.events).toEqual([
        { type: 'text_delta', turnId: 't_codex_1', text: 'raw stderr/stdout fallback\n' },
      ]);
    });
  });
});

describe('AgentRunner', () => {
  it('builds safe interactive resume commands for every engine', () => {
    const dir = makeTempDir();
    const store = new SessionStore(dir);
    const runner = new AgentRunner(store);

    const base: ChatSession = {
      id: 's_1',
      title: 'Test',
      engine: 'agy',
      cwd: dir,
      mode: 'accept-edits',
      model: 'gemini-4-hydrogen',
      nativeSessionId: 'conv-abc-123',
      status: 'idle',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastSeq: 0,
    };

    expect(runner.buildInteractiveResumeCommand(base)).toBe(
      'agy --conversation conv-abc-123 --mode accept-edits --model gemini-4-hydrogen',
    );

    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'claude', mode: 'plan' })).toBe(
      'claude --resume conv-abc-123 --permission-mode plan --model gemini-4-hydrogen',
    );

    expect(
      runner.buildInteractiveResumeCommand({
        ...base,
        engine: 'claude',
        mode: 'accept-edits',
        nativeSessionId: undefined,
        model: undefined,
      }),
    ).toBe('claude --permission-mode acceptEdits');

    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'codex', mode: 'plan' })).toBe(
      'codex resume -s read-only -m gemini-4-hydrogen conv-abc-123',
    );

    expect(
      runner.buildInteractiveResumeCommand({
        ...base,
        engine: 'codex',
        mode: 'auto',
        nativeSessionId: undefined,
        model: "gpt-5 'quoted'",
      }),
    ).toBe("codex -s workspace-write -m 'gpt-5 '\\''quoted'\\'''");

    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'opencode', mode: 'auto' })).toBe(
      'opencode --session conv-abc-123 --auto',
    );
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'pi' })).toBe(
      'pi --session conv-abc-123 --model gemini-4-hydrogen',
    );
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'omp' })).toBe(
      'omp --resume=conv-abc-123 --model=gemini-4-hydrogen',
    );
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'zcode', mode: 'plan' })).toBe(
      'zcode --mode plan --resume conv-abc-123',
    );
    expect(runner.buildInteractiveResumeCommand({ ...base, engine: 'shell' })).toMatch(/-l$/);
  });

  it('parses pi/omp and opencode/zcode JSON stream lines cleanly', () => {
    const piParser = createStreamParser('omp', 't_pi');
    expect(piParser.feedLine(JSON.stringify({ type: 'session', id: 'pi-sess-1' })).nativeSessionId).toBe(
      'pi-sess-1',
    );
    expect(
      piParser.feedLine(
        JSON.stringify({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hi' },
        }),
      ).events,
    ).toEqual([{ type: 'text_delta', turnId: 't_pi', text: 'Hi' }]);
    expect(
      piParser.feedLine(
        JSON.stringify({
          type: 'tool_execution_start',
          toolCallId: 'tc_1',
          toolName: 'bash',
          args: { command: 'ls' },
        }),
      ).events[0],
    ).toMatchObject({ type: 'tool_start', toolId: 'tc_1', toolName: 'bash' });
    expect(
      piParser.feedLine(
        JSON.stringify({
          type: 'tool_execution_end',
          toolCallId: 'tc_1',
          toolName: 'bash',
          result: { content: [{ type: 'text', text: 'done' }] },
          isError: false,
        }),
      ).events[0],
    ).toMatchObject({ type: 'tool_result', toolId: 'tc_1', output: 'done', isError: false });

    const ocParser = createStreamParser('opencode', 't_oc');
    expect(
      ocParser.feedLine(
        JSON.stringify({ type: 'text', sessionID: 'oc_1', part: { type: 'text', text: 'Ok' } }),
      ).events,
    ).toEqual([{ type: 'text_delta', turnId: 't_oc', text: 'Ok' }]);
    expect(ocParser.getNativeSessionId()).toBe('oc_1');
  });

  it('streams shell execution and supports aborting running processes', async () => {
    const dataDir = makeTempDir();
    const cwd = makeTempDir();
    const store = new SessionStore(dataDir);
    const events: ChatEvent[] = [];
    let completedStatus: string | undefined;

    const runner = new AgentRunner(store, {
      onEvent: (ev) => events.push(ev),
      onTurnComplete: (_s, res) => {
        completedStatus = res.status;
      },
    });

    const session = store.createSession({ engine: 'shell', cwd }, cwd);
    await runner.runPrompt(session.id, { text: 'echo pocket-deck-ok' });

    await new Promise<void>((resolve) => {
      const check = () => {
        if (!runner.isRunning(session.id) && completedStatus) resolve();
        else setTimeout(check, 20);
      };
      check();
    });

    expect(completedStatus).toBe('completed');
    const textJoined = events
      .filter((e) => e.payload.type === 'text_delta')
      .map((e) => (e.payload as { text: string }).text)
      .join('');
    expect(textJoined).toContain('pocket-deck-ok');

    // Now test abort on long sleep
    completedStatus = undefined;
    await runner.runPrompt(session.id, { text: 'sleep 15' });
    expect(runner.isRunning(session.id)).toBe(true);
    expect(runner.abort(session.id)).toBe(true);

    await new Promise<void>((resolve) => {
      const check = () => {
        if (!runner.isRunning(session.id) && completedStatus) resolve();
        else setTimeout(check, 20);
      };
      check();
    });
    expect(completedStatus).toBe('aborted');
  });
});
