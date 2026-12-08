import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  DailyTpsPoint,
  LocalSpeedSummary,
  ModelSpeedEntry,
  RecentSpeedSample,
  UsageDashboardResponse,
  UsageFeedSnapshot,
  UsageRow,
} from '@pocket-deck/shared';
import { UsageTab } from '../components/UsageTab';
import { PocketDeckApi } from '../lib/api';
import { formatUsageCompact, formatUsageTooltip } from '../lib/timeline-groups';
import {
  addDays,
  aggregateUsageRows,
  buildDailyDates,
  buildDailyTpsSeries,
  buildDailyUsageSeries,
  buildHeatmapMatrix,
  buildModelLeaderboard,
  buildStackedDailySeries,
  buildYearActivityGrid,
  classifySpeedTier,
  computeFilteredSpeedHeadline,
  computeHeatmapLeveler,
  computePeriodDelta,
  diffDays,
  estimateRowCacheSavingsUsd,
  filterRowsByDate,
  filterRowsByRange,
  filterUsageRows,
  niceChartScale,
  fmtInt,
  fmtMs,
  fmtPct,
  fmtRatePct,
  fmtTok,
  fmtTps,
  fmtTpsNum,
  fmtUsd,
  formatDailyTpsReadout,
  formatDailyUsageReadout,
  formatSyncTime,
  getTodayShanghai,
  machineDisplayLabel,
  selectMachineRows,
  speedTierLabel,
  weekdayMon0,
} from '../lib/usage-analytics';

const SAMPLE_ROWS: UsageRow[] = [
  {
    date: '2026-12-05',
    harness: 'Antigravity',
    model: 'gemini-4-neon',
    inputTokens: 100_000,
    cacheReadTokens: 10_000_000,
    cacheWriteTokens: 500_000,
    outputTokens: 50_000,
    costUsd: 5.925,
    turns: 42,
    sessions: 4,
  },
  {
    date: '2026-12-03',
    harness: 'Claude Code',
    model: 'claude-sonnet-4-6',
    inputTokens: 200_000,
    cacheReadTokens: 4_000_000,
    cacheWriteTokens: 100_000,
    outputTokens: 80_000,
    costUsd: 3.1,
    turns: 18,
    sessions: 2,
  },
  {
    date: '2026-11-20',
    harness: 'Codex',
    model: 'gpt-5-codex',
    inputTokens: 300_000,
    cacheReadTokens: 1_000_000,
    cacheWriteTokens: 0,
    outputTokens: 120_000,
    costUsd: 2.5,
    turns: 15,
    sessions: 1,
  },
  {
    date: '2026-10-01',
    harness: 'Claude Code',
    model: 'claude-opus-4-6',
    inputTokens: 50_000,
    cacheReadTokens: 500_000,
    cacheWriteTokens: 50_000,
    outputTokens: 30_000,
    costUsd: 4.8,
    turns: 6,
    sessions: 1,
  },
];

