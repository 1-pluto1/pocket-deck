import type { AgentEngine, ChatSession } from '@pocket-deck/shared';
import {
  extractLatestTurnReply,
  readHerdrAgentOutput,
  readNativeTranscriptEvents,
  startHerdrWatcher,
} from '../adapters/index.js';
import type { DaemonConfig } from '../config.js';
import { dispatchNotification } from '../notify.js';
import { getNodeLabel } from './http-utils.js';

export type NotifyPayload = Parameters<typeof dispatchNotification>[1];

const SUPPORTED_HERDR_ENGINES = new Set<Exclude<AgentEngine, 'shell'>>([
  'agy',
  'claude',
  'codex',
  'opencode',
  'pi',
  'omp',
  'zcode',
]);

function normalizeAgentEngine(raw: string): Exclude<AgentEngine, 'shell'> {
  const lower = raw.trim().toLowerCase();
  const normalized =
    lower === 'antigravity' || lower === 'antigravity_cli'
      ? 'agy'
      : lower === 'claude-code' || lower === 'claude_code'
        ? 'claude'
        : lower === 'codex-cli' || lower === 'codex_cli'
          ? 'codex'
          : lower === 'oh-my-pi'
            ? 'omp'
            : lower;
  return SUPPORTED_HERDR_ENGINES.has(normalized as Exclude<AgentEngine, 'shell'>)
    ? (normalized as Exclude<AgentEngine, 'shell'>)
    : 'agy';
}

function formatAgentLabel(raw: string): string {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'claude' || lower === 'claude-code' || lower === 'claude_code') return 'Claude Code';
  if (lower === 'codex' || lower === 'codex-cli' || lower === 'codex_cli') return 'Codex';
  return trimmed || 'agy';
}

export function notifySessionTurnComplete(
  config: DaemonConfig,
  session: ChatSession,
  result: {
    status: 'completed' | 'error' | 'aborted';
    error?: string;
    durationMs?: number;
    preview?: string;
  },
): void {
  if (result.status === 'aborted') return;
  if (result.status === 'error' && config.notify.notifyOnError) {
    void dispatchNotification(config.notify, {
      title: `${session.title} · 执行失败`,
      body: result.error || 'Agent turn failed',
      priority: 'high',
      tags: ['warning', 'x'],
      status: 'error',
      host: getNodeLabel(config),
      source: `${formatAgentLabel(session.engine)} · ${session.title}`,
      cwd: session.cwd,
      durationMs: result.durationMs,
      preview: result.preview,
    }).catch(() => {});
    return;
  }
  if (result.status === 'completed' && config.notify.notifyOnComplete) {
    void dispatchNotification(config.notify, {
      title: `${session.title} · 已完成`,
      body: result.preview || 'Turn completed',
      priority: 'default',
      tags: ['white_check_mark'],
      status: 'complete',
      host: getNodeLabel(config),
      source: `${formatAgentLabel(session.engine)} · ${session.title}`,
      cwd: session.cwd,
      durationMs: result.durationMs,
      preview: result.preview,
    }).catch(() => {});
  }
}

export function startHerdrNotificationWatcher(config: DaemonConfig): () => void {
  return startHerdrWatcher(({ agent, prevStatus, nextStatus }) => {
    if (nextStatus === 'blocked' && config.notify.notifyOnBlocked) {
      void (async () => {
        const recent = await readHerdrAgentOutput(agent.paneId, 20, 'visible').catch(() => ({
          ok: false,
          text: '',
        }));
        const previewLines = recent.ok
          ? recent.text
              .split('\n')
              .map((l) => l.trimEnd())
              .filter(Boolean)
              .slice(-8)
              .join('\n')
          : undefined;
        const agentLabel = formatAgentLabel(agent.agent);
        const displayLabel = agent.workspaceLabel || agent.agentName || agentLabel;
        await dispatchNotification(config.notify, {
          title: `Herdr 等待审批 · ${displayLabel}`,
          body: `Pane ${agent.paneId} (${agentLabel}) 需要确认/审批`,
          priority: 'high',
          tags: ['rotating_light', 'herdr'],
          status: 'blocked',
          host: getNodeLabel(config),
          source: `herdr · ${agentLabel} (${agent.paneId})`,
          cwd: agent.cwd,
          paneId: agent.paneId,
          workspaceLabel: displayLabel,
          preview: previewLines,
        });
      })().catch(() => {});
      return;
    }

    if (
      prevStatus === 'working' &&
      (nextStatus === 'done' || nextStatus === 'idle') &&
      config.notify.notifyOnComplete
    ) {
      void (async () => {
        const engine = normalizeAgentEngine(agent.agent);
        const agentLabel = formatAgentLabel(agent.agent);
        const displayLabel = agent.workspaceLabel || agent.agentName || agentLabel;
        let summaryText = '';
        let toolCount = 0;
        if (agent.nativeSessionId) {
          const events = await readNativeTranscriptEvents(engine, agent.nativeSessionId, 0).catch(() => []);
          const latest = extractLatestTurnReply(events);
          summaryText = latest.text;
          toolCount = latest.toolCount;
        }
        let fallbackPreview: string | undefined;
        if (!summaryText) {
          const screen = await readHerdrAgentOutput(agent.paneId, 18, 'visible').catch(() => ({
            ok: false,
            text: '',
          }));
          if (screen.ok && screen.text.trim()) {
            fallbackPreview = screen.text
              .split('\n')
              .map((l) => l.trimEnd())
              .filter(Boolean)
              .slice(-8)
              .join('\n');
          }
        }
        const cleanSummary = summaryText
          ? `${summaryText.trim().slice(0, 700)}${summaryText.trim().length > 700 ? '…' : ''}${toolCount > 0 ? `\n\n> 本轮调用 ${toolCount} 次工具` : ''}`
          : `Pane ${agent.paneId} (${agentLabel}) 已完成当前任务（状态：${nextStatus}）`;

        await dispatchNotification(config.notify, {
          title: `Herdr 已完成 · ${displayLabel}`,
          body: cleanSummary,
          priority: 'default',
          tags: ['white_check_mark', 'herdr'],
          status: 'complete',
          host: getNodeLabel(config),
          source: `herdr · ${agentLabel} (${agent.paneId})`,
          cwd: agent.cwd,
          paneId: agent.paneId,
          workspaceLabel: displayLabel,
          preview: fallbackPreview,
        });
      })().catch(() => {});
    }
  });
}
