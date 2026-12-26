import type { UsageInfo } from '@pocket-deck/shared';
import type { AssistantStep, ToolCallBlock } from './chat-reducer';

export type GroupedAssistantEntry =
  | { kind: 'step'; step: AssistantStep }
  | { kind: 'tool_run'; id: string; tools: ToolCallBlock[] };

export type TurnActivityItem =
  | { kind: 'thinking'; id: string; text: string }
  | { kind: 'tool'; id: string; tool: ToolCallBlock };

export type TurnRenderBlock =
  | { kind: 'activity'; id: string; items: TurnActivityItem[] }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'note'; id: string; level: 'info' | 'warn' | 'error'; text: string };

export interface ToolDiffHunk {
  file?: string;
  removed: string[];
  added: string[];
  truncated?: boolean;
}

export interface DescribedToolCall {
  verb: string;
  rawName: string;
  target: string;
  diffStats?: { added: number; removed: number };
  diffHunks?: ToolDiffHunk[];
  command?: string;
  cleanParams?: string;
}

export interface ActivitySummary {
  headline: string;
  targetsPreview: string;
  toolCount: number;
  thinkingCount: number;
  hasRunning: boolean;
  hasError: boolean;
  singleTool?: DescribedToolCall;
}

/**
 * Strip stray ANSI escape codes & AGY compact-transcript truncation tags
 * defensively on the client side so tool logs and snapshots never render garbled.
 */