const SAMPLE_SPEED_MODELS: ModelSpeedEntry[] = [
  {
    model: 'gemini-4-neon',
    samples: 86,
    p10Tps: 112,
    p50Tps: 168,
    p90Tps: 215,
    avgDurationMs: 4200,
    decodeSamples: 12,
    avgTtftMs: 920,
    p50TtftMs: 850,
    decodeP50Tps: 182,
    inputTokens: 100_000,
    cacheReadTokens: 10_000_000,
    cacheWriteTokens: 500_000,
    outputTokens: 50_000,
    totalTokens: 10_650_000,
    cacheHitRate: 0.99,
    outputShare: 0.0047,
    costUsd: 5.925,
    usdPer1MOut: 118.5,
    lastSeenAt: '2026-12-05T08:00:00Z',
    harnesses: [
      {
        harness: 'Antigravity',
        samples: 74,
        p50Tps: 164,
        p90Tps: 210,
        avgDurationMs: 4300,
        outputTokens: 42_000,
        totalTokens: 9_800_000,
        cacheHitRate: 0.991,
        costUsd: 5.2,
      },
      {
        harness: 'PocketDeck',
        samples: 12,
        p50Tps: 182,
        p90Tps: 224,
        avgDurationMs: 3600,
        avgTtftMs: 920,
        decodeP50Tps: 182,
        decodeSamples: 12,
        outputTokens: 8_000,
        totalTokens: 850_000,
        cacheHitRate: 0.97,
        costUsd: 0.725,
      },
    ],
  },
  {
    model: 'claude-sonnet-4-6',
    samples: 35,
    p10Tps: 54,
    p50Tps: 88,
    p90Tps: 120,
    avgDurationMs: 7600,
    inputTokens: 200_000,
    cacheReadTokens: 4_000_000,
    cacheWriteTokens: 100_000,
    outputTokens: 80_000,
    totalTokens: 4_380_000,
    cacheHitRate: 0.952,
    outputShare: 0.0183,
    costUsd: 3.1,
    usdPer1MOut: 38.75,
    lastSeenAt: '2026-12-03T12:00:00Z',
    harnesses: [
      {
        harness: 'Claude Code',
        samples: 35,
        p50Tps: 88,
        p90Tps: 120,
        avgDurationMs: 7600,
        outputTokens: 80_000,
        totalTokens: 4_380_000,
        cacheHitRate: 0.952,
        costUsd: 3.1,
      },
    ],
  },
  {
    model: 'claude-opus-4-6',
    samples: 11,
    p10Tps: 28,
    p50Tps: 44,
    p90Tps: 58,
    avgDurationMs: 14500,
    inputTokens: 50_000,
    cacheReadTokens: 500_000,
    cacheWriteTokens: 50_000,
    outputTokens: 30_000,
    totalTokens: 630_000,
    cacheHitRate: 0.909,
    outputShare: 0.0476,
    costUsd: 4.8,
    usdPer1MOut: 160,
    lastSeenAt: '2026-10-01T12:00:00Z',
    harnesses: [
      {
        harness: 'Claude Code',
        samples: 11,
        p50Tps: 44,
        p90Tps: 58,
        avgDurationMs: 14500,
        outputTokens: 30_000,
        totalTokens: 630_000,
        cacheHitRate: 0.909,
        costUsd: 4.8,
      },
    ],
  },
];

describe('usage-analytics date & range helpers', () => {
  it('computes Asia/Shanghai date boundaries and day spans accurately', () => {
    // 2026-12-05T17:30:00Z is 2026-12-06 01:30 in Asia/Shanghai
    expect(getTodayShanghai(new Date('2026-12-05T17:30:00Z'))).toBe('2026-12-06');
    expect(addDays('2026-12-05', -6)).toBe('2026-11-29');
    expect(diffDays('2026-11-29', '2026-12-05')).toBe(6);
    // 2026-12-05 is Saturday -> Monday-0 index = 5
    expect(weekdayMon0('2026-12-05')).toBe(5);
  });

  it('filters usage rows across today, 7d, 30d, and all ranges', () => {
    const today = '2026-12-05';
    expect(filterRowsByRange(SAMPLE_ROWS, 'today', today)).toHaveLength(1);
    expect(filterRowsByRange(SAMPLE_ROWS, '7d', today)).toHaveLength(2);
    expect(filterRowsByRange(SAMPLE_ROWS, '30d', today)).toHaveLength(3);
    expect(filterRowsByRange(SAMPLE_ROWS, 'all', today)).toHaveLength(4);

    expect(buildDailyDates('today', today, '2026-10-01')).toHaveLength(14);
    expect(buildDailyDates('7d', today, '2026-10-01')).toHaveLength(7);
    expect(buildDailyDates('30d', today, '2026-10-01')).toHaveLength(30);
    // Span > 90 days clamps to 90 days ending today
    expect(buildDailyDates('all', today, '2025-01-01')).toHaveLength(90);
  });
});

