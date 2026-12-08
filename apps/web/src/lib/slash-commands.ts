export interface ModelPresetDef {
  id: string; // Exact CLI slug, e.g. 'gemini-4-neon-xhigh'
  label: string;
  tier?: string;
  description: string;
  recommended?: boolean;
}

export interface SlashCommandDef {
  command: string; // e.g. '/settings'
  label: string;
  description: string;
  category: 'settings' | 'session' | 'workflow';
  /** If true, selecting fills `<command> ` so the user can type arguments before sending. */
  takesArgs?: boolean;
  /** If true, sending to a live Herdr agent is expected to open an interactive TUI picker. */
  opensInteractiveMenu?: boolean;
  /** Direct UI action handled natively by ChatTab without needing a TUI menu. */
  directAction?: 'open_model_picker' | 'run_compact' | 'clear_chat' | 'open_permissions';
  /** Local action key for managed sessions (View A). */
  managedAction?: 'open_settings' | 'mode_plan' | 'mode_auto' | 'mode_accept_edits' | 'mode_default';
}

const AGY_MODEL_PRESETS: ModelPresetDef[] = [
  {
    id: 'gemini-4-neon-xhigh',
    label: 'Gemini 4 Neon',
    tier: 'XHigh',
    description: '旗舰超深度推理，适合复杂架构与疑难排障',
    recommended: true,
  },
  {
    id: 'gemini-4-neon-high',
    label: 'Gemini 4 Neon',
    tier: 'High',
    description: '旗舰高推理，兼顾质量与响应速度',
  },
  {
    id: 'gemini-4-hydrogen-xhigh',
    label: 'Gemini 4 Hydrogen',
    tier: 'XHigh',
    description: '高性价比深度编码与快速迭代',
  },
  {
    id: 'gemini-4-hydrogen-high',
    label: 'Gemini 4 Hydrogen',
    tier: 'High',
    description: '敏捷日常编码，速度更快',
  },
  {
    id: 'gemini-4-carbon-high',
    label: 'Gemini 4 Carbon',
    tier: 'High',
    description: '均衡通用主力模型',
  },
  {
    id: 'claude-opus-5-5-high',
    label: 'Claude Opus 5.5',
    tier: 'High',
    description: '深度工程重构与长文分析',
  },
  {
    id: 'claude-sonnet-5-5-high',
    label: 'Claude Sonnet 5.5',
    tier: 'High',
    description: '日常开发与快速代码修改',
  },
];

const CLAUDE_MODEL_PRESETS: ModelPresetDef[] = [
  {
    id: 'sonnet',
    label: 'Claude Sonnet',
    description: '日常编码主力，均衡快速',
    recommended: true,
  },
  {
    id: 'opus',
    label: 'Claude Opus',
    description: '最强深度推理与复杂架构设计',
  },
  {
    id: 'haiku',
    label: 'Claude Haiku',
    description: '极速轻量问答与简单任务',
  },
  {
    id: 'default',
    label: 'Default',
    description: '恢复 Claude Code 默认模型',
  },
];

const CODEX_MODEL_PRESETS: ModelPresetDef[] = [
  {
    id: 'gpt-5.4',
    label: 'GPT-5.4',
    description: '旗舰通用编程与推理',
    recommended: true,
  },
  {
    id: 'gpt-5.3-codex',
    label: 'GPT-5.3 Codex',
    description: '代码工程专项优化',
  },
  {
    id: 'o3',
    label: 'o3',
    description: '深度推理模型',
  },
  {
    id: 'o4-mini',
    label: 'o4-mini',
    description: '快速轻量模型',
  },
];

export function getModelPresetsForEngine(engine?: string): ModelPresetDef[] {
  const norm = (engine || '').trim().toLowerCase();
  if (norm === 'claude') return CLAUDE_MODEL_PRESETS;
  if (norm === 'codex') return CODEX_MODEL_PRESETS;
  if (norm === 'shell') return [];
  return AGY_MODEL_PRESETS;
}

