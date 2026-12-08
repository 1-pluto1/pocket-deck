import type { TimelineItem } from './chat-reducer';

export interface TranscriptExportMeta {
  title: string;
  engine?: string;
  cwd?: string;
  exportedAt?: string;
}

/**
 * Filter conversation timeline items locally using a case-insensitive substring query.
 * Matches user text/attachments, assistant text/thinking/notes, tool names/inputs/outputs, and system notes.
 */
export function filterTimelineItems(items: TimelineItem[], rawQuery: string): TimelineItem[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return items;

  return items.filter((item) => {
    if (item.kind === 'user') {
      if (item.text.toLowerCase().includes(q)) return true;
      if (item.attachments?.some((a) => a.name.toLowerCase().includes(q))) return true;
      return false;
    }

    if (item.kind === 'system') {
      return item.text.toLowerCase().includes(q);
    }

    // Turn item
    if (item.engine.toLowerCase().includes(q)) return true;
    if (item.model?.toLowerCase().includes(q)) return true;
    if (item.error?.toLowerCase().includes(q)) return true;

    for (const step of item.steps) {
      if (step.kind === 'text' || step.kind === 'thinking' || step.kind === 'note') {
        if (step.text.toLowerCase().includes(q)) return true;
      } else if (step.kind === 'tool') {
        if (
          step.tool.toolName.toLowerCase().includes(q) ||
          step.tool.input.toLowerCase().includes(q) ||
          (step.tool.output?.toLowerCase().includes(q) ?? false)
        ) {
          return true;
        }
      }
    }
    return false;
  });
}

function escapeHtmlInline(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function wrapCodeFence(content: string): string {
  const longestRun = Math.max(
    2,
    ...Array.from(content.matchAll(/`+/g), (m) => m[0].length),
  );
  const fence = '`'.repeat(longestRun + 1);
  return `${fence}\n${content}\n${fence}`;
}

/**
 * Serialize a PocketDeck conversation timeline into clean GitHub-Flavored Markdown.
 */
export function formatTimelineAsMarkdown(
  items: TimelineItem[],
  meta: TranscriptExportMeta,
): string {
  const exportedAt = meta.exportedAt ?? new Date().toISOString();
  const lines: string[] = [`# ${meta.title.trim() || 'PocketDeck Transcript'}`, ''];

  const metaLines: string[] = [];
  if (meta.engine) metaLines.push(`> **Engine**: \`${meta.engine}\``);
  if (meta.cwd) metaLines.push(`> **Workspace**: \`${meta.cwd}\``);
  metaLines.push(`> **Exported**: ${exportedAt}`);
  lines.push(...metaLines, '');

  if (items.length === 0) {
    lines.push('_No messages recorded._');
    return `${lines.join('\n')}\n`;
  }

  for (const item of items) {
    if (item.kind === 'user') {
      lines.push('---', '', '## User', '');
      if (item.text.trim()) {
        lines.push(item.text.trim(), '');
      }
      if (item.attachments && item.attachments.length > 0) {
        lines.push(
          '**Attachments:**',
          ...item.attachments.map((att) => `- \`${att.name}\` (${att.mimeType})`),
          '',
        );
      }
      continue;
    }

    if (item.kind === 'system') {
      lines.push(`> **[${item.level.toUpperCase()}]** ${item.text}`, '');
      continue;
    }

    const headerMeta = [item.engine, item.model].filter(Boolean).join(' · ');
    lines.push('---', '', `## Assistant (${headerMeta})`, '');

    for (const step of item.steps) {
      if (step.kind === 'thinking') {
        lines.push(
          '<details>',
          `<summary>Thinking (${step.text.length} chars)</summary>`,
          '',
          wrapCodeFence(step.text.trim()),
          '',
          '</details>',
          '',
        );
      } else if (step.kind === 'tool') {
        const statusTag = step.tool.status === 'error' ? 'error' : step.tool.status;
        lines.push(
          '<details>',
          `<summary>Tool: <code>${escapeHtmlInline(step.tool.toolName)}</code> (${statusTag})</summary>`,
          '',
        );
        if (step.tool.input.trim()) {
          lines.push('**Input:**', '', wrapCodeFence(step.tool.input.trim()), '');
        }
        if (step.tool.output !== undefined) {
          lines.push('**Output:**', '', wrapCodeFence(step.tool.output.trim() || '(empty)'), '');
        }
        lines.push('</details>', '');
      } else if (step.kind === 'note') {
        lines.push(`> **[${step.level.toUpperCase()}]** ${step.text}`, '');
      } else if (step.text.trim()) {
        lines.push(step.text.trim(), '');
      }
    }

    if (item.error) {
      lines.push(`> **Error**: ${item.error}`, '');
    }

    const footerParts: string[] = [];
    if (item.durationMs !== undefined) {
      footerParts.push(item.durationMs < 1000 ? `${item.durationMs}ms` : `${(item.durationMs / 1000).toFixed(1)}s`);
    }
    if (item.usage?.inputTokens !== undefined || item.usage?.outputTokens !== undefined) {
      footerParts.push(
        `tokens: ${item.usage.inputTokens ?? 0} in / ${item.usage.outputTokens ?? 0} out`,
      );
    }
    if (item.usage?.costUsd !== undefined) {
      footerParts.push(`$${item.usage.costUsd.toFixed(4)}`);
    }
    if (footerParts.length > 0) {
      lines.push(`_${footerParts.join(' · ')}_`, '');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * Build a safe, deterministic Markdown export filename.
 */
export function buildExportFilename(title: string, now = new Date()): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const stamp = [
    now.getUTCFullYear(),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    String(now.getUTCDate()).padStart(2, '0'),
  ].join('');
  return `pocketdeck-${slug || 'transcript'}-${stamp}.md`;
}