describe('usage-analytics machine, cross-filter & ledger aggregation', () => {
  it('selects machine rows and applies harness/model cross-filtering', () => {
    const feed: UsageFeedSnapshot = {
      source: 'remote',
      feedUrlConfigured: true,
      updatedAt: '2026-12-05T09:00:00Z',
      timezone: 'Asia/Shanghai',
      rows: SAMPLE_ROWS,
      machines: [
        {
          id: 'dev-box-a',
          label: 'Workstation A',
          updatedAt: '2026-12-05T09:00:00Z',
          rows: SAMPLE_ROWS.slice(0, 2),
        },
        {
          id: 'laptop-b',
          updatedAt: '2026-12-05T08:30:00Z',
          rows: SAMPLE_ROWS.slice(2),
        },
      ],
    };

    expect(machineDisplayLabel(feed.machines[0]!)).toBe('Workstation A');
    expect(machineDisplayLabel(feed.machines[1]!)).toBe('laptop-b');

    const all = selectMachineRows(feed, null);
    expect(all.rows).toHaveLength(4);
    expect(all.activeMachine).toBeNull();

    const mA = selectMachineRows(feed, 'dev-box-a');
    expect(mA.rows).toHaveLength(2);
    expect(mA.activeMachine?.id).toBe('dev-box-a');

    const filtered = filterUsageRows(all.rows, { harness: 'Claude Code', model: 'claude-sonnet-4-6' });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.date).toBe('2026-12-03');
  });

  it('aggregates ledger metrics and derives consistent cache savings', () => {
    // Exact check: Sonnet pricing $3 in / $0.30 cr / $3.75 cw / $15 out
    // Row 0 has inp=100k, cr=10M, cw=500k, out=50k, cost=$5.925 -> exact cache savings = $27.00
    expect(estimateRowCacheSavingsUsd(SAMPLE_ROWS[0]!)).toBeCloseTo(27.0, 2);

    const summary = aggregateUsageRows(SAMPLE_ROWS, 'tokens');
    expect(summary.totalTokens).toBe(17_080_000);
    expect(summary.uncachedTokens).toBe(1_580_000);
    expect(summary.costUsd).toBeCloseTo(16.325, 3);
    expect(summary.turns).toBe(81);
    expect(summary.sessions).toBe(8);
    expect(summary.activeDays).toBe(4);
    expect(summary.cacheHitRate).toBeCloseTo(15_500_000 / 16_150_000, 4);
    expect(summary.estimatedCacheSavingsUsd).toBeGreaterThan(30);

    // By harness sorted by tokens
    expect(summary.byHarness[0]?.name).toBe('Antigravity');
    // By harness sorted by cost: Claude Code ($7.90) > Antigravity ($5.925) > Codex ($2.50)
    const byCost = aggregateUsageRows(SAMPLE_ROWS, 'cost');
    expect(byCost.byHarness[0]?.name).toBe('Claude Code');
  });
});

