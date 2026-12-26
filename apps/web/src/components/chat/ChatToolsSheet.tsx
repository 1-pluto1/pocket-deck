import type {
  AgentMode,
  CliPermissionEngine,
  CliPermissionKind,
  CliPermissionScope,
  CliPermissionsResponse,
} from '@pocket-deck/shared';
import {
  ArrowLeft,
  ChevronRight,
  Cpu,
  Loader2,
  Minimize2,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PocketDeckApi } from '../../lib/api';
import {
  buildWrappedCommandSuggestion,
  getPermissionPresets,
  resolvePermissionEngine,
} from '../../lib/cli-permissions';
import { getQuickToolCommands, type SlashCommandDef } from '../../lib/slash-commands';

export type ChatToolsInitialView = 'main' | 'permissions';

export interface ChatToolsSheetProps {
  open: boolean;
  initialView: ChatToolsInitialView;
  mode: 'herdr' | 'managed';
  engine?: string;
  cwd?: string;
  api: PocketDeckApi;
  currentModelLabel?: string;
  currentManagedMode?: AgentMode;
  isWorking?: boolean;
  sending?: boolean;
  onClose: () => void;
  onOpenModelPicker: () => void;
  onRunCompact?: () => void;
  onRunClear: () => void;
  onSelectSlashCommand: (cmd: SlashCommandDef) => void;
  onSwitchManagedMode?: (mode: AgentMode) => void;
  onToast?: (text: string, tone?: 'ok' | 'warn' | 'info') => void;
}

const MANAGED_MODE_OPTIONS: Array<{ id: AgentMode; label: string; desc: string }> = [
  { id: 'default', label: '默认', desc: 'default' },
  { id: 'accept-edits', label: '自动改文件', desc: 'accept-edits' },
  { id: 'plan', label: '规划模式', desc: 'plan' },
  { id: 'auto', label: '全自动', desc: 'auto' },
];

