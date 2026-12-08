import type { HerdrAgentInfo, HerdrAgentStatus, ServerInfo } from '@pocket-deck/shared';
import { sanitizeDisplayText } from './timeline-groups';

export interface TrackedAgentSnapshot {
  status: HerdrAgentStatus;
  label: string;
  agent: string;
  lastActivityMs: number;
}

export interface AgentNotificationEvent {
  title: string;
  body: string;
  kind: 'blocked' | 'done' | 'error';
  agentTarget?: string;
  /** True when user should be alerted even while the PWA is open (e.g., different conversation or critical error) */
  forceWhenVisible: boolean;
}

const FAST_TURN_MIN_DELTA_MS = 5000;
const RESOURCE_CRITICAL_PCT = 95;
const DISK_ALERT_COOLDOWN_MS = 60 * 60 * 1000;
const RAM_ALERT_COOLDOWN_MS = 30 * 60 * 1000;

function parseIsoMs(iso?: string): number {
  if (!iso) return 0;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : 0;
}

function cleanNotifyPreview(raw: string | undefined, fallback: string): string {
  const cleaned = sanitizeDisplayText(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 90 ? `${cleaned.slice(0, 89)}…` : cleaned;
}

/**
 * Diff the previous Herdr agent snapshot against the latest snapshot and emit
 * high-signal notifications for:
 * 1. Approval needed (`blocked`) — including newly spawned blocked agents
 * 2. Task completed (`working -> done/idle`, or fast background `done -> done` with newer activity)
 * 3. Unexpected exit (`working`/`blocked` agent vanished from the live pane list)
 */
export function evaluateHerdrNotificationEvents(params: {
  prevMap: Map<string, TrackedAgentSnapshot>;
  nextAgents: HerdrAgentInfo[];
  initialized: boolean;
  documentHidden: boolean;
  activeChatPaneId: string | null;
}): AgentNotificationEvent[] {
  const { prevMap, nextAgents, initialized, documentHidden, activeChatPaneId } = params;
  const events: AgentNotificationEvent[] = [];
  const nextIds = new Set<string>();

  for (const agent of nextAgents) {
    if (!agent.paneId) continue;
    nextIds.add(agent.paneId);
    const prev = prevMap.get(agent.paneId);
    const label = agent.workspaceLabel || agent.paneId;
    const nextActivityMs = parseIsoMs(agent.lastActivityAt);
    const viewingThisPane = !documentHidden && activeChatPaneId === agent.paneId;

    if (initialized) {
      if (agent.agentStatus === 'blocked' && prev?.status !== 'blocked') {
        events.push({
          title: `等待审批 · ${label}`,
          body: cleanNotifyPreview(agent.lastPreview, `${agent.agent} 正在等待你的确认操作`),
          kind: 'blocked',
          agentTarget: agent.paneId,
          forceWhenVisible: !viewingThisPane,
        });
      } else if (
        prev?.status === 'working' &&
        (agent.agentStatus === 'done' || agent.agentStatus === 'idle')
      ) {
        events.push({
          title: `已完成 · ${label}`,
          body: cleanNotifyPreview(agent.lastPreview, `${agent.agent} 已完成当前任务`),
          kind: 'done',
          agentTarget: agent.paneId,
          forceWhenVisible: !viewingThisPane,
        });
      } else if (
        documentHidden &&
        prev?.status === 'done' &&
        agent.agentStatus === 'done' &&
        prev.lastActivityMs > 0 &&
        nextActivityMs > prev.lastActivityMs + FAST_TURN_MIN_DELTA_MS
      ) {
        // Caught a fast turn that went done -> working -> done between background poll ticks
        events.push({
          title: `有新回复 · ${label}`,
          body: cleanNotifyPreview(agent.lastPreview, `${agent.agent} 完成了新一轮回复`),
          kind: 'done',
          agentTarget: agent.paneId,
          forceWhenVisible: false,
        });
      }
    }

    prevMap.set(agent.paneId, {
      status: agent.agentStatus,
      label,
      agent: agent.agent,
      lastActivityMs: nextActivityMs || prev?.lastActivityMs || 0,
    });
  }

  for (const [paneId, prev] of Array.from(prevMap.entries())) {
    if (nextIds.has(paneId)) continue;
    if (initialized && (prev.status === 'working' || prev.status === 'blocked')) {
      events.push({
        title: `会话已退出 · ${prev.label}`,
        body: `运行中的 ${prev.agent} 会话已结束或异常断开`,
        kind: 'error',
        forceWhenVisible: true,
      });
    }
    prevMap.delete(paneId);
  }

  return events;
}

/**
 * Emit high-signal host health alerts when disk or RAM crosses critical thresholds (>=95%),
 * strictly rate-limited via cooldownMap so alerts never spam.
 */
export function evaluateSystemHealthAlerts(params: {
  serverInfo: ServerInfo;
  nodeLabel: string;
  cooldownMap: Map<string, number>;
  nowMs?: number;
}): AgentNotificationEvent[] {
  const { serverInfo, nodeLabel, cooldownMap, nowMs = Date.now() } = params;
  const alerts: AgentNotificationEvent[] = [];
  const sys = serverInfo.system;

  if (sys.diskTotalBytes && sys.diskTotalBytes > 0 && sys.diskUsedBytes !== undefined) {
    const diskPct = Math.round((sys.diskUsedBytes / sys.diskTotalBytes) * 100);
    const key = `disk:${nodeLabel}`;
    const lastAlert = cooldownMap.get(key);
    if (
      diskPct >= RESOURCE_CRITICAL_PCT &&
      (lastAlert === undefined || nowMs - lastAlert >= DISK_ALERT_COOLDOWN_MS)
    ) {
      cooldownMap.set(key, nowMs);
      alerts.push({
        title: `磁盘空间告急 · ${nodeLabel}`,
        body: `磁盘已使用 ${diskPct}%，请及时清理以免 Agent 写入失败`,
        kind: 'error',
        forceWhenVisible: true,
      });
    }
  }

  if (sys.memTotalBytes > 0) {
    const memPct = Math.round((sys.memUsedBytes / sys.memTotalBytes) * 100);
    const key = `ram:${nodeLabel}`;
    const lastAlert = cooldownMap.get(key);
    if (
      memPct >= RESOURCE_CRITICAL_PCT &&
      (lastAlert === undefined || nowMs - lastAlert >= RAM_ALERT_COOLDOWN_MS)
    ) {
      cooldownMap.set(key, nowMs);
      alerts.push({
        title: `内存占用过高 · ${nodeLabel}`,
        body: `内存已使用 ${memPct}%，存在 OOM 风险`,
        kind: 'error',
        forceWhenVisible: true,
      });
    }
  }

  return alerts;
}