describe('usage-analytics charts, heatmap & TPS trend builders', () => {
  it('builds daily series and GitHub-style 7-row heatmap matrix with quartile levels', () => {
    const daily = buildDailyUsageSeries(SAMPLE_ROWS, '7d', '2026-12-05');
    expect(daily).toHaveLength(7);
    expect(daily[0]?.date).toBe('2026-11-29');
    expect(daily[6]?.date).toBe('2026-12-05');
    expect(daily[6]?.totalTokens).toBe(10_650_000);
    expect(daily[5]?.totalTokens).toBe(0);

    const levelOf = computeHeatmapLeveler([0, 10, 20, 40, 80, 160, 320, 640]);
    expect(levelOf(0)).toBe(0);
    expect(levelOf(10)).toBe(1);
    expect(levelOf(640)).toBe(4);

    const matrix = buildHeatmapMatrix(SAMPLE_ROWS, 'tokens', '2026-12-05', 26);
    expect(matrix.weeks).toBe(26);
    expect(matrix.cells).toHaveLength(26 * 7);
    const todayCell = matrix.cells.find((c) => c.date === '2026-12-05');
    expect(todayCell?.isToday).toBe(true);
    expect(todayCell?.row).toBe(5);
    expect(todayCell?.level).toBe(4);
  });

  it('builds unfiltered and filtered daily TPS trend series', () => {
    const dailyTps: DailyTpsPoint[] = [
      {
        date: '2026-12-01',
        samples: 10,
        p50Tps: 95,
        p90Tps: 140,
        outputTokens: 20_000,
        topModel: 'claude-sonnet-4-6',
      },
      {
        date: '2026-12-05',
        samples: 15,
        p50Tps: 165,
        p90Tps: 210,
        avgTtftMs: 900,
        outputTokens: 35_000,
        topModel: 'gemini-4-neon',
      },
    ];
    const recentSamples: RecentSpeedSample[] = [
      {
        timestamp: '2026-12-05T07:00:00Z',
        date: '2026-12-05',
        harness: 'Antigravity',
        model: 'gemini-4-neon',
        outputTokens: 800,
        durationMs: 5000,
        effectiveTps: 160,
        source: 'local-log',
      },
      {
        timestamp: '2026-12-05T08:00:00Z',
        date: '2026-12-05',
        harness: 'PocketDeck',
        model: 'gemini-4-neon',
        outputTokens: 600,
        durationMs: 3200,
        effectiveTps: 187.5,
        ttftMs: 800,
        decodeTps: 200,
        source: 'managed-stream',
      },
      {
        timestamp: '2026-12-03T10:00:00Z',
        date: '2026-12-03',
        harness: 'Claude Code',
        model: 'claude-sonnet-4-6',
        outputTokens: 500,
        durationMs: 6000,
        effectiveTps: 83.3,
        source: 'local-log',
      },
    ];

    const unfiltered = buildDailyTpsSeries(dailyTps, recentSamples, '7d', '2026-12-05');
    expect(unfiltered).toHaveLength(2);
    expect(unfiltered[1]?.p50Tps).toBe(165);

    const filteredByModel = buildDailyTpsSeries(dailyTps, recentSamples, '7d', '2026-12-05', {
      model: 'gemini-4-neon',
    });
    expect(filteredByModel).toHaveLength(1);
    expect(filteredByModel[0]?.date).toBe('2026-12-05');
    expect(filteredByModel[0]?.samples).toBe(2);
    expect(filteredByModel[0]?.p50Tps).toBeCloseTo(180, 1);
    expect(filteredByModel[0]?.avgTtftMs).toBe(800);
  });
});

describe('usage-analytics speed tiers & model leaderboard', () => {
  it('classifies speed tiers using still.fail thresholds (150 / 60)', () => {
    expect(classifySpeedTier(185)).toBe('fast');
    expect(classifySpeedTier(150)).toBe('fast');
    expect(classifySpeedTier(149.9)).toBe('smooth');
    expect(classifySpeedTier(60)).toBe('smooth');
    expect(classifySpeedTier(59.9)).toBe('slow');
    expect(classifySpeedTier(undefined)).toBe('none');
    expect(speedTierLabel('fast')).toBe('极速');
    expect(speedTierLabel('smooth')).toBe('流畅');
    expect(speedTierLabel('slow')).toBe('偏慢');
  });

  it('merges usage + speed entries, sorts by tps/tokens/cost, and scopes by harness', () => {
    const summary = aggregateUsageRows(SAMPLE_ROWS, 'tokens');

    const byTps = buildModelLeaderboard(summary.byModel, SAMPLE_SPEED_MODELS, 'tps');
    expect(byTps.map((r) => r.model)).toEqual([
      'gemini-4-neon',
      'claude-sonnet-4-6',
      'claude-opus-4-6',
      'gpt-5-codex', // no speed -> placed after measured models
    ]);
    expect(byTps[0]?.tier).toBe('fast');
    expect(byTps[1]?.tier).toBe('smooth');
    expect(byTps[2]?.tier).toBe('slow');
    expect(byTps[3]?.hasSpeed).toBe(false);

    const byCost = buildModelLeaderboard(summary.byModel, SAMPLE_SPEED_MODELS, 'cost');
    expect(byCost[0]?.model).toBe('gemini-4-neon');
    expect(byCost[1]?.model).toBe('claude-opus-4-6');

    const byTokens = buildModelLeaderboard(summary.byModel, SAMPLE_SPEED_MODELS, 'tokens');
    expect(byTokens[0]?.model).toBe('gemini-4-neon');
    expect(byTokens[1]?.model).toBe('claude-sonnet-4-6');

    // Harness-scoped leaderboard uses the matching harness speed stats
    const pocketDeckOnly = buildModelLeaderboard([], SAMPLE_SPEED_MODELS, 'tps', {
      harnessFilter: 'PocketDeck',
      includeSpeedOnly: true,
    });
    expect(pocketDeckOnly).toHaveLength(1);
    expect(pocketDeckOnly[0]?.p50Tps).toBe(182);
    expect(pocketDeckOnly[0]?.avgTtftMs).toBe(920);

    const speedSummary: LocalSpeedSummary = {
      scannedAt: '2026-12-05T09:00:00Z',
      scanDurationMs: 42,
      machineName: 'node-1',
      totalSamples: 132,
      managedStreamSamples: 12,
      recent1hSamples: 5,
      recent1hP50Tps: 170,
      overallP50Tps: 130,
      overallP90Tps: 205,
      overallAvgTtftMs: 920,
      filterRule: { minDurationMs: 2000, minOutputTokens: 150, maxDurationMs: 600_000 },
      models: SAMPLE_SPEED_MODELS,
      dailyTps: [],
      recentSamples: [],
    };
    const modelHead = computeFilteredSpeedHeadline(speedSummary, byTps, { model: 'claude-opus-4-6' });
    expect(modelHead.p50Tps).toBe(44);
    expect(modelHead.tier).toBe('slow');
  });
});

