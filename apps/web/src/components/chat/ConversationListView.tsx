import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FolderGit2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatSession, HerdrAgentInfo, HerdrStatus } from '@pocket-deck/shared';
import {
  CONVERSATION_GROUP_META,
  classifyHerdrAgentGroup,
  isAgentUnreadDone,
  isGroupCollapsedByDefault,
  type ConversationGroupId,
  type ConversationGroupMeta,
  type ProjectGroupBucket,
} from '../../lib/agent-groups';
import { buildConversationDraftKey, type AgentGroupByMode } from '../../lib/drafts';
import { formatToolVerb, sanitizeDisplayText } from '../../lib/timeline-groups';
import { relativeTime } from './types';

export interface ConversationListViewProps {
  herdrStatus: HerdrStatus | null;
  liveAgents: HerdrAgentInfo[];
  searchedLiveAgents: HerdrAgentInfo[];
  agentGroupCounts: Array<{ meta: ConversationGroupMeta; count: number }>;
  effectiveAgentFilter: ConversationGroupId | 'all';
  groupedLiveAgents: Array<{ meta: ConversationGroupMeta; items: HerdrAgentInfo[] }>;
  projectGroupedLiveAgents: ProjectGroupBucket[];
  unreadDoneCount: number;
  unreviewedDoneCount: number;
  agentGroupBy: AgentGroupByMode;
  agentSearchOpen: boolean;
  agentQuery: string;
  collapsedGroups: Record<string, boolean>;
  draftMap: Record<string, string>;
  viewedAtMap: Record<string, number>;
  blockedPreviews: Record<string, string>;
  sessions: ChatSession[];
  sessionsLoading: boolean;
  filteredSessions: ChatSession[];
  groupedManagedSessions: Array<{ meta: ConversationGroupMeta; items: ChatSession[] }>;
  managedOpen: boolean;
  sessionQuery: string;
  confirmDeleteId: string | null;
  onMarkAllDoneRead: () => void;
  onMarkAgentRead: (agent: HerdrAgentInfo) => void;
  onToggleAgentSearch: () => void;
  onChangeAgentQuery: (q: string) => void;
  onCloseAgentSearch: () => void;
  onRefreshHerdr: () => void;
  onOpenNew: () => void;
  onChangeAgentGroupBy: (mode: AgentGroupByMode) => void;
  onChangeAgentGroupFilter: (filter: ConversationGroupId | 'all') => void;
  onToggleGroupCollapsed: (groupKey: string) => void;
  onOpenHerdrAgent: (paneId: string) => void;
  onSendBlockedQuickKey: (paneId: string, keys: string[], label: string) => void;
  onToggleManagedOpen: () => void;
  onChangeSessionQuery: (q: string) => void;
  onOpenImportDrawer: () => void;
  onOpenManagedSession: (sessionId: string) => void;
  onRequestDeleteSession: (sessionId: string | null) => void;
  onConfirmDeleteSession: (sessionId: string) => void;
}