const AGY_COMMANDS: SlashCommandDef[] = [
  {
    command: '/model',
    label: '切换模型',
    description: '直接点选切换当前对话模型（Gemini / Claude）',
    category: 'settings',
    directAction: 'open_model_picker',
    managedAction: 'open_settings',
  },
  {
    command: '/compact',
    label: '压缩上下文',
    description: '后台直接压缩总结当前对话上下文',
    category: 'session',
    directAction: 'run_compact',
  },
  {
    command: '/permissions',
    label: '权限规则',
    description: '弹窗直接增删 Allow / Deny 规则，免进终端',
    category: 'settings',
    directAction: 'open_permissions',
  },
  {
    command: '/settings',
    label: '设置',
    description: '打开 Agent 交互设置菜单',
    category: 'settings',
    opensInteractiveMenu: true,
    managedAction: 'open_settings',
  },
  {
    command: '/plan',
    label: '规划模式',
    description: '先制定详细步骤计划再执行',
    category: 'workflow',
    takesArgs: true,
    managedAction: 'mode_plan',
  },
  {
    command: '/clear',
    label: '清空对话',
    description: '重置上下文并立即开启新对话',
    category: 'session',
    directAction: 'clear_chat',
  },
  {
    command: '/status',
    label: '状态',
    description: '查看当前会话与运行状态',
    category: 'session',
  },
  {
    command: '/goal',
    label: '长任务模式',
    description: '持续自主推进直到目标完全达成',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/boost',
    label: '深度模式',
    description: '深度思考、多视角规划与严格校验',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/grill-me',
    label: '交互访谈',
    description: '通过问答逐步对齐需求与设计决策',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/swarm',
    label: 'Swarm 协作',
    description: '启动多 Agent 并行协作',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/teamwork',
    label: '团队协作',
    description: '组织多个自主 Agent 分工协作',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/learn',
    label: '记录经验',
    description: '将纠错或复杂配置沉淀为长期规则',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/schedule',
    label: '定时任务',
    description: '设置定时触发或单次提醒',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/browser',
    label: '浏览器模式',
    description: '网页浏览、检索与页面交互',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/mcp',
    label: 'MCP 服务',
    description: '查看或管理已挂载的 MCP 工具',
    category: 'settings',
    opensInteractiveMenu: true,
  },
  {
    command: '/help',
    label: '帮助',
    description: '查看全部可用斜杠命令',
    category: 'session',
  },
];

const CLAUDE_COMMANDS: SlashCommandDef[] = [
  {
    command: '/model',
    label: '切换模型',
    description: '直接点选切换 Sonnet / Opus / Haiku',
    category: 'settings',
    directAction: 'open_model_picker',
    managedAction: 'open_settings',
  },
  {
    command: '/compact',
    label: '压缩上下文',
    description: '后台直接压缩对话历史以节省上下文',
    category: 'session',
    directAction: 'run_compact',
  },
  {
    command: '/config',
    label: '设置',
    description: '打开 Claude Code 配置与偏好设置',
    category: 'settings',
    opensInteractiveMenu: true,
    managedAction: 'open_settings',
  },
  {
    command: '/settings',
    label: '设置',
    description: '打开会话与权限设置',
    category: 'settings',
    opensInteractiveMenu: true,
    managedAction: 'open_settings',
  },
  {
    command: '/permissions',
    label: '权限管理',
    description: '弹窗直接增删 Allow / Deny 规则，免进终端',
    category: 'settings',
    directAction: 'open_permissions',
    managedAction: 'open_settings',
  },
  {
    command: '/plan',
    label: '规划模式',
    description: '切换到只读规划模式',
    category: 'workflow',
    managedAction: 'mode_plan',
  },
  {
    command: '/clear',
    label: '清空对话',
    description: '立即开启空白新对话',
    category: 'session',
    directAction: 'clear_chat',
  },
  {
    command: '/mcp',
    label: 'MCP 服务',
    description: '查看与管理 MCP 连接状态',
    category: 'settings',
    opensInteractiveMenu: true,
  },
  {
    command: '/memory',
    label: '记忆文件',
    description: '编辑 CLAUDE.md 项目记忆',
    category: 'settings',
    opensInteractiveMenu: true,
  },
  {
    command: '/cost',
    label: '费用统计',
    description: '查看当前会话 Token 与费用',
    category: 'session',
  },
  {
    command: '/status',
    label: '状态',
    description: '查看当前模型、登录与环境状态',
    category: 'session',
  },
  {
    command: '/review',
    label: '代码审查',
    description: '审查当前工作区改动',
    category: 'workflow',
  },
  {
    command: '/resume',
    label: '恢复会话',
    description: '选择并恢复历史会话',
    category: 'session',
    opensInteractiveMenu: true,
  },
  {
    command: '/help',
    label: '帮助',
    description: '查看全部斜杠命令',
    category: 'session',
  },
];

const CODEX_COMMANDS: SlashCommandDef[] = [
  {
    command: '/model',
    label: '切换模型',
    description: '直接点选切换 GPT / Codex / o3 模型',
    category: 'settings',
    directAction: 'open_model_picker',
    managedAction: 'open_settings',
  },
  {
    command: '/compact',
    label: '压缩上下文',
    description: '后台直接压缩当前对话历史',
    category: 'session',
    directAction: 'run_compact',
  },
  {
    command: '/approvals',
    label: '审批权限',
    description: '调整命令执行与文件编辑审批策略',
    category: 'settings',
    opensInteractiveMenu: true,
    managedAction: 'open_settings',
  },
  {
    command: '/settings',
    label: '设置',
    description: '调整会话设置',
    category: 'settings',
    opensInteractiveMenu: true,
    managedAction: 'open_settings',
  },
  {
    command: '/plan',
    label: '规划模式',
    description: '进入规划模式',
    category: 'workflow',
    managedAction: 'mode_plan',
  },
  {
    command: '/new',
    label: '新对话',
    description: '清空当前上下文开始新任务',
    category: 'session',
    directAction: 'clear_chat',
  },
  {
    command: '/diff',
    label: '查看 Diff',
    description: '显示当前 Git 变更',
    category: 'session',
  },
  {
    command: '/status',
    label: '状态',
    description: '查看当前模型与会话状态',
    category: 'session',
  },
  {
    command: '/mcp',
    label: 'MCP 服务',
    description: '查看已配置的 MCP 服务',
    category: 'settings',
    opensInteractiveMenu: true,
  },
  {
    command: '/help',
    label: '帮助',
    description: '查看全部斜杠命令',
    category: 'session',
  },
];

