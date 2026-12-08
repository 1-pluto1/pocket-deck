import type { ChatSession, HerdrAgentInfo, HerdrAgentStatus } from '@pocket-deck/shared';

export type ConversationGroupId = 'blocked' | 'error' | 'working' | 'done' | 'reviewed' | 'idle';

export interface ConversationGroupMeta {
  id: ConversationGroupId;
  label: string;
  shortLabel: string;
  colorVar: string;
  softBgVar: string;
  pulse?: boolean;
}

export const CONVERSATION_GROUP_ORDER: ConversationGroupId[] = [
  'blocked',
  'error',
  'working',
  'done',
  'reviewed',
  'idle',
];

export const CONVERSATION_GROUP_META: Record<ConversationGroupId, ConversationGroupMeta> = {
  blocked: {
    id: 'blocked',
    label: '需要审批',
    shortLabel: '待审批',
    colorVar: 'var(--warn)',
    softBgVar: 'var(--warn-soft)',
    pulse: true,
  },
  error: {
    id: 'error',
    label: '执行出错',
    shortLabel: '出错',
    colorVar: 'var(--danger)',
    softBgVar: 'var(--danger-soft)',
  },
  working: {
    id: 'working',
    label: '正在工作',
    shortLabel: '工作中',
    colorVar: 'var(--accent)',
    softBgVar: 'var(--accent-soft)',
    pulse: true,
  },
  done: {
    id: 'done',
    label: '已完成',
    shortLabel: '已完成',
    colorVar: 'var(--ok)',
    softBgVar: 'var(--ok-soft)',
  },
  reviewed: {
    id: 'reviewed',
    label: '已阅',
    shortLabel: '已阅',
    colorVar: 'var(--secondary)',
    softBgVar: 'var(--code-bg)',
  },
  idle: {
    id: 'idle',
    label: '待命 / 空闲',
    shortLabel: '待命',
    colorVar: 'var(--secondary)',
    softBgVar: 'var(--code-bg)',
  },
};

export function isGroupCollapsedByDefault(groupKey: string): boolean {
  return groupKey === 'herdr:reviewed';
}

export function computeViewedTimestamp(agent?: HerdrAgentInfo, nowMs = Date.now()): number {
  if (!agent?.lastActivityAt) return nowMs;
  const activityTs = Date.parse(agent.lastActivityAt);
  return Number.isFinite(activityTs) ? Math.max(nowMs, activityTs) : nowMs;
}

/**
 * A completed (`done`) agent is classified as `reviewed` (已阅) once the user
 * has explicitly opened it or tapped `已阅`, and no newer transcript activity
 * has arrived since that timestamp.
 */
export function isAgentReviewedDone(agent: HerdrAgentInfo, viewedAtMs: number | undefined): boolean {
  if (agent.agentStatus !== 'done') return false;
  if (!viewedAtMs || !Number.isFinite(viewedAtMs)) return false;
  if (!agent.lastActivityAt) return true;
  const activityTs = Date.parse(agent.lastActivityAt);
  if (!Number.isFinite(activityTs)) return true;
  return activityTs <= viewedAtMs + 1000;
}

export function classifyHerdrAgentGroup(agent: HerdrAgentInfo, viewedAtMs?: number): ConversationGroupId {
  if (isAgentReviewedDone(agent, viewedAtMs)) {
    return 'reviewed';
  }
  return classifyHerdrStatus(agent.agentStatus);
}

export interface GroupedBucket<T> {
  meta: ConversationGroupMeta;
  items: T[];
}

export function classifyHerdrStatus(status: HerdrAgentStatus): ConversationGroupId {
  switch (status) {
    case 'blocked':
      return 'blocked';
    case 'working':
      return 'working';
    case 'done':
      return 'done';
    case 'idle':
    case 'unknown':
    default:
      return 'idle';
  }
}

export function classifySessionStatus(status: ChatSession['status']): ConversationGroupId {
  switch (status) {
    case 'running':
      return 'working';
    case 'error':
      return 'error';
    case 'idle':
    default:
      return 'done';
  }
}

