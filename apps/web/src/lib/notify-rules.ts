import type { ExternalNotifyEvent, HerdrAgentInfo, HerdrAgentStatus, ServerInfo } from '@pocket-deck/shared';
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

const ENGINE_DISPLAY_NAMES: Record<string, string> = {
  agy: 'AGY',
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  shell: 'Shell',
};

export function formatNotifySourceName(raw?: string): string {
  const clean = (raw || '').trim();
  if (!clean) return 'PocketDeck';
  return ENGINE_DISPLAY_NAMES[clean.toLowerCase()] ?? clean;
}

/**
 * Strip ANSI escapes, Markdown syntax, file:// links, and code blocks into a crisp
 * single-line summary suitable for mobile notification banners.
 */
export function summarizeNotifyContent(raw: string | undefined, fallback: string, maxLen = 78): string {
  const cleaned = sanitizeDisplayText(raw || '')
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/\[([^\]]+)\]\((?:file:\/\/|https?:\/\/)[^)]+\)/g, '$1')
    .replace(/[#>*_`~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

/**
 * Unified 3-part notification format so every banner immediately answers:
 *   Line 1 (title): `[谁 / 来源] 为什么弹窗`
 *   Line 2 (body):  `内容缩略`
 */
export function formatStructuredNotification(params: {
  source: string;
  targetLabel?: string;
  reason: string;
  summary?: string;
  fallbackSummary?: string;
}): { title: string; body: string } {
  const sourceLabel = formatNotifySourceName(params.source);
  const target = (params.targetLabel || '').trim();
  const reason = (params.reason || '提醒').trim();
  const who =
    target && target.toLowerCase() !== sourceLabel.toLowerCase() ? `${sourceLabel} · ${target}` : sourceLabel;
  const title = `[${who}] ${reason}`;
  const body = summarizeNotifyContent(params.summary, params.fallbackSummary || `${who}：${reason}`);
  return { title, body };
}

export function formatExternalNotifyEvent(ev: ExternalNotifyEvent): AgentNotificationEvent {
  const kind: AgentNotificationEvent['kind'] =
    ev.level === 'error' ? 'error' : ev.level === 'warn' ? 'blocked' : 'done';
  const hasExplicitReason = Boolean(ev.reason?.trim());
  const source = ev.source?.trim() || '外部工具';
  const targetLabel = hasExplicitReason && ev.title !== ev.reason ? ev.title : undefined;
  const reason = hasExplicitReason ? ev.reason!.trim() : ev.title;
  const formatted = formatStructuredNotification({
    source,
    targetLabel,
    reason,
    summary: ev.summary || ev.body,
    fallbackSummary: `${source} 触发状态提醒`,
  });
  return {
    ...formatted,
    kind,
    agentTarget: ev.agentTarget,
    forceWhenVisible: true,
  };
}

function parseIsoMs(iso?: string): number {
  if (!iso) return 0;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : 0;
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
        const formatted = formatStructuredNotification({
          source: agent.agent,
          targetLabel: label,
          reason: '需要审批',
          summary: agent.lastPreview,
          fallbackSummary: '正在等待你确认操作，点击直达处理',
        });
        events.push({
          ...formatted,
          kind: 'blocked',
          agentTarget: agent.paneId,
          forceWhenVisible: !viewingThisPane,
        });
      } else if (
        prev?.status === 'working' &&
        (agent.agentStatus === 'done' || agent.agentStatus === 'idle')
      ) {
        const formatted = formatStructuredNotification({
          source: agent.agent,
          targetLabel: label,
          reason: '任务完成',
          summary: agent.lastPreview,
          fallbackSummary: '已完成当前轮次，点击查看结果',
        });
        events.push({
          ...formatted,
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
        const formatted = formatStructuredNotification({
          source: agent.agent,
          targetLabel: label,
          reason: '有新回复',
          summary: agent.lastPreview,
          fallbackSummary: '完成了新一轮回复，点击查看',
        });
        events.push({
          ...formatted,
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
      const formatted = formatStructuredNotification({
        source: prev.agent,
        targetLabel: prev.label,
        reason: '异常退出',
        fallbackSummary: '运行中的会话已结束或意外断开，请检查原因',
      });
      events.push({
        ...formatted,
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
      const formatted = formatStructuredNotification({
        source: '节点',
        targetLabel: nodeLabel,
        reason: '磁盘告急',
        summary: `磁盘已使用 ${diskPct}%，请及时清理以免写入失败`,
      });
      alerts.push({
        ...formatted,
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
      const formatted = formatStructuredNotification({
        source: '节点',
        targetLabel: nodeLabel,
        reason: '内存告急',
        summary: `内存已使用 ${memPct}%，存在 OOM 风险`,
      });
      alerts.push({
        ...formatted,
        kind: 'error',
        forceWhenVisible: true,
      });
    }
  }

  return alerts;
}
