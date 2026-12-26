import type {
  DailyTpsPoint,
  HerdrStatus,
  ModelPriceRate,
  RecentSpeedSample,
  UsageDashboardResponse,
  UsageMachineFeed,
  UsageRow,
} from '@pocket-deck/shared';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageTab } from '../components/UsageTab';
import { ModelDetailPanel } from '../components/usage/ModelDetailPanel';
import { UsageBreakdownSection } from '../components/usage/UsageBreakdownSection';
import {
  StackedDailyChart,
  seriesColorVar,
  TpsTrendChart,
  YearActivityChart,
} from '../components/usage/UsageCharts';
import { UsageControlsBar } from '../components/usage/UsageControlsBar';
import { UsageFeedSettingsDrawer } from '../components/usage/UsageFeedSettingsDrawer';
import { UsageLivePaceSection } from '../components/usage/UsageLivePaceSection';
import { UsageOverviewSection } from '../components/usage/UsageOverviewSection';
import { UsagePricingSheet } from '../components/usage/UsagePricingSheet';
import { UsageSpeedSection } from '../components/usage/UsageSpeedSection';
import { UsageTokenComposition } from '../components/usage/UsageTokenComposition';
import { type UseUsageViewModelParams, useUsageViewModel } from '../components/usage/useUsageViewModel';
import { __resetBackBridgeForTests } from '../lib/android-bridge';
import { PocketDeckApi } from '../lib/api';
import {
  aggregateUsageRows,
  buildModelLeaderboard,
  buildStackedDailySeries,
  type ModelLeaderboardRow,
  type YearActivityMode,
} from '../lib/usage-analytics';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];

function mount(node: React.ReactElement): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return host;
}

function firePointer(
  el: Element,
  type: string,
  init: { pointerType?: string; button?: number; clientX?: number; clientY?: number } = {},
) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'pointerType', { value: init.pointerType ?? 'mouse' });
  Object.defineProperty(ev, 'button', { value: init.button ?? 0 });
  Object.defineProperty(ev, 'clientX', { value: init.clientX ?? 0 });
  Object.defineProperty(ev, 'clientY', { value: init.clientY ?? 0 });
  act(() => {
    el.dispatchEvent(ev);
  });
}

function mockSvgRect(svg: Element, width = 720, height = 176, left = 0) {
  Object.defineProperty(svg, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left, top: 0, right: left + width, bottom: height, width, height, x: left, y: 0 }),
  });
}

const TODAY = '2026-12-05';
const YESTERDAY = '2026-12-04';
const DAY_2 = '2026-12-03';
const DAY_3 = '2026-12-02';

function makeRows(): UsageRow[] {
  return [
    {
      date: TODAY,
      harness: 'Claude Code',
      model: 'claude-sonnet-4-6',
      inputTokens: 200_000,
      cacheReadTokens: 4_000_000,
      cacheWriteTokens: 150_000,
      outputTokens: 80_000,
      costUsd: 4.5,
      turns: 20,
      sessions: 2,
    },
    {
      date: TODAY,
      harness: 'Codex',
      model: 'gpt-5-codex',
      inputTokens: 180_000,
      cacheReadTokens: 1_500_000,
      cacheWriteTokens: 0,
      outputTokens: 60_000,
      costUsd: 2.1,
      turns: 14,
      sessions: 2,
    },
    {
      date: YESTERDAY,
      harness: 'Antigravity',
      model: 'gemini-4-neon',
      inputTokens: 120_000,
      cacheReadTokens: 5_000_000,
      cacheWriteTokens: 20_000,
      outputTokens: 40_000,
      costUsd: 3.2,
      turns: 18,
      sessions: 3,
    },
    {
      date: DAY_2,
      harness: 'Claude Code',
      model: 'claude-opus-4-6',
      inputTokens: 50_000,
      cacheReadTokens: 200_000,
      cacheWriteTokens: 50_000,
      outputTokens: 30_000,
      costUsd: 5.5,
      turns: 6,
      sessions: 1,
    },
    {
      date: DAY_3,
      harness: 'Codex',
      model: 'o3-pro',
      inputTokens: 40_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 10_000,
      costUsd: 1.0,
      turns: 3,
      sessions: 1,
    },
  ];
}

function makeMachines(): UsageMachineFeed[] {
  const rows = makeRows();
  return [
    {
      id: 'ws-a',
      label: 'Workstation A',
      updatedAt: '2026-12-05T08:50:00Z',
      rows: rows.slice(0, 3),
    },
    {
      id: 'ws-b',
      updatedAt: '2026-12-05T08:40:00Z',
      rows: rows.slice(3),
    },
  ];
}

function makeDashboard(overrides: Partial<UsageDashboardResponse> = {}): UsageDashboardResponse {
  const rows = makeRows();
  const machines = makeMachines();
  const pricing: ModelPriceRate[] = [
    {
      model: 'claude-sonnet-4-6',
      inputPer1M: 3,
      cacheReadPer1M: 0.3,
      cacheWritePer1M: 3.75,
      outputPer1M: 15,
      estimated: true,
    },
    {
      model: 'gpt-5-codex',
      inputPer1M: 0.005,
      cacheReadPer1M: 0.05,
      cacheWritePer1M: 0,
      outputPer1M: 2.5,
    },
    {
      model: 'unused-model',
      inputPer1M: 0,
      cacheReadPer1M: 0.1,
      cacheWritePer1M: 0,
      outputPer1M: 10,
    },
  ];
  const recentSamples: RecentSpeedSample[] = [
    {
      timestamp: '2026-12-05T08:55:00Z',
      date: TODAY,
      harness: 'Claude Code',
      model: 'claude-sonnet-4-6',
      outputTokens: 900,
      durationMs: 7500,
      effectiveTps: 120,
      ttftMs: 700,
      decodeTps: 140,
      source: 'managed-stream',
    },
    {
      timestamp: '2026-12-05T08:40:00Z',
      date: TODAY,
      harness: 'Codex',
      model: 'gpt-5-codex',
      outputTokens: 800,
      durationMs: 5000,
      effectiveTps: 160,
      source: 'local-log',
    },
    {
      timestamp: '2026-12-04T08:00:00Z',
      date: YESTERDAY,
      harness: 'Antigravity',
      model: 'gemini-4-neon',
      outputTokens: 600,
      durationMs: 4000,
      effectiveTps: 150,
      source: 'local-log',
    },
  ];
  const dailyTps: DailyTpsPoint[] = [
    {
      date: DAY_2,
      samples: 10,
      p50Tps: 45,
      p90Tps: 55,
      avgTtftMs: 1200,
      outputTokens: 20_000,
      topModel: 'claude-opus-4-6',
    },
    {
      date: YESTERDAY,
      samples: 15,
      p50Tps: 90,
      p90Tps: 130,
      avgTtftMs: 900,
      outputTokens: 30_000,
      topModel: 'claude-sonnet-4-6',
    },
    {
      date: TODAY,
      samples: 20,
      p50Tps: 175,
      p90Tps: 220,
      avgTtftMs: 650,
      outputTokens: 50_000,
      topModel: 'gpt-5-codex',
    },
  ];

  return {
    generatedAt: '2026-12-05T09:00:00Z',
    feed: {
      source: 'remote',
      feedUrlConfigured: true,
      updatedAt: '2026-12-05T09:00:00Z',
      timezone: 'Asia/Shanghai',
      rows,
      machines,
    },
    speed: {
      scannedAt: '2026-12-05T09:00:00Z',
      scanDurationMs: 18,
      machineName: 'ws-a',
      totalSamples: 45,
      managedStreamSamples: 10,
      recent1hSamples: 2,
      recent1hP50Tps: 150,
      overallP50Tps: 118,
      overallP90Tps: 195,
      overallAvgTtftMs: 820,
      filterRule: { minDurationMs: 2000, minOutputTokens: 150, maxDurationMs: 600_000 },
      models: [
        {
          model: 'claude-sonnet-4-6',
          samples: 20,
          p10Tps: 60,
          p50Tps: 110,
          p90Tps: 150,
          avgDurationMs: 6200,
          decodeSamples: 8,
          avgTtftMs: 700,
          p50TtftMs: 680,
          decodeP50Tps: 132,
          inputTokens: 200_000,
          cacheReadTokens: 4_000_000,
          cacheWriteTokens: 150_000,
          outputTokens: 80_000,
          totalTokens: 4_430_000,
          cacheHitRate: 0.95,
          outputShare: 0.018,
          costUsd: 4.5,
          usdPer1MOut: 56.25,
          lastSeenAt: '2026-12-05T08:55:00Z',
          harnesses: [
            {
              harness: 'Claude Code',
              samples: 20,
              p50Tps: 110,
              p90Tps: 150,
              avgDurationMs: 6200,
              outputTokens: 80_000,
              totalTokens: 4_430_000,
              cacheHitRate: 0.95,
              costUsd: 4.5,
            },
            {
              harness: 'PocketDeck',
              samples: 0,
              p50Tps: 0,
              p90Tps: 0,
              avgDurationMs: 0,
              outputTokens: 0,
              totalTokens: 0,
              cacheHitRate: 0,
              costUsd: 0,
            },
          ],
        },
        {
          model: 'gpt-5-codex',
          samples: 15,
          p10Tps: 120,
          p50Tps: 175,
          p90Tps: 220,
          avgDurationMs: 4100,
          inputTokens: 180_000,
          cacheReadTokens: 1_500_000,
          cacheWriteTokens: 0,
          outputTokens: 60_000,
          totalTokens: 1_740_000,
          cacheHitRate: 0.89,
          outputShare: 0.034,
          costUsd: 2.1,
          usdPer1MOut: 35,
          lastSeenAt: '2026-12-05T08:40:00Z',
          harnesses: [
            {
              harness: 'Codex',
              samples: 15,
              p50Tps: 175,
              p90Tps: 220,
              avgDurationMs: 4100,
              outputTokens: 60_000,
              totalTokens: 1_740_000,
              cacheHitRate: 0.89,
              costUsd: 2.1,
            },
          ],
        },
        {
          model: 'gemini-4-neon',
          samples: 10,
          p10Tps: 120,
          p50Tps: 165,
          p90Tps: 205,
          avgDurationMs: 3800,
          inputTokens: 120_000,
          cacheReadTokens: 5_000_000,
          cacheWriteTokens: 20_000,
          outputTokens: 40_000,
          totalTokens: 5_180_000,
          cacheHitRate: 0.98,
          outputShare: 0.008,
          costUsd: 3.2,
          lastSeenAt: '2026-12-04T08:00:00Z',
          harnesses: [
            {
              harness: 'Claude Code',
              samples: 5,
              p50Tps: 160,
              p90Tps: 200,
              avgDurationMs: 3900,
              outputTokens: 20_000,
              totalTokens: 2_590_000,
              cacheHitRate: 0.98,
              costUsd: 1.6,
            },
            {
              harness: 'Antigravity',
              samples: 5,
              p50Tps: 170,
              p90Tps: 210,
              avgDurationMs: 3700,
              outputTokens: 20_000,
              totalTokens: 2_590_000,
              cacheHitRate: 0.98,
              costUsd: 1.6,
            },
          ],
        },
      ],
      dailyTps,
      recentSamples,
    },
    live: { activeAgents: 2, workingAgents: 1, blockedAgents: 1, runningSessions: 1 },
    pricing,
    ...overrides,
  };
}

