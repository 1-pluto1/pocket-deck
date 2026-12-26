import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTimestampMs, toShanghaiDate, UsageAnalyticsService, unpackRemoteUsageFeed } from '../usage.js';
import {
  estimateCacheSavingsUsd,
  estimateCostUsd,
  getModelPriceRates,
  normalizeAgyDisplayModel,
  normalizeModelName,
  resolveModelRates,
  resolveModelRatesDetailed,
} from '../usage-pricing.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'pd-usys-cov-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeJsonl(filePath: string, items: unknown[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    items.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('\n') + '\n',
    'utf8',
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.doUnmock('node:child_process');
  vi.doUnmock('../adapters/herdr.js');
});

describe('usage-pricing.ts coverage', () => {
  it('covers Claude/Codex aliases, group/ prefix, [1m] suffix, case-insensitive lookup, and edge values', () => {
    expect(normalizeModelName('sonnet')).toBe('claude-sonnet-4-6');
    expect(normalizeModelName('opus')).toBe('claude-opus-4-6');
    expect(normalizeModelName('haiku')).toBe('claude-haiku-4-5');
    expect(normalizeModelName('fable')).toBe('claude-fable-5-2');
    expect(normalizeModelName('anthropic/sonnet')).toBe('claude-sonnet-4-6');
    expect(normalizeModelName('group/gpt-6.3-astra')).toBe('gpt-6.3-astra');
    expect(normalizeModelName('deepseek-flash[1m]')).toBe('deepseek-flash');
    expect(normalizeModelName('claude-opus-4-6[1m]')).toBe('claude-opus-4-6');
    expect(normalizeModelName('-high')).toBeNull();

    expect(normalizeAgyDisplayModel('')).toBe('');
    expect(normalizeAgyDisplayModel('Gemini 4 Neon')).toBe('gemini-4-neon');

    // Exact pricing for new models
    expect(resolveModelRatesDetailed('group/gpt-6.3-astra')).toEqual({
      rates: { input: 1e-5, cacheRead: 1e-6, cacheWrite: 1.25e-5, output: 5e-5 },
      estimated: false,
    });
    expect(resolveModelRatesDetailed('GPT-5.4')?.estimated).toBe(false);
    expect(resolveModelRatesDetailed('claude-fable-9-9')?.estimated).toBe(true);
    expect(resolveModelRatesDetailed('')).toBeNull();
    expect(resolveModelRates('unknown-xyz')).toBeNull();

    // getModelPriceRates: skips empty, unknown, duplicates, unpriced; flags estimated; sorts
    const rates = getModelPriceRates([
      '',
      'unknown',
      'gpt-6.3-astra',
      'GPT-6.3-ASTRA',
      'unpriced-x',
      'claude-opus-9',
    ]);
    expect(rates.map((r) => r.model)).toEqual(['claude-opus-9', 'gpt-6.3-astra']);
    expect(rates[0]!.estimated).toBe(true);
    expect(rates[1]!.estimated).toBeUndefined();

    // Non-positive / NaN numeric guards + positive cacheWrite
    expect(estimateCostUsd('gpt-5.4', -1, Number.NaN, -2, -5)).toBe(0);
    expect(estimateCostUsd('claude-sonnet-4-6', 0, 0, 1_000_000, 0)).toBeCloseTo(3.75, 6);
    expect(estimateCacheSavingsUsd('gpt-5.4', -10)).toBe(0);
    expect(estimateCacheSavingsUsd('gpt-5.4', Number.NaN)).toBe(0);
  });
});