function compareHerdrAgents(a: HerdrAgentInfo, b: HerdrAgentInfo): number {
  const tsA = a.lastActivityAt ? Date.parse(a.lastActivityAt) : 0;
  const tsB = b.lastActivityAt ? Date.parse(b.lastActivityAt) : 0;
  if (Number.isFinite(tsA) && Number.isFinite(tsB) && tsA !== tsB) {
    return tsB - tsA;
  }
  if (a.focused !== b.focused) {
    return a.focused ? -1 : 1;
  }
  return a.paneId.localeCompare(b.paneId);
}

/**
 * Group live Herdr agents by operational priority:
 * blocked (需要审批) -> working (正在工作) -> done (已完成) -> reviewed (已阅) -> idle (待命 / 空闲).
 * Only non-empty groups are returned.
 */
export function groupHerdrAgents(
  agents: HerdrAgentInfo[],
  filter: ConversationGroupId | 'all' = 'all',
  viewedAtMap?: Record<string, number>,
): GroupedBucket<HerdrAgentInfo>[] {
  const buckets = new Map<ConversationGroupId, HerdrAgentInfo[]>();
  for (const agent of agents) {
    const groupId = classifyHerdrAgentGroup(agent, viewedAtMap?.[`herdr:${agent.paneId}`]);
    if (filter !== 'all' && groupId !== filter) continue;
    const list = buckets.get(groupId);
    if (list) list.push(agent);
    else buckets.set(groupId, [agent]);
  }

  const out: GroupedBucket<HerdrAgentInfo>[] = [];
  for (const id of CONVERSATION_GROUP_ORDER) {
    const items = buckets.get(id);
    if (!items || items.length === 0) continue;
    items.sort(compareHerdrAgents);
    out.push({ meta: CONVERSATION_GROUP_META[id], items });
  }
  return out;
}

export function sortHerdrAgentsByPriority(
  agents: HerdrAgentInfo[],
  viewedAtMap?: Record<string, number>,
): HerdrAgentInfo[] {
  return groupHerdrAgents(agents, 'all', viewedAtMap).flatMap((bucket) => bucket.items);
}

/**
 * Count Herdr agents per status group (for compact filter pills).
 */