export function ConversationListView({
  herdrStatus,
  liveAgents,
  searchedLiveAgents,
  agentGroupCounts,
  effectiveAgentFilter,
  groupedLiveAgents,
  projectGroupedLiveAgents,
  unreadDoneCount,
  unreviewedDoneCount,
  agentGroupBy,
  agentSearchOpen,
  agentQuery,
  collapsedGroups,
  draftMap,
  viewedAtMap,
  blockedPreviews,
  sessions,
  sessionsLoading,
  filteredSessions,
  groupedManagedSessions,
  managedOpen,
  sessionQuery,
  confirmDeleteId,
  onMarkAllDoneRead,
  onMarkAgentRead,
  onToggleAgentSearch,
  onChangeAgentQuery,
  onCloseAgentSearch,
  onRefreshHerdr,
  onOpenNew,
  onChangeAgentGroupBy,
  onChangeAgentGroupFilter,
  onToggleGroupCollapsed,
  onOpenHerdrAgent,
  onSendBlockedQuickKey,
  onToggleManagedOpen,
  onChangeSessionQuery,
  onOpenImportDrawer,
  onOpenManagedSession,
  onRequestDeleteSession,
  onConfirmDeleteSession,
}: ConversationListViewProps) {
  const renderLiveAgentRow = (agent: HerdrAgentInfo) => {
    const draftKey = buildConversationDraftKey('herdr', agent.paneId);
    const groupId = classifyHerdrAgentGroup(agent, viewedAtMap[draftKey]);
    const statusMeta = CONVERSATION_GROUP_META[groupId];
    const blocked = agent.agentStatus === 'blocked';
    const working = agent.agentStatus === 'working';
    const shortCwd = agent.cwd.replace(/^\/(?:home|Users)\/[^/]+/, '~');
    const hasDraft = Boolean(draftMap[draftKey]?.trim());
    const unreadDone = isAgentUnreadDone(agent, viewedAtMap[draftKey]);
    const canQuickReview = groupId === 'done';
    const blockedSnippet = blocked ? blockedPreviews[agent.paneId] : undefined;

    return (
      <div key={agent.paneId} className="border-b border-[var(--border)]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenHerdrAgent(agent.paneId)}
            className="flex min-w-0 flex-1 items-center gap-3 py-3.5 text-left transition active:opacity-70"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${blocked || working ? 'animate-pulse' : ''}`}
              style={{ backgroundColor: statusMeta.colorVar }}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="font-head truncate text-[17px] font-bold text-[var(--primary)]">
                    {agent.workspaceLabel || agent.paneId}
                  </span>
                  {unreadDone && (
                    <span
                      className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                      style={{ backgroundColor: 'var(--ok-soft)', color: 'var(--ok)' }}
                    >
                      新完成
                    </span>
                  )}
                  {hasDraft && (
                    <span
                      className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium"
                      style={{ backgroundColor: 'var(--warm-soft)', color: 'var(--warm)' }}
                    >
                      草稿
                    </span>
                  )}
                </div>
                <span className="shrink-0 font-mono text-[11px] text-[var(--secondary)]">
                  {agent.agent}
                  {agent.lastActivityAt ? ` · ${relativeTime(agent.lastActivityAt)}` : ''}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-2 truncate font-mono text-[11.5px] text-[var(--secondary)]">
                {agent.activeTool ? (
                  <span className="inline-flex items-center gap-1.5 text-[var(--accent)]">
                    <span>{formatToolVerb(agent.activeTool)}</span>
                    {formatToolVerb(agent.activeTool) !== agent.activeTool && (
                      <span className="opacity-65">{agent.activeTool}</span>
                    )}
                  </span>
                ) : blocked ? (
                  <span className="text-[var(--warn)]">等待审批</span>
                ) : agent.lastPreview ? (
                  <span className="truncate">{sanitizeDisplayText(agent.lastPreview)}</span>
                ) : (
                  <span className="truncate">
                    {agent.paneId} · {shortCwd}
                  </span>
                )}
              </div>
            </div>
            {!canQuickReview && (
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--secondary)] opacity-55" />
            )}
          </button>

          {canQuickReview && (
            <button
              type="button"
              onClick={() => onMarkAgentRead(agent)}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--entry)] px-2.5 text-[11px] font-medium text-[var(--secondary)] transition active:border-[var(--ok)] active:bg-[var(--ok-soft)] active:text-[var(--ok)]"
              title="移至已阅"
              aria-label={`将 ${agent.workspaceLabel || agent.paneId} 标为已阅`}
            >
              <Check className="h-3 w-3" />
              <span>已阅</span>
            </button>
          )}
        </div>

        {blocked && (
          <div className="space-y-2 pb-3 pl-5">
            {blockedSnippet && (
              <pre className="scrollbar-thin max-h-20 overflow-hidden whitespace-pre-wrap break-words rounded-lg border border-[var(--border)] bg-[var(--code-bg)] px-2.5 py-1.5 font-mono text-[10.5px] leading-snug text-[var(--content)]">
                {blockedSnippet}
              </pre>
            )}
            <div className="flex items-center gap-1.5">
              {[
                { label: '确认', keys: ['enter'], bg: 'var(--ok-soft)', fg: 'var(--ok)' },
                { label: '选 1', keys: ['1'], bg: 'var(--code-bg)', fg: 'var(--primary)' },
                { label: '选 2', keys: ['2'], bg: 'var(--code-bg)', fg: 'var(--primary)' },
                { label: '取消', keys: ['esc'], bg: 'var(--danger-soft)', fg: 'var(--danger)' },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  onClick={() => onSendBlockedQuickKey(agent.paneId, btn.keys, btn.label)}
                  className="h-8 flex-1 rounded-full font-mono text-xs font-medium active:opacity-75"
                  style={{ backgroundColor: btn.bg, color: btn.fg }}
                >
                  {btn.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {/* 1. Online Agents — Status / Project grouped sketch-paper list */}
      <section>
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-baseline gap-2">
            <h2 className="font-head text-xl font-bold text-[var(--primary)]">在线 Agents</h2>
            {herdrStatus?.running && (
              <span className="font-mono text-xs text-[var(--secondary)]">{liveAgents.length}</span>
            )}
            {unreviewedDoneCount > 0 && (
              <button
                type="button"
                onClick={onMarkAllDoneRead}
                className="rounded-full px-2 py-0.5 text-[10.5px] font-medium active:opacity-75"
                style={{ backgroundColor: 'var(--ok-soft)', color: 'var(--ok)' }}
              >
                {unreadDoneCount > 0
                  ? `${unreadDoneCount} 新完成 · 全部已阅`
                  : `${unreviewedDoneCount} 已完成 · 全部已阅`}
              </button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {liveAgents.length >= 4 && (
              <button
                type="button"
                onClick={onToggleAgentSearch}
                className="flex h-8 w-8 items-center justify-center rounded-full transition"
                style={
                  agentSearchOpen
                    ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                    : { color: 'var(--secondary)' }
                }
                aria-label="筛选 Agent"
              >
                <Search className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onRefreshHerdr}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--secondary)] active:bg-[var(--accent-soft)] active:text-[var(--accent)]"
              aria-label="刷新"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onOpenNew}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--accent)] px-3 text-xs font-medium text-[var(--entry)] active:opacity-85"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建</span>
            </button>
          </div>
        </div>

        {agentSearchOpen && (
          <div className="mb-2.5 flex items-center gap-2">
            <div className="relative flex flex-1 items-center">
              <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--secondary)]" />
              <input
                type="search"
                value={agentQuery}
                onChange={(e) => onChangeAgentQuery(e.target.value)}
                placeholder="按名称、路径、引擎或内容筛选 Agent…"
                autoFocus
                className="h-8 w-full rounded-full border border-[var(--border)] bg-[var(--entry)] pl-8 pr-3 text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={onCloseAgentSearch}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--secondary)]"
              aria-label="关闭筛选"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {liveAgents.length > 0 && (
          <div className="no-scrollbar mb-3 flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <div className="mr-1 inline-flex h-7 shrink-0 items-center rounded-full border border-[var(--border)] bg-[var(--entry)] p-0.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => onChangeAgentGroupBy('status')}
                className={`h-6 rounded-full px-2 font-medium transition ${
                  agentGroupBy === 'status'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--secondary)]'
                }`}
              >
                按状态
              </button>
              <button
                type="button"
                onClick={() => onChangeAgentGroupBy('project')}
                className={`h-6 rounded-full px-2 font-medium transition ${
                  agentGroupBy === 'project'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--secondary)]'
                }`}
              >
                按项目
              </button>
            </div>

            {agentGroupCounts.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => onChangeAgentGroupFilter('all')}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition"
                  style={
                    effectiveAgentFilter === 'all'
                      ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }
                      : { backgroundColor: 'var(--code-bg)', color: 'var(--secondary)' }
                  }
                >
                  <span>全部</span>
                  <span className="font-mono text-[10px] opacity-80">{searchedLiveAgents.length}</span>
                </button>
                {agentGroupCounts.map(({ meta, count }) => {
                  const selected = effectiveAgentFilter === meta.id;
                  return (
                    <button
                      key={meta.id}
                      type="button"
                      onClick={() => onChangeAgentGroupFilter(selected ? 'all' : meta.id)}
                      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium transition"
                      style={
                        selected
                          ? { backgroundColor: meta.softBgVar, color: meta.colorVar }
                          : {
                              backgroundColor: 'var(--entry)',
                              color: 'var(--secondary)',
                              border: '1px solid var(--border)',
                            }
                      }
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${meta.pulse ? 'animate-pulse' : ''}`}
                        style={{ backgroundColor: meta.colorVar }}
                      />
                      <span>{meta.shortLabel}</span>
                      <span className="font-mono text-[10px] opacity-80">{count}</span>
                    </button>
                  );
                })}
              </>
            )}
          </div>
        )}

        {agentGroupBy === 'project' ? (
          projectGroupedLiveAgents.length > 0 ? (
            <div className="space-y-4">
              {projectGroupedLiveAgents.map((bucket) => {
                const groupKey = `proj:${bucket.projectKey}`;
                const collapsible =
                  !bucket.hasBlocked && effectiveAgentFilter === 'all' && !agentQuery.trim();
                const isCollapsed = collapsible && Boolean(collapsedGroups[groupKey]);
                return (
                  <div key={bucket.projectKey}>
                    {collapsible ? (
                      <button
                        type="button"
                        onClick={() => onToggleGroupCollapsed(groupKey)}
                        className="mb-1 flex w-full items-center justify-between gap-2 py-1 text-left"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <FolderGit2
                            className="h-3.5 w-3.5 shrink-0"
                            style={{ color: bucket.hasWorking ? 'var(--accent)' : 'var(--secondary)' }}
                          />
                          <span className="truncate text-xs font-semibold text-[var(--primary)]">
                            {bucket.label}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--secondary)]">
                            {bucket.items.length}
                          </span>
                        </div>
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--secondary)]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--secondary)]" />
                        )}
                      </button>
                    ) : (
                      <div className="mb-1 flex w-full items-center gap-1.5 py-1">
                        <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--warn)]" />
                        <span className="truncate text-xs font-semibold text-[var(--warn)]">
                          {bucket.label}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--secondary)]">
                          {bucket.items.length}
                        </span>
                      </div>
                    )}
                    {!isCollapsed && (
                      <div className="border-t border-[var(--border)]">
                        {bucket.items.map(renderLiveAgentRow)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="border-y border-[var(--border)] py-8 text-center text-xs text-[var(--secondary)]">
              {agentQuery.trim()
                ? '未找到匹配的 Agent，尝试调整筛选关键词。'
                : '暂无运行中的 Agent，点右上角「新建」启动一个。'}
            </div>
          )
        ) : groupedLiveAgents.length > 0 ? (
          <div className="space-y-4">
            {groupedLiveAgents.map(({ meta, items }) => {
              const groupKey = `herdr:${meta.id}`;
              const collapsible =
                meta.id !== 'blocked' && effectiveAgentFilter === 'all' && !agentQuery.trim();
              const isCollapsed =
                collapsible && (collapsedGroups[groupKey] ?? isGroupCollapsedByDefault(groupKey));
              return (
                <div key={meta.id}>
                  {collapsible ? (
                    <button
                      type="button"
                      onClick={() => onToggleGroupCollapsed(groupKey)}
                      className="mb-1 flex w-full items-center justify-between py-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`h-2 w-2 rounded-full ${meta.pulse ? 'animate-pulse' : ''}`}
                          style={{ backgroundColor: meta.colorVar }}
                        />
                        <span
                          className="text-xs font-semibold tracking-wide"
                          style={{ color: meta.colorVar }}
                        >
                          {meta.label}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--secondary)]">{items.length}</span>
                      </div>
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--secondary)]" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 text-[var(--secondary)]" />
                      )}
                    </button>
                  ) : (
                    <div className="mb-1 flex w-full items-center gap-1.5 py-1">
                      <span
                        className={`h-2 w-2 rounded-full ${meta.pulse ? 'animate-pulse' : ''}`}
                        style={{ backgroundColor: meta.colorVar }}
                      />
                      <span className="text-xs font-semibold tracking-wide" style={{ color: meta.colorVar }}>
                        {meta.label}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--secondary)]">{items.length}</span>
                    </div>
                  )}

                  {!isCollapsed && (
                    <div className="border-t border-[var(--border)]">{items.map(renderLiveAgentRow)}</div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="border-y border-[var(--border)] py-8 text-center text-xs text-[var(--secondary)]">
            {agentQuery.trim()
              ? '未找到匹配的 Agent，尝试调整筛选关键词。'
              : '暂无运行中的 Agent，点右上角「新建」启动一个。'}
          </div>
        )}
      </section>

      {/* 2. Quiet Collapsible Managed Sessions (Status-Grouped) */}
      <section>
        <button
          type="button"
          onClick={onToggleManagedOpen}
          className="flex w-full items-center justify-between py-1.5 text-left"
        >
          <div className="flex items-baseline gap-2">
            <span className="font-head text-sm font-bold text-[var(--secondary)]">历史与独立会话</span>
            {sessions.length > 0 && (
              <span className="font-mono text-[11px] text-[var(--secondary)]">{sessions.length}</span>
            )}
          </div>
          {managedOpen || sessions.length > 0 ? (
            <ChevronDown className="h-4 w-4 text-[var(--secondary)]" />
          ) : (
            <ChevronRight className="h-4 w-4 text-[var(--secondary)]" />
          )}
        </button>

        {(managedOpen || sessions.length > 0) && (
          <div className="mt-2 space-y-2.5">
            <div className="flex items-center gap-2">
              {sessions.length > 0 && (
                <input
                  type="search"
                  value={sessionQuery}
                  onChange={(e) => onChangeSessionQuery(e.target.value)}
                  placeholder="搜索会话…"
                  className="h-9 min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--entry)] px-3.5 text-xs text-[var(--primary)] placeholder:text-[var(--secondary)] focus:border-[var(--accent)] focus:outline-none"
                />
              )}
              <button
                type="button"
                onClick={onOpenImportDrawer}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--entry)] px-3 text-xs text-[var(--content)]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导入历史</span>
              </button>
            </div>

            {sessionsLoading && sessions.length === 0 ? (
              <div className="py-5 text-center text-xs text-[var(--secondary)]">加载中…</div>
            ) : filteredSessions.length === 0 ? (
              <div className="border-y border-[var(--border)] py-5 text-center text-xs text-[var(--secondary)]">
                {sessions.length === 0 ? '暂无历史或独立会话' : '未找到匹配的会话'}
              </div>
            ) : (
              <div className="space-y-3">
                {groupedManagedSessions.map(({ meta, items }) => {
                  const showGroupHeader = groupedManagedSessions.length > 1 || meta.id !== 'done';
                  const groupKey = `managed:${meta.id}`;
                  const isCollapsed = Boolean(collapsedGroups[groupKey]);
                  return (
                    <div key={meta.id}>
                      {showGroupHeader && (
                        <button
                          type="button"
                          onClick={() => onToggleGroupCollapsed(groupKey)}
                          className="mb-1 flex w-full items-center justify-between py-0.5 text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${meta.pulse ? 'animate-pulse' : ''}`}
                              style={{ backgroundColor: meta.colorVar }}
                            />
                            <span className="text-[11.5px] font-semibold" style={{ color: meta.colorVar }}>
                              {meta.label}
                            </span>
                            <span className="font-mono text-[10.5px] text-[var(--secondary)]">
                              {items.length}
                            </span>
                          </div>
                          {isCollapsed ? (
                            <ChevronRight className="h-3.5 w-3.5 text-[var(--secondary)]" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 text-[var(--secondary)]" />
                          )}
                        </button>
                      )}
                      {!isCollapsed && (
                        <div className="border-t border-[var(--border)]">
                          {items.map((s) => (
                            <div
                              key={s.id}
                              className="flex items-center justify-between gap-2 border-b border-[var(--border)] py-3"
                            >
                              <button
                                type="button"
                                onClick={() => onOpenManagedSession(s.id)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.status === 'running' ? 'animate-pulse' : ''}`}
                                    style={{ backgroundColor: meta.colorVar }}
                                  />
                                  <span className="font-head truncate text-[15px] font-bold text-[var(--primary)]">
                                    {s.title}
                                  </span>
                                  {Boolean(draftMap[buildConversationDraftKey('session', s.id)]?.trim()) && (
                                    <span
                                      className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium"
                                      style={{ backgroundColor: 'var(--warm-soft)', color: 'var(--warm)' }}
                                    >
                                      草稿
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--secondary)]">
                                  {s.engine} · {relativeTime(s.updatedAt)}
                                </div>
                              </button>

                              {confirmDeleteId === s.id ? (
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => onConfirmDeleteSession(s.id)}
                                    className="h-7 rounded-full px-2.5 text-[11px] font-medium"
                                    style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
                                  >
                                    删除
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onRequestDeleteSession(null)}
                                    className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--secondary)]"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onRequestDeleteSession(s.id)}
                                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--secondary)] active:text-[var(--danger)]"
                                  aria-label="删除对话"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