function makeHerdrStatus(): HerdrStatus {
  return {
    available: true,
    agents: [
      {
        paneId: 'w1:p1',
        windowIndex: 1,
        paneIndex: 1,
        title: 'claude',
        engine: 'claude',
        cwd: '/workspace/app',
        agentStatus: 'working',
      },
      {
        paneId: 'w1:p2',
        windowIndex: 1,
        paneIndex: 2,
        title: 'codex',
        engine: 'codex',
        cwd: '/workspace/app',
        agentStatus: 'blocked',
      },
    ],
    panes: [],
  } as unknown as HerdrStatus;
}

describe('Usage coverage: leaf components', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T09:00:00Z'));
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.useRealTimers();
    vi.restoreAllMocks();
    __resetBackBridgeForTests();
  });

  it('covers UsageTokenComposition empty and populated segments', () => {
    const empty = aggregateUsageRows([], 'tokens');
    const hostEmpty = mount(createElement(UsageTokenComposition, { stats: empty }));
    expect(hostEmpty.querySelectorAll('.pd-usage-comp-seg')).toHaveLength(0);

    const full = aggregateUsageRows(makeRows(), 'tokens');
    const hostFull = mount(createElement(UsageTokenComposition, { stats: full }));
    expect(hostFull.querySelectorAll('.pd-usage-comp-seg')).toHaveLength(4);
    expect(hostFull.textContent).toContain('缓存写');
  });

  it('covers UsagePricingSheet formatting, filtering, scope toggle, fallback, and empty states', () => {
    const pricing: ModelPriceRate[] = [
      {
        model: 'claude-sonnet-4-6',
        inputPer1M: 3,
        cacheReadPer1M: 0.3,
        cacheWritePer1M: 3.75,
        outputPer1M: 15,
        estimated: true,
      },
      {
        model: 'gpt-5-codex',
        inputPer1M: 0.005,
        cacheReadPer1M: 0.05,
        cacheWritePer1M: 0,
        outputPer1M: 0,
      },
    ];
    const onClose = vi.fn();
    const host = mount(
      createElement(UsagePricingSheet, {
        pricing,
        activeModels: new Set(['claude-sonnet-4-6']),
        onClose,
      }),
    );
    expect(host.textContent).toContain('估算');
    expect(host.textContent).toContain('缓存写');
    expect(host.textContent).toContain('claude-sonnet-4-6');
    expect(host.textContent).not.toContain('gpt-5-codex');

    const allBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('全部 (2)'),
    );
    act(() => allBtn!.click());
    expect(host.textContent).toContain('gpt-5-codex');
    expect(host.textContent).toContain('$0.0050');
    expect(host.textContent).toContain('$0.050');
    expect(host.textContent).toContain('—');

    const curBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '当前周期');
    act(() => curBtn!.click());
    expect(host.textContent).not.toContain('gpt-5-codex');

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="关闭价目表"]')!.click());
    expect(onClose).toHaveBeenCalledTimes(1);

    // Fallback when activeModels matches no pricing entries
    const hostFallback = mount(
      createElement(UsagePricingSheet, {
        pricing: [pricing[1]!],
        activeModels: new Set(['non-existent']),
        onClose: vi.fn(),
      }),
    );
    expect(hostFallback.textContent).toContain('gpt-5-codex');
    expect(hostFallback.textContent).not.toContain('缓存写');

    // Empty pricing list
    const hostEmpty = mount(
      createElement(UsagePricingSheet, {
        pricing: [],
        activeModels: new Set<string>(),
        onClose: vi.fn(),
      }),
    );
    expect(hostEmpty.textContent).toContain('当前范围暂无匹配的模型费率记录');
  });

  it('covers UsageLivePaceSection empty, preview, expand/collapse, and local vs stream samples', () => {
    const emptyHost = mount(
      createElement(UsageLivePaceSection, {
        filteredRecentSamples: [],
      }),
    );
    expect(emptyHost.textContent).toContain('当前筛选下暂无近期单步采样');

    const samples: RecentSpeedSample[] = Array.from({ length: 8 }, (_, idx) => ({
      timestamp: `2026-12-05T08:${String(59 - idx).padStart(2, '0')}:00Z`,
      date: TODAY,
      harness: idx % 2 === 0 ? 'Claude Code' : 'Codex',
      model: idx % 2 === 0 ? 'claude-sonnet-4-6' : 'gpt-5-codex',
      outputTokens: 600 + idx * 10,
      durationMs: 4000,
      effectiveTps: 100 + idx * 15,
      ...(idx === 0
        ? { ttftMs: 750, decodeTps: 165, source: 'managed-stream' as const }
        : { source: 'local-log' as const }),
    }));

    const host = mount(
      createElement(UsageLivePaceSection, {
        recent1hSamples: 8,
        recent1hP50Tps: 145,
        filteredRecentSamples: samples,
      }),
    );
    expect(host.textContent).toContain('近 1h · 8 次');
    expect(host.textContent).toContain('145 tok/s');
    expect(host.textContent).toContain('流式');
    expect(host.textContent).toContain('TTFT 750ms');
    expect(host.textContent).toContain('Claude Code');
    expect(host.textContent).toContain('Codex');
    expect(host.querySelectorAll('.pd-usage-rate-row')).toHaveLength(6);

    const expandBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看更多采样 (8)'),
    );
    act(() => expandBtn!.click());
    expect(host.querySelectorAll('.pd-usage-rate-row')).toHaveLength(8);
    expect(expandBtn!.textContent).toBe('收起');
    act(() => expandBtn!.click());
    expect(host.querySelectorAll('.pd-usage-rate-row')).toHaveLength(6);
  });

  it('covers ModelDetailPanel with speed + harnesses (Claude Code/Codex) and without speed', () => {
    const onToggleModelFilter = vi.fn();
    const onToggleHarnessFilter = vi.fn();
    const rowWithSpeed: ModelLeaderboardRow = {
      model: 'claude-sonnet-4-6',
      inputTokens: 200_000,
      cacheReadTokens: 4_000_000,
      cacheWriteTokens: 150_000,
      outputTokens: 80_000,
      totalTokens: 4_430_000,
      costUsd: 4.5,
      turns: 20,
      sessions: 2,
      cacheHitRate: 0.95,
      outputShare: 0.02,
      usdPer1MOut: 56.25,
      hasSpeed: true,
      samples: 25,
      p10Tps: 60,
      p50Tps: 110,
      p90Tps: 150,
      avgDurationMs: 6000,
      decodeP50Tps: 130,
      p50TtftMs: 700,
      tier: 'smooth',
      harnesses: [
        {
          harness: 'Claude Code',
          samples: 15,
          p50Tps: 105,
          p90Tps: 145,
          avgDurationMs: 6200,
          outputTokens: 50_000,
          totalTokens: 3_000_000,
          cacheHitRate: 0.95,
          costUsd: 3.0,
        },
        {
          harness: 'Codex',
          samples: 10,
          p50Tps: 160,
          p90Tps: 190,
          avgDurationMs: 4200,
          outputTokens: 30_000,
          totalTokens: 1_430_000,
          cacheHitRate: 0.9,
          costUsd: 1.5,
        },
      ],
    };

    const host = mount(
      createElement(ModelDetailPanel, {
        row: rowWithSpeed,
        scaleMaxTps: 200,
        isFiltered: false,
        harnessFilter: 'Claude Code',
        onToggleModelFilter,
        onToggleHarnessFilter,
      }),
    );
    expect(host.textContent).toContain('P10 60');
    expect(host.textContent).toContain('Claude Code');
    expect(host.textContent).toContain('Codex');
    expect(host.textContent).toContain('只看此模型');
    act(() => host.querySelectorAll<HTMLButtonElement>('.pd-usage-harness-row')[1]!.click());
    expect(onToggleHarnessFilter).toHaveBeenCalledWith('Codex');
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '只看此模型')!
        .click(),
    );
    expect(onToggleModelFilter).toHaveBeenCalledWith('claude-sonnet-4-6');

    // Without speed/decode/p10/p90/usdPer1MOut/harnesses, and filtered=true
    const rowNoSpeed: ModelLeaderboardRow = {
      model: 'gpt-5-codex',
      inputTokens: 1000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 500,
      totalTokens: 1500,
      costUsd: 0,
      turns: 1,
      sessions: 1,
      cacheHitRate: 0,
      outputShare: 0.33,
      hasSpeed: false,
      samples: 0,
      avgTtftMs: 500,
      tier: 'none',
      harnesses: [],
    };
    const hostNoSpeed = mount(
      createElement(ModelDetailPanel, {
        row: rowNoSpeed,
        scaleMaxTps: 0,
        isFiltered: true,
        harnessFilter: null,
        onToggleModelFilter,
        onToggleHarnessFilter,
      }),
    );
    expect(hostNoSpeed.textContent).toContain('取消只看此模型');
    expect(hostNoSpeed.textContent).not.toContain('按工具拆解对比');

    // With p50Tps defined but p10Tps/p90Tps undefined
    const rowPartialSpeed: ModelLeaderboardRow = {
      ...rowNoSpeed,
      hasSpeed: true,
      samples: 3,
      p50Tps: 90,
      tier: 'smooth',
    };
    const hostPartial = mount(
      createElement(ModelDetailPanel, {
        row: rowPartialSpeed,
        scaleMaxTps: 0,
        isFiltered: false,
        harnessFilter: null,
        onToggleModelFilter,
        onToggleHarnessFilter,
      }),
    );
    expect(hostPartial.textContent).toContain('P50 90');
  });

  it('covers UsageControlsBar dropdown, outside click, Escape, and metric/range toggles', () => {
    const machines = makeMachines();
    const machineTotals = machines.map((m, i) => ({
      machine: m,
      label: m.label || m.id,
      periodTokens: 1000 * (2 - i),
      periodCostUsd: 2 * (2 - i),
      periodTurns: 5,
      allTokens: 5000 * (2 - i),
      allCostUsd: 10 * (2 - i),
    }));
    const onSelectRange = vi.fn();
    const onSelectMetric = vi.fn();
    const onSelectMachine = vi.fn();
    const onSetMachineMenuOpen = vi.fn();

    const host = mount(
      createElement(UsageControlsBar, {
        range: '7d',
        onSelectRange,
        metric: 'cost',
        onSelectMetric,
        machineTotals,
        activeMachine: machines[0]!,
        allMachinesTotalTokens: 15000,
        machineMenuOpen: true,
        onSetMachineMenuOpen,
        onSelectMachine,
      }),
    );

    expect(host.textContent).toContain('Workstation A');
    expect(host.textContent).toContain('全部机器');
    expect(host.textContent).toContain('ws-b');

    // Click dropdown toggle button
    const toggleBtn = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
    act(() => toggleBtn.click());
    expect(onSetMachineMenuOpen).toHaveBeenCalledTimes(1);
    const updater = onSetMachineMenuOpen.mock.calls[0]![0] as (prev: boolean) => boolean;
    expect(updater(false)).toBe(true);

    // Select all machines & specific machine
    const opts = host.querySelectorAll<HTMLButtonElement>('button[role="option"]');
    act(() => opts[0]!.click());
    expect(onSelectMachine).toHaveBeenCalledWith(null);
    act(() => opts[1]!.click());
    expect(onSelectMachine).toHaveBeenCalledWith('ws-a');

    // Range & metric buttons
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '30天')!
        .click(),
    );
    expect(onSelectRange).toHaveBeenCalledWith('30d');
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === 'Token')!
        .click(),
    );
    expect(onSelectMetric).toHaveBeenCalledWith('tokens');

    // Inside click keeps menu open; outside click closes it; non-Escape key ignores; Escape closes
    act(() => {
      toggleBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const prevCalls = onSetMachineMenuOpen.mock.calls.length;
    act(() => {
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onSetMachineMenuOpen.mock.calls.length).toBe(prevCalls + 1);
    expect(onSetMachineMenuOpen).toHaveBeenLastCalledWith(false);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(onSetMachineMenuOpen.mock.calls.length).toBe(prevCalls + 1);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onSetMachineMenuOpen.mock.calls.length).toBe(prevCalls + 2);

    // Unselected activeMachine & closed menu & hidden metric toggle
    mount(
      createElement(UsageControlsBar, {
        range: 'all',
        onSelectRange,
        metric: 'tokens',
        onSelectMetric,
        showMetricToggle: false,
        machineTotals,
        activeMachine: null,
        allMachinesTotalTokens: 15000,
        machineMenuOpen: true,
        onSetMachineMenuOpen,
        onSelectMachine,
      }),
    );
  });

  it('covers UsageFeedSettingsDrawer load success, load error, non-Error catch, validation, save, clear, and close', async () => {
    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    const getCfg = vi
      .spyOn(api, 'getUsageConfig')
      .mockResolvedValueOnce({ feedUrl: 'https://example.com/usage.json' })
      .mockRejectedValueOnce(new Error('读取失败'))
      .mockRejectedValueOnce('plain-fail');
    const updateCfg = vi
      .spyOn(api, 'updateUsageConfig')
      .mockResolvedValueOnce({ feedUrl: 'https://example.com/new.json' })
      .mockResolvedValueOnce({ feedUrl: '' })
      .mockRejectedValueOnce(new Error('保存出错'))
      .mockRejectedValueOnce('save-fail');

    const onClose = vi.fn();
    const onSaved = vi.fn();

    // Hidden mount skips fetch
    const hiddenHost = mount(
      createElement(UsageFeedSettingsDrawer, { api, visible: false, onClose, onSaved }),
    );
    expect(getCfg).not.toHaveBeenCalled();
    hiddenHost.remove();

    // Normal flow
    const host = mount(createElement(UsageFeedSettingsDrawer, { api, visible: true, onClose, onSaved }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const input = host.querySelector<HTMLInputElement>('input[type="url"]')!;
    expect(input.value).toBe('https://example.com/usage.json');

    // Invalid URL validation error + clear error on change
    const setInputValue = (el: HTMLInputElement, val: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    act(() => setInputValue(input, 'ftp://bad.example/u.json'));
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(host.textContent).toContain('http:// 或 https://');
    act(() => setInputValue(input, 'https://example.com/new.json'));
    expect(host.textContent).not.toContain('http:// 或 https://');

    // Save success
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(updateCfg).toHaveBeenCalledWith({ feedUrl: 'https://example.com/new.json' });
    expect(onSaved).toHaveBeenCalledWith('https://example.com/new.json');

    // Clear success
    const clearBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '清除')!;
    await act(async () => {
      clearBtn.click();
      await Promise.resolve();
    });
    expect(onSaved).toHaveBeenCalledWith('');

    // Save error (Error) + Save error (non-Error)
    act(() => setInputValue(input, 'https://example.com/x.json'));
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('保存出错');

    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('保存失败');

    // Close button
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="关闭设置"]')!.click());
    expect(onClose).toHaveBeenCalledTimes(1);

    // Load error (Error)
    const errHost1 = mount(createElement(UsageFeedSettingsDrawer, { api, visible: true, onClose, onSaved }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(errHost1.textContent).toContain('读取失败');

    // Load error (non-Error)
    const errHost2 = mount(createElement(UsageFeedSettingsDrawer, { api, visible: true, onClose, onSaved }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(errHost2.textContent).toContain('读取数据源配置失败');
  });

  it('covers UsageFeedSettingsDrawer unmount cancellation guards', async () => {
    let resolveCfg!: (v: { feedUrl: string }) => void;
    let rejectCfg!: (e: unknown) => void;
    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    vi.spyOn(api, 'getUsageConfig')
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveCfg = r;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_, rej) => {
            rejectCfg = rej;
          }),
      );

    const h1 = document.createElement('div');
    const r1 = createRoot(h1);
    act(() =>
      r1.render(
        createElement(UsageFeedSettingsDrawer, { api, visible: true, onClose: vi.fn(), onSaved: vi.fn() }),
      ),
    );
    act(() => r1.unmount());
    await act(async () => {
      resolveCfg({ feedUrl: 'https://example.com/late.json' });
      await Promise.resolve();
    });

    const h2 = document.createElement('div');
    const r2 = createRoot(h2);
    act(() =>
      r2.render(
        createElement(UsageFeedSettingsDrawer, { api, visible: true, onClose: vi.fn(), onSaved: vi.fn() }),
      ),
    );
    act(() => r2.unmount());
    await act(async () => {
      rejectCfg(new Error('late error'));
      await Promise.resolve();
    });
  });

  it('covers UsageBreakdownSection across models/harnesses/machines, cost/tokens/speed, empty states, pagination, and keyboard', () => {
    const machines = makeMachines();
    const machineTotals = Array.from({ length: 10 }, (_, idx) => ({
      machine: {
        id: `m-${idx}`,
        label: idx === 0 ? 'Node Zero' : `Node ${idx}`,
        updatedAt: '2026-12-05T08:50:00Z',
        rows: [],
      },
      label: `Node ${idx}`,
      periodTokens: idx === 9 ? 0 : (10 - idx) * 1000,
      periodCostUsd: idx === 9 ? 0 : (10 - idx) * 0.5,
      periodTurns: 3,
      allTokens: 10000,
      allCostUsd: 5,
    }));
    const manyUsage = Array.from({ length: 10 }, (_, idx) => ({
      name: idx % 2 === 0 ? `claude-m-${idx}` : `codex-m-${idx}`,
      inputTokens: idx === 9 ? 0 : 1000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: idx === 9 ? 0 : 200,
      totalTokens: idx === 9 ? 0 : (10 - idx) * 1000,
      uncachedTokens: idx === 9 ? 0 : 1200,
      cacheHitRate: 0,
      costUsd: idx === 9 ? 0 : (10 - idx) * 1,
      turns: idx === 9 ? 0 : 4,
      sessions: 1,
    }));
    const leaderboard = buildModelLeaderboard(manyUsage, [], 'cost').map((r, idx) =>
      idx === 0
        ? {
            ...r,
            hasSpeed: true,
            samples: 5,
            p50Tps: 160,
            p90Tps: 200,
            avgTtftMs: 500,
            tier: 'fast' as const,
            harnesses: [],
          }
        : r,
    );
    const harnessBuckets = Array.from({ length: 9 }, (_, idx) => ({
      name: idx === 0 ? 'Claude Code' : idx === 1 ? 'Codex' : `Harness-${idx}`,
      inputTokens: 100,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 50,
      totalTokens: idx === 8 ? 0 : 1000 * (9 - idx),
      uncachedTokens: idx === 8 ? 0 : 150,
      cacheHitRate: 0,
      costUsd: idx === 8 ? 0 : 1.5 * (9 - idx),
      turns: 2,
      sessions: 1,
    }));

    const onToggleExpandModel = vi.fn();
    const onToggleModelFilter = vi.fn();
    const onToggleHarnessFilter = vi.fn();
    const onToggleMachineFilter = vi.fn();

    const host = mount(
      createElement(UsageBreakdownSection, {
        viewMode: 'usage',
        metric: 'cost',
        leaderboard,
        harnessBuckets,
        machineTotals,
        activeMachine: machines[0]!,
        harnessFilter: 'Claude Code',
        modelFilter: 'claude-m-0',
        expandedModel: null,
        onToggleExpandModel,
        onToggleModelFilter,
        onToggleHarnessFilter,
        onToggleMachineFilter,
      }),
    );

    // Models tab: click & keyboard Enter/Space & expand all
    const firstRow = host.querySelector<HTMLElement>('.pd-usage-row[role="button"]')!;
    act(() => firstRow.click());
    act(() => {
      firstRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      firstRow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      firstRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    expect(onToggleModelFilter).toHaveBeenCalledTimes(3);
    const expandModels = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('展开全部 (10)'),
    )!;
    act(() => expandModels.click());
    expect(expandModels.textContent).toBe('收起');

    // Harnesses tab: click, keyboard, expand all
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '工具')!
        .click(),
    );
    const hRow = host.querySelector<HTMLElement>('.pd-usage-row[role="button"]')!;
    act(() => hRow.click());
    act(() => {
      hRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      hRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    });
    expect(onToggleHarnessFilter).toHaveBeenCalledTimes(2);
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('展开全部 (9)'))!
        .click(),
    );

    // Machines tab: click, keyboard, expand all
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '机器')!
        .click(),
    );
    const mRow = host.querySelector<HTMLElement>('.pd-usage-row[role="button"]')!;
    act(() => mRow.click());
    act(() => {
      mRow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      mRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    });
    expect(onToggleMachineFilter).toHaveBeenCalledTimes(2);
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('展开全部 (10)'))!
        .click(),
    );

    // Switch back to models tab
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '模型')!
        .click(),
    );

    // Token metric mode across models, harnesses & machines (expand to cover zero-value row)
    const hostTok = mount(
      createElement(UsageBreakdownSection, {
        viewMode: 'usage',
        metric: 'tokens',
        leaderboard,
        harnessBuckets,
        machineTotals: machineTotals.map((m, i) => ({
          ...m,
          machine: { ...m.machine, id: i === 0 ? 'ws-a' : `ws-${i}` },
        })),
        activeMachine: { ...machines[0]!, id: 'ws-a' },
        harnessFilter: null,
        modelFilter: null,
        expandedModel: null,
        onToggleExpandModel,
        onToggleModelFilter,
        onToggleHarnessFilter,
        onToggleMachineFilter,
      }),
    );
    act(() =>
      Array.from(hostTok.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('展开全部 (10)'))!
        .click(),
    );
    act(() =>
      Array.from(hostTok.querySelectorAll('button'))
        .find((b) => b.textContent === '工具')!
        .click(),
    );
    act(() =>
      Array.from(hostTok.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('展开全部 (9)'))!
        .click(),
    );
    act(() =>
      Array.from(hostTok.querySelectorAll('button'))
        .find((b) => b.textContent === '机器')!
        .click(),
    );
    act(() =>
      Array.from(hostTok.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('展开全部 (10)'))!
        .click(),
    );

    // Empty tabs in usage mode + speed mode
    const hostEmpty = mount(
      createElement(UsageBreakdownSection, {
        viewMode: 'usage',
        metric: 'cost',
        leaderboard: [],
        harnessBuckets: [],
        machineTotals: [machineTotals[0]!, machineTotals[1]!],
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        expandedModel: null,
        onToggleExpandModel,
        onToggleModelFilter,
        onToggleHarnessFilter,
        onToggleMachineFilter,
      }),
    );
    expect(hostEmpty.textContent).toContain('暂无模型用量记录');
    act(() =>
      Array.from(hostEmpty.querySelectorAll('button'))
        .find((b) => b.textContent === '工具')!
        .click(),
    );
    expect(hostEmpty.textContent).toContain('暂无工具用量记录');

    // Speed view with expanded model & empty speed view
    const hostSpeed = mount(
      createElement(UsageBreakdownSection, {
        viewMode: 'speed',
        metric: 'cost',
        leaderboard,
        harnessBuckets,
        machineTotals,
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        expandedModel: leaderboard[0]!.model,
        onToggleExpandModel,
        onToggleModelFilter,
        onToggleHarnessFilter,
        onToggleMachineFilter,
      }),
    );
    act(() => hostSpeed.querySelector<HTMLElement>('.pd-usage-row[role="button"]')!.click());
    expect(onToggleExpandModel).toHaveBeenCalledWith(leaderboard[0]!.model);
    expect(hostSpeed.textContent).toContain('只看此模型');

    const hostSpeedEmpty = mount(
      createElement(UsageBreakdownSection, {
        viewMode: 'speed',
        metric: 'cost',
        leaderboard: [],
        harnessBuckets: [],
        machineTotals: [],
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        expandedModel: null,
        onToggleExpandModel,
        onToggleModelFilter,
        onToggleHarnessFilter,
        onToggleMachineFilter,
      }),
    );
    expect(hostSpeedEmpty.textContent).toContain('暂无模型测速记录');
  });

  it('covers UsageBreakdownSection empty machines branch and speed row without p50/ttft/samples', () => {
    // Also test a speed row with hasSpeed=true but missing p50/p90/ttft/samples + non-expanded chevron
    const rowNoMetrics: ModelLeaderboardRow = {
      model: 'weird-model',
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      turns: 0,
      sessions: 0,
      cacheHitRate: 0,
      outputShare: 0,
      hasSpeed: true,
      samples: 0,
      tier: 'none',
      harnesses: [],
    };
    const host = mount(
      createElement(UsageBreakdownSection, {
        viewMode: 'speed',
        metric: 'cost',
        leaderboard: [rowNoMetrics],
        harnessBuckets: [],
        machineTotals: [],
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        expandedModel: null,
        onToggleExpandModel: vi.fn(),
        onToggleModelFilter: vi.fn(),
        onToggleHarnessFilter: vi.fn(),
        onToggleMachineFilter: vi.fn(),
      }),
    );
    expect(host.textContent).toContain('weird-model');

    // Stateful test: switch to machines tab while machineTotals has >1, then shrink to 0
    const m2 = makeMachines().map((m) => ({
      machine: m,
      label: m.id,
      periodTokens: 10,
      periodCostUsd: 1,
      periodTurns: 1,
      allTokens: 10,
      allCostUsd: 1,
    }));
    const h = document.createElement('div');
    document.body.appendChild(h);
    const root = createRoot(h);
    act(() =>
      root.render(
        createElement(UsageBreakdownSection, {
          viewMode: 'usage',
          metric: 'cost',
          leaderboard: [],
          harnessBuckets: [],
          machineTotals: m2,
          activeMachine: null,
          harnessFilter: null,
          modelFilter: null,
          expandedModel: null,
          onToggleExpandModel: vi.fn(),
          onToggleModelFilter: vi.fn(),
          onToggleHarnessFilter: vi.fn(),
          onToggleMachineFilter: vi.fn(),
        }),
      ),
    );
    act(() =>
      Array.from(h.querySelectorAll('button'))
        .find((b) => b.textContent === '机器')!
        .click(),
    );
    act(() =>
      root.render(
        createElement(UsageBreakdownSection, {
          viewMode: 'usage',
          metric: 'cost',
          leaderboard: [],
          harnessBuckets: [],
          machineTotals: [],
          activeMachine: null,
          harnessFilter: null,
          modelFilter: null,
          expandedModel: null,
          onToggleExpandModel: vi.fn(),
          onToggleModelFilter: vi.fn(),
          onToggleHarnessFilter: vi.fn(),
          onToggleMachineFilter: vi.fn(),
        }),
      ),
    );
    expect(h.textContent).toContain('当前未配置多机数据源');
    act(() => root.unmount());
    h.remove();
  });
});

