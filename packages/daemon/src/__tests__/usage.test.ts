import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatEvent, UsageConfig, UsageDashboardResponse } from '@pocket-deck/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRunner, createStreamParser } from '../adapters/index.js';
import {
  type DaemonConfig,
  DEFAULT_NOTIFY,
  DEFAULT_SNIPPETS,
  DEFAULT_USAGE,
  loadConfig,
  saveConfig,
} from '../config.js';
import { type PocketDeckServerHandle, createPocketDeckServer } from '../server.js';
import { SessionStore } from '../store.js';
import {
  SPEED_FILTER_RULE,
  UsageAnalyticsService,
  percentile,
  toShanghaiDate,
  unpackRemoteUsageFeed,
} from '../usage.js';
import {
  estimateCacheSavingsUsd,
  estimateCostUsd,
  normalizeAgyDisplayModel,
  normalizeModelName,
} from '../usage-pricing.js';

const tempDirs: string[] = [];
const serverHandles: PocketDeckServerHandle[] = [];

function makeTempDir(prefix = 'pd-usage-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeJsonl(filePath: string, items: unknown[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const body = items.map((item) => JSON.stringify(item)).join('\n') + '\n';
  fs.writeFileSync(filePath, body, 'utf8');
}

afterEach(async () => {
  while (serverHandles.length > 0) {
    const h = serverHandles.pop()!;
    await h.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe('usage pricing & model normalization', () => {
  it('normalizes provider prefixes, suffixes, date stamps, and known display aliases', () => {
    expect(normalizeModelName('anthropic/claude-opus-4-6-20260514')).toBe('claude-opus-4-6');
    expect(normalizeModelName('openai/gpt-5.4-high')).toBe('gpt-5.4');
    expect(normalizeModelName('google/gemini-4-neon-xhigh')).toBe('gemini-4-neon');
    expect(normalizeModelName('gemini/gemini-4-carbon-high:free')).toBe('gemini-4-carbon');
    expect(normalizeModelName('xai/grok-4.7-fast')).toBe('grok-4.7');
    expect(normalizeModelName('deepseek/deepseek-v4.1-flash-free')).toBe('deepseek-v4.1-flash');
    expect(normalizeModelName('deepseek-ai/deepseek-v4-flash-0731')).toBe('deepseek-v4-flash');
    expect(normalizeModelName('gemini-4-hydrogen-tiered-high')).toBe('gemini-4-hydrogen');
    expect(normalizeModelName('claude-sonnet-4-6-thinking:extended')).toBe('claude-sonnet-4-6');
    expect(normalizeModelName('gpt-oss-120b-fp4')).toBe('gpt-oss-120b');

    expect(normalizeModelName('gemini-pro-orchestrator-neon')).toBe('gemini-4-neon');
    expect(normalizeModelName('gemini-pro-orchestrator-carbon')).toBe('gemini-4-carbon');
    expect(normalizeModelName('gemini-pro-orchestrator-argon')).toBe('gemini-4-argon');
    expect(normalizeModelName('gemini-pro-orchestrator')).toBe('gemini-4-orchestrator');
    expect(normalizeModelName('gemini-flash-worker-agy')).toBe('gemini-3.8-flash');
    expect(normalizeModelName('MODEL_PLACEHOLDER_M427')).toBe('gemini-4-preview');
    expect(normalizeModelName('codex-auto-review')).toBe('gpt-codex-review');

    expect(normalizeModelName('<synthetic>')).toBeNull();
    expect(normalizeModelName('   ')).toBeNull();
  });

  it('converts Antigravity Model Selection labels to canonical model IDs', () => {
    expect(normalizeAgyDisplayModel('Orchestrator (Neon)')).toBe('gemini-pro-orchestrator-neon');
    expect(normalizeModelName(normalizeAgyDisplayModel('Orchestrator (Neon)'))).toBe('gemini-4-neon');
    expect(normalizeAgyDisplayModel('Orchestrator')).toBe('gemini-pro-orchestrator');
    expect(normalizeAgyDisplayModel('Claude Opus 4.6 (Thinking)')).toBe('claude-opus-4-6');
    expect(normalizeAgyDisplayModel('None')).toBe('');
  });

  it('computes exact cost and cache savings with family fallbacks', () => {
    // gemini-4-neon: input 2e-6, cacheRead 1e-7, cacheWrite 0, output 1e-5
    const cost = estimateCostUsd('gemini-4-neon-xhigh', 100_000, 1_000_000, 0, 50_000);
    expect(cost).toBeCloseTo(0.2 + 0.1 + 0.5, 6);

    const savings = estimateCacheSavingsUsd('gemini-4-neon', 1_000_000);
    expect(savings).toBeCloseTo(1.9, 6);

    // Family fallback for unseen future claude-opus variant
    const fallbackCost = estimateCostUsd('claude-opus-9-9', 1_000_000, 1_000_000, 0, 1_000_000);
    expect(fallbackCost).toBeCloseTo(4 + 0.2 + 20, 6);

    // Unknown model returns 0 cleanly
    expect(estimateCostUsd('totally-unknown-xyz', 1000, 1000, 0, 1000)).toBe(0);
    expect(estimateCacheSavingsUsd('totally-unknown-xyz', 1000)).toBe(0);
  });
});

describe('usage config persistence & env override', () => {
  it('loads default empty feedUrl, persists updates, and respects POCKET_DECK_USAGE_URL', () => {
    const configDir = makeTempDir('pd-cfg-');
    const dataDir = makeTempDir('pd-data-');
    const prevCfgDir = process.env.POCKET_DECK_CONFIG_DIR;
    const prevDataDir = process.env.POCKET_DECK_DATA_DIR;
    const prevUsageUrl = process.env.POCKET_DECK_USAGE_URL;

    try {
      process.env.POCKET_DECK_CONFIG_DIR = configDir;
      process.env.POCKET_DECK_DATA_DIR = dataDir;
      delete process.env.POCKET_DECK_USAGE_URL;

      const initial = loadConfig({ defaultCwd: dataDir, allowedRoot: dataDir });
      expect(initial.usage).toEqual({ feedUrl: '' });

      initial.usage = { feedUrl: 'https://example.com/usage.json' };
      saveConfig(initial);

      const reloaded = loadConfig({ defaultCwd: dataDir, allowedRoot: dataDir });
      expect(reloaded.usage).toEqual({ feedUrl: 'https://example.com/usage.json' });

      process.env.POCKET_DECK_USAGE_URL = '  https://override.example.com/feed.json  ';
      const overridden = loadConfig({ defaultCwd: dataDir, allowedRoot: dataDir });
      expect(overridden.usage).toEqual({ feedUrl: 'https://override.example.com/feed.json' });
    } finally {
      if (prevCfgDir === undefined) delete process.env.POCKET_DECK_CONFIG_DIR;
      else process.env.POCKET_DECK_CONFIG_DIR = prevCfgDir;
      if (prevDataDir === undefined) delete process.env.POCKET_DECK_DATA_DIR;
      else process.env.POCKET_DECK_DATA_DIR = prevDataDir;
      if (prevUsageUrl === undefined) delete process.env.POCKET_DECK_USAGE_URL;
      else process.env.POCKET_DECK_USAGE_URL = prevUsageUrl;
    }
  });
});

describe('stream parser & runner usage/speed telemetry', () => {
  it('extracts cacheReadTokens, cacheWriteTokens, and model across Claude, AGY, and Codex parsers', () => {
    const claude = createStreamParser('claude', 'turn_c');
    claude.feedLine(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'c1', model: 'claude-sonnet-4-6' }),
    );
    claude.feedLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'message_start',
          message: {
            model: 'claude-sonnet-4-6',
            usage: { input_tokens: 100, cache_read_input_tokens: 8000, cache_creation_input_tokens: 500 },
          },
        },
      }),
    );
    const cRes = claude.feedLine(
      JSON.stringify({
        type: 'result',
        usage: {
          input_tokens: 120,
          cache_read_input_tokens: 8000,
          cache_creation_input_tokens: 500,
          output_tokens: 340,
        },
        total_cost_usd: 0.015,
      }),
    );
    expect(cRes.usage).toEqual({
      inputTokens: 120,
      cacheReadTokens: 8000,
      cacheWriteTokens: 500,
      outputTokens: 340,
      costUsd: 0.015,
      model: 'claude-sonnet-4-6',
    });

    const agy = createStreamParser('agy', 'turn_a');
    const aRes = agy.feedLine(
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 2000,
        cache_read_tokens: 15000,
        cache_creation_tokens: 100,
        output_tokens: 420,
        content: 'Done',
      }),
    );
    expect(aRes.usage).toEqual({
      inputTokens: 2000,
      cacheReadTokens: 15000,
      cacheWriteTokens: 100,
      outputTokens: 420,
      model: 'gemini-4-neon-xhigh',
    });

    const codex = createStreamParser('codex', 'turn_x');
    codex.feedLine(JSON.stringify({ type: 'thread.started', thread_id: 'th-1', model: 'gpt-5.3-codex' }));
    const xRes = codex.feedLine(
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 280 },
      }),
    );
    expect(xRes.usage).toEqual({
      inputTokens: 5000,
      cacheReadTokens: 4000,
      outputTokens: 280,
      model: 'gpt-5.3-codex',
    });
  });

  it('records TTFT, decodeMs, effectiveTps, decodeTps, and model onto turn_end.usage in AgentRunner', async () => {
    const binDir = makeTempDir('pd-fake-bin-');
    const dataDir = makeTempDir('pd-runner-data-');
    const cwd = makeTempDir('pd-runner-cwd-');

    const fakeClaude = path.join(binDir, 'claude');
    fs.writeFileSync(
      fakeClaude,
      `#!${process.execPath}
setTimeout(() => {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake-cl-1', model: 'claude-sonnet-4-6' }));
  console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Streaming...' } } }));
}, 120);
setTimeout(() => {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fake-cl-1', usage: { input_tokens: 300, cache_read_input_tokens: 1200, output_tokens: 250 }, total_cost_usd: 0.005 }));
  process.exit(0);
}, 720);
`,
      { mode: 0o755 },
    );

    const prevPath = process.env.PATH ?? '';
    process.env.PATH = `${binDir}${path.delimiter}${prevPath}`;
    try {
      const store = new SessionStore(dataDir);
      const events: ChatEvent[] = [];
      let done = false;
      const runner = new AgentRunner(store, {
        onEvent: (ev) => events.push(ev),
        onTurnComplete: () => {
          done = true;
        },
      });

      const session = store.createSession({ engine: 'claude', cwd }, cwd);
      await runner.runPrompt(session.id, { text: 'test telemetry' });

      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 5000;
        const poll = () => {
          if (done && !runner.isRunning(session.id)) return resolve();
          if (Date.now() > deadline) return reject(new Error('Timed out waiting for fake claude'));
          setTimeout(poll, 20);
        };
        poll();
      });

      const turnEnd = events.find((e) => e.payload.type === 'turn_end');
      expect(turnEnd).toBeDefined();
      if (!turnEnd || turnEnd.payload.type !== 'turn_end') throw new Error('missing turn_end');

      expect(turnEnd.payload.status).toBe('completed');
      expect(turnEnd.payload.durationMs).toBeGreaterThanOrEqual(550);
      expect(turnEnd.payload.usage).toBeDefined();
      expect(turnEnd.payload.usage?.model).toBe('claude-sonnet-4-6');
      expect(turnEnd.payload.usage?.cacheReadTokens).toBe(1200);
      expect(turnEnd.payload.usage?.outputTokens).toBe(250);
      expect(turnEnd.payload.usage?.ttftMs).toBeGreaterThanOrEqual(80);
      expect(turnEnd.payload.usage?.decodeMs).toBeGreaterThanOrEqual(500);
      expect(turnEnd.payload.usage?.effectiveTps).toBeGreaterThan(0);
      expect(turnEnd.payload.usage?.decodeTps).toBeGreaterThan(turnEnd.payload.usage!.effectiveTps!);
    } finally {
      process.env.PATH = prevPath;
    }
  });
});

