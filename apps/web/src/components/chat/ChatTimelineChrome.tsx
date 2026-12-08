import { ArrowDown, Check } from 'lucide-react';
import type { LocalConversationNotice } from './types';

export function ConversationNoticePills({ notices }: { notices: LocalConversationNotice[] }) {
  if (notices.length === 0) return null;
  return (
    <div className="mt-3 space-y-1.5">
      {notices.map((n) => (
        <div key={n.id} className="flex justify-center">
          <div
            className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-medium"
            style={{
              backgroundColor: n.kind === 'model' ? 'var(--accent-soft)' : 'var(--ok-soft)',
              borderColor:
                n.kind === 'model'
                  ? 'color-mix(in srgb, var(--accent) 28%, var(--border))'
                  : 'color-mix(in srgb, var(--ok) 28%, var(--border))',
              color: n.kind === 'model' ? 'var(--accent)' : 'var(--ok)',
            }}
          >
            <Check className="h-3 w-3 shrink-0" />
            <span className="truncate">{n.text}</span>
            <span className="shrink-0 font-mono text-[10px] opacity-70">{n.timeLabel}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function ScrollToBottomPill({ visible, onClick }: { visible: boolean; onClick: () => void }) {
  if (!visible) return null;
  return (
    <div className="pointer-events-none absolute right-0 bottom-3 left-0 z-10 flex justify-center">
      <button
        type="button"
        onClick={onClick}
        className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--entry)] px-3 py-1.5 text-xs text-[var(--accent)] shadow-md active:opacity-80"
      >
        <ArrowDown className="h-3.5 w-3.5" />
        <span>回到底部</span>
      </button>
    </div>
  );
}