describe('Usage coverage: charts, overview, speed sections, and view model', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T09:00:00Z'));
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.useRealTimers();
    vi.restoreAllMocks();
    __resetBackBridgeForTests();
  });

  it('covers seriesColorVar and StackedDailyChart empty, compact, scrubbing, split, and legend interactions', () => {
    expect(seriesColorVar(0)).toBe('var(--accent)');
    expect(seriesColorVar(1)).toBe('var(--warm)');
    expect(seriesColorVar(2)).toBe('var(--ok)');
    expect(seriesColorVar(3)).toBe('var(--warn)');
    expect(seriesColorVar(0, true)).toBe('var(--tertiary)');

    const emptyChart = {
      days: [],
      series: [],
      maxValue: 0,
      scaleTop: 10,
      scaleMid: 5,
      metric: 'cost' as const,
      splitBy: 'model' as const,
      peakDate: null,
    };
    const emptyHost = mount(
      createElement(StackedDailyChart, {
        chart: emptyChart,
        splitOptions: [],
        onChangeSplit: vi.fn(),
        activeSeriesKey: null,
        onToggleSeries: vi.fn(),
        pinnedDate: null,
        hoveredDate: null,
        onHoverDate: vi.fn(),
        onSelectDate: vi.fn(),
      }),
    );
    expect(emptyHost.textContent).toContain('暂无日用量记录');

    // Full chart with >5 models (triggers "其他"), 30d (n > 20), and pinned/hovered/activeSeriesKey states
    const rows: UsageRow[] = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((m, idx) => ({
      date: TODAY,
      harness: idx % 2 === 0 ? 'Claude Code' : 'Codex',
      model: m,
      inputTokens: 1000 * (6 - idx),
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 200,
      costUsd: 10 * (6 - idx),
      turns: 2,
      sessions: 1,
    }));
    const chart = buildStackedDailySeries({
      rows,
      splitBy: 'model',
      metric: 'cost',
      range: '30d',
      todayYmd: TODAY,
      pinnedDate: TODAY,
    });
    // Also inject a day with totalValue > 0 and empty segments to exercise fallback rect
    const chartWithNoSeg = {
      ...chart,
      days: chart.days.map((d, i) => (i === 0 ? { ...d, totalValue: 15, segments: [] } : d)),
    };
    const onChangeSplit = vi.fn();
    const onToggleSeries = vi.fn();
    const onHoverDate = vi.fn();
    const onSelectDate = vi.fn();

    const host = mount(
      createElement(StackedDailyChart, {
        chart: chartWithNoSeg,
        isCompactViewport: true,
        splitOptions: [
          { value: 'model', label: '模型' },
          { value: 'harness', label: '工具' },
        ],
        onChangeSplit,
        activeSeriesKey: 'm1',
        onToggleSeries,
        pinnedDate: TODAY,
        hoveredDate: YESTERDAY,
        onHoverDate,
        onSelectDate,
      }),
    );

    const svg = host.querySelector('svg')!;
    // Zero-width rect early return
    mockSvgRect(svg, 0, 168);
    firePointer(svg, 'pointerdown', { clientX: 100 });

    // Real rect interactions: right-click ignored, out-of-bounds ignored, click, drag, touch, leave, cancel
    mockSvgRect(svg, 360, 168);
    firePointer(svg, 'pointerdown', { button: 2, pointerType: 'mouse', clientX: 200 });
    firePointer(svg, 'pointerdown', { button: 0, pointerType: 'mouse', clientX: 5 });
    firePointer(svg, 'pointerdown', { button: 0, pointerType: 'mouse', clientX: 150 });
    firePointer(svg, 'pointermove', { pointerType: 'mouse', clientX: 220 });
    firePointer(svg, 'pointerup', { pointerType: 'mouse', clientX: 220 });
    expect(onSelectDate).toHaveBeenCalled();

    // Tap without drag (toggle = true) via touch
    firePointer(svg, 'pointerdown', { pointerType: 'touch', clientX: 180 });
    firePointer(svg, 'pointerup', { pointerType: 'touch', clientX: 180 });
    expect(onHoverDate).toHaveBeenLastCalledWith(null);

    // Pure mouse hover (not dragging) + React-delegated pointerout/pointercancel
    firePointer(svg, 'pointermove', { pointerType: 'mouse', clientX: 180 });
    firePointer(svg, 'pointermove', { pointerType: 'touch', clientX: 180 });
    firePointer(svg, 'pointerout');
    firePointer(svg, 'pointerleave');
    firePointer(svg, 'pointercancel');

    // Split button & legend item click
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '工具')!
        .click(),
    );
    expect(onChangeSplit).toHaveBeenCalledWith('harness');
    const legendBtns = host.querySelectorAll<HTMLButtonElement>('.pd-usage-legend-item');
    act(() => legendBtns[0]!.click());
    expect(onToggleSeries).toHaveBeenCalledWith('model', 'm1');
    expect(legendBtns[legendBtns.length - 1]!.disabled).toBe(true);

    // Also render tokens mode with pinnedDate = null and activeSeriesKey = null (covers token peak callout)
    // and pinnedDate != day.date with empty segments (covers dimmed fallback bar rect)
    mount(
      createElement(StackedDailyChart, {
        chart: {
          ...chart,
          metric: 'tokens',
          days: chart.days.map((d, i) => (i === 0 ? { ...d, totalValue: 15, segments: [] } : d)),
        },
        isCompactViewport: false,
        splitOptions: [{ value: 'model', label: '模型' }],
        onChangeSplit,
        activeSeriesKey: null,
        onToggleSeries,
        pinnedDate: null,
        hoveredDate: null,
        onHoverDate,
        onSelectDate,
      }),
    );
    mount(
      createElement(StackedDailyChart, {
        chart: {
          ...chart,
          metric: 'tokens',
          days: chart.days.map((d, i) => (i === 0 ? { ...d, totalValue: 15, segments: [] } : d)),
        },
        isCompactViewport: false,
        splitOptions: [{ value: 'model', label: '模型' }],
        onChangeSplit,
        activeSeriesKey: 'missing',
        onToggleSeries,
        pinnedDate: TODAY,
        hoveredDate: null,
        onHoverDate,
        onSelectDate,
      }),
    );
  });

  it('covers YearActivityChart daily/weekly/cumulative modes, mouse/touch/keyboard interactions', () => {
    const onHoverDate = vi.fn();
    const onTogglePinDate = vi.fn();

    // biome-ignore lint/correctness/noComponentHookFactories: local stateful wrapper for YearActivityChart test
    function Wrapper() {
      const [mode, setMode] = useState<YearActivityMode>('daily');
      return createElement(YearActivityChart, {
        rows: makeRows(),
        metric: 'cost',
        todayYmd: TODAY,
        weeks: 8,
        mode,
        onChangeMode: setMode,
        activeDate: 'non-existent-date',
        onHoverDate,
        onTogglePinDate,
      });
    }

    const host = mount(createElement(Wrapper));
    const svg = host.querySelector('svg')!;
    const cells = host.querySelectorAll<SVGRectElement>('rect.pd-usage-cell[role="button"]');
    expect(cells.length).toBeGreaterThan(0);

    // Daily cell interactions
    const cell = cells[cells.length - 1]!;
    firePointer(cell, 'pointerdown', { pointerType: 'touch' });
    firePointer(cell, 'pointerover', { pointerType: 'mouse' });
    firePointer(cell, 'pointerover', { pointerType: 'touch' });
    firePointer(cell, 'pointerenter', { pointerType: 'mouse' });
    firePointer(cell, 'pointerenter', { pointerType: 'touch' });
    firePointer(cell, 'pointerup', { pointerType: 'touch' });
    firePointer(cell, 'pointercancel');
    act(() => {
      cell.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
    });
    // Reset pointerType to mouse via pointerdown then focus/focusin/focusout/blur/keydown/click
    firePointer(cell, 'pointerdown', { pointerType: 'mouse' });
    act(() => {
      cell.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      cell.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      cell.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    // Also cover focus when lastPointerTypeRef === 'touch'
    firePointer(cell, 'pointerdown', { pointerType: 'touch' });
    act(() => {
      cell.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    expect(onTogglePinDate).toHaveBeenCalled();

    // SVG-level touch pointerup / pointerout (leave) / cancel
    firePointer(svg, 'pointerup', { pointerType: 'touch' });
    firePointer(svg, 'pointerup', { pointerType: 'mouse' });
    firePointer(svg, 'pointerout');
    firePointer(svg, 'pointerleave');
    firePointer(svg, 'pointercancel');

    // Switch to weekly mode and hover/tap week columns
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '按周')!
        .click(),
    );
    const wkGroups = svg.querySelectorAll('g.cursor-pointer');
    expect(wkGroups.length).toBeGreaterThan(0);
    const lastWk = wkGroups[wkGroups.length - 1]!;
    firePointer(lastWk, 'pointerdown', { pointerType: 'mouse' });
    firePointer(lastWk, 'pointerover', { pointerType: 'mouse' });
    firePointer(lastWk, 'pointerover', { pointerType: 'touch' });
    firePointer(lastWk, 'pointerenter', { pointerType: 'mouse' });
    firePointer(lastWk, 'pointerenter', { pointerType: 'touch' });
    act(() => lastWk.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    firePointer(lastWk, 'pointerdown', { pointerType: 'touch' });
    act(() => lastWk.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    act(() => lastWk.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    // Switch to cumulative mode and hover the latest (filled) week column (covers is-cum is-active)
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '累计')!
        .click(),
    );
    const cumGroups = svg.querySelectorAll('g.cursor-pointer');
    firePointer(cumGroups[cumGroups.length - 1]!, 'pointerover', { pointerType: 'mouse' });
    expect(host.textContent).toContain('截至');
    expect(host.textContent).toContain('每列高度代表累计增长进度');

    // Also render with weeks=0 empty fallback readout
    const hostEmpty = mount(
      createElement(YearActivityChart, {
        rows: [],
        metric: 'tokens',
        todayYmd: TODAY,
        weeks: 0,
        mode: 'daily',
        onChangeMode: vi.fn(),
        activeDate: TODAY,
        onHoverDate: vi.fn(),
        onTogglePinDate: vi.fn(),
      }),
    );
    expect(hostEmpty.textContent).toContain(TODAY);

    const hostEmptyWk = mount(
      createElement(YearActivityChart, {
        rows: [],
        metric: 'tokens',
        todayYmd: '2026-12-07', // Monday -> rightmost week has startDate === endDate
        weeks: 2,
        mode: 'weekly',
        onChangeMode: vi.fn(),
        activeDate: null,
        onHoverDate: vi.fn(),
        onTogglePinDate: vi.fn(),
      }),
    );
    expect(hostEmptyWk.textContent).toContain('12/7 周');
  });

  it('covers TpsTrendChart empty, single/multi points, tiers, compact, scrubbing, and onTogglePinDate fallback', () => {
    const emptyHost = mount(
      createElement(TpsTrendChart, {
        series: [],
        activeDate: null,
        onHoverDate: vi.fn(),
      }),
    );
    expect(emptyHost.textContent).toContain('暂无有效测速样本');

    const series: DailyTpsPoint[] = Array.from({ length: 12 }, (_, idx) => {
      const date = `2026-11-${String(20 + idx).padStart(2, '0')}`;
      return {
        date,
        samples: 5,
        p50Tps: idx % 3 === 0 ? 170 : idx % 3 === 1 ? 90 : 40,
        p90Tps: idx === 0 ? 220 : idx % 3 === 0 ? 170 : 120,
        outputTokens: 5000,
      };
    });
    const onHoverDate = vi.fn();
    const onTogglePinDate = vi.fn();

    const host = mount(
      createElement(TpsTrendChart, {
        series,
        isCompactViewport: true,
        activeDate: series[0]!.date,
        onHoverDate,
        onTogglePinDate,
      }),
    );
    const svg = host.querySelector('svg')!;
    mockSvgRect(svg, 0, 168);
    firePointer(svg, 'pointerdown', { clientX: 100 });

    mockSvgRect(svg, 360, 168);
    firePointer(svg, 'pointerdown', { button: 2, pointerType: 'mouse', clientX: 180 });
    firePointer(svg, 'pointerdown', { button: 0, pointerType: 'mouse', clientX: 5 });
    firePointer(svg, 'pointerdown', { button: 0, pointerType: 'mouse', clientX: 100 });
    firePointer(svg, 'pointermove', { pointerType: 'mouse', clientX: 250 });
    firePointer(svg, 'pointerup', { pointerType: 'mouse', clientX: 250 });
    expect(onTogglePinDate).toHaveBeenCalled();

    firePointer(svg, 'pointerdown', { pointerType: 'touch', clientX: 150 });
    firePointer(svg, 'pointerup', { pointerType: 'touch', clientX: 150 });
    firePointer(svg, 'pointermove', { pointerType: 'mouse', clientX: 150 });
    firePointer(svg, 'pointermove', { pointerType: 'touch', clientX: 150 });
    firePointer(svg, 'pointerout');
    firePointer(svg, 'pointerleave');
    firePointer(svg, 'pointercancel');

    // Also test onSelectDate branch with single point (no polyline) + p50Tps=0 ('none' tier) + narrow barW<=8 (many points)
    const onSelectDate = vi.fn();
    const singleHost = mount(
      createElement(TpsTrendChart, {
        series: [{ ...series[0]!, p50Tps: 0, p90Tps: 0 }],
        activeDate: series[0]!.date,
        onHoverDate,
        onSelectDate,
      }),
    );
    const sSvg = singleHost.querySelector('svg')!;
    mockSvgRect(sSvg, 720, 176);
    firePointer(sSvg, 'pointerdown', { clientX: 300 });
    firePointer(sSvg, 'pointerup', { clientX: 300 });
    expect(onSelectDate).toHaveBeenCalledWith(series[0]!.date, true);

    // Dense 80-point chart forces barW <= 8 (rx=1.5)
    mount(
      createElement(TpsTrendChart, {
        series: Array.from({ length: 80 }, (_, idx) => ({
          date: `2026-09-${String((idx % 28) + 1).padStart(2, '0')}-${idx}`,
          samples: 2,
          p50Tps: 100,
          p90Tps: 120,
          outputTokens: 1000,
        })),
        isCompactViewport: true,
        activeDate: null,
        onHoverDate,
      }),
    );
  });

  it('covers UsageOverviewSection & UsageSpeedSection filter chips, ranges, delta trends, and summary lists', () => {
    const rows = makeRows();
    const machines = makeMachines();
    const stats = aggregateUsageRows(rows, 'cost');
    const machineTotals = machines.map((m) => ({
      machine: m,
      label: m.label || m.id,
      periodTokens: 1000,
      periodCostUsd: 2,
      periodTurns: 3,
      allTokens: 5000,
      allCostUsd: 10,
    }));
    const onClearPinnedDate = vi.fn();
    const onToggleMachineFilter = vi.fn();
    const onToggleHarnessFilter = vi.fn();
    const onToggleModelFilter = vi.fn();
    const onClearAllFilters = vi.fn();
    const onSelectDate = vi.fn();

    // range=all, metric=tokens, delta down, all filter chips, summary lists
    const allHost = mount(
      createElement(UsageOverviewSection, {
        range: 'all',
        metric: 'tokens',
        todayYmd: TODAY,
        isCompactViewport: false,
        displayStats: stats,
        periodDelta: { current: 8, previous: 10, pct: -20, text: '↓20%', trend: 'down', versusLabel: '较前' },
        pricingList: makeDashboard().pricing!,
        activeModelSet: new Set(['claude-sonnet-4-6']),
        pricingOpen: true,
        onTogglePricing: vi.fn(),
        onClosePricing: vi.fn(),
        hasActiveFilter: true,
        pinnedDate: TODAY,
        hoveredDate: '2026-01-01',
        activeMachine: machines[0]!,
        harnessFilter: 'Claude Code',
        modelFilter: 'claude-sonnet-4-6',
        onClearPinnedDate,
        onToggleMachineFilter,
        onToggleHarnessFilter,
        onToggleModelFilter,
        onClearAllFilters,
        scopedAllTimeRows: rows,
        stackedDailyChart: buildStackedDailySeries({
          rows,
          splitBy: 'model',
          metric: 'tokens',
          range: '7d',
          todayYmd: TODAY,
        }),
        splitOptions: [{ value: 'model', label: '模型' }],
        onChangeSplit: vi.fn(),
        activeSeriesKey: null,
        onToggleSeries: vi.fn(),
        onHoverDate: vi.fn(),
        onSelectDate,
        machineTotals,
        harnessBuckets: stats.byHarness,
      }),
    );

    // Click all filter chips & summary list rows
    const clickText = (container: Element, txt: string) => {
      const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(txt));
      expect(btn).toBeDefined();
      act(() => btn!.click());
    };
    clickText(allHost, '只看 Workstation A');
    expect(onToggleMachineFilter).toHaveBeenCalledWith(null);
    clickText(allHost, '只看 Claude Code');
    expect(onToggleHarnessFilter).toHaveBeenCalledWith('Claude Code');
    clickText(allHost, '只看 claude-sonnet-4-6');
    expect(onToggleModelFilter).toHaveBeenCalledWith('claude-sonnet-4-6');
    clickText(allHost, '清除');
    expect(onClearAllFilters).toHaveBeenCalled();
    clickText(allHost, 'ws-b');
    expect(onToggleMachineFilter).toHaveBeenCalledWith('ws-b');
    clickText(allHost, 'Codex');
    expect(onToggleHarnessFilter).toHaveBeenCalledWith('Codex');
    // Pin date from year chart cell
    const yrCell = allHost.querySelector<SVGRectElement>('rect.pd-usage-cell[role="button"]')!;
    act(() => yrCell.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(onSelectDate).toHaveBeenCalled();

    // range=today, flat delta, hoveredDate missing from chart days, empty stats
    const emptyStats = aggregateUsageRows([], 'cost');
    mount(
      createElement(UsageOverviewSection, {
        range: 'today',
        metric: 'cost',
        todayYmd: TODAY,
        isCompactViewport: true,
        displayStats: emptyStats,
        periodDelta: { current: 10, previous: 10, pct: 0, text: '0%', trend: 'flat', versusLabel: '较前' },
        pricingList: [],
        activeModelSet: new Set<string>(),
        pricingOpen: false,
        onTogglePricing: vi.fn(),
        onClosePricing: vi.fn(),
        hasActiveFilter: false,
        pinnedDate: null,
        hoveredDate: '2026-01-01',
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        onClearPinnedDate,
        onToggleMachineFilter,
        onToggleHarnessFilter,
        onToggleModelFilter,
        onClearAllFilters,
        scopedAllTimeRows: [],
        stackedDailyChart: buildStackedDailySeries({
          rows: [],
          splitBy: 'model',
          metric: 'cost',
          range: '7d',
          todayYmd: TODAY,
        }),
        splitOptions: [],
        onChangeSplit: vi.fn(),
        activeSeriesKey: null,
        onToggleSeries: vi.fn(),
        onHoverDate: vi.fn(),
        onSelectDate,
        machineTotals: [],
        harnessBuckets: [],
      }),
    );

    // range=7d, metric=tokens, pinnedDate=null, hoveredDate=null (covers peak token readout)
    // and range=all, isCompactViewport=true (covers weeks=26)
    mount(
      createElement(UsageOverviewSection, {
        range: '7d',
        metric: 'tokens',
        todayYmd: TODAY,
        isCompactViewport: false,
        displayStats: stats,
        periodDelta: { current: 12, previous: 10, pct: 20, text: '↑20%', trend: 'up', versusLabel: '较前' },
        pricingList: [],
        activeModelSet: new Set<string>(),
        pricingOpen: false,
        onTogglePricing: vi.fn(),
        onClosePricing: vi.fn(),
        hasActiveFilter: false,
        pinnedDate: null,
        hoveredDate: null,
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        onClearPinnedDate,
        onToggleMachineFilter,
        onToggleHarnessFilter,
        onToggleModelFilter,
        onClearAllFilters,
        scopedAllTimeRows: rows,
        stackedDailyChart: buildStackedDailySeries({
          rows,
          splitBy: 'model',
          metric: 'tokens',
          range: '7d',
          todayYmd: TODAY,
        }),
        splitOptions: [],
        onChangeSplit: vi.fn(),
        activeSeriesKey: null,
        onToggleSeries: vi.fn(),
        onHoverDate: vi.fn(),
        onSelectDate,
        machineTotals,
        harnessBuckets: stats.byHarness,
      }),
    );
    mount(
      createElement(UsageOverviewSection, {
        range: 'all',
        metric: 'tokens',
        todayYmd: TODAY,
        isCompactViewport: true,
        displayStats: stats,
        periodDelta: { current: 12, previous: 10, pct: 20, text: '↑20%', trend: 'up', versusLabel: '较前' },
        pricingList: [],
        activeModelSet: new Set<string>(),
        pricingOpen: false,
        onTogglePricing: vi.fn(),
        onClosePricing: vi.fn(),
        hasActiveFilter: false,
        pinnedDate: null,
        hoveredDate: null,
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        onClearPinnedDate,
        onToggleMachineFilter,
        onToggleHarnessFilter,
        onToggleModelFilter,
        onClearAllFilters,
        scopedAllTimeRows: rows,
        stackedDailyChart: buildStackedDailySeries({
          rows,
          splitBy: 'model',
          metric: 'tokens',
          range: '7d',
          todayYmd: TODAY,
        }),
        splitOptions: [],
        onChangeSplit: vi.fn(),
        activeSeriesKey: null,
        onToggleSeries: vi.fn(),
        onHoverDate: vi.fn(),
        onSelectDate,
        machineTotals,
        harnessBuckets: stats.byHarness,
      }),
    );

    // range=30d, pinnedDate=null, trend=up (covers '近 30 天' label and spanDays=30)
    mount(
      createElement(UsageOverviewSection, {
        range: '30d',
        metric: 'cost',
        todayYmd: TODAY,
        isCompactViewport: false,
        displayStats: stats,
        periodDelta: { current: 12, previous: 10, pct: 20, text: '↑20%', trend: 'up', versusLabel: '较前' },
        pricingList: [],
        activeModelSet: new Set<string>(),
        pricingOpen: false,
        onTogglePricing: vi.fn(),
        onClosePricing: vi.fn(),
        hasActiveFilter: false,
        pinnedDate: null,
        hoveredDate: null,
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        onClearPinnedDate,
        onToggleMachineFilter,
        onToggleHarnessFilter,
        onToggleModelFilter,
        onClearAllFilters,
        scopedAllTimeRows: rows,
        stackedDailyChart: buildStackedDailySeries({
          rows,
          splitBy: 'model',
          metric: 'cost',
          range: '30d',
          todayYmd: TODAY,
        }),
        splitOptions: [],
        onChangeSplit: vi.fn(),
        activeSeriesKey: null,
        onToggleSeries: vi.fn(),
        onHoverDate: vi.fn(),
        onSelectDate,
        machineTotals,
        harnessBuckets: stats.byHarness,
      }),
    );

    // UsageSpeedSection: 30d + pinnedDate=null covers '近 30 天'
    mount(
      createElement(UsageSpeedSection, {
        range: '30d',
        todayYmd: TODAY,
        isCompactViewport: false,
        speedHeadline: { samples: 0, recent1hSamples: 0, tier: 'none' },
        speedModelCount: 0,
        hasActiveFilter: false,
        pinnedDate: null,
        hoveredDate: null,
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        onClearPinnedDate,
        onToggleMachineFilter,
        onToggleHarnessFilter,
        onToggleModelFilter,
        onClearAllFilters,
        tpsSeries: [],
        onHoverDate: vi.fn(),
        onSelectDate,
      }),
    );

    // UsageSpeedSection: 30d + chips + missing hoveredDate + empty headline
    const speedHost = mount(
      createElement(UsageSpeedSection, {
        range: '30d',
        todayYmd: TODAY,
        isCompactViewport: false,
        speedHeadline: { samples: 0, recent1hSamples: 0, tier: 'none' },
        speedModelCount: 2,
        hasActiveFilter: true,
        pinnedDate: TODAY,
        hoveredDate: '2026-01-01',
        activeMachine: machines[0]!,
        harnessFilter: 'Codex',
        modelFilter: 'gpt-5-codex',
        onClearPinnedDate,
        onToggleMachineFilter,
        onToggleHarnessFilter,
        onToggleModelFilter,
        onClearAllFilters,
        tpsSeries: [],
        onHoverDate: vi.fn(),
        onSelectDate,
      }),
    );
    clickText(speedHost, '只看 Workstation A');
    clickText(speedHost, '只看 Codex');
    clickText(speedHost, '只看 gpt-5-codex');
    clickText(speedHost, '清除');
    expect(speedHost.textContent).toContain('无测速样本');
    expect(speedHost.textContent).toContain('测速模型');

    // UsageSpeedSection: empty series without activeDate + today + no speedModelCount
    const speedEmpty = mount(
      createElement(UsageSpeedSection, {
        range: 'today',
        todayYmd: TODAY,
        isCompactViewport: false,
        speedHeadline: { samples: 0, recent1hSamples: 0, tier: 'none' },
        speedModelCount: 0,
        hasActiveFilter: false,
        pinnedDate: null,
        hoveredDate: null,
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        onClearPinnedDate,
        onToggleMachineFilter,
        onToggleHarnessFilter,
        onToggleModelFilter,
        onClearAllFilters,
        tpsSeries: [],
        onHoverDate: vi.fn(),
        onSelectDate,
      }),
    );
    expect(speedEmpty.textContent).toContain('暂无测速趋势');

    // UsageSpeedSection: valid series with onTogglePinDate triggered via TpsTrendChart
    const speedValid = mount(
      createElement(UsageSpeedSection, {
        range: 'all',
        todayYmd: TODAY,
        isCompactViewport: false,
        speedHeadline: {
          p50Tps: 160,
          p90Tps: 210,
          avgTtftMs: 700,
          recent1hP50Tps: 170,
          recent1hSamples: 3,
          samples: 20,
          tier: 'fast',
        },
        speedModelCount: 2,
        hasActiveFilter: false,
        pinnedDate: null,
        hoveredDate: null,
        activeMachine: null,
        harnessFilter: null,
        modelFilter: null,
        onClearPinnedDate,
        onToggleMachineFilter,
        onToggleHarnessFilter,
        onToggleModelFilter,
        onClearAllFilters,
        tpsSeries: makeDashboard().speed.dailyTps,
        onHoverDate: vi.fn(),
        onSelectDate,
      }),
    );
    const spSvg = speedValid.querySelector('svg')!;
    mockSvgRect(spSvg, 720, 176);
    firePointer(spSvg, 'pointerdown', { clientX: 300 });
    firePointer(spSvg, 'pointerup', { clientX: 300 });
    expect(onSelectDate).toHaveBeenCalled();
  });

  it('covers useUsageViewModel branches directly (machine/harness splits, case-insensitive harnessFilter, liveFleet, pinnedDate)', () => {
    const dash = makeDashboard();
    let captured: ReturnType<typeof useUsageViewModel> | null = null;
    // biome-ignore lint/correctness/noComponentHookFactories: local hook probe for useUsageViewModel test
    function Probe(props: UseUsageViewModelParams) {
      captured = useUsageViewModel(props);
      return null;
    }

    // 1. splitBy='machine' with multi-machine, pinnedDate, harnessFilter (different case), modelFilter, herdrStatus
    mount(
      createElement(Probe, {
        data: dash,
        herdrStatus: makeHerdrStatus(),
        range: '7d',
        metric: 'tokens',
        splitBy: 'machine',
        sortBy: 'tokens',
        machineFilter: null,
        harnessFilter: 'claude code',
        modelFilter: 'claude-sonnet-4-6',
        pinnedDate: TODAY,
      }),
    );
    expect(captured!.splitOptions.map((o) => o.value)).toEqual(['model', 'harness', 'machine']);
    expect(captured!.activeSeriesKey).toBeNull();
    expect(captured!.filteredRecentSamples).toHaveLength(1);
    expect(captured!.filteredRecentSamples[0]!.harness).toBe('Claude Code');
    expect(captured!.liveFleet).toEqual({
      activeAgents: 2,
      workingAgents: 1,
      blockedAgents: 1,
      runningSessions: 1,
    });

    // 1b. Tie-breaker for metric='tokens' when periodTokens are equal (both 0 on pinnedDate='2020-01-01')
    mount(
      createElement(Probe, {
        data: dash,
        herdrStatus: null,
        range: 'all',
        metric: 'tokens',
        splitBy: 'harness',
        sortBy: 'tokens',
        machineFilter: null,
        harnessFilter: null,
        modelFilter: null,
        pinnedDate: '2020-01-01',
      }),
    );
    expect(captured!.machineTotals).toHaveLength(2);
    expect(captured!.machineTotals[0]!.allTokens).toBeGreaterThanOrEqual(
      captured!.machineTotals[1]!.allTokens,
    );

    // 2. splitBy='harness', no herdrStatus, cost sorting, no machine filter
    mount(
      createElement(Probe, {
        data: dash,
        herdrStatus: null,
        range: '7d',
        metric: 'cost',
        splitBy: 'harness',
        sortBy: 'cost',
        machineFilter: null,
        harnessFilter: 'Codex',
        modelFilter: null,
        pinnedDate: null,
      }),
    );
    expect(captured!.activeSeriesKey).toBe('Codex');
    expect(captured!.harnessSpeedMap.get('Claude Code')?.samples).toBe(25);
    expect(captured!.filteredRecentSamples).toHaveLength(1);
    expect(captured!.liveFleet.activeAgents).toBe(2);

    // 3. null data, splitBy='machine' fallback to 'model'
    mount(
      createElement(Probe, {
        data: null,
        herdrStatus: null,
        range: 'today',
        metric: 'cost',
        splitBy: 'machine',
        sortBy: 'tps',
        machineFilter: null,
        harnessFilter: null,
        modelFilter: null,
        pinnedDate: null,
      }),
    );
    expect(captured!.splitOptions.map((o) => o.value)).toEqual(['model', 'harness']);
    expect(captured!.liveFleet).toEqual({
      activeAgents: 0,
      workingAgents: 0,
      blockedAgents: 0,
      runningSessions: 0,
    });
  });
});

describe('Usage coverage: UsageTab end-to-end orchestration', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-12-05T09:00:00Z'));
    __resetBackBridgeForTests();
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.useRealTimers();
    vi.restoreAllMocks();
    __resetBackBridgeForTests();
  });

  it('covers initial loading, error retry, non-Error catch, stale seq races, feedError notice, polling, and matchMedia', async () => {
    const origMatchMedia = window.matchMedia;
    let mqListener: (() => void) | null = null;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: true,
        addEventListener: (_: string, cb: () => void) => {
          mqListener = cb;
        },
        removeEventListener: vi.fn(),
      }),
    });

    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    let resolveStale!: (d: UsageDashboardResponse) => void;
    let rejectStale!: (e: unknown) => void;
    const getUsage = vi
      .spyOn(api, 'getUsage')
      .mockRejectedValueOnce('string-boom')
      .mockRejectedValueOnce(new Error('network down'))
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveStale = r;
          }),
      )
      .mockResolvedValueOnce(
        makeDashboard({
          feed: {
            ...makeDashboard().feed,
            feedError: 'timeout',
            updatedAt: '',
          },
          speed: { ...makeDashboard().speed, scannedAt: '' },
        }),
      )
      .mockResolvedValueOnce(makeDashboard())
      .mockImplementationOnce(
        () =>
          new Promise((_, rej) => {
            rejectStale = rej;
          }),
      )
      .mockResolvedValue(makeDashboard());

    const onToast = vi.fn();
    const host = mount(
      createElement(UsageTab, {
        api,
        herdrStatus: null,
        visible: true,
        onOpenChat: vi.fn(),
        onToast,
      }),
    );

    // Trigger matchMedia listener
    act(() => mqListener?.());

    // Initial non-Error failure shows fallback text
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('加载用量数据失败');

    // Retry fails with Error and triggers warn toast
    const retryBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '重试')!;
    await act(async () => {
      retryBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onToast).toHaveBeenCalledWith('network down', 'warn');

    // Start slow req #3 via retry, then trigger faster req #4 via polling interval (stale resolve ignored)
    await act(async () => {
      retryBtn.click();
    });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('远程同步暂不可用');
    await act(async () => {
      resolveStale(makeDashboard());
      await Promise.resolve();
    });

    // Trigger manual refresh for ok toast
    const refreshBtn = host.querySelector<HTMLButtonElement>('button[aria-label="刷新用量数据"]')!;
    await act(async () => {
      refreshBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onToast).toHaveBeenCalledWith('用量与速度已刷新', 'ok');

    // Start slow req #6 via refresh, then trigger faster req #7 via polling interval (stale reject ignored)
    await act(async () => {
      refreshBtn.click();
    });
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      rejectStale(new Error('late stale fail'));
      await Promise.resolve();
    });

    // Polling interval skips when document.hidden === true, runs when visible
    const beforeCalls = getUsage.mock.calls.length;
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(getUsage.mock.calls.length).toBe(beforeCalls);

    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(getUsage.mock.calls.length).toBe(beforeCalls + 1);

    Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMatchMedia });
  });

  it('covers UsageTab filters, split toggles, settings drawer save/clear, pricing, Android Back priority, and missing matchMedia', async () => {
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: undefined });

    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    vi.spyOn(api, 'getUsage').mockResolvedValue(makeDashboard());
    vi.spyOn(api, 'getUsageConfig').mockResolvedValue({ feedUrl: 'https://example.com/u.json' });
    vi.spyOn(api, 'updateUsageConfig').mockImplementation(async (req) => ({ feedUrl: req.feedUrl }));

    const onToast = vi.fn();
    const host = mount(
      createElement(UsageTab, {
        api,
        herdrStatus: makeHerdrStatus(),
        visible: true,
        onOpenChat: vi.fn(),
        onToast,
      }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Toggle legend splits: model -> harness -> machine
    const clickExact = (label: string) => {
      const btn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
      expect(btn).toBeDefined();
      act(() => btn!.click());
    };
    const clickLegend = (idx = 0) => {
      const btn = host.querySelectorAll<HTMLButtonElement>('.pd-usage-legend-item')[idx]!;
      act(() => btn.click());
    };
    clickExact('Token');
    clickLegend(0); // model filter on
    clickLegend(0); // model filter off
    clickExact('工具');
    clickLegend(0); // harness filter on
    clickLegend(0); // harness filter off
    clickLegend(0); // harness filter on
    clickExact('机器');
    clickLegend(0); // machine filter on
    clickLegend(0); // machine filter off
    clickLegend(0); // machine filter on

    // Open machine dropdown -> Back closes machineMenuOpen first
    act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!.click());
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });

    // Open pricing -> Back closes pricingOpen
    const priceBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('价目表'),
    )!;
    act(() => priceBtn.click());
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });

    // Open settings drawer -> Back closes settingsOpen; reopen -> save URL & clear URL
    const settingsBtn = host.querySelector<HTMLButtonElement>('button[aria-label="数据源设置"]')!;
    act(() => settingsBtn.click());
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });
    act(() => settingsBtn.click());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onToast).toHaveBeenCalledWith('远程数据源已保存', 'ok');

    act(() => settingsBtn.click());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const clearBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '清除')!;
    await act(async () => {
      clearBtn.click();
      await Promise.resolve();
    });
    expect(onToast).toHaveBeenCalledWith('已切换为本机扫描模式', 'ok');

    // Pin a date by clicking on the stacked chart, then clear via Back
    const chartSvg = host.querySelector('svg.pd-usage-scrub-svg')!;
    mockSvgRect(chartSvg, 720, 176);
    firePointer(chartSvg, 'pointerdown', { clientX: 350 });
    firePointer(chartSvg, 'pointerup', { clientX: 350 });
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true); // clears pinnedDate
    });
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true); // clears remaining filters
    });

    // Switch to Speed tab -> expand model -> Back collapses expandedModel -> filter by Codex verifies scoped LivePace header
    const speedTab = Array.from(host.querySelectorAll<HTMLButtonElement>('button[role="tab"]')).find(
      (b) => b.textContent?.trim() === '速度',
    )!;
    act(() => speedTab.click());
    const modelRow = host.querySelector<HTMLElement>('.pd-usage-row[role="button"]')!;
    act(() => modelRow.click());
    act(() => modelRow.click()); // collapse directly covers toggleExpandModel off
    act(() => modelRow.click());
    act(() => {
      expect(window.__pdAndroidBack?.()).toBe(true);
    });

    // Pin a date in Speed view & click '只看 ...' chip (covers UsageSpeedSection onClearPinnedDate)
    const spSvg = host.querySelector('svg.pd-usage-scrub-svg')!;
    mockSvgRect(spSvg, 720, 176);
    firePointer(spSvg, 'pointerdown', { clientX: 600 });
    firePointer(spSvg, 'pointerup', { clientX: 600 });
    const spPinChip = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.startsWith('只看 '),
    );
    if (spPinChip) act(() => spPinChip.click());

    // Select Codex filter via ModelDetailPanel -> UsageLivePaceSection hides global 1h pace header
    act(() => modelRow.click());
    const codexBtn = Array.from(host.querySelectorAll('.pd-usage-harness-row')).find((b) =>
      b.textContent?.includes('Codex'),
    ) as HTMLButtonElement | undefined;
    expect(codexBtn).toBeDefined();
    act(() => codexBtn!.click());
    expect(host.textContent).not.toContain('近 1h · 2 次');
    // Click Codex again to toggle harness off via toggleHarnessFilter
    act(() => codexBtn!.click());
    act(() => codexBtn!.click());
    // Toggle model filter + clear all button
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '只看此模型')!
        .click(),
    );
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '清除')!
        .click(),
    );

    Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMatchMedia });
  });

  it('covers handleSelectDate(null) & toggleMachineFilter(sameId) & close buttons inside UsageOverviewSection', async () => {
    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    vi.spyOn(api, 'getUsage').mockResolvedValue(makeDashboard());
    const host = mount(
      createElement(UsageTab, {
        api,
        herdrStatus: null,
        visible: true,
        onOpenChat: vi.fn(),
        onToast: vi.fn(),
      }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    // Switch to all range, click year cell to pin date, click again to toggle off
    const allRange = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '累计')!;
    act(() => allRange.click());
    const cell = host.querySelector<SVGRectElement>('rect.pd-usage-cell[role="button"]')!;
    act(() => cell.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const pinChip = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.startsWith('只看 '),
    )!;
    act(() => pinChip.click());
    // Close pricing drawer via UsagePricingSheet close button
    const priceBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('价目表'),
    )!;
    act(() => priceBtn.click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="关闭价目表"]')!.click());
    // Open settings drawer and close via X button
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="数据源设置"]')!.click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="关闭设置"]')!.click());
    // Click machine row in dropdown twice to toggle off
    act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!.click());
    act(() => host.querySelectorAll<HTMLButtonElement>('button[role="option"]')[1]!.click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!.click());
    act(() => host.querySelectorAll<HTMLButtonElement>('button[role="option"]')[1]!.click());
    // Toggle harness twice & model twice via breakdown rows
    const rows = host.querySelectorAll<HTMLElement>('.pd-usage-row[role="button"]');
    act(() => rows[0]!.click());
    act(() => rows[0]!.click());
    // Switch range to 7d and back
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '7天')!
        .click(),
    );
    // Double-click chart bar to pin then unpin
    const svg = host.querySelector('svg.pd-usage-scrub-svg')!;
    mockSvgRect(svg, 720, 176);
    firePointer(svg, 'pointerdown', { clientX: 350 });
    firePointer(svg, 'pointerup', { clientX: 350 });
    firePointer(svg, 'pointerdown', { clientX: 350 });
    firePointer(svg, 'pointerup', { clientX: 350 });
    // Toggle harness split and toggle same harness twice
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === '工具' && b.getAttribute('aria-pressed') !== null)!
        .click(),
    );
    const hRows = host.querySelectorAll<HTMLElement>('.pd-usage-row[role="button"]');
    act(() => hRows[0]!.click());
    act(() => hRows[0]!.click());
  }, 15_000);

  it('covers UsageTab hidden->visible fresh cache skip and speed view without syncTimestamp', async () => {
    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    const getUsage = vi.spyOn(api, 'getUsage').mockResolvedValue(
      makeDashboard({
        feed: { ...makeDashboard().feed, updatedAt: '' },
        speed: { ...makeDashboard().speed, scannedAt: '' },
      }),
    );
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });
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
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getUsage).toHaveBeenCalledTimes(1);
    act(() => {
      root.render(
        createElement(UsageTab, {
          api,
          herdrStatus: null,
          visible: false,
          onOpenChat: vi.fn(),
          onToast: vi.fn(),
        }),
      );
    });
    act(() => {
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
    expect(getUsage).toHaveBeenCalledTimes(1);
    act(() =>
      Array.from(host.querySelectorAll<HTMLButtonElement>('button[role="tab"]'))
        .find((b) => b.textContent?.trim() === '速度')!
        .click(),
    );
    expect(host.textContent).not.toContain('同步 ');
  });
});
