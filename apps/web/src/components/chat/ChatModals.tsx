import type {
  AgentEngine,
  AgentEngineInfo,
  AgentMode,
  ChatSession,
  HerdrAgentKind,
  NativeSessionEntry,
  ServerInfo,
} from '@pocket-deck/shared';
import { Check, Loader2, Plus, Search, X } from 'lucide-react';
import { getPathBasename, type WorkspaceSuggestion } from '../../lib/workspace-picker';
import { DirectorySelectorField } from '../DirectoryPicker';
import { getQuickModelSlugs, MODE_OPTIONS, relativeTime } from './types';

export interface SessionSettingsModalProps {
  open: boolean;
  session: ChatSession | null;
  mode: AgentMode;
  model: string;
  saving: boolean;
  onChangeMode: (mode: AgentMode) => void;
  onChangeModel: (model: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export function SessionSettingsModal({
  open,
  session,
  mode,
  model,
  saving,
  onChangeMode,
  onChangeModel,
  onSubmit,
  onClose,
}: SessionSettingsModalProps) {
  if (!open || !session) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <form
        onSubmit={onSubmit}
        onClick={(e) => e.stopPropagation()}
        className="pd-surface w-full max-w-md space-y-4 rounded-t-3xl px-4 pt-2.5 pb-5 shadow-2xl sm:rounded-2xl sm:p-5"
      >
        <div className="flex justify-center sm:hidden">
          <span className="h-1 w-9 rounded-full bg-[var(--tertiary)]" />
        </div>
        <div className="flex items-center justify-between">
          <h3 className="font-head text-lg font-bold text-[var(--primary)]">会话设置</h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div>
          <label className="mb-1.5 block text-xs text-[var(--secondary)]">权限模式</label>
          <div className="grid grid-cols-4 gap-1.5">
            {MODE_OPTIONS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onChangeMode(m.id)}
                className={`min-h-[34px] rounded-full border px-1 font-mono text-[11px] ${
                  mode === m.id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--theme)] text-[var(--secondary)]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {session.engine !== 'shell' && (
          <div className="space-y-2">
            <label className="block text-xs text-[var(--secondary)]">模型 (留空使用默认)</label>
            <input
              type="text"
              value={model}
              onChange={(e) => onChangeModel(e.target.value)}
              placeholder="例如 gemini-4-neon-xhigh / sonnet / o3"
              className="min-h-[40px] w-full rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 font-mono text-xs text-[var(--primary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <div className="flex flex-wrap gap-1.5">
              {getQuickModelSlugs(session.engine).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onChangeModel(model === preset ? '' : preset)}
                  className={`rounded-full px-2.5 py-1 font-mono text-[10px] ${
                    model === preset
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-[var(--code-bg)] text-[var(--secondary)]'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={saving}
          className="touch-target flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-medium text-[var(--entry)] active:opacity-85 disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          <span>保存设置</span>
        </button>
      </form>
    </div>
  );
}

export interface NewSessionModalProps {
  open: boolean;
  serverInfo: ServerInfo | null;
  engine: AgentEngine;
  cwd: string;
  mode: AgentMode;
  title: string;
  model: string;
  creating: boolean;
  workspaceSuggestions: WorkspaceSuggestion[];
  onChangeEngine: (engine: AgentEngine) => void;
  onChangeCwd: (cwd: string) => void;
  onChangeMode: (mode: AgentMode) => void;
  onChangeTitle: (title: string) => void;
  onChangeModel: (model: string) => void;
  onOpenDirBrowser: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export function NewSessionModal({
  open,
  serverInfo,
  engine,
  cwd,
  mode,
  title,
  model,
  creating,
  workspaceSuggestions,
  onChangeEngine,
  onChangeCwd,
  onChangeMode,
  onChangeTitle,
  onChangeModel,
  onOpenDirBrowser,
  onSubmit,
  onClose,
}: NewSessionModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <form
        onSubmit={onSubmit}
        onClick={(e) => e.stopPropagation()}
        className="pd-surface max-h-[88dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-3xl px-4 pt-2.5 pb-5 shadow-2xl sm:rounded-2xl sm:p-5"
      >
        <div className="flex justify-center sm:hidden">
          <span className="h-1 w-9 rounded-full bg-[var(--tertiary)]" />
        </div>
        <div className="flex items-center justify-between">
          <h3 className="font-head text-lg font-bold text-[var(--primary)]">新建对话</h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--secondary)]">引擎</label>
          <div className="grid grid-cols-2 gap-2">
            {(
              serverInfo?.engines ?? [
                { id: 'agy', label: 'AGY', available: true },
                { id: 'claude', label: 'Claude Code', available: true },
                { id: 'codex', label: 'Codex', available: true },
                { id: 'opencode', label: 'OpenCode', available: true },
                { id: 'pi', label: 'Pi', available: true },
                { id: 'omp', label: 'OMP', available: true },
                { id: 'zcode', label: 'ZCode', available: true },
                { id: 'shell', label: 'Shell', available: true },
              ]
            ).map((eng) => {
              const selected = engine === eng.id;
              return (
                <button
                  key={eng.id}
                  type="button"
                  onClick={() => onChangeEngine(eng.id as AgentEngine)}
                  className={`flex min-h-[42px] items-center justify-between rounded-2xl border px-3 text-left text-xs transition ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--theme)] text-[var(--content)]'
                  }`}
                >
                  <span className="font-medium">{eng.label}</span>
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: eng.available ? 'var(--ok)' : 'var(--tertiary)' }}
                  />
                </button>
              );
            })}
          </div>
        </div>