describe('usage.ts coverage (Codex 0.179.0 token_usage_record, Claude subagents, Pi/OMP, remote feed)', () => {
  it('parses timestamps, dates, and unpackRemoteUsageFeed edge cases', () => {
    expect(toShanghaiDate(Number.NaN)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(parseTimestampMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(parseTimestampMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(parseTimestampMs(42)).toBeNull();
    expect(parseTimestampMs('   ')).toBeNull();
    expect(parseTimestampMs('1700000000')).toBe(1_700_000_000_000);
    expect(parseTimestampMs('not-a-date')).toBeNull();
    expect(parseTimestampMs({})).toBeNull();

    expect(unpackRemoteUsageFeed(null, '2026-12-01T00:00:00Z')).toBeNull();
    expect(unpackRemoteUsageFeed({ schema_version: 2 }, '2026-12-01T00:00:00Z')).toBeNull();
    expect(unpackRemoteUsageFeed({ schema_version: 1, rows: 'bad' }, '2026-12-01T00:00:00Z')).toBeNull();

    const unpacked = unpackRemoteUsageFeed(
      {
        schema_version: 1,
        generated_at: '2026-12-05T00:00:00Z',
        harnesses: ['Codex', 123],
        models: ['group/gpt-6.3-astra', null],
        columns: ['date', 'h', 'm', 'in', 'cr', 'cw', 'out', 'cost', 'turns', 'sessions'],
        rows: [
          ['bad-date', 0, 0, 1, 0, 0, 1, 0, 1, 1],
          ['2026-12-05', 0, 0, 100, 20, 0, 50, 0.01, 1, 1],
          ['2026-12-05', 99, 99, 10, 0, 0, 10, 0, 1, 1],
          null,
          { date: 'bad' },
          {
            date: '2026-12-05',
            input: 10,
            cache_read: 5,
            cache_write: 1,
            output: 20,
            cost: 0.02,
            turns: 1,
            sessions: 1,
          },
          {
            date: '2026-12-05',
            harness: 'Claude',
            model: 'opus',
            in: 1,
            cr: 2,
            cw: 3,
            out: 4,
            cost_usd: 0.03,
          },
        ],
        machines: [
          null,
          { machine_id: 'no-rows' },
          {
            id: 'box-1',
            label: 'Box 1',
            updatedAt: '2026-12-05T01:00:00Z',
            rows: [['2026-12-05', 0, 0, 10, 0, 0, 20, 0.001, 1, 1]],
          },
          {
            machine_id: 'box-2',
            rows: [],
          },
        ],
      },
      '2026-12-01T00:00:00Z',
    );
    expect(unpacked?.updatedAt).toBe('2026-12-05T00:00:00Z');
    expect(unpacked?.rows).toHaveLength(4);
    expect(unpacked?.rows[0]?.model).toBe('gpt-6.3-astra');
    expect(unpacked?.machines).toHaveLength(2);
    expect(unpacked?.machines[1]?.updatedAt).toBe('2026-12-05T00:00:00Z');

    // Fallback when updated_at/generated_at/columns omitted
    const minimal = unpackRemoteUsageFeed(
      {
        schema_version: 1,
        harnesses: ['Codex'],
        models: ['gpt-5.4'],
        rows: [['2026-12-05', 0, 0, 1, 0, 0, 1, 0, 1, 1]],
      },
      '2026-12-02T00:00:00Z',
    );
    expect(minimal?.updatedAt).toBe('2026-12-02T00:00:00Z');
  });

  it('prefers Codex 0.179.0 token_usage_record over token_count (no double-count) and handles fallback', () => {
    const homeDir = makeTempDir('pd-codex-home-');
    const dataDir = makeTempDir('pd-codex-data-');
    const nowMs = Date.parse('2026-12-22T09:00:00Z');

    // File 1: Codex 0.179.0 with BOTH token_usage_record AND event_msg/token_count + duplicate response_id
    const f1 = path.join(
      homeDir,
      '.codex/sessions/2026/12/22/rollout-11111111-1111-1111-1111-111111111111.jsonl',
    );
    writeJsonl(f1, [
      {
        type: 'session_meta',
        timestamp: '2026-12-22T08:36:50.000Z',
        payload: { id: 'sess-0179', model: 'gpt-5.4' },
      },
      {
        type: 'turn_context',
        timestamp: '2026-12-22T08:36:51.000Z',
        payload: { model: 'group/gpt-6.3-astra' },
      },
      'not-json',
      null,
      {
        type: 'token_usage_record',
        timestamp: '2026-12-22T08:36:59.000Z',
        payload: {
          response_id: 'resp_1',
          model: 'group/gpt-6.3-astra',
          usage: {
            input_tokens: 1000,
            cached_input_tokens: 200,
            cache_write_input_tokens: 0,
            output_tokens: 400,
          },
        },
      },
      // Duplicate response_id must be ignored
      {
        type: 'token_usage_record',
        timestamp: '2026-12-22T08:37:00.000Z',
        payload: {
          response_id: 'resp_1',
          model: 'group/gpt-6.3-astra',
          usage: {
            input_tokens: 1000,
            cached_input_tokens: 200,
            cache_write_input_tokens: 0,
            output_tokens: 400,
          },
        },
      },
      // Matching token_count must NOT double-count
      {
        type: 'event_msg',
        timestamp: '2026-12-22T08:36:59.100Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 1000, cached_input_tokens: 200, output_tokens: 400 },
            last_token_usage: { input_tokens: 1000, cached_input_tokens: 200, output_tokens: 400 },
          },
        },
      },
      // Second token_usage_record without explicit model falls back to turn_context currentModel
      {
        type: 'response_item',
        timestamp: '2026-12-22T08:37:10.000Z',
        payload: { type: 'function_call_output' },
      },
      {
        type: 'token_usage_record',
        timestamp: '2026-12-22T08:37:15.000Z',
        payload: {
          usage: {
            input_tokens: 500,
            cached_input_tokens: 0,
            cache_write_input_tokens: 0,
            output_tokens: 250,
          },
        },
      },
      // stepStartTsMs > maxDurationMs while lastTsMs is 5s ago -> uses lastTsMs fallback
      {
        type: 'event_msg',
        timestamp: '2026-12-22T08:38:00.000Z',
        payload: { type: 'user_message' },
      },
      {
        type: 'response_item',
        timestamp: '2026-12-22T08:50:00.000Z',
        payload: { type: 'other' },
      },
      {
        type: 'token_usage_record',
        timestamp: '2026-12-22T08:50:05.000Z',
        payload: {
          model: '<synthetic>',
          usage: { input_tokens: 10, output_tokens: 200 },
        },
      },
      {
        type: 'token_usage_record',
        timestamp: '2026-12-22T08:50:10.000Z',
        payload: {
          usage: { input_tokens: 100, output_tokens: 200 },
        },
      },
      // Zero-token record is ignored
      {
        type: 'token_usage_record',
        timestamp: '2026-12-22T08:50:20.000Z',
        payload: { usage: { input_tokens: 0, output_tokens: 0 } },
      },
    ]);

    // File 2: Legacy token_count only, with counter reset (with and without last_token_usage) + duration via lastTsMs
    const f2 = path.join(
      homeDir,
      '.codex/archived_sessions/rollout-22222222-2222-2222-2222-222222222222.jsonl',
    );
    writeJsonl(f2, [
      'bad-meta',
      { type: 'session_meta', payload: { id: 'sess-legacy' } },
      { type: 'turn_context', timestamp: '2026-12-22T08:40:00.000Z', payload: { model: 'gpt-5.3-codex' } },
      {
        type: 'event_msg',
        timestamp: '2026-12-22T08:40:05.000Z',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 600, cached_input_tokens: 100, output_tokens: 300 } },
        },
      },
      // Reset WITH last_token_usage
      {
        type: 'event_msg',
        timestamp: '2026-12-22T08:40:10.000Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 400, cached_input_tokens: 0, output_tokens: 200 },
            last_token_usage: { input_tokens: 400, cached_input_tokens: 0, output_tokens: 200 },
          },
        },
      },
      // Reset WITHOUT last_token_usage
      {
        type: 'event_msg',
        timestamp: '2026-12-22T08:40:15.000Z',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 200, cached_input_tokens: 0, output_tokens: 160 } },
        },
      },
      // Missing timestamp + no model fallback -> uses lastTsMs
      {
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 300, cached_input_tokens: 0, output_tokens: 200 } },
        },
      },
      // Synthesized token_usage_record with empty usage falls back to token_count
      {
        type: 'token_usage_record',
        timestamp: '2026-12-22T08:40:20.000Z',
        payload: { usage: { input_tokens: 0, output_tokens: 0 } },
      },
    ]);

    // Missing timestamp + no model fallback -> uses lastTsMs; plus malformed session_meta line and non-UUID filename
    const f3 = path.join(homeDir, '.codex/sessions/plain-stem.jsonl');
    writeJsonl(f3, [
      '{ "type": "session_meta", broken',
      { type: 'session_meta', payload: {} },
      {
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 100, output_tokens: 10 } },
        },
      },
      { type: 'event_msg', payload: { type: 'token_count', info: {} } },
    ]);
    // Legacy token_count with stepStartTsMs > maxDurationMs falling back to lastTsMs + UUID filename without session_meta id
    const f4 = path.join(
      homeDir,
      '.codex/sessions/2026/12/22/rollout-33333333-3333-3333-3333-333333333333.jsonl',
    );
    writeJsonl(f4, [
      { type: '' },
      { type: 'session_meta' },
      { type: 'event_msg', timestamp: '2026-12-22T07:59:00.000Z', payload: { type: 'task_started' } },
      { type: 'turn_context', timestamp: '2026-12-22T08:00:00.000Z', payload: {} },
      { type: 'response_item', timestamp: '2026-12-22T08:20:00.000Z', payload: { type: 'other' } },
      {
        type: 'event_msg',
        timestamp: '2026-12-22T08:20:05.000Z',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 500, output_tokens: 200 } },
        },
      },
      { type: 'event_msg', timestamp: '2026-12-22T08:20:10.000Z', payload: { type: 'token_count' } },
      {
        type: 'event_msg',
        timestamp: '2026-12-22T08:20:15.000Z',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 500, output_tokens: 200 } },
        },
      },
    ]);
    // Equal-size newer mtime candidate hits pickBestByKey tie-breaker
    const f3Dup = path.join(homeDir, '.codex/archived_sessions/plain-stem.jsonl');
    fs.copyFileSync(f3, f3Dup);
    const futureTime = new Date(Date.now() + 10_000);
    fs.utimesSync(f3Dup, futureTime, futureTime);

    const svc = new UsageAnalyticsService({
      homeDir,
      dataDir,
      machineName: () => '   ',
      getFeedUrl: () => '',
      now: () => nowMs,
    });
    const { rows, speed } = svc.scanLocal();

    const astra = rows.find((r) => r.model === 'gpt-6.3-astra');
    expect(astra).toBeDefined();
    expect(astra!.outputTokens).toBe(850); // 400 + 250 + 200 (NOT double-counted!)
    expect(astra!.inputTokens).toBe(1400); // (1000-200) + 500 + 100
    expect(astra!.cacheReadTokens).toBe(200);
    expect(astra!.turns).toBe(3);

    const legacy = rows.find((r) => r.model === 'gpt-5.3-codex');
    expect(legacy).toBeDefined();
    expect(legacy!.outputTokens).toBe(700); // 300 + 200 + 160 + 40
    expect(speed.machineName).toBe(os.hostname());
    expect(speed.models.some((m) => m.model === 'gpt-6.3-astra')).toBe(true);
  });

  it('covers AGY, Claude subagents, managed events, Pi/OMP, symlink loops, cache pruning, and remote feed errors', async () => {
    const homeDir = makeTempDir('pd-all-home-');
    const dataDir = makeTempDir('pd-all-data-');
    const nowMs = Date.parse('2026-12-22T10:00:00Z');

    // AGY: duplicate conv across antigravity and antigravity-alt + backup ignored + invalid lines + CHECKPOINT
    const agy1 = path.join(
      homeDir,
      '.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl',
    );
    const agy2 = path.join(
      homeDir,
      '.gemini/antigravity-backup/brain/conv-b/.system_generated/logs/transcript.jsonl',
    );
    writeJsonl(agy2, [{ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon', output_tokens: 999 }]);
    writeJsonl(agy1, [
      'bad-json',
      null,
      {
        type: 'SYSTEM_MESSAGE',
        text: 'The user changed setting `Model Selection` from Auto to Gemini 4 Neon.',
      },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-22T09:50:00Z',
        output_tokens: 200,
        tool_calls: [{ name: 'x' }],
      },
      { type: 'SYSTEM_MESSAGE', created_at: '2026-12-22T09:50:04Z', text: 'tool done' },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-22T09:50:05Z',
        model: '<synthetic>',
        output_tokens: 500,
      },
      {
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-22T09:50:06Z',
        model: 'gemini-4-neon',
        input_tokens: 0,
        output_tokens: 0,
      },
      { type: 'CHECKPOINT', input_tokens: 100, output_tokens: 50 },
    ]);

    // Claude subagent + streaming tie-breakers + api-request + chunk span + prevEvent fallback + symlink loop + node_modules skip
    const clSub = path.join(homeDir, '.claude/projects/proj-a/sess-parent/subagents/sub1.jsonl');
    writeJsonl(clSub, [
      'bad',
      null,
      { type: 'api-request', timestamp: '2026-12-22T09:51:00Z' },
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:51:05Z',
        message: { id: 'm1', model: 'opus', usage: { input_tokens: 100, output_tokens: 200 } },
      },
      // Higher output wins
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:51:06Z',
        message: { id: 'm1', model: 'opus', usage: { input_tokens: 100, output_tokens: 260 } },
      },
      // Same output, higher cache_read wins
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:51:07Z',
        message: {
          id: 'm1',
          model: 'opus',
          usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 260 },
        },
      },
      // Same output & input, later index wins
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:51:08Z',
        message: {
          id: 'm1',
          model: 'opus',
          usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 260 },
        },
      },
      // Chunk span only (no api-request)
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:52:00Z',
        message: { id: 'm2', model: 'sonnet', usage: { input_tokens: 50, output_tokens: 100 } },
      },
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:52:05Z',
        message: { id: 'm2', model: 'sonnet', usage: { input_tokens: 50, output_tokens: 250 } },
      },
      // prevEvent fallback (non-assistant)
      { type: 'user', timestamp: '2026-12-22T09:53:00Z' },
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:53:04Z',
        message: { id: 'm3', model: 'haiku', usage: { input_tokens: 10, output_tokens: 200 } },
      },
    ]);
    fs.mkdirSync(path.join(homeDir, '.claude/projects/node_modules'), { recursive: true });
    const realFileLink = path.join(homeDir, '.claude/projects/proj-a/alias.jsonl');
    fs.symlinkSync(clSub, realFileLink);
    const loopDir = path.join(homeDir, '.claude/projects/loop');
    fs.symlinkSync(path.join(homeDir, '.claude/projects'), loopDir);

    // Managed events file
    const managedLog = path.join(dataDir, 'events/s_1.jsonl');
    writeJsonl(managedLog, [
      'bad',
      {},
      {
        sessionId: 's_1',
        timestamp: '2026-12-22T09:55:00Z',
        payload: { type: 'turn_start', turnId: 'sh', engine: 'shell' },
      },
      {
        sessionId: 's_1',
        timestamp: '2026-12-22T09:55:05Z',
        payload: { type: 'turn_end', turnId: 'sh', status: 'completed', durationMs: 5000 },
      },
      {
        sessionId: 's_1',
        timestamp: '2026-12-22T09:55:10Z',
        payload: { type: 'turn_start', turnId: 'm1', engine: 'claude' },
      },
      {
        sessionId: 's_1',
        timestamp: '2026-12-22T09:55:15Z',
        payload: {
          type: 'turn_end',
          turnId: 'm1',
          status: 'completed',
          durationMs: 5000,
          usage: {
            inputTokens: 100,
            outputTokens: 250,
            ttftMs: 500,
            model: 'claude-sonnet-4-6',
            costUsd: 0.01,
          },
        },
      },
      // Unknown model with tokens -> 'unknown'
      {
        sessionId: 's_1',
        timestamp: '2026-12-22T09:55:25Z',
        payload: {
          type: 'turn_end',
          turnId: 'm2',
          status: 'completed',
          durationMs: 4000,
          usage: { inputTokens: 10, outputTokens: 200, decodeMs: 1000, decodeTps: 200 },
        },
      },
      // Zero tokens, no model -> skipped
      {
        sessionId: 's_1',
        timestamp: '2026-12-22T09:55:30Z',
        payload: { type: 'turn_end', turnId: 'm3', status: 'completed' },
      },
    ]);

    // Pi & Oh My Pi files
    const piLog = path.join(homeDir, '.pi/agent/sessions/s1.jsonl');
    writeJsonl(piLog, [
      'bad',
      null,
      { type: 'session', id: 'pi-sess-1' },
      { type: 'other' },
      {
        type: 'message',
        id: 'pi-m1',
        timestamp: '2026-12-22T09:56:00Z',
        message: {
          role: 'assistant',
          model: 'deepseek-flash',
          duration: 4000,
          ttft: 500,
          usage: { input: 100, cacheRead: 50, cacheWrite: 0, output: 200, cost: { total: 0.02 } },
        },
      },
      // Duplicate response key skipped
      {
        type: 'message',
        id: 'pi-m1',
        message: { role: 'assistant', model: 'deepseek-flash', usage: { input: 100, output: 200 } },
      },
      // Synthetic model skipped
      {
        type: 'usage',
        id: 'pi-u0',
        model: '<synthetic>',
        usage: { input: 10, output: 20 },
      },
      // Zero tokens skipped
      {
        type: 'usage',
        id: 'pi-u1',
        model: 'deepseek-flash',
        usage: { input: 0, output: 0 },
      },
      // Valid model_usage without recorded cost (uses estimateCostUsd)
      {
        type: 'model_usage',
        id: 'pi-u2',
        model: 'deepseek-flash',
        duration: 3000,
        ttft: 300,
        usage: { input: 50, output: 200 },
      },
      // Out-of-range speed sample filtered out (duration too short & tps too high)
      {
        type: 'usage',
        id: 'pi-u3',
        model: 'deepseek-flash',
        duration: 1000,
        usage: { input: 50, output: 500 },
      },
      {
        type: 'usage',
        id: 'pi-u4',
        model: 'deepseek-flash',
        duration: 2000,
        usage: { input: 50, output: 5000 }, // 2500 tok/s > MAX_EFFECTIVE_TPS
      },
    ]);

    const feedUrl = 'https://usage.example.com/feed.json';
    let currentUrl = feedUrl;
    let mode: 'ok' | 'http' | 'badjson' | 'abort' | 'nonerr' = 'ok';
    const fetchImpl = vi.fn(async () => {
      if (mode === 'http') return new Response('nope', { status: 500 });
      if (mode === 'badjson') return new Response(JSON.stringify({ schema_version: 9 }), { status: 200 });
      if (mode === 'abort') {
        const e = new Error('aborted');
        e.name = 'AbortError';
        throw e;
      }
      if (mode === 'nonerr') throw 'raw failure';
      return new Response(
        JSON.stringify({
          schema_version: 1,
          updated_at: '2026-12-22T09:59:00Z',
          harnesses: ['Codex'],
          models: ['gpt-6.3-astra'],
          rows: [['2026-12-22', 0, 0, 10, 5, 0, 20, 0.01, 1, 1]],
          machines: [],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    let clock = nowMs;
    const svc = new UsageAnalyticsService({
      homeDir,
      dataDir,
      machineName: 'box-1',
      getFeedUrl: () => currentUrl,
      fetchImpl,
      remoteCacheTtlMs: 60_000,
      now: () => clock,
    });

    // Empty local fallback with non-Error failure
    mode = 'nonerr';
    const dashFailNoCache = await svc.getDashboard({
      live: { activeTurns: 0, runningSessions: 0, pendingApprovals: 0 } as never,
    });
    expect(dashFailNoCache.feed.source).toBe('local');
    expect(dashFailNoCache.feed.feedError).toBe('Failed to fetch usage feed');

    // Fetch OK -> cached hit on next call
    mode = 'ok';
    const dashOk = await svc.getDashboard({
      refresh: true,
      live: { activeTurns: 0, runningSessions: 0, pendingApprovals: 0 } as never,
    });
    expect(dashOk.feed.source).toBe('remote');
    expect(dashOk.pricing?.some((p) => p.model === 'gpt-6.3-astra')).toBe(true);
    const callsAfterOk = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    await svc.getDashboard({ live: { activeTurns: 0, runningSessions: 0, pendingApprovals: 0 } as never });
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsAfterOk);

    // Refresh with HTTP error falls back to stale cache
    mode = 'http';
    const dashStale = await svc.getDashboard({
      refresh: true,
      live: { activeTurns: 0, runningSessions: 0, pendingApprovals: 0 } as never,
    });
    expect(dashStale.feed.source).toBe('remote');
    expect(dashStale.feed.feedError).toBe('HTTP 500');

    // Refresh with invalid schema & abort error
    svc.invalidateRemoteCache();
    mode = 'badjson';
    const dashBad = await svc.getDashboard({
      live: { activeTurns: 0, runningSessions: 0, pendingApprovals: 0 } as never,
    });
    expect(dashBad.feed.feedError).toContain('Invalid usage feed payload');

    mode = 'abort';
    const dashAbort = await svc.getDashboard({
      live: { activeTurns: 0, runningSessions: 0, pendingApprovals: 0 } as never,
    });
    expect(dashAbort.feed.feedError).toContain('timed out');

    // Trigger safeRealpath catch + TOCTOU statSync returning null across claude/codex/pi scanners
    const skipClaude = path.join(homeDir, '.claude/projects/proj-a/skip-toctou.jsonl');
    const skipCodex = path.join(homeDir, '.codex/sessions/skip-toctou.jsonl');
    const skipPi = path.join(homeDir, '.pi/agent/sessions/skip-toctou.jsonl');
    writeJsonl(skipClaude, []);
    writeJsonl(skipCodex, []);
    writeJsonl(skipPi, []);
    vi.spyOn(fs, 'realpathSync').mockImplementationOnce(() => {
      throw new Error('ELOOP');
    });
    const origStatSync = fs.statSync.bind(fs);
    let skippedCl = false;
    let skippedCx = false;
    let skippedPi = false;
    vi.spyOn(fs, 'statSync').mockImplementation((p, ...args) => {
      const s = String(p);
      if (!skippedCl && s === skipClaude) {
        skippedCl = true;
        throw new Error('ENOENT');
      }
      if (!skippedCx && s === skipCodex) {
        skippedCx = true;
        throw new Error('ENOENT');
      }
      if (!skippedPi && s === skipPi) {
        skippedPi = true;
        throw new Error('ENOENT');
      }
      return origStatSync(p, ...args);
    });
    svc.scanLocal();
    vi.restoreAllMocks();

    // Delete files and re-scan to exercise cache pruning (including codexHeaderCache)
    fs.unlinkSync(agy1);
    fs.unlinkSync(piLog);
    const tmpCodex = path.join(homeDir, '.codex/sessions/temp-prune.jsonl');
    writeJsonl(tmpCodex, [{ type: 'session_meta', payload: { id: 'prune-id' } }]);
    svc.scanLocal();
    fs.unlinkSync(tmpCodex);
    clock += 1000;
    svc.scanLocal();

    // Extra edge cases: empty-type record, empty Model Selection, no-model PLANNER_RESPONSE, Claude out-of-order timestamps + non-dir .claude-file + empty-name events
    const agyExtra = path.join(
      homeDir,
      '.gemini/antigravity/brain/conv-2/.system_generated/logs/transcript.jsonl',
    );
    writeJsonl(agyExtra, [
      { type: '' },
      { type: 'SYSTEM_MESSAGE', text: 'The user changed setting `Model Selection` from Auto to None.' },
      { type: 'PLANNER_RESPONSE', created_at: '2026-12-22T09:50:00Z', input_tokens: 50, output_tokens: 50 },
      { type: 'CHECKPOINT', input_tokens: 10, output_tokens: 10 },
    ]);
    // Subagent without sessionId uses parentParentName; regular file without sessionId uses fileStem
    const clSubNoSid = path.join(homeDir, '.claude/projects/proj-a/parent-dir/subagents/sub-nosid.jsonl');
    writeJsonl(clSubNoSid, [
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:50:00Z',
        message: { id: 'ns1', model: 'haiku', usage: { input_tokens: 10, output_tokens: 20 } },
      },
    ]);
    const clExtra = path.join(homeDir, '.claude/projects/proj-a/sess-extra.jsonl');
    writeJsonl(clExtra, [
      { timestamp: '2026-12-22T09:50:00Z', message: { id: 'e1', model: '', usage: { input_tokens: 10 } } },
      { message: { id: 'e2', model: 'sonnet', usage: { input_tokens: 10, output_tokens: 20 } } },
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:50:10Z',
        requestId: 'req-1',
        message: { model: 'sonnet', usage: { input_tokens: 10, output_tokens: 20 } },
      },
      {
        type: 'assistant',
        timestamp: '2026-12-22T09:50:05Z',
        requestId: 'req-1',
        message: { model: 'sonnet', usage: { input_tokens: 10, output_tokens: 20 } },
      },
      {
        type: 'assistant',
        uuid: 'uuid-only-1',
        message: { model: 'sonnet', usage: { input_tokens: 10, output_tokens: 20 } },
      },
    ]);
    // Unstatable/non-file entries inside scanners
    const brokenAgyLog = path.join(
      homeDir,
      '.gemini/antigravity/brain/broken/.system_generated/logs/transcript.jsonl',
    );
    fs.mkdirSync(path.dirname(brokenAgyLog), { recursive: true });
    fs.symlinkSync(path.join(homeDir, 'missing-target-agy'), brokenAgyLog);
    fs.writeFileSync(path.join(homeDir, '.claude-file'), '', 'utf8');
    fs.writeFileSync(path.join(homeDir, '.pi-file'), '', 'utf8');
    fs.writeFileSync(path.join(dataDir, 'events/ignore.txt'), '', 'utf8');
    fs.mkdirSync(path.join(dataDir, 'events/dir.jsonl'), { recursive: true });
    // Broken symlink in .claude/projects triggers safeRealpath catch
    fs.symlinkSync(
      path.join(homeDir, 'missing-target'),
      path.join(homeDir, '.claude/projects/dangling.jsonl'),
    );

    // Managed event with non-numeric machineName slug fallback -> 'local' + extra branches (incl. output-only unique model for 0 promptDenom)
    writeJsonl(path.join(dataDir, 'events/s_extra.jsonl'), [
      { sessionId: '', timestamp: '', payload: { type: 'other' } },
      {
        sessionId: '',
        timestamp: '',
        payload: { type: 'turn_start', turnId: 'x0', engine: 'claude', model: 'gpt-6.1-terra' },
      },
      {
        sessionId: '',
        timestamp: '',
        payload: {
          type: 'turn_end',
          turnId: 'x0',
          status: 'completed',
          durationMs: 4000,
          usage: { outputTokens: 200 },
        },
      },
      {
        sessionId: '',
        timestamp: '',
        payload: {
          type: 'turn_end',
          turnId: 'x1',
          status: 'completed',
          durationMs: 4000,
          usage: { outputTokens: 200, ttftMs: 5000 },
        },
      },
      {
        sessionId: '',
        timestamp: '',
        payload: {
          type: 'turn_end',
          turnId: 'x2',
          status: 'completed',
          durationMs: 4000,
          usage: { inputTokens: 10, outputTokens: 200, ttftMs: 3000 },
        },
      },
    ]);
    // Pi extra: non-assistant message, missing usageObj, unknown model in remote feed
    writeJsonl(path.join(homeDir, '.pi/agent/sessions/s_extra.jsonl'), [
      { type: 'message', message: { role: 'user' } },
      { type: 'usage', model: 'deepseek-flash' },
    ]);
    const extraFeed = unpackRemoteUsageFeed(
      {
        schema_version: 1,
        harnesses: [null],
        models: ['<synthetic>'],
        rows: [['2026-12-22', 0, 0, 1, 0, 0, 1, 0, 1, 1], { date: '2026-12-22', model: '<synthetic>' }],
      },
      '2026-12-22T00:00:00Z',
    );
    expect(extraFeed?.rows[0]?.model).toBe('<synthetic>');

    // Managed event with non-numeric machineName slug fallback -> 'local'
    const managedNonSlug = new UsageAnalyticsService({
      homeDir,
      dataDir,
      machineName: '!!!',
      getFeedUrl: () => '',
      now: () => nowMs,
    });
    expect(managedNonSlug.scanLocal().speed.machineName).toBe('!!!');
    const localDash = await managedNonSlug.getDashboard({
      live: { activeTurns: 0, runningSessions: 0, pendingApprovals: 0 } as never,
    });
    expect(localDash.feed.machines[0]!.id).toBe('local');

    // Empty home/data returns source: 'none'
    currentUrl = '';
    const emptySvc = new UsageAnalyticsService({
      homeDir: makeTempDir('pd-empty-h-'),
      dataDir: makeTempDir('pd-empty-d-'),
      getFeedUrl: () => '',
      now: () => nowMs,
    });
    const emptyDash = await emptySvc.getDashboard({
      live: { activeTurns: 0, runningSessions: 0, pendingApprovals: 0 } as never,
    });
    expect(emptyDash.feed.source).toBe('none');
    expect(emptyDash.speed.models).toEqual([]);
  });

  it('covers unreadable log file catch handlers cleanly', () => {
    const homeDir = makeTempDir('pd-unr-h-');
    const dataDir = makeTempDir('pd-unr-d-');
    const files = [
      path.join(homeDir, '.gemini/antigravity/brain/c1/.system_generated/logs/transcript.jsonl'),
      path.join(homeDir, '.claude/projects/p1/s1.jsonl'),
      path.join(homeDir, '.codex/sessions/r1.jsonl'),
      path.join(dataDir, 'events/m1.jsonl'),
      path.join(homeDir, '.omp/agent/sessions/o1.jsonl'),
    ];
    for (const f of files) writeJsonl(f, []);
    const origRead = fs.readFileSync.bind(fs);
    const origOpen = fs.openSync.bind(fs);
    vi.spyOn(fs, 'openSync').mockImplementation((p, ...args) => {
      if (String(p).endsWith('r1.jsonl')) throw new Error('EACCES');
      return origOpen(p, ...args);
    });
    vi.spyOn(fs, 'readFileSync').mockImplementation((p, ...args) => {
      if (files.includes(String(p))) throw new Error('EACCES');
      return origRead(p, ...args);
    });
    const svc = new UsageAnalyticsService({ homeDir, dataDir, getFeedUrl: () => '' });
    expect(svc.scanLocal().rows).toEqual([]);
  });
});