export function countHerdrAgentGroups(
  agents: HerdrAgentInfo[],
  viewedAtMap?: Record<string, number>,
): Array<{ meta: ConversationGroupMeta; count: number }> {
  const counts = new Map<ConversationGroupId, number>();
  for (const agent of agents) {
    const id = classifyHerdrAgentGroup(agent, viewedAtMap?.[`herdr:${agent.paneId}`]);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const out: Array<{ meta: ConversationGroupMeta; count: number }> = [];
  for (const id of CONVERSATION_GROUP_ORDER) {
    const count = counts.get(id) ?? 0;
    if (count > 0) {
      out.push({ meta: CONVERSATION_GROUP_META[id], count });
    }
  }
  return out;
}

function compareSessions(a: ChatSession, b: ChatSession): number {
  const tsA = Date.parse(a.updatedAt);
  const tsB = Date.parse(b.updatedAt);
  const finiteA = Number.isFinite(tsA);
  const finiteB = Number.isFinite(tsB);
  if (finiteA && finiteB && tsA !== tsB) return tsB - tsA;
  if (finiteA !== finiteB) return finiteA ? -1 : 1;
  return a.id.localeCompare(b.id);
}

export interface ProjectGroupBucket {
  projectKey: string;
  label: string;
  shortPath: string;
  hasBlocked: boolean;
  hasWorking: boolean;
  items: HerdrAgentInfo[];
}

function extractProjectName(cwd: string): string {
  const clean = cwd.replace(/\/+$/, '');
  if (!clean) return 'workspace';
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function shortenHomePath(cwd: string): string {
  return cwd.replace(/^\/(?:home|Users)\/[^/]+/, '~');
}

const STATUS_URGENCY: Record<ConversationGroupId, number> = {
  blocked: 0,
  error: 1,
  working: 2,
  done: 3,
  reviewed: 4,
  idle: 5,
};

/**
 * Group live Herdr agents by workspace/project directory (`cwd`), ordering
 * projects with blocked/working agents first and sorting agents by urgency inside.
 */
export function groupHerdrAgentsByProject(
  agents: HerdrAgentInfo[],
  filter: ConversationGroupId | 'all' = 'all',
  viewedAtMap?: Record<string, number>,
): ProjectGroupBucket[] {
  const map = new Map<string, HerdrAgentInfo[]>();
  for (const agent of agents) {
    const statusGroup = classifyHerdrAgentGroup(agent, viewedAtMap?.[`herdr:${agent.paneId}`]);
    if (filter !== 'all' && statusGroup !== filter) continue;
    const key = agent.cwd.replace(/\/+$/, '') || agent.workspaceId || 'default';
    const list = map.get(key);
    if (list) list.push(agent);
    else map.set(key, [agent]);
  }

  const buckets: ProjectGroupBucket[] = [];
  for (const [projectKey, items] of map.entries()) {
    items.sort((a, b) => {
      const uA = STATUS_URGENCY[classifyHerdrAgentGroup(a, viewedAtMap?.[`herdr:${a.paneId}`])];
      const uB = STATUS_URGENCY[classifyHerdrAgentGroup(b, viewedAtMap?.[`herdr:${b.paneId}`])];
      if (uA !== uB) return uA - uB;
      return compareHerdrAgents(a, b);
    });
    const first = items[0]!;
    buckets.push({
      projectKey,
      label: extractProjectName(first.cwd) || first.workspaceLabel || projectKey,
      shortPath: shortenHomePath(first.cwd),
      hasBlocked: items.some((a) => a.agentStatus === 'blocked'),
      hasWorking: items.some((a) => a.agentStatus === 'working'),
      items,
    });
  }

  buckets.sort((a, b) => {
    if (a.hasBlocked !== b.hasBlocked) return a.hasBlocked ? -1 : 1;
    if (a.hasWorking !== b.hasWorking) return a.hasWorking ? -1 : 1;
    return compareHerdrAgents(a.items[0]!, b.items[0]!);
  });

  return buckets;
}

const UNVIEWED_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Determine whether a completed (`done`) agent has unread activity newer than
 * the user's last view timestamp (`viewedAtMs`). Never-viewed agents only light
 * up as unread when their last activity was within the past 24 hours so weeks-old
 * idle sessions do not spam the badge on first launch.
 */
export function isAgentUnreadDone(
  agent: HerdrAgentInfo,
  viewedAtMs: number | undefined,
  nowMs = Date.now(),
): boolean {
  if (agent.agentStatus !== 'done') return false;
  if (!agent.lastActivityAt) return false;
  const activityTs = Date.parse(agent.lastActivityAt);
  if (!Number.isFinite(activityTs)) return false;
  if (!viewedAtMs || !Number.isFinite(viewedAtMs)) {
    return nowMs - activityTs <= UNVIEWED_RECENT_WINDOW_MS;
  }
  return activityTs > viewedAtMs + 1000;
}

export function countUnreadDoneAgents(
  agents: HerdrAgentInfo[],
  viewedAtMap: Record<string, number>,
  nowMs = Date.now(),
): number {
  let count = 0;
  for (const agent of agents) {
    if (isAgentUnreadDone(agent, viewedAtMap[`herdr:${agent.paneId}`], nowMs)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Group managed CLI sessions by operational status:
 * error (执行出错) -> working (正在工作) -> done (已完成).
 */
export function groupManagedSessions(
  sessions: ChatSession[],
  filter: ConversationGroupId | 'all' = 'all',
): GroupedBucket<ChatSession>[] {
  const buckets = new Map<ConversationGroupId, ChatSession[]>();
  for (const session of sessions) {
    const groupId = classifySessionStatus(session.status);
    if (filter !== 'all' && groupId !== filter) continue;
    const list = buckets.get(groupId);
    if (list) list.push(session);
    else buckets.set(groupId, [session]);
  }

  const out: GroupedBucket<ChatSession>[] = [];
  for (const id of CONVERSATION_GROUP_ORDER) {
    const items = buckets.get(id);
    if (!items || items.length === 0) continue;
    items.sort(compareSessions);
    out.push({ meta: CONVERSATION_GROUP_META[id], items });
  }
  return out;
}