describe('usage-analytics compact formatters & conversation micro-metrics', () => {
  it('formats tokens, USD, percentages, TPS, ms, and sync timestamps cleanly', () => {
    expect(fmtTok(0)).toBe('0');
    expect(fmtTok(842)).toBe('842');
    expect(fmtTok(1_240)).toBe('1.24K');
    expect(fmtTok(12_500)).toBe('12.5K');
    expect(fmtTok(184_000)).toBe('184K');
    expect(fmtTok(10_650_000)).toBe('10.7M');
    expect(fmtTok(1_500_000_000)).toBe('1.5B');

    expect(fmtUsd(0)).toBe('$0.00');
    expect(fmtUsd(0.002)).toBe('<$0.01');
    expect(fmtUsd(12.4)).toBe('$12.40');
    expect(fmtUsd(1425.8, true)).toBe('$1,426');

    expect(fmtInt(12345)).toBe('12,345');
    expect(fmtPct(1, 2000)).toBe('<0.1%');
    expect(fmtPct(85, 100)).toBe('85.0%');
    expect(fmtRatePct(0.852)).toBe('85.2%');
    expect(fmtRatePct(undefined)).toBe('—');

    expect(fmtTpsNum(8.46)).toBe('8.5');
    expect(fmtTps(118.4)).toBe('118 tok/s');
    expect(fmtTps(0)).toBe('—');

    expect(fmtMs(420)).toBe('420ms');
    expect(fmtMs(1420)).toBe('1.4s');
    expect(fmtMs(90_000)).toBe('1.5m');
    expect(fmtMs(undefined)).toBe('—');

    expect(formatSyncTime('2026-12-05T06:15:00Z')).toContain('14:15');
    expect(formatDailyUsageReadout(undefined, '2026-12-05')).toBe('2026-12-05 · 0 tokens · $0.00 · 0 轮');
    expect(
      formatDailyTpsReadout(
        {
          date: '2026-12-05',
          samples: 12,
          p50Tps: 150,
          p90Tps: 200,
          avgTtftMs: 1100,
          outputTokens: 5000,
          topModel: 'gemini-4-neon',
        },
        '2026-12-05',
      ),
    ).toBe('2026-12-05 · P50 150 tok/s · P90 200 tok/s · n=12 · TTFT 1.1s · gemini-4-neon');
  });

  it('formats conversation TurnCard micro-metrics preferring decodeTps over effectiveTps without duplicating duration', () => {
    expect(
      formatUsageCompact(
        {
          model: 'gemini-4-neon',
          decodeTps: 118.4,
          effectiveTps: 94.2,
          inputTokens: 4500,
          outputTokens: 600,
          costUsd: 0.04,
        },
        6200,
      ),
    ).toBe('gemini-4-neon · 118 tok/s · 6.2s · $0.04');

    expect(formatUsageCompact({ model: 'claude-sonnet-4-6', effectiveTps: 84.6 }, 3400)).toBe(
      'claude-sonnet-4-6 · 85 tok/s · 3.4s',
    );

    // Duration-only fallback produces no stray separators
    expect(formatUsageCompact(undefined, 1800)).toBe('1.8s');
    expect(formatUsageCompact(undefined)).toBe('');

    // Legacy tokens-only format preserved
    expect(formatUsageCompact({ inputTokens: 12450, outputTokens: 890, costUsd: 0.0042 })).toBe(
      '12.4k/890 tok · $0.0042',
    );

    expect(
      formatUsageTooltip({
        inputTokens: 8000,
        cacheReadTokens: 6000,
        outputTokens: 500,
        ttftMs: 1200,
        decodeTps: 118,
        costUsd: 0.04,
      }),
    ).toBe('8.0k/500 tok · cache 6.0k · TTFT 1.2s · decode 118 tok/s · $0.04');
  });
});

