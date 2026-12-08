import { Bot, X } from 'lucide-react';
import type { HerdrStatus } from '@pocket-deck/shared';
import type { TerminalAttachTarget } from '../TerminalTab';

export interface TerminalTargetPickerModalProps {
  open: boolean;
  herdrStatus: HerdrStatus | null;
  onSelectTarget: (target: TerminalAttachTarget) => void;
  onClose: () => void;
}

export function TerminalTargetPickerModal({
  open,
  herdrStatus,
  onSelectTarget,
  onClose,
}: TerminalTargetPickerModalProps) {
  if (!open) return null;

  const agents = herdrStatus?.agents ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-4 backdrop-blur-xs sm:items-center"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pd-surface max-h-[82vh] w-full max-w-md overflow-y-auto rounded-2xl p-4 shadow-xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-head text-base font-bold text-[var(--primary)]">切换终端</h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4">
          {agents.length > 0 ? (
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--primary)]">
                  <Bot className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Agent 实时终端</span>
                </div>
                <span className="text-[10.5px] text-[var(--secondary)]">直连 AI 画面，不中断任务</span>
              </div>
              <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
                {agents.map((a) => (
                  <button
                    key={a.paneId}
                    type="button"
                    onClick={() =>
                      onSelectTarget({
                        backend: 'herdr-agent',
                        herdrTarget: a.paneId,
                        cwd: a.cwd,
                        label: `${a.workspaceLabel || a.paneId}`,
                      })
                    }
                    className="flex w-full items-center justify-between py-2.5 text-left active:opacity-70"
                  >
                    <div className="min-w-0">
                      <div className="font-head truncate text-sm font-bold text-[var(--primary)]">
                        {a.workspaceLabel || a.paneId}
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-[var(--secondary)]">
                        {a.paneId} · {a.agent}
                      </div>
                    </div>
                    <span className="ml-2 shrink-0 font-mono text-[11px] text-[var(--secondary)]">
                      {a.agentStatus}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-[var(--secondary)]">
              暂无运行中的 Agent 终端
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface TerminalPasteModalProps {
  open: boolean;
  text: string;
  onChangeText: (text: string) => void;
  onConfirm: () => void;
  onClose: () => void;
}

export function TerminalPasteModal({
  open,
  text,
  onChangeText,
  onConfirm,
  onClose,
}: TerminalPasteModalProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-4 sm:items-center">
      <div className="pd-surface max-h-[86dvh] w-full max-w-md overflow-y-auto rounded-2xl p-4 shadow-xl">
        <div className="mb-2 flex items-center justify-between">
          <div className="font-head text-base font-bold text-[var(--primary)]">粘贴到终端</div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[var(--secondary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <textarea
          value={text}
          onChange={(e) => onChangeText(e.target.value)}
          rows={4}
          placeholder="在此长按粘贴…"
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--theme)] p-3 font-mono text-xs text-[var(--primary)] focus:border-[var(--accent)] focus:outline-none"
          autoFocus
        />
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full border border-[var(--border)] px-4 text-xs text-[var(--secondary)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-9 rounded-full bg-[var(--accent)] px-4 text-xs font-medium text-[var(--entry)]"
          >
            发送
          </button>
        </div>
      </div>
    </div>
  );
}