        <DirectorySelectorField
          value={cwd}
          suggestions={workspaceSuggestions}
          onChange={onChangeCwd}
          onOpenBrowser={onOpenDirBrowser}
        />

        <div>
          <label className="mb-1.5 block text-xs text-[var(--secondary)]">权限模式</label>
          <div className="grid grid-cols-4 gap-1.5">
            {MODE_OPTIONS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onChangeMode(m.id)}
                className={`min-h-[34px] rounded-full border px-1 font-mono text-[11px] ${
                  mode === m.id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--theme)] text-[var(--secondary)]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <input
            type="text"
            value={title}
            onChange={(e) => onChangeTitle(e.target.value)}
            placeholder="标题 (可选)"
            className="min-h-[40px] rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 text-xs text-[var(--primary)]"
          />
          <input
            type="text"
            value={model}
            onChange={(e) => onChangeModel(e.target.value)}
            placeholder="模型 (可选)"
            className="min-h-[40px] rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 font-mono text-xs text-[var(--primary)]"
          />
        </div>

        {engine !== 'shell' && (
          <div className="flex flex-wrap gap-1.5">
            {getQuickModelSlugs(engine).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onChangeModel(model === preset ? '' : preset)}
                className={`rounded-full px-2.5 py-1 font-mono text-[10px] ${
                  model === preset
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'bg-[var(--code-bg)] text-[var(--secondary)]'
                }`}
              >
                {preset}
              </button>
            ))}
          </div>
        )}

        <button
          type="submit"
          disabled={creating}
          className="touch-target flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-medium text-[var(--entry)] disabled:opacity-60"
        >
          {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          <span>创建并进入</span>
        </button>
      </form>
    </div>
  );
}

const HERDR_SPAWN_KINDS: Array<{ id: HerdrAgentKind; label: string }> = [
  { id: 'agy', label: 'agy' },
  { id: 'claude', label: 'claude' },
  { id: 'codex', label: 'codex' },
  { id: 'opencode', label: 'opencode' },
  { id: 'pi', label: 'pi' },
  { id: 'omp', label: 'omp' },
  { id: 'zcode', label: 'zcode' },
];

export interface SpawnHerdrModalProps {
  open: boolean;
  kind: HerdrAgentKind;
  engines?: AgentEngineInfo[];
  cwd: string;
  label: string;
  spawning: boolean;
  error: string | null;
  workspaceSuggestions: WorkspaceSuggestion[];
  onChangeKind: (kind: HerdrAgentKind) => void;
  onChangeCwd: (cwd: string) => void;
  onChangeLabel: (label: string) => void;
  onOpenDirBrowser: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export function SpawnHerdrModal({
  open,
  kind,
  engines,
  cwd,
  label,
  spawning,
  error,
  workspaceSuggestions,
  onChangeKind,
  onChangeCwd,
  onChangeLabel,
  onOpenDirBrowser,
  onSubmit,
  onClose,
}: SpawnHerdrModalProps) {
  if (!open) return null;

  const availabilityMap = new Map((engines ?? []).map((e) => [e.id, e.available]));

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
    >
      <form
        onSubmit={onSubmit}
        onClick={(e) => e.stopPropagation()}
        className="pd-surface max-h-[88dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-3xl px-4 pt-2.5 pb-5 shadow-2xl sm:rounded-2xl sm:p-5"
      >
        <div className="flex justify-center sm:hidden">
          <span className="h-1 w-9 rounded-full bg-[var(--tertiary)]" />
        </div>
        <div className="flex items-center justify-between">
          <h3 className="font-head text-lg font-bold text-[var(--primary)]">新建 Agent</h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--secondary)]">CLI 引擎</label>
          <div className="grid grid-cols-4 gap-1.5">
            {HERDR_SPAWN_KINDS.map((item) => {
              const selected = kind === item.id;
              const available = availabilityMap.get(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeKind(item.id)}
                  className={`flex min-h-[36px] items-center justify-center gap-1.5 rounded-full border px-2 font-mono text-[11.5px] font-medium transition ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--theme)] text-[var(--content)]'
                  }`}
                >
                  {available !== undefined && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: available ? 'var(--ok)' : 'var(--tertiary)' }}
                    />
                  )}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <DirectorySelectorField
          value={cwd}
          suggestions={workspaceSuggestions}
          onChange={onChangeCwd}
          onOpenBrowser={onOpenDirBrowser}
        />

        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--secondary)]">会话名称 (可选)</label>
          <input
            type="text"
            value={label}
            onChange={(e) => onChangeLabel(e.target.value)}
            placeholder={`默认：${getPathBasename(cwd) || '目录名'}`}
            className="min-h-[42px] w-full rounded-2xl border border-[var(--border)] bg-[var(--theme)] px-3.5 text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        {error && (
          <div
            className="rounded-xl px-3 py-2 text-xs"
            style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
          >
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={spawning}
          className="touch-target flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-medium text-[var(--entry)] active:opacity-85 disabled:opacity-60"
        >
          {spawning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          <span>{spawning ? '启动中…' : '创建并进入'}</span>
        </button>
      </form>
    </div>
  );
}

export type NativeSessionFilter = 'all' | HerdrAgentKind;

export interface ImportNativeSessionsModalProps {
  open: boolean;
  loading: boolean;
  query: string;
  filter: NativeSessionFilter;
  entries: NativeSessionEntry[];
  importingId: string | null;
  onChangeQuery: (query: string) => void;
  onChangeFilter: (filter: NativeSessionFilter) => void;
  onImport: (entry: NativeSessionEntry) => void;
  onClose: () => void;
}

export function ImportNativeSessionsModal({
  open,
  loading,
  query,
  filter,
  entries,
  importingId,
  onChangeQuery,
  onChangeFilter,
  onImport,
  onClose,
}: ImportNativeSessionsModalProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-4 backdrop-blur-xs sm:items-center">
      <div className="pd-surface flex max-h-[82vh] w-full max-w-lg flex-col rounded-2xl p-4 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-head text-base font-bold text-[var(--primary)]">导入历史会话</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-3 space-y-2">
          <div className="relative flex items-center">
            <Search className="absolute left-3 h-3.5 w-3.5 text-[var(--secondary)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => onChangeQuery(e.target.value)}
              placeholder="搜索标题或路径…"
              className="min-h-[38px] w-full rounded-full border border-[var(--border)] bg-[var(--theme)] pl-8 pr-3 text-xs text-[var(--primary)]"
            />
          </div>
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
            {(['all', 'agy', 'claude', 'codex', 'opencode', 'pi', 'omp', 'zcode'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => onChangeFilter(f)}
                className={`shrink-0 rounded-full px-3 py-1 font-mono text-[11px] uppercase ${
                  filter === f
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'bg-[var(--code-bg)] text-[var(--secondary)]'
                }`}
              >
                {f === 'all' ? '全部' : f}
              </button>
            ))}
          </div>
        </div>

        <div className="scrollbar-thin min-h-0 flex-1 divide-y divide-[var(--border)] overflow-y-auto border-t border-[var(--border)]">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-xs text-[var(--secondary)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
              扫描中…
            </div>
          ) : entries.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--secondary)]">未找到匹配的会话</div>
          ) : (
            entries.map((entry) => {
              const busy = importingId === entry.nativeSessionId;
              return (
                <div
                  key={`${entry.engine}_${entry.nativeSessionId}`}
                  className="flex items-center justify-between gap-2 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-[var(--code-bg)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--accent)]">
                        {entry.engine}
                      </span>
                      <span className="truncate text-xs font-medium text-[var(--primary)]">
                        {entry.title}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--secondary)]">
                      {entry.cwd || entry.nativeSessionId} · {relativeTime(entry.updatedAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onImport(entry)}
                    disabled={busy}
                    className="h-8 shrink-0 rounded-full bg-[var(--accent-soft)] px-3 text-xs font-medium text-[var(--accent)]"
                  >
                    {busy ? '导入中…' : '导入'}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