export function ChatToolsSheet({
  open,
  initialView,
  mode,
  engine,
  cwd,
  api,
  currentModelLabel,
  currentManagedMode,
  isWorking = false,
  sending = false,
  onClose,
  onOpenModelPicker,
  onRunCompact,
  onRunClear,
  onSelectSlashCommand,
  onSwitchManagedMode,
  onToast,
}: ChatToolsSheetProps) {
  const permEngine = useMemo(() => resolvePermissionEngine(engine), [engine]);
  const [view, setView] = useState<ChatToolsInitialView>(initialView);
  const [confirmClear, setConfirmClear] = useState(false);

  // Permissions sub-view state
  const [permScope, setPermScope] = useState<CliPermissionScope>('global');
  const [permKind, setPermKind] = useState<CliPermissionKind>('allow');
  const [permData, setPermData] = useState<CliPermissionsResponse | null>(null);
  const [permLoading, setPermLoading] = useState(false);
  const [permSavingRule, setPermSavingRule] = useState<string | null>(null);
  const [permError, setPermError] = useState<string | null>(null);
  const [ruleInput, setRuleInput] = useState('');

  useEffect(() => {
    if (!open) return;
    setView(initialView === 'permissions' && permEngine ? 'permissions' : 'main');
    setConfirmClear(false);
    setPermScope('global');
    setPermKind('allow');
    setPermData(null);
    setPermError(null);
    setRuleInput('');
  }, [open, initialView, permEngine]);

  const loadPermissions = useCallback(
    async (targetEngine: CliPermissionEngine) => {
      const targetScope = targetEngine === 'agy' ? 'global' : permScope;
      setPermData(null);
      setPermLoading(true);
      setPermError(null);
      try {
        const res = await api.getCliPermissions(
          targetEngine,
          targetScope,
          targetScope === 'project' ? cwd : undefined,
        );
        setPermData(res);
      } catch (err) {
        setPermError(err instanceof Error ? err.message : '读取权限规则失败');
      } finally {
        setPermLoading(false);
      }
    },
    [api, permScope, cwd],
  );

  useEffect(() => {
    if (!open || !permEngine) return;
    void loadPermissions(permEngine);
  }, [open, permEngine, loadPermissions]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (view === 'permissions' && initialView === 'main') {
          setView('main');
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, view, initialView, onClose]);

  if (!open) return null;

  const quickCommands = getQuickToolCommands(engine);
  const currentRules = permKind === 'allow' ? (permData?.allow ?? []) : (permData?.deny ?? []);
  const presets = permEngine
    ? getPermissionPresets(permEngine, permKind).filter((p) => !currentRules.includes(p.rule))
    : [];
  const wrappedSuggestion = permEngine ? buildWrappedCommandSuggestion(permEngine, ruleInput) : null;
  const defaultPermPath =
    permEngine === 'codex'
      ? permScope === 'project'
        ? '.codex/rules/default.rules'
        : '~/.codex/rules/default.rules'
      : permEngine === 'claude'
        ? permScope === 'project'
          ? '.claude/settings.local.json'
          : '~/.claude/settings.json'
        : '~/.gemini/antigravity-cli/settings.json';

  const handleAddRule = async (rawRule: string) => {
    if (!permEngine || permSavingRule) return;
    const trimmed = rawRule.trim();
    if (!trimmed) return;
    setPermSavingRule(trimmed);
    setPermError(null);
    try {
      const res = await api.addCliPermissionRule({
        engine: permEngine,
        scope: permEngine === 'agy' ? 'global' : permScope,
        cwd: permScope === 'project' ? cwd : undefined,
        kind: permKind,
        rule: trimmed,
      });
      setPermData(res);
      setRuleInput('');
      onToast?.(
        res.changed ? `已添加${permKind === 'allow' ? '允许' : '拒绝'}规则：${trimmed}` : '该规则已存在',
        'ok',
      );
    } catch (err) {
      setPermError(err instanceof Error ? err.message : '添加规则失败');
    } finally {
      setPermSavingRule(null);
    }
  };

  const handleRemoveRule = async (rule: string) => {
    if (!permEngine || permSavingRule) return;
    setPermSavingRule(rule);
    setPermError(null);
    try {
      const res = await api.removeCliPermissionRule({
        engine: permEngine,
        scope: permEngine === 'agy' ? 'global' : permScope,
        cwd: permScope === 'project' ? cwd : undefined,
        kind: permKind,
        rule,
      });
      setPermData(res);
      onToast?.(`已移除规则：${rule}`, 'info');
    } catch (err) {
      setPermError(err instanceof Error ? err.message : '移除规则失败');
    } finally {
      setPermSavingRule(null);
    }
  };

  const handlePermissionsCardClick = () => {
    if (permEngine) {
      setView('permissions');
      return;
    }
    // Fallback for engines without structured permission files (interactive `/approvals` TUI menu)
    const approvalsCmd: SlashCommandDef = {
      command: '/approvals',
      label: '审批权限',
      description: '调整命令执行与文件编辑审批策略',
      category: 'settings',
      opensInteractiveMenu: true,
    };
    onClose();
    onSelectSlashCommand(approvalsCmd);
  };

  const permSummary = permEngine
    ? permData
      ? `允许 ${permData.allow.length} · 拒绝 ${permData.deny.length}`
      : '免终端增删规则'
    : '打开 /approvals';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={view === 'permissions' ? '权限规则管理' : '快捷工具'}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pd-surface flex max-h-[86dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl shadow-2xl sm:rounded-2xl"
      >
        <div className="flex shrink-0 justify-center pt-2.5 sm:hidden">
          <span className="h-1 w-9 rounded-full bg-[var(--tertiary)]" />
        </div>

        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-2.5 pb-2 sm:px-5 sm:pt-4">
          <div className="flex min-w-0 items-center gap-2">
            {view === 'permissions' && initialView === 'main' && (
              <button
                type="button"
                onClick={() => setView('main')}
                className="-ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
                aria-label="返回快捷工具"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <h3 className="font-head truncate text-[17px] font-bold text-[var(--primary)]">
              {view === 'permissions' ? '权限规则' : '快捷工具'}
            </h3>
            {engine && (
              <span className="shrink-0 rounded-full bg-[var(--code-bg)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--secondary)]">
                {engine}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--code-bg)]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        {view === 'main' ? (
          <div className="scrollbar-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pt-1 pb-5 sm:px-5">
            {/* Core 2x2 Action Grid */}
            <div className="grid grid-cols-2 gap-2.5">
              {/* 1. Model */}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenModelPicker();
                }}
                className="flex min-h-[76px] flex-col justify-between rounded-2xl border border-[var(--border)] bg-[var(--theme)] p-3 text-left transition active:scale-[0.99] active:border-[var(--accent)]"
              >
                <div className="flex items-center justify-between gap-1">
                  <Cpu className="h-4 w-4 text-[var(--accent)]" />
                  <ChevronRight className="h-3.5 w-3.5 text-[var(--secondary)] opacity-60" />
                </div>
                <div className="mt-2 min-w-0">
                  <div className="text-[13.5px] font-semibold text-[var(--primary)]">切换模型</div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--secondary)]">
                    {currentModelLabel || engine || '默认模型'}
                  </div>
                </div>
              </button>

              {/* 2. Permissions */}
              <button
                type="button"
                onClick={handlePermissionsCardClick}
                className="flex min-h-[76px] flex-col justify-between rounded-2xl border border-[var(--border)] bg-[var(--theme)] p-3 text-left transition active:scale-[0.99] active:border-[var(--accent)]"
              >
                <div className="flex items-center justify-between gap-1">
                  <ShieldCheck className="h-4 w-4 text-[var(--ok)]" />
                  <ChevronRight className="h-3.5 w-3.5 text-[var(--secondary)] opacity-60" />
                </div>
                <div className="mt-2 min-w-0">
                  <div className="text-[13.5px] font-semibold text-[var(--primary)]">权限规则</div>
                  <div className="mt-0.5 truncate text-[11px] text-[var(--secondary)]">{permSummary}</div>
                </div>
              </button>

              {/* 3. Compact (Herdr) or Session Settings (Managed) */}
              {mode === 'herdr' ? (
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => {
                    onClose();
                    onRunCompact!();
                  }}
                  className="flex min-h-[76px] flex-col justify-between rounded-2xl border border-[var(--border)] bg-[var(--theme)] p-3 text-left transition active:scale-[0.99] active:border-[var(--accent)] disabled:opacity-50"
                >
                  <div className="flex items-center justify-between gap-1">
                    <Minimize2 className="h-4 w-4 text-[var(--warm)]" />
                    <span className="font-mono text-[10px] text-[var(--secondary)] opacity-75">/compact</span>
                  </div>
                  <div className="mt-2 min-w-0">
                    <div className="text-[13.5px] font-semibold text-[var(--primary)]">压缩上下文</div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--secondary)]">
                      后台总结省 Token
                    </div>
                  </div>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenModelPicker();
                  }}
                  className="flex min-h-[76px] flex-col justify-between rounded-2xl border border-[var(--border)] bg-[var(--theme)] p-3 text-left transition active:scale-[0.99] active:border-[var(--accent)]"
                >
                  <div className="flex items-center justify-between gap-1">
                    <SlidersHorizontal className="h-4 w-4 text-[var(--warm)]" />
                    <ChevronRight className="h-3.5 w-3.5 text-[var(--secondary)] opacity-60" />
                  </div>
                  <div className="mt-2 min-w-0">
                    <div className="text-[13.5px] font-semibold text-[var(--primary)]">会话设置</div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--secondary)]">
                      {currentManagedMode || 'accept-edits'}
                    </div>
                  </div>
                </button>
              )}

              {/* 4. Clear / New Conversation (2-tap confirm) */}
              <button
                type="button"
                disabled={sending || (mode === 'managed' && isWorking)}
                onClick={() => {
                  if (!confirmClear) {
                    setConfirmClear(true);
                    return;
                  }
                  setConfirmClear(false);
                  onClose();
                  onRunClear();
                }}
                className="flex min-h-[76px] flex-col justify-between rounded-2xl border p-3 text-left transition active:scale-[0.99] disabled:opacity-50"
                style={{
                  borderColor: confirmClear ? 'var(--warn)' : 'var(--border)',
                  backgroundColor: confirmClear ? 'var(--warn-soft)' : 'var(--theme)',
                }}
              >
                <div className="flex items-center justify-between gap-1">
                  <RotateCcw
                    className="h-4 w-4"
                    style={{ color: confirmClear ? 'var(--warn)' : 'var(--secondary)' }}
                  />
                  <span className="font-mono text-[10px] text-[var(--secondary)] opacity-75">
                    {engine === 'agy' || engine === 'claude' ? '/clear' : '/new'}
                  </span>
                </div>
                <div className="mt-2 min-w-0">
                  <div
                    className="text-[13.5px] font-semibold"
                    style={{ color: confirmClear ? 'var(--warn)' : 'var(--primary)' }}
                  >
                    {confirmClear ? '再点确认清空' : '清空新对话'}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-[var(--secondary)]">
                    {confirmClear ? '立即重置上下文' : '开启空白上下文'}
                  </div>
                </div>
              </button>
            </div>

            {/* Managed quick permission mode pills */}
            {mode === 'managed' && onSwitchManagedMode && engine !== 'shell' && (
              <div>
                <div className="mb-2 text-[11.5px] font-medium text-[var(--secondary)]">执行模式</div>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {MANAGED_MODE_OPTIONS.map((opt) => {
                    const active = currentManagedMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          onSwitchManagedMode(opt.id);
                          onClose();
                        }}
                        className="rounded-xl border px-2 py-2 text-center text-xs font-medium transition active:opacity-80"
                        style={
                          active
                            ? {
                                borderColor: 'var(--accent)',
                                backgroundColor: 'var(--accent-soft)',
                                color: 'var(--accent)',
                              }
                            : {
                                borderColor: 'var(--border)',
                                backgroundColor: 'var(--theme)',
                                color: 'var(--primary)',
                              }
                        }
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Curated High-Frequency Slash Commands */}
            {mode === 'herdr' && quickCommands.length > 0 && (
              <div>
                <div className="mb-2 text-[11.5px] font-medium text-[var(--secondary)]">常用指令</div>
                <div className="flex flex-wrap gap-2">
                  {quickCommands.map((cmd) => (
                    <button
                      key={cmd.command}
                      type="button"
                      disabled={sending}
                      onClick={() => {
                        onClose();
                        onSelectSlashCommand(cmd);
                      }}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--theme)] px-3 py-1 text-xs transition active:border-[var(--accent)] active:bg-[var(--accent-soft)] disabled:opacity-50"
                    >
                      <span className="font-mono text-[11.5px] font-semibold text-[var(--accent)]">
                        {cmd.command}
                      </span>
                      <span className="text-[var(--content)]">{cmd.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Permissions Sub-View */
          <div className="scrollbar-thin flex min-h-0 flex-1 flex-col overflow-hidden px-4 pt-1 pb-4 sm:px-5">
            {/* Scope Selector (Claude & Codex support global + project; AGY is global) */}
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              {(permEngine === 'claude' || permEngine === 'codex') && cwd ? (
                <div className="pd-pill-group !p-0.5">
                  <button
                    type="button"
                    onClick={() => setPermScope('global')}
                    className={`pd-pill-tab !px-2.5 !py-1 !text-[11px] ${permScope === 'global' ? 'is-active' : ''}`}
                  >
                    {permEngine === 'codex' ? '全局 (~/.codex)' : '全局 (~/.claude)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPermScope('project')}
                    className={`pd-pill-tab !px-2.5 !py-1 !text-[11px] ${permScope === 'project' ? 'is-active' : ''}`}
                  >
                    {permEngine === 'codex' ? '本项目 (.codex)' : '本项目 (.claude)'}
                  </button>
                </div>
              ) : (
                <span className="truncate font-mono text-[11px] text-[var(--secondary)]">
                  {permData?.filePath || defaultPermPath}
                </span>
              )}

              {permData?.toolPermission && (
                <span className="shrink-0 rounded-full bg-[var(--code-bg)] px-2 py-0.5 font-mono text-[10px] text-[var(--secondary)]">
                  {permData.toolPermission}
                </span>
              )}
            </div>

            {/* Allow / Deny Segmented Tabs */}
            <div className="mb-3 flex items-center gap-2">
              <div className="pd-pill-group flex-1 !p-0.5">
                <button
                  type="button"
                  onClick={() => setPermKind('allow')}
                  className={`pd-pill-tab flex-1 !py-1.5 !text-xs ${permKind === 'allow' ? 'is-active' : ''}`}
                >
                  允许 Allow ({permData?.allow.length ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setPermKind('deny')}
                  className={`pd-pill-tab flex-1 !py-1.5 !text-xs ${permKind === 'deny' ? 'is-active' : ''}`}
                >
                  拒绝 Deny ({permData?.deny.length ?? 0})
                </button>
              </div>
            </div>

            {/* Add Rule Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAddRule(ruleInput);
              }}
              className="mb-2 flex items-center gap-2"
            >
              <input
                type="text"
                value={ruleInput}
                onChange={(e) => setRuleInput(e.target.value)}
                placeholder={
                  permEngine === 'agy'
                    ? '输入规则，如 command(pytest) 或直接输命令'
                    : permEngine === 'codex'
                      ? '输入命令前缀，如 git status 或 pnpm test'
                      : '输入规则，如 Bash(pnpm test*) 或 Edit'
                }
                disabled={Boolean(permSavingRule)}
                className="min-h-[38px] min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 font-mono text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={Boolean(permSavingRule) || !ruleInput.trim()}
                className="inline-flex h-[38px] shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-3 text-xs font-medium text-[var(--entry)] active:opacity-85 disabled:opacity-50"
              >
                {permSavingRule === ruleInput.trim() ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                <span>添加</span>
              </button>
            </form>

            {/* 1-Tap Wrapped Suggestion + Quick Presets */}
            {(wrappedSuggestion || presets.length > 0) && (
              <div className="mb-3 flex flex-wrap items-center gap-1.5">
                {wrappedSuggestion && !currentRules.includes(wrappedSuggestion) && (
                  <button
                    type="button"
                    disabled={Boolean(permSavingRule)}
                    onClick={() => void handleAddRule(wrappedSuggestion)}
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium active:opacity-80 disabled:opacity-50"
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <Plus className="h-3 w-3" />
                    <span>{wrappedSuggestion}</span>
                  </button>
                )}
                {presets.slice(0, 5).map((preset) => (
                  <button
                    key={preset.rule}
                    type="button"
                    disabled={Boolean(permSavingRule)}
                    onClick={() => void handleAddRule(preset.rule)}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--theme)] px-2.5 py-0.5 font-mono text-[10.5px] text-[var(--secondary)] active:border-[var(--accent)] active:text-[var(--accent)] disabled:opacity-50"
                    title={`一键添加 ${preset.rule}`}
                  >
                    <Plus className="h-2.5 w-2.5" />
                    <span>{preset.label}</span>
                  </button>
                ))}
              </div>
            )}

            {permError && (
              <div
                className="mb-2.5 rounded-xl px-3 py-1.5 text-xs"
                style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
              >
                {permError}
              </div>
            )}

            {/* Existing Rules List */}
            <div className="scrollbar-thin min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
              {permLoading && !permData ? (
                <div className="flex items-center justify-center py-8 text-xs text-[var(--secondary)]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
                  读取规则中…
                </div>
              ) : currentRules.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border)] py-8 text-center text-xs text-[var(--secondary)]">
                  暂无{permKind === 'allow' ? '允许' : '拒绝'}规则，可在上方直接输入或点快捷模板添加
                </div>
              ) : (
                currentRules.map((rule) => {
                  const deleting = permSavingRule === rule;
                  return (
                    <div
                      key={rule}
                      className="flex min-h-[40px] items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--theme)] px-3 py-1.5"
                    >
                      <span className="min-w-0 flex-1 break-all font-mono text-xs text-[var(--primary)]">
                        {rule}
                      </span>
                      <button
                        type="button"
                        disabled={Boolean(permSavingRule)}
                        onClick={() => void handleRemoveRule(rule)}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--danger-soft)] active:text-[var(--danger)] disabled:opacity-50"
                        aria-label={`移除规则 ${rule}`}
                        title="移除规则"
                      >
                        {deleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="mt-2.5 shrink-0 text-center text-[10.5px] text-[var(--secondary)] opacity-75">
              修改后直接原子写入 {permData?.filePath || defaultPermPath}，无需切终端
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
