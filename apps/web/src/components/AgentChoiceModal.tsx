import {
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  RefreshCw,
  Send,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  type AgentChoiceOption,
  type AgentChoicePrompt,
  buildCursorFocusKeys,
  buildMultiSelectKeys,
} from '../lib/agent-choice';

interface AgentChoiceModalProps {
  open: boolean;
  prompt: AgentChoicePrompt | null;
  agentLabel: string;
  submitting: boolean;
  interactiveControls?: boolean;
  onSelectKeys: (keys: string[], label: string) => Promise<void>;
  onStepKey?: (keys: string[]) => Promise<void>;
  onRefreshScreen?: () => Promise<void>;
  onSubmitCustomText: (focusKeys: string[], text: string) => Promise<void>;
  onCancel: () => Promise<void>;
  onDismiss: () => void;
  onOpenTerminal?: () => void;
}

export function AgentChoiceModal({
  open,
  prompt,
  agentLabel,
  submitting,
  interactiveControls = false,
  onSelectKeys,
  onStepKey,
  onRefreshScreen,
  onSubmitCustomText,
  onCancel,
  onDismiss,
  onOpenTerminal,
}: AgentChoiceModalProps) {
  const [selectedMulti, setSelectedMulti] = useState<Set<number>>(new Set());
  const [customOption, setCustomOption] = useState<AgentChoiceOption | null>(null);
  const [customText, setCustomText] = useState('');
  const [showRawScreen, setShowRawScreen] = useState(false);

  // Reset local state whenever a new prompt arrives
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset local state only when prompt signature changes
  useEffect(() => {
    if (!prompt) return;
    const initialChecked = new Set<number>();
    for (const opt of prompt.options) {
      if (opt.checked) initialChecked.add(opt.index);
    }
    setSelectedMulti(initialChecked);
    setCustomOption(null);
    setCustomText('');
    setShowRawScreen(false);
  }, [prompt?.signature]);

  if (!open || !prompt) return null;

  const isApproval = prompt.kind === 'approval' || prompt.kind === 'confirm';
  const isInteractiveFallback = prompt.kind === 'interactive';
  const badgeText =
    prompt.header || (isInteractiveFallback ? '交互设置' : isApproval ? '等待确认' : '请选择');

  const handleOptionClick = async (opt: AgentChoiceOption) => {
    if (submitting) return;

    if (opt.isOther) {
      setCustomOption((cur) => (cur?.id === opt.id ? null : opt));
      return;
    }

    if (prompt.multiSelect) {
      setSelectedMulti((prev) => {
        const next = new Set(prev);
        if (next.has(opt.index)) {
          next.delete(opt.index);
        } else {
          next.add(opt.index);
        }
        return next;
      });
      return;
    }

    await onSelectKeys(opt.keys, opt.label);
  };

  const handleConfirmMulti = async () => {
    if (submitting) return;
    const keys = buildMultiSelectKeys(Array.from(selectedMulti), prompt.options, prompt.cursorIndex);
    const chosenLabels = prompt.options
      .filter((o) => selectedMulti.has(o.index))
      .map((o) => o.label)
      .join('、');
    await onSelectKeys(keys, chosenLabels || '已确认选择');
  };

  const handleSendCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = customText.trim();
    if (!text || !customOption || submitting) return;
    const focusKeys = buildCursorFocusKeys(customOption.index, prompt.cursorIndex);
    await onSubmitCustomText(focusKeys, text);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onDismiss}
      role="dialog"
      aria-modal="true"
      aria-label={prompt.title}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pd-surface flex max-h-[86dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl shadow-2xl sm:rounded-2xl"
      >
        {/* Mobile grab handle */}
        <div className="flex shrink-0 justify-center pt-2.5 sm:hidden">
          <span className="h-1 w-9 rounded-full bg-[var(--tertiary)]" />
        </div>

        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-2.5 pb-2 sm:px-5 sm:pt-4">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="h-2 w-2 shrink-0 animate-pulse rounded-full"
              style={{ backgroundColor: isApproval ? 'var(--warn)' : 'var(--accent)' }}
            />
            <span
              className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: isApproval ? 'var(--warn-soft)' : 'var(--accent-soft)',
                color: isApproval ? 'var(--warn)' : 'var(--accent)',
              }}
            >
              {badgeText}
            </span>
            <span className="truncate font-mono text-[11px] text-[var(--secondary)]">{agentLabel}</span>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
            aria-label="暂时收起"
            title="暂时收起查看对话"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="scrollbar-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-3 sm:px-5">
          <h3 className="font-head text-[16px] leading-snug font-bold text-[var(--primary)]">
            {prompt.title}
          </h3>

          {prompt.contextLines.length > 0 && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--code-bg)] px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--content)]">
              {prompt.contextLines.join('\n')}
            </div>
          )}

          {/* Interactive fallback view when TUI menu uses ANSI highlight without cursor glyph */}
          {isInteractiveFallback && prompt.rawScreen && (
            <div className="space-y-2.5">
              <pre className="scrollbar-thin max-h-60 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--code-block-bg)] p-3 font-mono text-[11px] leading-snug whitespace-pre-wrap break-words text-[var(--code-block-fg)]">
                {prompt.rawScreen}
              </pre>
              {onStepKey && (
                <div className="grid grid-cols-5 gap-1.5">
                  {[
                    { label: '↑', keys: ['up'] },
                    { label: '↓', keys: ['down'] },
                    { label: '←', keys: ['left'] },
                    { label: '→', keys: ['right'] },
                    { label: 'Tab', keys: ['tab'] },
                  ].map((btn) => (
                    <button
                      key={btn.label}
                      type="button"
                      disabled={submitting}
                      onClick={() => void onStepKey(btn.keys)}
                      className="flex h-10 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--code-bg)] font-mono text-sm font-semibold text-[var(--primary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)] disabled:opacity-50"
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                disabled={submitting}
                onClick={() => void onSelectKeys(['enter'], '确认')}
                className="touch-target flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-sm font-medium text-[var(--entry)] active:opacity-85 disabled:opacity-60"
              >
                <Check className="h-4 w-4" />
                <span>确认选择 (Enter)</span>
              </button>
            </div>
          )}

          {/* Selectable Options */}
          {prompt.options.length > 0 && (
            <div className="space-y-2">
              {prompt.options.map((opt) => {
                const isChecked = prompt.multiSelect && selectedMulti.has(opt.index);
                const isCustomOpen = customOption?.id === opt.id;
                const isHighlighted = isChecked || isCustomOpen;

                let borderColor = 'var(--border)';
                let bgColor = 'var(--theme)';
                let badgeBg = 'var(--code-bg)';
                let badgeFg = 'var(--secondary)';

                if (isHighlighted) {
                  borderColor = 'var(--accent)';
                  bgColor = 'var(--accent-soft)';
                  badgeBg = 'var(--accent)';
                  badgeFg = 'var(--entry)';
                } else if (opt.recommended) {
                  borderColor = 'color-mix(in srgb, var(--accent) 45%, var(--border))';
                  badgeBg = 'var(--accent-soft)';
                  badgeFg = 'var(--accent)';
                } else if (opt.tone === 'confirm') {
                  badgeBg = 'var(--ok-soft)';
                  badgeFg = 'var(--ok)';
                } else if (opt.tone === 'danger') {
                  badgeBg = 'var(--danger-soft)';
                  badgeFg = 'var(--danger)';
                }

                return (
                  <div key={opt.id} className="space-y-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleOptionClick(opt)}
                      className="flex min-h-[46px] w-full items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-left transition active:scale-[0.99] active:opacity-85 disabled:opacity-60"
                      style={{ borderColor, backgroundColor: bgColor }}
                    >
                      <span
                        className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-semibold"
                        style={{ backgroundColor: badgeBg, color: badgeFg }}
                      >
                        {prompt.multiSelect ? (
                          isChecked ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            (opt.number ?? opt.index + 1)
                          )
                        ) : opt.number !== undefined ? (
                          opt.number
                        ) : opt.tone === 'confirm' ? (
                          '✓'
                        ) : opt.tone === 'danger' ? (
                          '×'
                        ) : (
                          opt.index + 1
                        )}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[13.5px] leading-snug font-medium text-[var(--primary)]">
                            {opt.label}
                          </span>
                          {opt.recommended && (
                            <span
                              className="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                color: 'var(--accent)',
                              }}
                            >
                              推荐
                            </span>
                          )}
                        </div>
                        {opt.description && (
                          <div className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--secondary)]">
                            {opt.description}
                          </div>
                        )}
                      </div>
                    </button>

                    {isCustomOpen && (
                      <form
                        onSubmit={(e) => void handleSendCustom(e)}
                        className="flex items-center gap-2 pl-2"
                      >
                        <input
                          type="text"
                          value={customText}
                          onChange={(e) => setCustomText(e.target.value)}
                          placeholder="输入自定义回复…"
                          autoFocus
                          disabled={submitting}
                          className="min-h-[40px] flex-1 rounded-xl border border-[var(--accent)] bg-[var(--theme)] px-3 text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={submitting || !customText.trim()}
                          className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--entry)] active:opacity-85 disabled:opacity-50"
                        >
                          {submitting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          <span>发送</span>
                        </button>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {interactiveControls && !isInteractiveFallback && onStepKey && (
            <div className="flex items-center gap-1.5 pt-0.5">
              {[
                { label: '↑', keys: ['up'] },
                { label: '↓', keys: ['down'] },
                { label: '←', keys: ['left'] },
                { label: '→', keys: ['right'] },
                { label: 'Tab', keys: ['tab'] },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  disabled={submitting}
                  onClick={() => void onStepKey(btn.keys)}
                  className="flex h-8 flex-1 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--code-bg)] font-mono text-xs font-medium text-[var(--content)] active:bg-[var(--accent-soft)] active:text-[var(--accent)] disabled:opacity-50"
                >
                  {btn.label}
                </button>
              ))}
            </div>
          )}

          {prompt.multiSelect && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleConfirmMulti()}
              className="touch-target flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-sm font-medium text-[var(--entry)] active:opacity-85 disabled:opacity-60"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              <span>{selectedMulti.size > 0 ? `确认选择（${selectedMulti.size} 项）` : '确认提交'}</span>
            </button>
          )}

          {/* Optional collapsed raw terminal excerpt for power users */}
          {!isInteractiveFallback && prompt.rawScreen && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowRawScreen((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--secondary)] active:opacity-75"
              >
                {showRawScreen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                <span>查看终端原文</span>
              </button>
              {showRawScreen && (
                <pre className="mt-1.5 max-h-40 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--code-block-bg)] p-2.5 font-mono text-[10.5px] leading-snug whitespace-pre-wrap break-words text-[var(--code-block-fg)]">
                  {prompt.rawScreen}
                </pre>
              )}
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-2.5 sm:px-5">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void onCancel()}
            className="inline-flex min-h-[34px] items-center rounded-full px-3 text-xs font-medium active:opacity-75 disabled:opacity-50"
            style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
          >
            取消 (Esc)
          </button>
          <div className="flex items-center gap-2">
            {onRefreshScreen && (interactiveControls || isInteractiveFallback) && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void onRefreshScreen()}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-[var(--code-bg)] px-2.5 text-xs font-medium text-[var(--content)] active:opacity-75"
                title="刷新终端菜单"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>刷新</span>
              </button>
            )}
            {onOpenTerminal && (
              <button
                type="button"
                onClick={onOpenTerminal}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-[var(--code-bg)] px-3 text-xs font-medium text-[var(--content)] active:opacity-75"
              >
                <TerminalIcon className="h-3.5 w-3.5" />
                <span>终端</span>
              </button>
            )}
            <button
              type="button"
              onClick={onDismiss}
              className="inline-flex min-h-[34px] items-center rounded-full px-3 text-xs text-[var(--secondary)] active:bg-[var(--code-bg)]"
            >
              先看对话
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
