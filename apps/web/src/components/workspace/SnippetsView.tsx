import { useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { ChevronDown, ChevronRight, Loader2, Play, Plus, Trash2 } from 'lucide-react';
import type { Snippet, SnippetRunResult } from '@pocket-deck/shared';
import type { PocketDeckApi } from '../../lib/api';

export interface SnippetResultEntry {
  result: SnippetRunResult;
  open: boolean;
}

export interface SnippetsViewProps {
  api: PocketDeckApi;
  cwd: string;
  snippets: Snippet[];
  loading: boolean;
  results: Record<string, SnippetResultEntry>;
  onSnippetsChange: Dispatch<SetStateAction<Snippet[]>>;
  onResultsChange: Dispatch<SetStateAction<Record<string, SnippetResultEntry>>>;
}

export function SnippetsView({
  api,
  cwd,
  snippets,
  loading,
  results,
  onSnippetsChange,
  onResultsChange,
}: SnippetsViewProps) {
  const [runningSnippetId, setRunningSnippetId] = useState<string | null>(null);
  const [newSnippetOpen, setNewSnippetOpen] = useState(false);
  const [snipName, setSnipName] = useState('');
  const [snipCmd, setSnipCmd] = useState('');
  const [snipCategory, setSnipCategory] = useState('Custom');

  const handleRunSnippet = async (snippet: Snippet) => {
    setRunningSnippetId(snippet.id);
    try {
      const res = await api.runSnippet(snippet.id, cwd || undefined);
      onResultsChange((prev) => ({
        ...prev,
        [snippet.id]: { result: res, open: true },
      }));
    } catch (err) {
      onResultsChange((prev) => ({
        ...prev,
        [snippet.id]: {
          result: {
            exitCode: 1,
            stdout: '',
            stderr: err instanceof Error ? err.message : '执行失败',
            durationMs: 0,
          },
          open: true,
        },
      }));
    } finally {
      setRunningSnippetId(null);
    }
  };

  const handleAddSnippet = async (e: FormEvent) => {
    e.preventDefault();
    if (!snipName.trim() || !snipCmd.trim()) return;
    try {
      const created = await api.createSnippet({
        name: snipName.trim(),
        command: snipCmd.trim(),
        category: snipCategory.trim() || 'Custom',
      });
      onSnippetsChange((prev) => [...prev, created]);
      setSnipName('');
      setSnipCmd('');
      setNewSnippetOpen(false);
    } catch {
      // ignore
    }
  };

  const handleDeleteSnippet = async (id: string) => {
    try {
      await api.deleteSnippet(id);
      onSnippetsChange((prev) => prev.filter((s) => s.id !== id));
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs text-[var(--secondary)]">常用只读/运维快捷命令</span>
        <button
          type="button"
          onClick={() => setNewSnippetOpen((v) => !v)}
          className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-3 text-xs font-medium text-[var(--accent)]"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>新增</span>
        </button>
      </div>

      {newSnippetOpen && (
        <form
          onSubmit={(e) => void handleAddSnippet(e)}
          className="pd-surface space-y-2.5 rounded-xl p-3.5"
        >
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={snipName}
              onChange={(e) => setSnipName(e.target.value)}
              placeholder="名称"
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--theme)] px-3 text-xs text-[var(--primary)] focus:border-[var(--accent)] focus:outline-none"
              required
            />
            <input
              type="text"
              value={snipCategory}
              onChange={(e) => setSnipCategory(e.target.value)}
              placeholder="分类"
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--theme)] px-3 text-xs text-[var(--primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <input
            type="text"
            value={snipCmd}
            onChange={(e) => setSnipCmd(e.target.value)}
            placeholder="Shell 命令…"
            className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--theme)] px-3 font-mono text-xs text-[var(--primary)] focus:border-[var(--accent)] focus:outline-none"
            required
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setNewSnippetOpen(false)}
              className="h-8 rounded-full px-3 text-xs text-[var(--secondary)]"
            >
              取消
            </button>
            <button
              type="submit"
              className="h-8 rounded-full bg-[var(--accent)] px-4 text-xs font-medium text-[var(--entry)]"
            >
              保存
            </button>
          </div>
        </form>
      )}

      {loading && snippets.length === 0 ? (
        <div className="py-8 text-center text-xs text-[var(--secondary)]">加载中…</div>
      ) : (
        <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
          {snippets.map((sn) => {
            const running = runningSnippetId === sn.id;
            const rec = results[sn.id];
            return (
              <div key={sn.id} className="py-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-head text-[15px] font-bold text-[var(--primary)]">
                        {sn.name}
                      </span>
                      {sn.category && (
                        <span className="font-mono text-[10px] text-[var(--secondary)]">
                          {sn.category}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--secondary)]">
                      {sn.command}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleRunSnippet(sn)}
                      disabled={running}
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-3 text-xs font-medium text-[var(--accent)] disabled:opacity-50"
                    >
                      {running ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                      <span>运行</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSnippet(sn.id)}
                      className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:text-[var(--danger)]"
                      aria-label="删除"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {rec && (
                  <div className="mt-2 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--entry)]">
                    <button
                      type="button"
                      onClick={() =>
                        onResultsChange((prev) => ({
                          ...prev,
                          [sn.id]: { ...rec, open: !rec.open },
                        }))
                      }
                      className="flex w-full items-center justify-between px-3 py-1.5 font-mono text-[10.5px] text-[var(--secondary)]"
                    >
                      <span
                        style={{
                          color: rec.result.exitCode === 0 ? 'var(--ok)' : 'var(--danger)',
                        }}
                      >
                        exit {rec.result.exitCode ?? '?'} · {rec.result.durationMs}ms
                      </span>
                      {rec.open ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {rec.open && (
                      <pre
                        className="max-h-60 overflow-auto border-t border-[var(--border)] p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-[var(--primary)]"
                        style={{ backgroundColor: 'var(--code-view-bg)' }}
                      >
                        {[rec.result.stdout, rec.result.stderr].filter(Boolean).join('\n') || '(无输出)'}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