const GENERIC_COMMANDS: SlashCommandDef[] = [
  {
    command: '/model',
    label: '切换模型',
    description: '直接点选切换当前会话模型',
    category: 'settings',
    directAction: 'open_model_picker',
    managedAction: 'open_settings',
  },
  {
    command: '/compact',
    label: '压缩上下文',
    description: '后台直接压缩当前上下文',
    category: 'session',
    directAction: 'run_compact',
  },
  {
    command: '/settings',
    label: '设置',
    description: '打开当前会话设置',
    category: 'settings',
    opensInteractiveMenu: true,
    managedAction: 'open_settings',
  },
  {
    command: '/clear',
    label: '清空对话',
    description: '清空当前对话',
    category: 'session',
    directAction: 'clear_chat',
  },
  {
    command: '/status',
    label: '状态',
    description: '查看当前状态',
    category: 'session',
  },
  {
    command: '/help',
    label: '帮助',
    description: '查看可用命令',
    category: 'session',
  },
];

const INTERACTIVE_SLASH_SET = new Set([
  '/settings',
  '/setting',
  '/config',
  '/permissions',
  '/approvals',
  '/mcp',
  '/memory',
  '/resume',
  '/theme',
  '/agents',
  '/skills',
]);

export function getSlashCommandsForEngine(engine?: string): SlashCommandDef[] {
  const norm = (engine || '').trim().toLowerCase();
  if (norm === 'claude') return CLAUDE_COMMANDS;
  if (norm === 'codex') return CODEX_COMMANDS;
  if (norm === 'agy' || norm === 'antigravity') return AGY_COMMANDS;
  if (norm === 'shell') return [];
  return GENERIC_COMMANDS;
}

const QUICK_TOOL_ALLOWLIST: Record<'agy' | 'claude' | 'codex' | 'generic', string[]> = {
  agy: ['/plan', '/boost', '/goal', '/grill-me', '/status'],
  claude: ['/plan', '/review', '/cost', '/status', '/memory'],
  codex: ['/plan', '/diff', '/status', '/mcp'],
  generic: ['/status', '/help'],
};

export function getQuickToolCommands(engine?: string): SlashCommandDef[] {
  const norm = (engine || '').trim().toLowerCase();
  if (norm === 'shell') return [];
  const bucket =
    norm === 'claude'
      ? 'claude'
      : norm === 'codex'
        ? 'codex'
        : norm === 'agy' || norm === 'antigravity'
          ? 'agy'
          : 'generic';
  const all = getSlashCommandsForEngine(engine);
  const byCmd = new Map(all.map((c) => [c.command, c]));
  return QUICK_TOOL_ALLOWLIST[bucket]
    .map((cmd) => byCmd.get(cmd))
    .filter((c): c is SlashCommandDef => Boolean(c));
}

/**
 * Extract active slash query when the composer starts with `/` and has no whitespace/newline yet.
 * Returns null if the user isn't currently typing a slash command.
 */
export function extractSlashQuery(input: string): string | null {
  if (!input.startsWith('/')) return null;
  if (/[\s\n]/.test(input)) return null;
  return input.slice(1).toLowerCase();
}

export function filterSlashCommands(engine: string | undefined, input: string): SlashCommandDef[] {
  const query = extractSlashQuery(input);
  if (query === null) return [];
  const all = getSlashCommandsForEngine(engine);
  if (!query) return all;
  const matches = all.filter(
    (item) =>
      item.command.slice(1).toLowerCase().includes(query) ||
      item.label.toLowerCase().includes(query) ||
      item.description.toLowerCase().includes(query),
  );
  return matches.sort((a, b) => {
    const aPrefix = a.command.slice(1).toLowerCase().startsWith(query) ? 0 : 1;
    const bPrefix = b.command.slice(1).toLowerCase().startsWith(query) ? 0 : 1;
    return aPrefix - bPrefix;
  });
}

export function isInteractiveSlashPrompt(text: string): boolean {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  // Only bare interactive slash commands without arguments open a TUI menu
  if (tokens.length !== 1) return false;
  return INTERACTIVE_SLASH_SET.has(tokens[0]!.toLowerCase());
}