describe('system.ts coverage', () => {
  it('detects engines including claude & codex, tailscale, gpu, tmux, disk, ssh config, workspaces, and serverInfo caching', async () => {
    const homeDir = makeTempDir('pd-sys-home-');
    const cwdDir = makeTempDir('pd-sys-cwd-');
    const outDir = makeTempDir('pd-sys-out-');
    fs.mkdirSync(path.join(cwdDir, '.hidden'), { recursive: true });
    fs.mkdirSync(path.join(cwdDir, 'group', 'repo-a', '.git'), { recursive: true });
    fs.mkdirSync(path.join(cwdDir, 'group', '.hidden-in-group'), { recursive: true });
    fs.symlinkSync(outDir, path.join(cwdDir, 'group', 'escape-nested'));
    fs.mkdirSync(path.join(cwdDir, 'group', 'plain-dir'), { recursive: true });
    fs.mkdirSync(path.join(cwdDir, 'direct-repo', '.git'), { recursive: true });
    fs.symlinkSync(outDir, path.join(cwdDir, 'escape-sym'));

    const sshCfg = path.join(homeDir, 'ssh_config');
    fs.writeFileSync(
      sshCfg,
      [
        'Hostname orphan.example.com',
        'Host * !bad ?q',
        'Match host foo',
        'Host "gpu" box-2 # inline comment',
        '  HostName=192.0.2.10 # host comment',
        '  User "ops#1"',
        '  Port 2222',
        '  ProxyJump none',
        'Host jump-box',
        '  Port 99999',
        '  ProxyJump bastion',
        'Host gpu',
        '  Hostname dup.ignored',
        'invalidline',
        "  HostName ''",
      ].join('\n'),
      'utf8',
    );

    let mode: 'ok' | 'fail' | 'badjson' = 'ok';
    let missingBins = new Set<string>();
    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (
        cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (cmd === 'which') {
          const bin = args[0]!;
          if (missingBins.has(bin)) return cb(new Error('not found'), { stdout: '', stderr: '' });
          return cb(null, { stdout: `/usr/bin/${bin}\n`, stderr: '' });
        }
        if (cmd.endsWith('/claude')) return cb(null, { stdout: '2.1.346 (Claude Code)\n', stderr: '' });
        if (cmd.endsWith('/codex')) return cb(null, { stdout: '', stderr: 'codex-cli 0.179.0\n' });
        if (cmd.endsWith('/agy')) return cb(null, { stdout: '', stderr: '' });
        if (cmd.endsWith('/tailscale')) {
          if (mode === 'fail') return cb(new Error('down'), { stdout: '', stderr: 'offline' });
          if (mode === 'badjson') return cb(null, { stdout: '{bad', stderr: '' });
          return cb(null, {
            stdout: JSON.stringify({
              Self: {
                HostName: 'self-host',
                DNSName: 'self.ts.net.',
                TailscaleIPs: ['fd7a::1', '100.64.0.1'],
                Online: true,
              },
              Peer: {
                p1: {
                  ID: 'id1',
                  HostName: 'p1',
                  DNSName: 'p1.ts.net.',
                  TailscaleIPs: ['100.64.0.2'],
                  OS: 'linux',
                  Online: false,
                },
                p2: { TailscaleIPs: ['fd7a::2'], Online: true },
                p3: { TailscaleIPs: [] },
              },
            }),
            stderr: '',
          });
        }
        if (cmd.endsWith('/nvidia-smi')) {
          if (mode === 'fail') return cb(new Error('no gpu'), { stdout: '', stderr: '' });
          return cb(null, {
            stdout: '0, RTX 4090, 50, 1024, 24576, 60\n1, , , , , bad\nshort,line\n',
            stderr: '',
          });
        }
        if (cmd.endsWith('/tmux')) {
          if (mode === 'fail') return cb(new Error('no server'), { stdout: '', stderr: '' });
          return cb(null, { stdout: 'main\t2\t1\t1700000000\n\t1\t0\t\naux\t0\t0\t\n', stderr: '' });
        }
        if (cmd === 'df') {
          if (mode === 'fail') return cb(new Error('df fail'), { stdout: '', stderr: '' });
          return cb(null, {
            stdout:
              'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 400 600 40% /\n',
            stderr: '',
          });
        }
        if (cmd === 'ssh') {
          if (mode === 'fail') {
            const err = Object.assign(new Error('ssh fail'), { stdout: '', stderr: 'conn refused' });
            return cb(err, { stdout: '', stderr: 'conn refused' });
          }
          return cb(null, {
            stdout:
              '0, A40, 80, 10000, 46068, 70\n1, , , , , x\nbad,line\n---PROCS---\n1234, /usr/bin/python3, 9000\nbad,proc\n',
            stderr: '',
          });
        }
        return cb(null, { stdout: 'ok\n', stderr: '' });
      },
    }));
    vi.doMock('../adapters/herdr.js', () => ({
      getHerdrStatus: vi.fn(async () => ({ available: false, running: false, workspaces: [], agents: [] })),
    }));

    const sys = await import('../system.js');
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    fs.mkdirSync(path.join(homeDir, '.ssh'), { recursive: true });
    fs.copyFileSync(sshCfg, path.join(homeDir, '.ssh', 'config'));

    const engines = await sys.detectEngines(true);
    const claude = engines.find((e) => e.id === 'claude');
    const codex = engines.find((e) => e.id === 'codex');
    expect(claude?.version).toBe('2.1.346 (Claude Code)');
    expect(codex?.version).toBe('codex-cli 0.179.0');
    expect(await sys.detectEngines(false)).toBe(engines); // cache hit

    const parsedSsh = sys.parseSshConfig(sshCfg);
    expect(parsedSsh.find((h) => h.alias === 'gpu')).toMatchObject({
      hostname: '192.0.2.10',
      user: 'ops#1',
      port: 2222,
    });
    expect(parsedSsh.find((h) => h.alias === 'jump-box')?.proxyJump).toBe('bastion');
    expect(sys.parseSshConfig(path.join(homeDir, 'missing_ssh'))).toEqual([]);

    const workspaces = sys.discoverWorkspaces(cwdDir, cwdDir);
    expect(workspaces).toContain(path.join(cwdDir, 'group', 'repo-a'));
    expect(workspaces).not.toContain(path.join(cwdDir, 'escape-sym'));

    // Concurrent calls exercise in-flight deduplication
    const [ts1, ts2] = await Promise.all([sys.getTailscaleStatus(false), sys.getTailscaleStatus(false)]);
    expect(ts1.selfIp).toBe('100.64.0.1');
    expect(ts2.peers.length).toBe(3);
    expect((await sys.getTailscaleStatus(false)).online).toBe(true); // cache hit

    const [g1, g2] = await Promise.all([sys.getGpuMetrics(false), sys.getGpuMetrics(false)]);
    expect(g1[0]!.name).toBe('RTX 4090');
    expect(g2[1]!.tempC).toBeUndefined();
    expect((await sys.getGpuMetrics(false)).length).toBe(2); // cache hit

    const [t1, t2] = await Promise.all([sys.getTmuxSessions(false), sys.getTmuxSessions(false)]);
    expect(t1[0]!.attached).toBe(true);
    expect(t2[1]!.createdAt).toBeUndefined();
    expect((await sys.getTmuxSessions(false)).length).toBe(2); // cache hit

    const parsedGpu = sys.parseNvidiaSmiOutput(
      '0, A100, 10, 100, 80000, 45\n, , , , \n---PROCS---\n55, /bin/app, 100\n, , \n0, proc0, 0\n',
    );
    expect(parsedGpu.gpus).toHaveLength(1);
    expect(parsedGpu.processes[0]!.name).toBe('app');
    expect(parsedGpu.processes[1]!.pid).toBe(0);

    // os.loadavg returning empty array covers ?? 0 fallbacks
    vi.spyOn(os, 'loadavg').mockReturnValueOnce([]);
    expect((await sys.getSystemMetrics(cwdDir, true)).loadAvg).toEqual([0, 0, 0]);

    // Remote GPU: unknown host, concurrent ok, cache hit, fail
    expect((await sys.getRemoteSshGpuStatus('unknown', true)).online).toBe(false);
    const [rg1, rg2] = await Promise.all([
      sys.getRemoteSshGpuStatus('gpu', false),
      sys.getRemoteSshGpuStatus('gpu', false),
    ]);
    expect(rg1.online).toBe(true);
    expect(rg2.processes[0]!.name).toBe('python3');
    expect((await sys.getRemoteSshGpuStatus('gpu', false)).online).toBe(true);

    // ServerInfo: fresh hit, alias stamp & clear, stale-while-revalidate, in-flight dedupe
    vi.useFakeTimers();
    const [si1, si2] = await Promise.all([
      sys.getServerInfo(cwdDir, cwdDir, ' alpha '),
      sys.getServerInfo(cwdDir, cwdDir, undefined),
    ]);
    expect(si1.alias).toBe('alpha');
    expect(si2.alias).toBeUndefined();
    const siFresh = await sys.getServerInfo(cwdDir, cwdDir, 'beta');
    expect(siFresh.alias).toBe('beta');
    vi.advanceTimersByTime(5000);
    const siStale = await sys.getServerInfo(cwdDir, cwdDir);
    expect(siStale.alias).toBeUndefined();
    vi.useRealTimers();

    // Error / bad JSON paths
    mode = 'fail';
    expect((await sys.getTailscaleStatus(true)).online).toBe(false);
    expect(await sys.getGpuMetrics(true)).toEqual([]);
    expect(await sys.getTmuxSessions(true)).toEqual([]);
    expect((await sys.getSystemMetrics(cwdDir, true)).diskTotalBytes).toBeUndefined();
    expect((await sys.getRemoteSshGpuStatus('gpu', true)).error).toBe('conn refused');
    mode = 'badjson';
    expect((await sys.getTailscaleStatus(true)).online).toBe(false);

    // Missing binaries
    vi.resetModules();
    missingBins = new Set([
      'agy',
      'claude',
      'codex',
      'opencode',
      'pi',
      'omp',
      'zcode',
      'tailscale',
      'nvidia-smi',
      'tmux',
    ]);
    vi.doMock('node:child_process', () => ({
      execFile: (
        cmd: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (cmd === 'which') return cb(new Error('not found'), { stdout: '', stderr: '' });
        if (cmd === 'df') return cb(null, { stdout: 'header\nbad row\n', stderr: '' });
        return cb(null, { stdout: '', stderr: '' });
      },
    }));
    const sysMiss = await import('../system.js');
    expect((await sysMiss.detectEngines(true)).find((e) => e.id === 'claude')?.available).toBe(false);
    expect((await sysMiss.getTailscaleStatus(true)).available).toBe(false);
    expect(await sysMiss.getGpuMetrics(true)).toEqual([]);
    expect(await sysMiss.getTmuxSessions(true)).toEqual([]);
    expect((await sysMiss.getSystemMetrics(cwdDir, true)).diskTotalBytes).toBeUndefined();
    expect(missingBins.size).toBeGreaterThan(0);

    // Unreadable ssh config, unreadable workspace root/nested, and ssh/tailscale/disk edge cases
    const nestedGroup = path.join(cwdDir, 'group-unreadable');
    fs.mkdirSync(nestedGroup, { recursive: true });
    const origReaddir = fs.readdirSync.bind(fs);
    vi.spyOn(fs, 'readdirSync').mockImplementation((p, ...args) => {
      if (String(p) === nestedGroup) throw new Error('EACCES');
      return origReaddir(p, ...args);
    });
    expect(sysMiss.discoverWorkspaces(cwdDir, cwdDir).length).toBeGreaterThan(0);
    vi.restoreAllMocks();

    // Default allowedRoot omitted in getServerInfo + empty SHELL + tailscale missing Self fields + ssh fail with stdout only + remote empty nvidia-smi
    const prevShell = process.env.SHELL;
    delete process.env.SHELL;
    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (
        cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => {
        if (cmd === 'which') return cb(null, { stdout: `/usr/bin/${args[0]}\n`, stderr: '' });
        if (cmd.endsWith('/tailscale')) {
          return cb(null, {
            stdout: JSON.stringify({
              Self: { TailscaleIPs: ['fd7a::1'], Online: false },
            }),
            stderr: '',
          });
        }
        if (cmd.endsWith('/nvidia-smi')) return cb(null, { stdout: '0, GPU, 1, 2, 3\n', stderr: '' });
        if (cmd === 'df') return cb(null, { stdout: '', stderr: '' });
        if (cmd === 'ssh') {
          const err = Object.assign(new Error('fail'), { stdout: 'ssh stdout err', stderr: '' });
          return cb(err, { stdout: 'ssh stdout err', stderr: '' });
        }
        return cb(null, { stdout: '', stderr: '' });
      },
    }));
    vi.doMock('../adapters/herdr.js', () => ({
      getHerdrStatus: vi.fn(async () => ({ available: false, running: false, workspaces: [], agents: [] })),
    }));
    const sysEdge = await import('../system.js');
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    expect((await sysEdge.detectEngines(true)).find((e) => e.id === 'shell')?.path).toBe('/bin/bash');
    expect((await sysEdge.getTailscaleStatus(true)).selfIp).toBe('fd7a::1');
    expect((await sysEdge.getGpuMetrics(true))[0]!.tempC).toBeUndefined();
    expect((await sysEdge.getRemoteSshGpuStatus('gpu', true)).error).toBe('ssh stdout err');
    expect((await sysEdge.getServerInfo(cwdDir)).allowedRoot).toBe(cwdDir);
    expect(sysEdge.parseNvidiaSmiOutput('0, GPU, 1, 2, 3\n---PROCS---\n5, , 0\n').processes[0]!.name).toBe(
      'proc',
    );
    // SSH host with empty value line, single quotes, lone quote, and Host=empty
    const edgeSshCfg = path.join(homeDir, 'ssh_edge');
    fs.writeFileSync(edgeSshCfg, "Host=\nHost \"\nHost x\n  User 'ops'\n  Hostname\n", 'utf8');
    expect(sysEdge.parseSshConfig(edgeSshCfg)).toEqual([{ alias: 'x', user: 'ops' }]);
    // discoverWorkspaces skips real directories whose realpath escapes allowedRoot (both top-level and nested)
    const escTop = path.join(cwdDir, 'real-esc-top');
    const escNested = path.join(cwdDir, 'group', 'real-esc-nested');
    fs.mkdirSync(escTop, { recursive: true });
    fs.mkdirSync(path.join(escNested, '.git'), { recursive: true });
    const origRealpathSys = fs.realpathSync.bind(fs);
    vi.spyOn(fs, 'realpathSync').mockImplementation((p, ...args) => {
      const s = String(p);
      if (s === escTop || s === escNested) return outDir;
      return origRealpathSys(p, ...args);
    });
    const filteredWs = sysEdge.discoverWorkspaces(cwdDir, cwdDir);
    expect(filteredWs).not.toContain(escTop);
    expect(filteredWs).not.toContain(escNested);
    vi.restoreAllMocks();
    const emptyValCfg = path.join(homeDir, 'ssh_empty_val');
    fs.writeFileSync(emptyValCfg, 'Host y\n  User ""\n', 'utf8');
    expect(sysEdge.parseSshConfig(emptyValCfg)).toEqual([{ alias: 'y' }]);
    // SSH fail with neither stderr nor stdout hits default error message
    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (
        _cmd: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, res: { stdout: string; stderr: string }) => void,
      ) => cb(Object.assign(new Error('fail'), { stdout: '', stderr: '' }), { stdout: '', stderr: '' }),
    }));
    vi.doMock('../adapters/herdr.js', () => ({
      getHerdrStatus: vi.fn(async () => ({ available: false, running: false, workspaces: [], agents: [] })),
    }));
    const sysDefErr = await import('../system.js');
    expect((await sysDefErr.getRemoteSshGpuStatus('gpu', true)).error).toBe(
      'Unable to query remote nvidia-smi over SSH',
    );
    if (prevShell === undefined) delete process.env.SHELL;
    else process.env.SHELL = prevShell;

    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw new Error('EACCES');
    });
    expect(sysMiss.parseSshConfig(sshCfg)).toEqual([]);
    vi.spyOn(fs, 'readdirSync').mockImplementationOnce(() => {
      throw new Error('EACCES');
    });
    expect(sysMiss.discoverWorkspaces(cwdDir, outDir)).toEqual([]);
  });
});