describe('PocketDeckApi usage endpoints', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls GET /api/usage, GET /api/usage?refresh=1, and GET/PUT /api/usage/config', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: string) => {
      if (input.endsWith('/api/usage/config')) {
        return new Response(JSON.stringify({ feedUrl: 'https://example.com/usage.json' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          generatedAt: '2026-12-05T09:00:00Z',
          feed: {
            source: 'local',
            feedUrlConfigured: false,
            updatedAt: '2026-12-05T09:00:00Z',
            timezone: 'Asia/Shanghai',
            rows: [],
            machines: [],
          },
          speed: {
            scannedAt: '2026-12-05T09:00:00Z',
            scanDurationMs: 12,
            machineName: 'node-1',
            totalSamples: 0,
            managedStreamSamples: 0,
            recent1hSamples: 0,
            filterRule: { minDurationMs: 2000, minOutputTokens: 150, maxDurationMs: 600_000 },
            models: [],
            dailyTps: [],
            recentSamples: [],
          },
          live: { activeAgents: 0, workingAgents: 0, blockedAgents: 0, runningSessions: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const api = new PocketDeckApi('http://127.0.0.1:8787', 'secret-token');
    await api.getUsage();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8787/api/usage',
      expect.objectContaining({ headers: expect.any(Headers) }),
    );

    await api.getUsage(true);
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:8787/api/usage?refresh=1', expect.anything());

    const cfg = await api.getUsageConfig();
    expect(cfg.feedUrl).toBe('https://example.com/usage.json');

    const updated = await api.updateUsageConfig({ feedUrl: 'https://example.com/usage.json' });
    expect(updated.feedUrl).toBe('https://example.com/usage.json');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:8787/api/usage/config',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ feedUrl: 'https://example.com/usage.json' }),
      }),
    );
  });
});