describe('UsageAnalyticsService local scanners, filtering, percentiles, and remote feed', () => {
  it('computes Shanghai dates and linear percentiles accurately', () => {
    // 2026-12-04T16:30:00Z is 2026-12-05T00:30:00+08:00
    expect(toShanghaiDate(Date.parse('2026-12-04T16:30:00Z'))).toBe('2026-12-05');
    expect(toShanghaiDate(Date.parse('2026-12-04T15:59:59Z'))).toBe('2026-12-04');

    const nums = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(nums, 0.1)).toBeCloseTo(19, 6);
    expect(percentile(nums, 0.5)).toBeCloseTo(55, 6);
    expect(percentile(nums, 0.9)).toBeCloseTo(91, 6);
    expect(percentile([], 0.5)).toBe(0);
    expect(percentile([42], 0.9)).toBe(42);
  });

  it('scans Antigravity, Claude Code, Codex, and PocketDeck managed logs with noise filtering and cache', () => {
    const homeDir = makeTempDir('pd-home-');
    const dataDir = makeTempDir('pd-data-');
    const nowMs = Date.parse('2026-12-05T09:00:00Z'); // 17:00 CST

    // 1. Antigravity transcript (valid + Model Selection + USER_INPUT excluded + SYSTEM_MESSAGE idle excluded + CHECKPOINT)
    const agyLog = path.join(
      homeDir,
      '.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl',
    );
    writeJsonl(agyLog, [
      {
        type: 'USER_INPUT',
        created_at: '2026-12-05T08:10:00Z',
        content:
          'The user changed setting `Model Selection` from Auto to Orchestrator (Neon). No need to comment.',
      },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T08:10:00Z',
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 500,
        tool_calls: [{ name: 'read_file' }],
      },
      {
        type: 'GENERIC',
        created_at: '2026-12-05T08:10:05Z', // 5000ms -> 100.0 tok/s
      },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T08:10:06Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 500,
        cache_read_tokens: 9500,
        output_tokens: 900,
        tool_calls: [{ name: 'edit_file' }],
      },
      {
        type: 'GENERIC',
        created_at: '2026-12-05T08:10:12Z', // 6000ms -> 150.0 tok/s
      },
      // Noise: output < 150 -> usage counted, speed filtered out
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T08:10:15Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 200,
        cache_read_tokens: 9800,
        output_tokens: 100,
        tool_calls: [{ name: 'ls' }],
      },
      {
        type: 'GENERIC',
        created_at: '2026-12-05T08:10:18Z',
      },
      // Noise: duration < 2000ms -> filtered out
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T08:10:20Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 200,
        cache_read_tokens: 9800,
        output_tokens: 300,
        tool_calls: [{ name: 'ls' }],
      },
      {
        type: 'GENERIC',
        created_at: '2026-12-05T08:10:21Z', // 1000ms
      },
      // Noise: clock-rounding artifact > 1500 tok/s (4000 tok in 2000ms = 2000 tok/s) -> filtered out
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T08:10:30Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 200,
        cache_read_tokens: 9800,
        output_tokens: 4000,
        tool_calls: [{ name: 'write' }],
      },
      {
        type: 'GENERIC',
        created_at: '2026-12-05T08:10:32Z',
      },
      // Excluded: followed by USER_INPUT
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T08:11:00Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 100,
        cache_read_tokens: 9900,
        output_tokens: 600,
      },
      {
        type: 'USER_INPUT',
        created_at: '2026-12-05T08:12:00Z',
        content: 'thanks',
      },
      // Excluded: final turn (no tool_calls) followed by idle SYSTEM_MESSAGE
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T08:12:05Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 100,
        cache_read_tokens: 9900,
        output_tokens: 400,
      },
      {
        type: 'SYSTEM_MESSAGE',
        created_at: '2026-12-05T08:14:05Z',
        content: 'swarm wakeup',
      },
      // CHECKPOINT inherits lastModel -> usage counted only
      {
        type: 'CHECKPOINT',
        created_at: '2026-12-05T08:15:00Z',
        input_tokens: 500,
        cache_read_tokens: 5000,
        output_tokens: 200,
      },
    ]);

    // Backup directory must be skipped!
    const agyBackup = path.join(
      homeDir,
      '.gemini/antigravity-backup-old/brain/conv-bak/.system_generated/logs/transcript.jsonl',
    );
    writeJsonl(agyBackup, [
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-05T08:00:00Z',
        model: 'gemini-4-carbon',
        input_tokens: 99999,
        output_tokens: 999,
        tool_calls: [{ name: 'x' }],
      },
      { type: 'GENERIC', created_at: '2026-12-05T08:00:05Z' },
    ]);

    // 2. Claude Code logs: api-request timing + multi-chunk dedup + user->assistant + synthetic ignore
    const claudeLog = path.join(homeDir, '.claude/projects/repo-a/sess-c1.jsonl');
    writeJsonl(claudeLog, [
      { type: 'api-request', timestamp: '2026-12-05T08:20:00.000Z' },
      {
        type: 'assistant',
        timestamp: '2026-12-05T08:20:03.200Z',
        sessionId: 'sess-c1',
        message: {
          id: 'msg_1',
          model: 'deepseek-flash',
          usage: {
            input_tokens: 200,
            cache_read_input_tokens: 800,
            cache_creation_input_tokens: 0,
            output_tokens: 100,
          },
        },
      },
      {
        type: 'assistant',
        timestamp: '2026-12-05T08:20:04.000Z', // 4000ms from api-request -> 600 / 4s = 150.0 tok/s
        sessionId: 'sess-c1',
        message: {
          id: 'msg_1',
          model: 'deepseek-flash',
          usage: {
            input_tokens: 200,
            cache_read_input_tokens: 800,
            cache_creation_input_tokens: 0,
            output_tokens: 600,
          },
        },
      },
      // Multi-chunk without api-request: span = 5000ms -> 500 / 5s = 100.0 tok/s
      {
        type: 'assistant',
        timestamp: '2026-12-05T08:21:00.000Z',
        sessionId: 'sess-c1',
        message: {
          id: 'msg_2',
          model: 'claude-sonnet-4-6-20260514',
          usage: {
            input_tokens: 300,
            cache_read_input_tokens: 2700,
            cache_creation_input_tokens: 0,
            output_tokens: 200,
          },
        },
      },
      {
        type: 'assistant',
        timestamp: '2026-12-05T08:21:05.000Z',
        sessionId: 'sess-c1',
        message: {
          id: 'msg_2',
          model: 'claude-sonnet-4-6-20260514',
          usage: {
            input_tokens: 300,
            cache_read_input_tokens: 2700,
            cache_creation_input_tokens: 0,
            output_tokens: 500,
          },
        },
      },
      // Synthetic model must be ignored
      {
        type: 'assistant',
        timestamp: '2026-12-05T08:22:00.000Z',
        sessionId: 'sess-c1',
        message: {
          id: 'msg_syn',
          model: '<synthetic>',
          usage: { input_tokens: 100, output_tokens: 500 },
        },
      },
    ]);

    // 3. Codex logs: cumulative deltas, uncached_in = max(0, d_in - d_cr), archived_sessions dedup
    const codexSid = '11111111-2222-3333-4444-555555555555';
    const codexLog = path.join(homeDir, `.codex/sessions/2026/12/05/rollout-${codexSid}.jsonl`);
    writeJsonl(codexLog, [
      {
        type: 'session_meta',
        timestamp: '2026-12-05T07:00:00Z',
        payload: { id: codexSid, model: 'gpt-5.3-codex' },
      },
      { type: 'turn_context', timestamp: '2026-12-05T07:00:00Z', payload: { model: 'gpt-5.3-codex' } },
      {
        type: 'event_msg',
        timestamp: '2026-12-05T07:00:05Z', // 5000ms -> 400 / 5s = 80.0 tok/s
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 400 },
          },
        },
      },
      { type: 'response_item', timestamp: '2026-12-05T07:00:10Z', payload: { type: 'function_call_output' } },
      {
        type: 'event_msg',
        timestamp: '2026-12-05T07:00:14Z', // 4000ms -> delta out 480 / 4s = 120.0 tok/s
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 15000, cached_input_tokens: 12000, output_tokens: 880 },
          },
        },
      },
    ]);
    // Smaller duplicate in archived_sessions should be ignored
    const codexArchived = path.join(homeDir, `.codex/archived_sessions/rollout-${codexSid}.jsonl`);
    writeJsonl(codexArchived, [
      {
        type: 'session_meta',
        timestamp: '2026-12-05T07:00:00Z',
        payload: { id: codexSid, model: 'gpt-5.3-codex' },
      },
    ]);

    // 4. PocketDeck managed sessions (managed-stream with TTFT & decodeTps)
    const managedLog = path.join(dataDir, 'events/s_managed_1.jsonl');
    writeJsonl(managedLog, [
      {
        seq: 1,
        sessionId: 's_managed_1',
        timestamp: '2026-12-05T08:40:00.000Z',
        payload: { type: 'turn_start', turnId: 't_1', engine: 'agy', mode: 'auto', model: 'gemini-4-neon' },
      },
      {
        seq: 2,
        sessionId: 's_managed_1',
        timestamp: '2026-12-05T08:40:05.000Z',
        payload: {
          type: 'turn_end',
          turnId: 't_1',
          status: 'completed',
          exitCode: 0,
          durationMs: 5000,
          usage: {
            inputTokens: 1000,
            cacheReadTokens: 4000,
            outputTokens: 600,
            ttftMs: 1000,
            decodeMs: 4000,
            decodeTps: 150,
            effectiveTps: 120,
            model: 'gemini-4-neon',
          },
        },
      },
      // Shell turn must be ignored
      {
        seq: 3,
        sessionId: 's_managed_1',
        timestamp: '2026-12-05T08:41:00.000Z',
        payload: { type: 'turn_start', turnId: 't_sh', engine: 'shell', mode: 'default' },
      },
      {
        seq: 4,
        sessionId: 's_managed_1',
        timestamp: '2026-12-05T08:41:03.000Z',
        payload: { type: 'turn_end', turnId: 't_sh', status: 'completed', exitCode: 0, durationMs: 3000 },
      },
    ]);

    const svc = new UsageAnalyticsService({
      homeDir,
      dataDir,
      machineName: 'test-box',
      getFeedUrl: () => '',
      now: () => nowMs,
    });

    const { rows, speed } = svc.scanLocal();

    // Backup model should not appear
    expect(rows.find((r) => r.model === 'gemini-4-carbon')).toBeUndefined();
    expect(rows.find((r) => r.model === '<synthetic>')).toBeUndefined();

    // Codex uncached input_tokens = (10000 - 8000) + (5000 - 4000) = 3000
    const codexRow = rows.find((r) => r.harness === 'Codex' && r.model === 'gpt-5.3-codex');
    expect(codexRow).toBeDefined();
    expect(codexRow?.inputTokens).toBe(3000);
    expect(codexRow?.cacheReadTokens).toBe(12000);
    expect(codexRow?.outputTokens).toBe(880);
    expect(codexRow?.turns).toBe(2);
    expect(codexRow?.sessions).toBe(1);

    // Speed summary totals:
    // AGY: 2 valid (100, 150)
    // Claude: 2 valid (deepseek-flash 150, claude-sonnet-4-6 100)
    // Codex: 2 valid (gpt-5.3-codex 80, 120)
    // PocketDeck managed: 1 valid (gemini-4-neon 120, decodeTps 150, ttft 1000)
    expect(speed.totalSamples).toBe(7);
    expect(speed.managedStreamSamples).toBe(1);
    expect(speed.recent1hSamples).toBe(5); // Codex at 07:00 is > 1h before 09:00
    expect(speed.recent1hP50Tps).toBe(120);
    expect(speed.overallAvgTtftMs).toBe(1000);
    expect(speed.filterRule).toEqual(SPEED_FILTER_RULE);

    const neon = speed.models.find((m) => m.model === 'gemini-4-neon');
    expect(neon).toBeDefined();
    expect(neon?.samples).toBe(3);
    expect(neon?.p10Tps).toBe(104); // [100, 120, 150] -> p10 = 100 + 0.2*20 = 104
    expect(neon?.p50Tps).toBe(120);
    expect(neon?.p90Tps).toBe(144); // 120 + 0.8*30 = 144
    expect(neon?.decodeSamples).toBe(1);
    expect(neon?.avgTtftMs).toBe(1000);
    expect(neon?.p50TtftMs).toBe(1000);
    expect(neon?.decodeP50Tps).toBe(150);
    expect(neon?.cacheHitRate).toBeGreaterThan(0.9);
    expect(neon?.cacheHitRate).toBeLessThanOrEqual(1);
    expect(neon?.outputShare).toBeGreaterThan(0);
    expect(neon?.outputShare).toBeLessThan(1);
    expect(neon?.usdPer1MOut).toBeGreaterThan(0);
    expect(neon?.harnesses.map((h) => h.harness)).toEqual(['Antigravity', 'PocketDeck']);

    expect(speed.dailyTps).toHaveLength(1);
    expect(speed.dailyTps[0]).toMatchObject({
      date: '2026-12-05',
      samples: 7,
      avgTtftMs: 1000,
      topModel: 'gemini-4-neon',
    });

    // Recent samples ordered newest first
    expect(speed.recentSamples[0]?.source).toBe('managed-stream');
    expect(speed.recentSamples[0]?.model).toBe('gemini-4-neon');

    // Incremental cache check: re-scan without changes produces identical results
    const readSpy = vi.spyOn(fs, 'readFileSync');
    const second = svc.scanLocal();
    expect(readSpy).not.toHaveBeenCalled();
    expect(second.speed.totalSamples).toBe(7);

    // Modifying a file invalidates cache for that file
    fs.appendFileSync(
      managedLog,
      JSON.stringify({
        seq: 5,
        sessionId: 's_managed_1',
        timestamp: '2026-12-05T08:45:00.000Z',
        payload: { type: 'turn_start', turnId: 't_2', engine: 'agy', mode: 'auto', model: 'gemini-4-neon' },
      }) +
        '\n' +
        JSON.stringify({
          seq: 6,
          sessionId: 's_managed_1',
          timestamp: '2026-12-05T08:45:04.000Z',
          payload: {
            type: 'turn_end',
            turnId: 't_2',
            status: 'completed',
            exitCode: 0,
            durationMs: 4000,
            usage: {
              inputTokens: 500,
              outputTokens: 400,
              ttftMs: 500,
              decodeMs: 3500,
              model: 'gemini-4-neon',
            },
          },
        }) +
        '\n',
    );
    const third = svc.scanLocal();
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(third.speed.totalSamples).toBe(8);
  });

  it('caps recentSamples at 40 sorted newest first', () => {
    const homeDir = makeTempDir('pd-home-cap-');
    const dataDir = makeTempDir('pd-data-cap-');
    const events: unknown[] = [];
    for (let i = 0; i < 55; i++) {
      const start = new Date(Date.parse('2026-12-05T00:00:00Z') + i * 20_000).toISOString();
      const end = new Date(Date.parse('2026-12-05T00:00:00Z') + i * 20_000 + 4_000).toISOString();
      events.push({
        type: 'PLANNER_RESPONSE',
        created_at: start,
        model: 'gemini-4-neon',
        input_tokens: 100,
        output_tokens: 400,
        tool_calls: [{ name: 'x' }],
      });
      events.push({ type: 'GENERIC', created_at: end });
    }
    writeJsonl(
      path.join(homeDir, '.gemini/antigravity/brain/conv-many/.system_generated/logs/transcript.jsonl'),
      events,
    );

    const svc = new UsageAnalyticsService({
      homeDir,
      dataDir,
      getFeedUrl: () => '',
    });
    const { speed } = svc.scanLocal();
    expect(speed.totalSamples).toBe(55);
    expect(speed.recentSamples).toHaveLength(40);
    expect(Date.parse(speed.recentSamples[0]!.timestamp)).toBeGreaterThan(
      Date.parse(speed.recentSamples[39]!.timestamp),
    );
  });

  it('unpacks remote schema_version 1 feed, caches for 60s, refreshes on demand, and falls back gracefully on errors', async () => {
    const homeDir = makeTempDir('pd-home-remote-');
    const dataDir = makeTempDir('pd-data-remote-');
    writeJsonl(
      path.join(homeDir, '.gemini/antigravity/brain/conv-loc/.system_generated/logs/transcript.jsonl'),
      [
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-05T08:00:00Z',
          model: 'gemini-4-neon',
          input_tokens: 1000,
          output_tokens: 400,
          tool_calls: [{ name: 'x' }],
        },
        { type: 'GENERIC', created_at: '2026-12-05T08:00:04Z' },
      ],
    );

    const compactPayload = {
      schema_version: 1,
      timezone: 'Asia/Shanghai',
      updated_at: '2026-12-05T08:30:00Z',
      harnesses: ['Antigravity', 'Claude Code'],
      models: ['gemini-4-neon', 'claude-sonnet-4-6'],
      columns: ['date', 'h', 'm', 'in', 'cr', 'cw', 'out', 'cost', 'turns', 'sessions'],
      rows: [
        ['2026-12-05', 0, 0, 5000, 45000, 0, 2000, 0.0345, 12, 2],
        ['2026-12-05', 1, 1, 1000, 9000, 500, 800, 0.021, 5, 1],
      ],
      machines: [
        {
          machine_id: 'dev-box',
          label: 'Dev Box',
          updated_at: '2026-12-05T08:30:00Z',
          rows: [['2026-12-05', 0, 0, 5000, 45000, 0, 2000, 0.0345, 12, 2]],
        },
      ],
    };

    const unpacked = unpackRemoteUsageFeed(compactPayload, '2026-12-05T00:00:00Z');
    expect(unpacked?.rows).toHaveLength(2);
    expect(unpacked?.machines).toHaveLength(1);
    expect(unpacked?.machines[0]?.id).toBe('dev-box');
    expect(unpacked?.machines[0]?.label).toBe('Dev Box');
    expect(unpackRemoteUsageFeed({ schema_version: 2 }, '2026-12-05T00:00:00Z')).toBeNull();

    let currentNow = Date.parse('2026-12-05T09:00:00Z');
    let failNext = false;
    let fetchCount = 0;

    const fakeFetch = (async () => {
      fetchCount += 1;
      if (failNext) {
        return new Response('upstream down', { status: 502 });
      }
      return new Response(JSON.stringify(compactPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const svc = new UsageAnalyticsService({
      homeDir,
      dataDir,
      getFeedUrl: () => 'https://example.com/usage.json',
      fetchImpl: fakeFetch,
      remoteCacheTtlMs: 60_000,
      now: () => currentNow,
    });

    const live = { activeAgents: 1, workingAgents: 1, blockedAgents: 0, runningSessions: 0 };

    // Initial failure without cache falls back to local rows with feedError
    failNext = true;
    const d0 = await svc.getDashboard({ live });
    expect(d0.feed.source).toBe('local');
    expect(d0.feed.feedUrlConfigured).toBe(true);
    expect(d0.feed.feedError).toContain('HTTP 502');
    expect(d0.feed.rows).toHaveLength(1);

    // Succeeds and caches
    failNext = false;
    const d1 = await svc.getDashboard({ live });
    expect(d1.feed.source).toBe('remote');
    expect(d1.feed.feedError).toBeUndefined();
    expect(d1.feed.rows).toHaveLength(2);
    expect(fetchCount).toBe(2);

    // Within 60s TTL uses cache
    currentNow += 30_000;
    const d2 = await svc.getDashboard({ live });
    expect(d2.feed.source).toBe('remote');
    expect(fetchCount).toBe(2);

    // refresh=true bypasses cache; on failure returns stale remote cache with feedError
    failNext = true;
    const d3 = await svc.getDashboard({ refresh: true, live });
    expect(fetchCount).toBe(3);
    expect(d3.feed.source).toBe('remote');
    expect(d3.feed.feedError).toContain('HTTP 502');
    expect(d3.feed.rows).toHaveLength(2);

    // invalidateRemoteCache clears stale remote cache so next failure falls back to local
    svc.invalidateRemoteCache();
    const d4 = await svc.getDashboard({ live });
    expect(fetchCount).toBe(4);
    expect(d4.feed.source).toBe('local');
    expect(d4.feed.feedError).toContain('HTTP 502');
  });
});

describe('HTTP usage endpoints (/api/usage, /api/usage/config)', () => {
  it('enforces auth, returns dashboard + config, validates feedUrl, and invalidates cache on update', async () => {
    const configDir = makeTempDir('pd-srv-cfg-');
    const dataDir = makeTempDir('pd-srv-data-');
    const homeDir = makeTempDir('pd-srv-home-');
    const allowedRoot = makeTempDir('pd-srv-root-');
    const prevCfgDir = process.env.POCKET_DECK_CONFIG_DIR;
    const prevDataDir = process.env.POCKET_DECK_DATA_DIR;

    writeJsonl(
      path.join(homeDir, '.gemini/antigravity/brain/conv-http/.system_generated/logs/transcript.jsonl'),
      [
        {
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-05T08:00:00Z',
          model: 'gemini-4-neon',
          input_tokens: 1500,
          cache_read_tokens: 8500,
          output_tokens: 450,
          tool_calls: [{ name: 'read_file' }],
        },
        { type: 'GENERIC', created_at: '2026-12-05T08:00:03Z' },
      ],
    );

    let remoteFetches = 0;
    const usageFetch = (async () => {
      remoteFetches += 1;
      return new Response(
        JSON.stringify({
          schema_version: 1,
          timezone: 'Asia/Shanghai',
          updated_at: '2026-12-05T08:50:00Z',
          harnesses: ['Antigravity'],
          models: ['gemini-4-neon'],
          columns: ['date', 'h', 'm', 'in', 'cr', 'cw', 'out', 'cost', 'turns', 'sessions'],
          rows: [['2026-12-05', 0, 0, 2000, 18000, 0, 900, 0.015, 4, 1]],
          machines: [
            {
              machine_id: 'remote-node',
              updated_at: '2026-12-05T08:50:00Z',
              rows: [['2026-12-05', 0, 0, 2000, 18000, 0, 900, 0.015, 4, 1]],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    try {
      process.env.POCKET_DECK_CONFIG_DIR = configDir;
      process.env.POCKET_DECK_DATA_DIR = dataDir;

      const authToken = 'usage-test-token-12345';
      const config: DaemonConfig = {
        host: '127.0.0.1',
        port: 0,
        nodeName: 'unit-node',
        authToken,
        defaultCwd: allowedRoot,
        allowedRoot,
        dataDir,
        notify: { ...DEFAULT_NOTIFY },
        usage: { ...DEFAULT_USAGE },
        snippets: DEFAULT_SNIPPETS.map((s) => ({ ...s })),
      };

      const handle = createPocketDeckServer(config, {
        usageHomeDir: homeDir,
        usageFetch,
      });
      serverHandles.push(handle);
      const { port } = await handle.start();
      const baseUrl = `http://127.0.0.1:${port}`;

      const api = (p: string, init?: RequestInit) =>
        fetch(`${baseUrl}${p}`, {
          ...init,
          headers: {
            Authorization: `Bearer ${authToken}`,
            'Content-Type': 'application/json',
            ...(init?.headers ?? {}),
          },
        });

      // Unauthenticated rejected
      const unauth = await fetch(`${baseUrl}/api/usage`);
      expect(unauth.status).toBe(401);

      // Default GET /api/usage/config
      const cfgRes = await api('/api/usage/config');
      expect(cfgRes.status).toBe(200);
      expect((await cfgRes.json()) as UsageConfig).toEqual({ feedUrl: '' });

      // Default GET /api/usage uses local fallback
      const dashRes1 = await api('/api/usage');
      expect(dashRes1.status).toBe(200);
      const dash1 = (await dashRes1.json()) as UsageDashboardResponse;
      expect(dash1.feed.source).toBe('local');
      expect(dash1.feed.feedUrlConfigured).toBe(false);
      expect(dash1.speed.totalSamples).toBe(1);
      expect(dash1.speed.models[0]?.model).toBe('gemini-4-neon');
      expect(dash1.speed.models[0]?.p50Tps).toBe(150);
      expect(typeof dash1.live.activeAgents).toBe('number');
      expect(typeof dash1.live.runningSessions).toBe('number');

      // Invalid URLs rejected with 400
      for (const badUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com/u.json']) {
        const badRes = await api('/api/usage/config', {
          method: 'PUT',
          body: JSON.stringify({ feedUrl: badUrl }),
        });
        expect(badRes.status).toBe(400);
      }

      // Non-string feedUrl rejected with 400
      const badType = await api('/api/usage/config', {
        method: 'PUT',
        body: JSON.stringify({ feedUrl: 12345 }),
      });
      expect(badType.status).toBe(400);

      // Valid URL saved & persisted
      const putOk = await api('/api/usage/config', {
        method: 'PUT',
        body: JSON.stringify({ feedUrl: '  https://example.com/usage.json  ' }),
      });
      expect(putOk.status).toBe(200);
      expect((await putOk.json()) as UsageConfig).toEqual({
        feedUrl: 'https://example.com/usage.json',
      });

      const savedOnDisk = JSON.parse(
        fs.readFileSync(path.join(configDir, 'config.json'), 'utf8'),
      ) as DaemonConfig;
      expect(savedOnDisk.usage).toEqual({ feedUrl: 'https://example.com/usage.json' });

      // GET /api/usage now fetches remote feed
      const dashRes2 = await api('/api/usage');
      expect(dashRes2.status).toBe(200);
      const dash2 = (await dashRes2.json()) as UsageDashboardResponse;
      expect(dash2.feed.source).toBe('remote');
      expect(dash2.feed.machines[0]?.id).toBe('remote-node');
      expect(remoteFetches).toBe(1);

      // Cached on repeat, bypassed with ?refresh=1
      await api('/api/usage');
      expect(remoteFetches).toBe(1);
      await api('/api/usage?refresh=1');
      expect(remoteFetches).toBe(2);

      // Empty string clears feedUrl
      const clearRes = await api('/api/usage/config', {
        method: 'PUT',
        body: JSON.stringify({ feedUrl: '' }),
      });
      expect(clearRes.status).toBe(200);
      expect((await clearRes.json()) as UsageConfig).toEqual({ feedUrl: '' });

      const dashRes3 = await api('/api/usage');
      const dash3 = (await dashRes3.json()) as UsageDashboardResponse;
      expect(dash3.feed.source).toBe('local');
      expect(dash3.feed.feedUrlConfigured).toBe(false);
      expect(Array.isArray(dash3.pricing)).toBe(true);
      expect(dash3.pricing!.some((p) => p.model === 'gemini-4-neon' && p.outputPer1M === 10)).toBe(true);
    } finally {
      if (prevCfgDir === undefined) delete process.env.POCKET_DECK_CONFIG_DIR;
      else process.env.POCKET_DECK_CONFIG_DIR = prevCfgDir;
      if (prevDataDir === undefined) delete process.env.POCKET_DECK_DATA_DIR;
      else process.env.POCKET_DECK_DATA_DIR = prevDataDir;
    }
  });
});