export function sanitizeDisplayText(raw: string): string {
  if (!raw) return '';
  let text = raw
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07|$)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[()#%*+][0-9A-Za-z]|\x1b[@-Z\\-_]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b/g, '')
    .replace(/\r\n/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');

  if (/truncated\s+\d+\s+bytes/i.test(text)) {
    text = text.replace(
      /(?:\r?\n)?(?:<\s*truncated\s+(\d+)\s+bytes\s*>?|truncated\s+(\d+)\s+bytes\s*>)(?:\r?\n)?/gi,
      (_m, a: string | undefined, b: string | undefined) => {
        const bytes = a || b;
        return `\n…（已省略 ${bytes} 字节）…\n`;
      },
    );
  }

  return text;
}

export function cleanRawToolName(raw: string): string {
  const trimmed = raw.trim();
  const name = trimmed.replace(/^(?:default_api:|functions\.)/, '');
  const mcpDoubleMatch = name.match(/^mcp__[a-zA-Z0-9-]+__(.+)$/);
  if (mcpDoubleMatch?.[1]) return mcpDoubleMatch[1];
  const mcpMatch = name.match(/^mcp_[a-zA-Z0-9-]+_([a-zA-Z0-9-]+)_(.+)$/);
  if (mcpMatch?.[2]) return mcpMatch[2];
  return name.replace(/^mcp_[^_]+_/, '') || trimmed;
}

const READ_TOOLS = new Set([
  'read_file',
  'read',
  'view_file',
  'view_file_outline',
  'view_code_item',
  'read_slices',
  'quick_outline',
  'ls',
  'list_dir',
  'list_resources',
  'read_resource',
]);

const EDIT_TOOLS = new Set([
  'edit_file',
  'edit',
  'multiedit',
  'apply_edits',
  'apply_patch',
  'notebookedit',
  'replace_file_content',
  'multi_replace_file_content',
]);

const WRITE_TOOLS = new Set(['write_file', 'write', 'create_file']);

const SHELL_TOOLS = new Set([
  'run_command',
  'bash',
  'shell',
  'exec_command',
  'shell_command',
  'write_stdin',
  'run_checks',
  'command_status',
  'manage_task',
]);

const SEARCH_TOOLS = new Set([
  'batch_search',
  'grep',
  'glob',
  'grep_search',
  'find_by_name',
  'search_web',
  'web_search',
  'websearch',
  'webfetch',
  'read_url_content',
]);

const PLAN_TOOLS = new Set([
  'update_steps',
  'update_plan',
  'todowrite',
  'todoread',
  'ask_question',
  'askuserquestion',
  'ask_user_question',
  'request_user_input',
]);

const AGENT_TOOLS = new Set([
  'task',
  'agent',
  'spawn_agent',
  'send_input',
  'wait_agent',
  'close_agent',
  'invoke_subagent',
  'define_subagent',
  'manage_subagents',
  'send_message',
  'run_workflow',
  'swarm',
]);

export function formatToolVerb(rawName: string): string {
  const cleaned = cleanRawToolName(rawName);
  const lower = cleaned.toLowerCase();
  if (READ_TOOLS.has(lower)) return '读取';
  if (EDIT_TOOLS.has(lower)) return '修改';
  if (WRITE_TOOLS.has(lower)) return '写入';
  if (SHELL_TOOLS.has(lower)) return '终端';
  if (SEARCH_TOOLS.has(lower)) return '搜索';
  if (PLAN_TOOLS.has(lower)) return '进度';
  if (AGENT_TOOLS.has(lower)) return '协作';
  return cleaned;
}

function shortBasename(rawPath: string): string {
  const norm = rawPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!norm) return '';
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function clampInline(text: string, maxLen = 48): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

const MAX_DIFF_LINES_PER_SIDE = 16;

function computeCompactHunk(
  oldText: string,
  newText: string,
  file?: string,
): { hunk: ToolDiffHunk; added: number; removed: number } {
  const oldLines = oldText.replace(/\r\n/g, '\n').split('\n');
  const newLines = newText.replace(/\r\n/g, '\n').split('\n');

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const removedSlice = oldLines
    .slice(prefix, oldEnd)
    .filter((l, _i, arr) => !(arr.length === 1 && l === '' && oldText === ''));
  const addedSlice = newLines
    .slice(prefix, newEnd)
    .filter((l, _i, arr) => !(arr.length === 1 && l === '' && newText === ''));

  const truncated =
    removedSlice.length > MAX_DIFF_LINES_PER_SIDE || addedSlice.length > MAX_DIFF_LINES_PER_SIDE;

  return {
    hunk: {
      file,
      removed: removedSlice.slice(0, MAX_DIFF_LINES_PER_SIDE),
      added: addedSlice.slice(0, MAX_DIFF_LINES_PER_SIDE),
      truncated,
    },
    added: addedSlice.length,
    removed: removedSlice.length,
  };
}

function parseApplyPatchPreview(rawPatch: string, verb: string, rawName: string): DescribedToolCall | null {
  if (!rawPatch.includes('*** Begin Patch')) return null;
  const files: string[] = [];
  const hunks: ToolDiffHunk[] = [];
  let currentFile: string | undefined;
  let removed: string[] = [];
  let added: string[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;

  const flush = () => {
    if (removed.length === 0 && added.length === 0) return;
    hunks.push({
      file: currentFile,
      removed: removed.slice(0, MAX_DIFF_LINES_PER_SIDE),
      added: added.slice(0, MAX_DIFF_LINES_PER_SIDE),
      truncated: removed.length > MAX_DIFF_LINES_PER_SIDE || added.length > MAX_DIFF_LINES_PER_SIDE,
    });
    removed = [];
    added = [];
  };

  for (const line of rawPatch.replace(/\r\n/g, '\n').split('\n')) {
    const fileMatch = line.match(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/);
    if (fileMatch?.[1]) {
      flush();
      const label = shortBasename(fileMatch[1]);
      currentFile = label || undefined;
      if (label && !files.includes(label)) files.push(label);
      continue;
    }
    if (line.startsWith('@@')) {
      flush();
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added.push(line.slice(1));
      totalAdded += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed.push(line.slice(1));
      totalRemoved += 1;
    }
  }
  flush();

  const target = files.length > 1 ? `${files[0]} 等 ${files.length} 个文件` : files[0] || rawName;
  return {
    verb,
    rawName,
    target,
    diffStats: totalAdded > 0 || totalRemoved > 0 ? { added: totalAdded, removed: totalRemoved } : undefined,
    diffHunks: hunks.length > 0 ? hunks.slice(0, 6) : undefined,
  };
}

/**
 * Parse tool call metadata into a Moshi-style human-readable verb, compact
 * target label, and optional mini-diff or shell command preview.
 */
export function describeToolCall(tool: ToolCallBlock): DescribedToolCall {
  const rawName = cleanRawToolName(tool.toolName);
  const verb = formatToolVerb(tool.toolName);
  const trimmed = (tool.input || '').trim();

  if (!trimmed || trimmed === '{}') {
    return { verb, rawName, target: verb === rawName ? '' : rawName };
  }

  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;

    // 0. Codex apply_patch wrapped in JSON
    const patchText =
      typeof obj.patch === 'string' ? obj.patch : typeof obj.input === 'string' ? obj.input : '';
    if (patchText) {
      const preview = parseApplyPatchPreview(patchText, verb, rawName);
      if (preview) return preview;
    }

    // 1. Multi-file batched edits (e.g. agy-fast apply_edits)
    if (Array.isArray(obj.edits) && obj.edits.length > 0) {
      const firstEntry = obj.edits[0] as Record<string, unknown> | undefined;
      // Distinguish file-level edits[{ path, hunks/create }] vs single-file MultiEdit edits[{ old_string, new_string }]
      if (firstEntry && typeof firstEntry.path === 'string') {
        const files: string[] = [];
        const hunks: ToolDiffHunk[] = [];
        let totalAdded = 0;
        let totalRemoved = 0;

        for (const item of obj.edits as Array<Record<string, unknown>>) {
          const fileLabel = typeof item.path === 'string' ? shortBasename(item.path) : undefined;
          if (fileLabel && !files.includes(fileLabel)) files.push(fileLabel);

          if (typeof item.create === 'string') {
            const c = computeCompactHunk('', item.create, fileLabel);
            hunks.push(c.hunk);
            totalAdded += c.added;
          } else if (Array.isArray(item.hunks)) {
            for (const hk of item.hunks as Array<Record<string, unknown>>) {
              const oldStr = typeof hk.target === 'string' ? hk.target : '';
              const newStr = typeof hk.replacement === 'string' ? hk.replacement : '';
              const c = computeCompactHunk(oldStr, newStr, fileLabel);
              hunks.push(c.hunk);
              totalAdded += c.added;
              totalRemoved += c.removed;
            }
          }
        }

        const target = files.length > 1 ? `${files[0]} 等 ${files.length} 个文件` : files[0] || '';
        return {
          verb,
          rawName,
          target,
          diffStats:
            totalAdded > 0 || totalRemoved > 0 ? { added: totalAdded, removed: totalRemoved } : undefined,
          diffHunks: hunks.length > 0 ? hunks.slice(0, 6) : undefined,
        };
      }
    }

    // 2. Single-file edit (edit_file / Edit / MultiEdit / NotebookEdit / replace_file_content)
    const rawPath =
      (typeof obj.Path === 'string' && obj.Path) ||
      (typeof obj.path === 'string' && obj.path) ||
      (typeof obj.file_path === 'string' && obj.file_path) ||
      (typeof obj.filePath === 'string' && obj.filePath) ||
      (typeof obj.notebook_path === 'string' && obj.notebook_path) ||
      (typeof obj.TargetFile === 'string' && obj.TargetFile) ||
      '';
    const base = rawPath ? shortBasename(rawPath) : '';

    const singleOld =
      typeof obj.Target === 'string'
        ? obj.Target
        : typeof obj.old_string === 'string'
          ? obj.old_string
          : typeof obj.TargetContent === 'string'
            ? obj.TargetContent
            : undefined;
    const singleNew =
      typeof obj.Replacement === 'string'
        ? obj.Replacement
        : typeof obj.new_string === 'string'
          ? obj.new_string
          : typeof obj.ReplacementContent === 'string'
            ? obj.ReplacementContent
            : undefined;

    if (singleOld !== undefined && singleNew !== undefined) {
      const c = computeCompactHunk(singleOld, singleNew, base || undefined);
      return {
        verb,
        rawName,
        target: base || rawName,
        diffStats: c.added > 0 || c.removed > 0 ? { added: c.added, removed: c.removed } : undefined,
        diffHunks: [c.hunk],
      };
    }

    const editList = Array.isArray(obj.Edits)
      ? obj.Edits
      : Array.isArray(obj.edits)
        ? obj.edits
        : Array.isArray(obj.ReplacementChunks)
          ? obj.ReplacementChunks
          : undefined;

    if (editList && editList.length > 0) {
      const hunks: ToolDiffHunk[] = [];
      let totalAdded = 0;
      let totalRemoved = 0;
      for (const item of editList as Array<Record<string, unknown>>) {
        const o =
          typeof item.Target === 'string'
            ? item.Target
            : typeof item.old_string === 'string'
              ? item.old_string
              : typeof item.TargetContent === 'string'
                ? item.TargetContent
                : '';
        const n =
          typeof item.Replacement === 'string'
            ? item.Replacement
            : typeof item.new_string === 'string'
              ? item.new_string
              : typeof item.ReplacementContent === 'string'
                ? item.ReplacementContent
                : '';
        const c = computeCompactHunk(o, n, base || undefined);
        hunks.push(c.hunk);
        totalAdded += c.added;
        totalRemoved += c.removed;
      }
      return {
        verb,
        rawName,
        target: base || rawName,
        diffStats:
          totalAdded > 0 || totalRemoved > 0 ? { added: totalAdded, removed: totalRemoved } : undefined,
        diffHunks: hunks.slice(0, 6),
      };
    }

    // 3. File creation / write_file / Write / NotebookEdit
    const writeContent =
      typeof obj.Content === 'string'
        ? obj.Content
        : typeof obj.content === 'string'
          ? obj.content
          : typeof obj.new_source === 'string'
            ? obj.new_source
            : undefined;
    if (writeContent !== undefined && base) {
      const c = computeCompactHunk('', writeContent, base);
      return {
        verb,
        rawName,
        target: base,
        diffStats: c.added > 0 ? { added: c.added, removed: 0 } : undefined,
        diffHunks: [c.hunk],
      };
    }

    // 4. Shell commands (run_command / Bash / exec_command / run_checks)
    const cmd =
      (typeof obj.CommandLine === 'string' && obj.CommandLine) ||
      (typeof obj.command === 'string' && obj.command) ||
      (typeof obj.cmd === 'string' && obj.cmd) ||
      '';
    if (cmd.trim()) {
      return {
        verb,
        rawName,
        target: clampInline(cmd, 50),
        command: cmd.trim(),
      };
    }

    if (Array.isArray(obj.commands) && obj.commands.length > 0) {
      const cmds = (obj.commands as Array<Record<string, unknown>>)
        .map((c) => (typeof c.command === 'string' ? c.command.trim() : ''))
        .filter(Boolean);
      if (cmds.length > 0) {
        return {
          verb,
          rawName,
          target: clampInline(cmds.join(' · '), 50),
          command: cmds.join('\n'),
        };
      }
    }

    // 5. File read with optional line ranges or multi-path outlines/slices
    if (base) {
      const start =
        typeof obj.StartLine === 'number'
          ? obj.StartLine
          : typeof obj.offset === 'number'
            ? obj.offset
            : undefined;
      const end =
        typeof obj.EndLine === 'number'
          ? obj.EndLine
          : typeof obj.limit === 'number' && start !== undefined
            ? start + obj.limit
            : undefined;
      const rangeSuffix =
        start !== undefined && end !== undefined
          ? `:${start}-${end}`
          : start !== undefined
            ? `:${start}+`
            : '';
      return {
        verb,
        rawName,
        target: `${base}${rangeSuffix}`,
        cleanParams: rawPath,
      };
    }

    const multiPaths =
      (Array.isArray(obj.paths) && obj.paths) ||
      (Array.isArray(obj.outlines) && obj.outlines) ||
      (Array.isArray(obj.slices) && (obj.slices as Array<Record<string, unknown>>).map((s) => s.path)) ||
      undefined;
    if (multiPaths && multiPaths.length > 0) {
      const names = multiPaths
        .filter((p): p is string => typeof p === 'string' && Boolean(p.trim()))
        .map(shortBasename);
      if (names.length > 0) {
        const target = names.length > 1 ? `${names[0]} 等 ${names.length} 个文件` : names[0]!;
        return {
          verb,
          rawName,
          target,
          cleanParams: names.join(', '),
        };
      }
    }

    // 6. Search / batch_search / web search
    if (Array.isArray(obj.queries) && obj.queries.length > 0) {
      const patterns = (obj.queries as Array<Record<string, unknown>>)
        .map((q) => (typeof q.pattern === 'string' ? q.pattern.trim() : ''))
        .filter(Boolean);
      if (patterns.length > 0) {
        const preview =
          patterns.length > 2
            ? `${patterns.slice(0, 2).join(', ')} 等 ${patterns.length} 项`
            : patterns.join(', ');
        return {
          verb,
          rawName,
          target: clampInline(preview, 46),
          cleanParams: patterns.join('\n'),
        };
      }
    }

    const searchPick =
      (typeof obj.query === 'string' && obj.query) ||
      (typeof obj.pattern === 'string' && obj.pattern) ||
      (typeof obj.Query === 'string' && obj.Query) ||
      (typeof obj.url === 'string' && obj.url) ||
      '';
    if (searchPick.trim()) {
      return {
        verb,
        rawName,
        target: clampInline(searchPick, 46),
        cleanParams: searchPick.trim(),
      };
    }

    // 7. Plan / steps / todos / questions / subagent role
    const planList = Array.isArray(obj.steps)
      ? obj.steps
      : Array.isArray(obj.plan)
        ? obj.plan
        : Array.isArray(obj.todos)
          ? obj.todos
          : undefined;
    if (planList && planList.length > 0) {
      const stepsArr = planList as Array<Record<string, unknown>>;
      const active = stepsArr.find((s) => s.status === 'in_progress') ?? stepsArr[stepsArr.length - 1];
      const title =
        active && typeof active.title === 'string'
          ? active.title
          : active && typeof active.step === 'string'
            ? active.step
            : active && typeof active.content === 'string'
              ? active.content
              : '';
      if (title) {
        return { verb, rawName, target: clampInline(title, 46) };
      }
    }

    if (Array.isArray(obj.questions) && obj.questions.length > 0) {
      const firstQ = obj.questions[0] as Record<string, unknown> | undefined;
      const qTitle = firstQ && typeof firstQ.question === 'string' ? firstQ.question : '';
      if (qTitle.trim()) {
        return { verb, rawName, target: clampInline(qTitle, 46) };
      }
    }

    const fallbackLabel =
      (typeof obj.Role === 'string' && obj.Role) ||
      (typeof obj.description === 'string' && obj.description) ||
      (typeof obj.toolSummary === 'string' && obj.toolSummary) ||
      (typeof obj.task_name === 'string' && obj.task_name) ||
      (typeof obj.message === 'string' && obj.message) ||
      (typeof obj.chars === 'string' && obj.chars) ||
      '';
    if (fallbackLabel.trim()) {
      return {
        verb,
        rawName,
        target: clampInline(fallbackLabel, 46),
      };
    }

    // Generic key-value summary without JSON braces noise
    const compactPairs = Object.entries(obj)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${String(v)}`);
    return {
      verb,
      rawName,
      target: compactPairs[0] ? clampInline(compactPairs[0], 44) : '',
      cleanParams: compactPairs.join('\n') || undefined,
    };
  } catch {
    const patchPreview = parseApplyPatchPreview(trimmed, verb, rawName);
    if (patchPreview) return patchPreview;
    // Plain text input (e.g. raw shell line)
    return {
      verb,
      rawName,
      target: clampInline(trimmed, 46),
      cleanParams: trimmed,
    };
  }
}

/**
 * Group consecutive non-prose steps (`thinking` + `tool`) into unified Moshi-style
 * activity blocks so interleaved reasoning never splinters tool calls into dozens
 * of individual boxed widgets.
 */
export function buildTurnBlocks(steps: AssistantStep[]): TurnRenderBlock[] {
  const blocks: TurnRenderBlock[] = [];
  let pending: TurnActivityItem[] = [];
  let pendingId = '';

  const flushActivity = () => {
    if (pending.length === 0) return;
    blocks.push({ kind: 'activity', id: `act_${pendingId}`, items: pending });
    pending = [];
    pendingId = '';
  };

  for (const step of steps) {
    if (step.kind === 'thinking') {
      if (!step.text.trim()) continue;
      if (pending.length === 0) pendingId = step.id;
      pending.push({ kind: 'thinking', id: step.id, text: step.text });
    } else if (step.kind === 'tool') {
      if (pending.length === 0) pendingId = step.id;
      pending.push({ kind: 'tool', id: step.id, tool: step.tool });
    } else if (step.kind === 'note') {
      flushActivity();
      blocks.push({ kind: 'note', id: step.id, level: step.level, text: step.text });
    } else {
      flushActivity();
      if (step.text.trim()) {
        blocks.push({ kind: 'text', id: step.id, text: step.text });
      }
    }
  }

  flushActivity();
  return blocks;
}

/**
 * Summarize an activity block into a single quiet line for collapsed state.
 */
export function summarizeActivityBlock(items: TurnActivityItem[]): ActivitySummary {
  const tools = items.filter((i): i is Extract<TurnActivityItem, { kind: 'tool' }> => i.kind === 'tool');
  const thinkings = items.filter(
    (i): i is Extract<TurnActivityItem, { kind: 'thinking' }> => i.kind === 'thinking',
  );
  const hasRunning = tools.some((t) => t.tool.status === 'running');
  const hasError = tools.some((t) => t.tool.status === 'error' || Boolean(t.tool.isError));

  if (tools.length === 0) {
    return {
      headline: '思考',
      targetsPreview: '',
      toolCount: 0,
      thinkingCount: thinkings.length,
      hasRunning: false,
      hasError: false,
    };
  }

  const described = tools.map((t) => describeToolCall(t.tool));
  if (described.length === 1) {
    const single = described[0]!;
    return {
      headline: single.verb,
      targetsPreview: single.target,
      toolCount: 1,
      thinkingCount: thinkings.length,
      hasRunning,
      hasError,
      singleTool: single,
    };
  }

  const verbCounts = new Map<string, number>();
  const priorityTargets: string[] = [];
  const otherTargets: string[] = [];

  for (const d of described) {
    verbCounts.set(d.verb, (verbCounts.get(d.verb) ?? 0) + 1);
    if (!d.target) continue;
    const isWriteOrCmd = d.verb === '修改' || d.verb === '写入' || d.verb === '终端';
    const bucket = isWriteOrCmd ? priorityTargets : otherTargets;
    if (!priorityTargets.includes(d.target) && !otherTargets.includes(d.target)) {
      bucket.push(d.target);
    }
  }

  const verbParts = Array.from(verbCounts.entries()).map(([v, count]) => `${v} ${count}`);
  const headline = verbParts.slice(0, 4).join(' · ');
  const combinedTargets = [...priorityTargets, ...otherTargets].slice(0, 2);

  return {
    headline,
    targetsPreview: combinedTargets.join(', '),
    toolCount: tools.length,
    thinkingCount: thinkings.length,
    hasRunning,
    hasError,
  };
}

/**
 * Collapse consecutive completed (`status === 'done'`) tool calls (2 or more
 * in a row) into a compact summary run while keeping running or errored tools prominent.
 */
export function groupAssistantSteps(steps: AssistantStep[]): GroupedAssistantEntry[] {
  const out: GroupedAssistantEntry[] = [];
  let runTools: ToolCallBlock[] = [];
  let runFirstId = '';

  const flushRun = () => {
    if (runTools.length === 0) return;
    if (runTools.length === 1) {
      out.push({ kind: 'step', step: { kind: 'tool', id: runFirstId, tool: runTools[0]! } });
    } else {
      out.push({ kind: 'tool_run', id: `run_${runFirstId}`, tools: runTools });
    }
    runTools = [];
    runFirstId = '';
  };

  for (const step of steps) {
    if (step.kind === 'tool' && step.tool.status === 'done') {
      if (runTools.length === 0) runFirstId = step.id;
      runTools.push(step.tool);
    } else {
      flushRun();
      out.push({ kind: 'step', step });
    }
  }
  flushRun();
  return out;
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatCompactDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Format turn speed, duration, token usage, and optional USD cost into a quiet
 * tabular micro-metrics line (e.g. `gemini-4-neon · 118 tok/s · 6.2s · $0.04`).
 * Prefers `decodeTps ?? effectiveTps` and omits missing fields without clutter.
 */
export function formatUsageCompact(usage?: UsageInfo, durationMs?: number): string {
  const parts: string[] = [];
  const model = usage?.model?.trim();
  if (model) {
    parts.push(model);
  }

  const rawTps = usage?.decodeTps ?? usage?.effectiveTps;
  const hasTps = typeof rawTps === 'number' && Number.isFinite(rawTps) && rawTps > 0;
  if (hasTps) {
    const tpsStr = rawTps < 10 ? rawTps.toFixed(1) : String(Math.round(rawTps));
    parts.push(`${tpsStr} tok/s`);
  }

  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0) {
    parts.push(formatCompactDuration(durationMs));
  }

  if (!hasTps && usage && (usage.inputTokens !== undefined || usage.outputTokens !== undefined)) {
    const inp = formatCompactCount(usage.inputTokens ?? 0);
    const out = formatCompactCount(usage.outputTokens ?? 0);
    parts.push(`${inp}/${out} tok`);
  }

  if (usage?.costUsd !== undefined && Number.isFinite(usage.costUsd) && usage.costUsd > 0) {
    parts.push(usage.costUsd < 0.01 ? `$${usage.costUsd.toFixed(4)}` : `$${usage.costUsd.toFixed(2)}`);
  }

  return parts.join(' · ');
}

/**
 * Detailed hover/tooltip breakdown for turn usage & speed telemetry.
 */
export function formatUsageTooltip(usage?: UsageInfo): string {
  if (!usage) return '';
  const parts: string[] = [];
  if (usage.inputTokens !== undefined || usage.outputTokens !== undefined) {
    const inp = formatCompactCount(usage.inputTokens ?? 0);
    const out = formatCompactCount(usage.outputTokens ?? 0);
    parts.push(`${inp}/${out} tok`);
  }
  if (usage.cacheReadTokens !== undefined && usage.cacheReadTokens > 0) {
    parts.push(`cache ${formatCompactCount(usage.cacheReadTokens)}`);
  }
  if (usage.ttftMs !== undefined && Number.isFinite(usage.ttftMs) && usage.ttftMs >= 0) {
    parts.push(`TTFT ${formatCompactDuration(usage.ttftMs)}`);
  }
  if (usage.decodeTps !== undefined && Number.isFinite(usage.decodeTps) && usage.decodeTps > 0) {
    parts.push(`decode ${Math.round(usage.decodeTps)} tok/s`);
  } else if (
    usage.effectiveTps !== undefined &&
    Number.isFinite(usage.effectiveTps) &&
    usage.effectiveTps > 0
  ) {
    parts.push(`step ${Math.round(usage.effectiveTps)} tok/s`);
  }
  if (usage.costUsd !== undefined && usage.costUsd > 0) {
    parts.push(usage.costUsd < 0.01 ? `$${usage.costUsd.toFixed(4)}` : `$${usage.costUsd.toFixed(2)}`);
  }
  return parts.join(' · ');
}