describe('UsageTab visibility lifecycle & rendering', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('gates network fetches by visible prop and renders ledger + speed leaderboard when visible', async () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const mockDashboard: UsageDashboardResponse = {
      generatedAt: '2026-12-05T09:00:00Z',
      feed: {
        source: 'local',
        feedUrlConfigured: false,
        updatedAt: '2026-12-05T09:00:00Z',
        timezone: 'Asia/Shanghai',
        rows: SAMPLE_ROWS,
        machines: [],
      },
      speed: {
        scannedAt: '2026-12-05T09:00:00Z',
        scanDurationMs: 25,
        machineName: 'node-1',
        totalSamples: 132,
        managedStreamSamples: 12,
        recent1hSamples: 4,
        recent1hP50Tps: 168,
        overallP50Tps: 132,
        overallP90Tps: 210,
        overallAvgTtftMs: 920,
        filterRule: { minDurationMs: 2000, minOutputTokens: 150, maxDurationMs: 600_000 },
        models: SAMPLE_SPEED_MODELS,
        dailyTps: [
          {
            date: '2026-12-05',
            samples: 14,
            p50Tps: 168,
            p90Tps: 215,
            avgTtftMs: 920,
            outputTokens: 50_000,
            topModel: 'gemini-4-neon',
          },
        ],
        recentSamples: [],
      },
      live: { activeAgents: 2, workingAgents: 1, blockedAgents: 0, runningSessions: 1 },
    };

    const api = new PocketDeckApi('http://127.0.0.1:8787', 'secret-token');
    const getUsageSpy = vi.spyOn(api, 'getUsage').mockResolvedValue(mockDashboard);
    const onOpenChat = vi.fn();
    const onToast = vi.fn();

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    // Hidden mount MUST NOT trigger network requests
    await act(async () => {
      root.render(
        createElement(UsageTab, {
          api,
          herdrStatus: null,
          visible: false,
          onOpenChat,
          onToast,
        }),
      );
    });
    expect(getUsageSpy).not.toHaveBeenCalled();

    // Becoming visible fetches usage and renders Pluto ledger + leaderboard
    await act(async () => {
      root.render(
        createElement(UsageTab, {
          api,
          herdrStatus: null,
          visible: true,
          onOpenChat,
          onToast,
        }),
      );
    });
    expect(getUsageSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('用量');
    expect(container.textContent).toContain('速度');
    expect(container.textContent).not.toContain('本机扫描');
    expect(container.textContent).toContain('数据源');
    expect(container.textContent).toContain('gemini-4-neon');
    expect(container.textContent).not.toContain('全部机器');
    // Default Usage view stays pure (no TPS speed metrics mixed in)
    expect(container.textContent).not.toContain('168 tok/s');

    // Switching to Speed view renders pure TPS leaderboard and hides spend/tokens clutter
    const speedTabBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="tab"]')).find(
      (b) => b.textContent?.trim() === '速度',
    );
    expect(speedTabBtn).toBeDefined();
    await act(async () => {
      speedTabBtn!.click();
    });
    expect(container.textContent).toContain('168 tok/s');
    expect(container.textContent).not.toContain('Token 构成');

    await act(async () => {
      root.unmount();
    });
  });

  it('computes still.fail period-over-period delta, nice Y-axis scale, stacked split bars, and 3-mode annual grid', () => {
    const deltaRows: UsageRow[] = [
      // Current 7d window (2026-11-29..2026-12-05): $120
      {
        date: '2026-12-05',
        harness: 'Antigravity',
        model: 'm1',
        inputTokens: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 200,
        costUsd: 80,
        turns: 10,
        sessions: 1,
      },
      {
        date: '2026-12-02',
        harness: 'Codex',
        model: 'm2',
        inputTokens: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 200,
        costUsd: 40,
        turns: 5,
        sessions: 1,
      },
      // Previous 7d window (2026-11-22..2026-11-28): $100
      {
        date: '2026-11-26',
        harness: 'Antigravity',
        model: 'm1',
        inputTokens: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 200,
        costUsd: 100,
        turns: 10,
        sessions: 1,
      },
    ];

    const d7 = computePeriodDelta(deltaRows, '7d', '2026-12-05', 'cost');
    expect(d7.text).toBe('↑20%');
    expect(d7.trend).toBe('up');
    expect(d7.versusLabel).toBe('较前 7 天');

    const dAll = computePeriodDelta(deltaRows, 'all', '2026-12-05', 'cost');
    expect(dAll.text).toBeNull();

    expect(niceChartScale(14)).toEqual({ top: 20, mid: 10 });
    expect(niceChartScale(180)).toEqual({ top: 200, mid: 100 });
    expect(niceChartScale(240)).toEqual({ top: 250, mid: 125 });

    // Stacked daily series rolls >5 distinct models into top 4 + "其他"
    const manyModelRows: UsageRow[] = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((m, idx) => ({
      date: '2026-12-05',
      harness: idx % 2 === 0 ? 'Antigravity' : 'Codex',
      model: m,
      inputTokens: (6 - idx) * 1000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 100,
      costUsd: (6 - idx) * 10,
      turns: 2,
      sessions: 1,
    }));
    const stacked = buildStackedDailySeries({
      rows: manyModelRows,
      splitBy: 'model',
      metric: 'cost',
      range: '7d',
      todayYmd: '2026-12-05',
      pinnedDate: '2026-12-05',
    });
    expect(stacked.days).toHaveLength(7);
    expect(stacked.series).toHaveLength(5);
    expect(stacked.series[4]?.isOther).toBe(true);
    expect(stacked.series[4]?.label).toBe('其他');
    expect(stacked.series[4]?.pinnedValue).toBe(30); // m5(20) + m6(10)
    expect(stacked.peakDate).toBe('2026-12-05');

    // filterRowsByDate narrows cleanly
    expect(filterRowsByDate(deltaRows, '2026-12-05')).toHaveLength(1);
    expect(filterRowsByDate(deltaRows, null)).toHaveLength(3);

    // 3-mode annual activity grid (daily / weekly / cumulative)
    const yearGrid = buildYearActivityGrid(deltaRows, 'cost', '2026-12-05', 12);
    expect(yearGrid.weekCols.length).toBeGreaterThanOrEqual(12);
    const lastWeek = yearGrid.weekCols[yearGrid.weekCols.length - 1]!;
    expect(lastWeek.cumulativeRows).toBe(7);
    expect(lastWeek.runningCostUsd).toBeCloseTo(220, 4);
    expect(yearGrid.months.length).toBeGreaterThan(0);
  });

  it('opens inline model pricing table and switches still.fail breakdown tabs + live pace samples', async () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const mockDashboard: UsageDashboardResponse = {
      generatedAt: '2026-12-05T09:00:00Z',
      feed: {
        source: 'remote',
        feedUrlConfigured: true,
        updatedAt: '2026-12-05T09:00:00Z',
        timezone: 'Asia/Shanghai',
        rows: SAMPLE_ROWS,
        machines: [
          {
            id: 'node-a',
            label: 'Node A',
            updatedAt: '2026-12-05T09:00:00Z',
            rows: SAMPLE_ROWS,
          },
        ],
      },
      speed: {
        scannedAt: '2026-12-05T09:00:00Z',
        scanDurationMs: 12,
        machineName: 'node-a',
        totalSamples: 50,
        managedStreamSamples: 5,
        recent1hSamples: 3,
        recent1hP50Tps: 185,
        overallP50Tps: 140,
        overallP90Tps: 220,
        filterRule: { minDurationMs: 2000, minOutputTokens: 150, maxDurationMs: 600_000 },
        models: SAMPLE_SPEED_MODELS,
        dailyTps: [],
        recentSamples: [
          {
            timestamp: '2026-12-05T08:58:00Z',
            date: '2026-12-05',
            harness: 'Antigravity',
            model: 'gemini-4-neon',
            outputTokens: 1200,
            durationMs: 6000,
            effectiveTps: 200,
            ttftMs: 850,
            decodeTps: 233,
            source: 'managed-stream',
          },
        ],
      },
      live: { activeAgents: 2, workingAgents: 1, blockedAgents: 0, runningSessions: 1 },
      pricing: [
        {
          model: 'gemini-4-neon',
          inputPer1M: 2,
          cacheReadPer1M: 0.1,
          cacheWritePer1M: 0,
          outputPer1M: 10,
        },
      ],
    };

    const api = new PocketDeckApi('http://127.0.0.1:8787', 'secret-token');
    vi.spyOn(api, 'getUsage').mockResolvedValue(mockDashboard);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        createElement(UsageTab, {
          api,
          herdrStatus: null,
          visible: true,
          onOpenChat: vi.fn(),
          onToast: vi.fn(),
        }),
      );
    });

    // Pricing button opens inline pricing table in Usage view
    const priceBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('价目表'),
    );
    expect(priceBtn).toBeDefined();
    await act(async () => {
      priceBtn!.click();
    });
    expect(container.textContent).toContain('参考价目表');
    expect(container.textContent).toContain('$10');

    // Switch breakdown tab to 工具 inside Usage view
    const harnessTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '工具' && b.getAttribute('aria-pressed') !== null,
    );
    expect(harnessTabBtn).toBeDefined();
    await act(async () => {
      harnessTabBtn!.click();
    });
    expect(container.textContent).toContain('Antigravity');

    // Switch to Speed tab -> pure speed view shows recent speed samples & hides pricing
    const speedTab = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="tab"]')).find(
      (b) => b.textContent?.trim() === '速度',
    );
    expect(speedTab).toBeDefined();
    await act(async () => {
      speedTab!.click();
    });
    expect(container.textContent).toContain('近期测速');
    expect(container.textContent).toContain('233 tok/s');
    expect(container.textContent).toContain('流式');
    expect(container.textContent).not.toContain('参考价目表');

    await act(async () => {
      root.unmount();
    });
  });
});
