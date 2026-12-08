import { useState } from 'react';
import type { RecentSpeedSample } from '@pocket-deck/shared';
import {
  classifySpeedTier,
  fmtInt,
  fmtMs,
  fmtTok,
  fmtTps,
  formatRelativeTimeShort,
} from '../../lib/usage-analytics';

const RECENT_PREVIEW_LIMIT = 6;

export interface UsageLivePaceSectionProps {
  recent1hSamples?: number;
  recent1hP50Tps?: number;
  filteredRecentSamples: RecentSpeedSample[];
}

export function UsageLivePaceSection({
  recent1hSamples,
  recent1hP50Tps,
  filteredRecentSamples,
}: UsageLivePaceSectionProps) {
  const [showAllRecent, setShowAllRecent] = useState(false);

  const visibleRecent = showAllRecent
    ? filteredRecentSamples.slice(0, 20)
    : filteredRecentSamples.slice(0, RECENT_PREVIEW_LIMIT);

  return (
    <section className="pd-usage-section pd-usage-rates">
      <div className="pd-usage-section-head">
        <div className="flex items-baseline gap-2">
          <h2>近期测速</h2>
          {recent1hSamples ? (
            <span className="pd-usage-section-meta">近 1h · {fmtInt(recent1hSamples)} 次</span>
          ) : null}
        </div>

        {recent1hP50Tps ? (
          <span className="font-mono text-[13.5px] font-semibold tabular-nums text-[var(--primary)]">
            {fmtTps(recent1hP50Tps)}
          </span>
        ) : null}
      </div>

      {visibleRecent.length === 0 ? (
        <p className="pd-usage-empty">当前筛选下暂无近期单步采样。</p>
      ) : (
        <>
          <div className="pd-usage-rates-list">
            {visibleRecent.map((s, idx) => {
              const shownTps = s.decodeTps ?? s.effectiveTps;
              const tier = classifySpeedTier(shownTps);
              return (
                <div key={`${s.timestamp}_${s.model}_${idx}`} className="pd-usage-rate-row">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={`pd-usage-tier-dot tier-${tier}`} aria-hidden="true" />
                      <span className="truncate text-[13.5px] font-medium text-[var(--primary)]">
                        {s.model}
                      </span>
                      <span className="shrink-0 text-[11.5px] text-[var(--secondary)]">{s.harness}</span>
                      {s.source === 'managed-stream' && <span className="pd-usage-stream-tag">流式</span>}
                    </div>
                    <div className="mt-0.5 text-[11.5px] tabular-nums text-[var(--secondary)]">
                      输出 {fmtTok(s.outputTokens)} · 耗时 {fmtMs(s.durationMs)}
                      {s.ttftMs !== undefined ? ` · TTFT ${fmtMs(s.ttftMs)}` : ''}
                      {' · '}
                      {formatRelativeTimeShort(s.timestamp)}
                    </div>
                  </div>

                  <div className="shrink-0 text-right font-mono text-[13.5px] font-semibold tabular-nums text-[var(--primary)]">
                    {fmtTps(shownTps)}
                  </div>
                </div>
              );
            })}
          </div>

          {filteredRecentSamples.length > RECENT_PREVIEW_LIMIT && (
            <button
              type="button"
              aria-expanded={showAllRecent}
              onClick={() => setShowAllRecent((v) => !v)}
              className="pd-usage-expand-btn"
            >
              {showAllRecent ? '收起' : `查看更多采样 (${Math.min(20, filteredRecentSamples.length)})`}
            </button>
          )}
        </>
      )}
    </section>
  );
}
