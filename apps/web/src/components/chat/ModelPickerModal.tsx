import { Check, Loader2, X } from 'lucide-react';
import { getModelPresetsForEngine } from '../../lib/slash-commands';
import type { StoredModelSelection } from './types';

export interface ModelPickerModalProps {
  open: boolean;
  engine: string;
  currentModel?: StoredModelSelection;
  switchingModelId: string | null;
  customModelInput: string;
  onChangeCustomModelInput: (value: string) => void;
  onSelectModel: (modelId: string, label?: string) => void;
  onClose: () => void;
}

export function ModelPickerModal({
  open,
  engine,
  currentModel,
  switchingModelId,
  customModelInput,
  onChangeCustomModelInput,
  onSelectModel,
  onClose,
}: ModelPickerModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="切换模型"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pd-surface flex max-h-[86dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl shadow-2xl sm:rounded-2xl"
      >
        <div className="flex shrink-0 justify-center pt-2.5 sm:hidden">
          <span className="h-1 w-9 rounded-full bg-[var(--tertiary)]" />
        </div>
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-2.5 pb-2 sm:px-5 sm:pt-4">
          <div className="flex items-center gap-2">
            <h3 className="font-head text-[17px] font-bold text-[var(--primary)]">切换模型</h3>
            <span className="rounded-full bg-[var(--code-bg)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--secondary)]">
              {engine}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="scrollbar-thin min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-4 sm:px-5">
          {getModelPresetsForEngine(engine).map((preset) => {
            const busy = switchingModelId === preset.id;
            const isCurrent = currentModel?.id === preset.id;
            const fullLabel = preset.tier ? `${preset.label} (${preset.tier})` : preset.label;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={Boolean(switchingModelId)}
                onClick={() => onSelectModel(preset.id, fullLabel)}
                className="flex min-h-[50px] w-full items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition active:scale-[0.99] active:opacity-80 disabled:opacity-60"
                style={{
                  borderColor: isCurrent
                    ? 'var(--accent)'
                    : preset.recommended
                      ? 'color-mix(in srgb, var(--accent) 45%, var(--border))'
                      : 'var(--border)',
                  backgroundColor: isCurrent ? 'var(--accent-soft)' : 'var(--theme)',
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[13.5px] font-semibold text-[var(--primary)]">
                      {preset.label}
                    </span>
                    {preset.tier && (
                      <span
                        className="rounded-full px-1.5 py-0.5 font-mono text-[10px] font-medium"
                        style={{
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent)',
                        }}
                      >
                        {preset.tier}
                      </span>
                    )}
                    {isCurrent ? (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{ backgroundColor: 'var(--accent)', color: 'var(--entry)' }}
                      >
                        当前
                      </span>
                    ) : preset.recommended ? (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                        style={{ backgroundColor: 'var(--ok-soft)', color: 'var(--ok)' }}
                      >
                        推荐
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-[var(--secondary)]">
                    {preset.description}
                  </div>
                </div>
                {busy ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" />
                ) : isCurrent ? (
                  <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                ) : (
                  <span className="shrink-0 font-mono text-[10px] text-[var(--secondary)] opacity-70">
                    切换
                  </span>
                )}
              </button>
            );
          })}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (customModelInput.trim()) {
                onSelectModel(customModelInput.trim());
              }
            }}
            className="flex items-center gap-2 pt-2"
          >
            <input
              type="text"
              value={customModelInput}
              onChange={(e) => onChangeCustomModelInput(e.target.value)}
              placeholder="或输入自定义模型 ID…"
              disabled={Boolean(switchingModelId)}
              className="min-h-[38px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 font-mono text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={Boolean(switchingModelId) || !customModelInput.trim()}
              className="h-[38px] shrink-0 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--entry)] active:opacity-85 disabled:opacity-50"
            >
              切换
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
