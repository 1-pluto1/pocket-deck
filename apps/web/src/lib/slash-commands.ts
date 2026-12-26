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
    id: 'gemini-helium-xhigh',
    label: 'Gemini Helium',
    tier: 'XHigh',
    description: '超深度推理模型',
    recommended: true,
  },
  {
    id: 'gemini-helium-high',
    label: 'Gemini Helium',
    tier: 'High',
    description: '高推理主力模型',
  },
  {
    id: 'gemini-helium-medium',
    label: 'Gemini Helium',
    tier: 'Medium',
    description: '均衡速度与质量模型',
  },
  {
    id: 'gemini-helium-low',
    label: 'Gemini Helium',
    tier: 'Low',
    description: '轻量极速模型',
  },
  {
    id: 'gemini-4-neon-xhigh',
    label: 'Gemini 4 Neon',
    tier: 'XHigh',
    description: '旗舰超深度推理，适合复杂架构与疑难排障',
  },
  {
    id: 'gemini-4-neon-high',
    label: 'Gemini 4 Neon',
    tier: 'High',
    description: '旗舰高推理，兼顾质量与响应速度',
  },
  {
    id: 'gemini-4-neon-medium',
    label: 'Gemini 4 Neon',
    tier: 'Medium',
    description: '旗舰均衡推理',
  },
  {
    id: 'gemini-4-neon-low',
    label: 'Gemini 4 Neon',
    tier: 'Low',
    description: '旗舰轻量推理',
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
    id: 'gemini-4-hydrogen-medium',
    label: 'Gemini 4 Hydrogen',
    tier: 'Medium',
    description: '均衡快速编码',
  },
  {
    id: 'gemini-4-hydrogen-low',
    label: 'Gemini 4 Hydrogen',
    tier: 'Low',
    description: '极速轻量编码',
  },
  {
    id: 'gemini-4-carbon-high',
    label: 'Gemini 4 Carbon',
    tier: 'High',
    description: '均衡通用主力模型',
  },
  {
    id: 'gemini-4-carbon-medium',
    label: 'Gemini 4 Carbon',
    tier: 'Medium',
    description: '均衡通用模型',
  },
  {
    id: 'gemini-4-carbon-low',
    label: 'Gemini 4 Carbon',
    tier: 'Low',
    description: '轻量通用模型',
  },
  {
    id: 'claude-opus-5-5-high',
    label: 'Claude Opus 5.5',
    tier: 'High',
    description: '深度工程重构与长文分析',
  },
  {
    id: 'claude-opus-5-5-medium',
    label: 'Claude Opus 5.5',
    tier: 'Medium',
    description: '均衡深度工程分析',
  },
  {
    id: 'claude-opus-5-5-low',
    label: 'Claude Opus 5.5',
    tier: 'Low',
    description: '轻量工程分析',
  },
  {
    id: 'claude-sonnet-5-5-high',
    label: 'Claude Sonnet 5.5',
    tier: 'High',
    description: '日常开发与快速代码修改',
  },
  {
    id: 'claude-sonnet-5-5-medium',
    label: 'Claude Sonnet 5.5',
    tier: 'Medium',
    description: '均衡日常开发',
  },
  {
    id: 'claude-sonnet-5-5-low',
    label: 'Claude Sonnet 5.5',
    tier: 'Low',
    description: '轻量快速修改',
  },
  {
    id: 'gemini-pro-orchestrator-neon',
    label: 'Orchestrator',
    tier: 'Neon',
    description: 'Neon 编排模式',
  },
  {
    id: 'gemini-pro-orchestrator',
    label: 'Orchestrator',
    tier: 'Carbon',
    description: 'Carbon 编排模式',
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
    id: 'fable',
    label: 'Claude Fable',
    description: '新一代创意与长程推理模型',
  },
  {
    id: 'claude-opus-4-6',
    label: 'Claude Opus 4.6',
    description: '显式指定 Opus 4.6 版本',
  },
  {
    id: 'claude-sonnet-4-6',
    label: 'Claude Sonnet 4.6',
    description: '显式指定 Sonnet 4.6 版本',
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
    id: 'gpt-6-astra',
    label: 'GPT-6 Astra',
    description: '下一代旗舰编程与多步推理',
  },
  {
    id: 'gpt-6.1-sol',
    label: 'GPT-6.1 Sol',
    description: '高速精准工程协作模型',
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

const OPENCODE_MODEL_PRESETS: ModelPresetDef[] = [
  {
    id: 'anthropic/claude-sonnet-4-5',
    label: 'Claude Sonnet 4.5',
    description: 'Anthropic 日常编码主力（provider/model 格式）',
    recommended: true,
  },
  {
    id: 'openai/gpt-5.4',
    label: 'GPT-5.4',
    description: 'OpenAI 旗舰编码与推理',
  },
  {
    id: 'opencode/big-pickle',
    label: 'Big Pickle',
    description: 'OpenCode 内置免费模型',
  },
  {
    id: 'opencode/deepseek-v4.1-flash-free',
    label: 'DeepSeek V4.1 Flash',
    description: 'OpenCode 快速免费模型',
  },
];

const PI_MODEL_PRESETS: ModelPresetDef[] = [
  {
    id: 'anthropic/claude-sonnet-4-5',
    label: 'Claude Sonnet 4.5',
    description: '均衡快速编码（支持 :high 思考后缀）',
    recommended: true,
  },
  {
    id: 'anthropic/claude-opus-4-5',
    label: 'Claude Opus 4.5',
    description: '深度工程与复杂架构设计',
  },
  {
    id: 'openai/gpt-5.4',
    label: 'GPT-5.4',
    description: 'OpenAI 通用推理与代码修改',
  },
  {
    id: 'google/gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    description: '长上下文代码库分析',
  },
];

const OMP_MODEL_PRESETS: ModelPresetDef[] = [
  {
    id: 'anthropic/claude-sonnet-4-5',
    label: 'Claude Sonnet 4.5',
    description: 'Oh My Pi 默认主力编码模型',
    recommended: true,
  },
  {
    id: 'openai/gpt-5.3-codex',
    label: 'GPT-5.3 Codex',
    description: '代码工程专项模型',
  },
  {
    id: 'anthropic/claude-opus-4-5',
    label: 'Claude Opus 4.5',
    description: '复杂任务与长程规划',
  },
];

const ZCODE_MODEL_PRESETS: ModelPresetDef[] = [
  {
    id: 'glm-5',
    label: 'GLM-5',
    description: 'ZCode 旗舰编码与推理模型',
    recommended: true,
  },
  {
    id: 'glm-4.7',
    label: 'GLM-4.7',
    description: '高速日常开发与对话',
  },
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    description: '深度编码与架构分析',
  },
  {
    id: 'deepseek-flash',
    label: 'DeepSeek Flash',
    description: '轻量高响应模型',
  },
];

export function getModelPresetsForEngine(engine?: string): ModelPresetDef[] {
  const norm = (engine || '').trim().toLowerCase();
  if (norm === 'claude') return CLAUDE_MODEL_PRESETS;
  if (norm === 'codex') return CODEX_MODEL_PRESETS;
  if (norm === 'opencode') return OPENCODE_MODEL_PRESETS;
  if (norm === 'pi') return PI_MODEL_PRESETS;
  if (norm === 'omp' || norm === 'oh-my-pi') return OMP_MODEL_PRESETS;
  if (norm === 'zcode') return ZCODE_MODEL_PRESETS;
  if (norm === 'agy' || norm === 'antigravity' || norm === 'antigravity_cli') return AGY_MODEL_PRESETS;
  return [];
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
    description: '直接点选切换 Sonnet / Opus / Haiku / Fable',
    category: 'settings',
    directAction: 'open_model_picker',
    managedAction: 'open_settings',
  },
  {
    command: '/effort',
    label: '推理强度',
    description: '调整思考预算（low / medium / high / max）',
    category: 'settings',
    takesArgs: true,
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
    command: '/fast',
    label: '极速模式',
    description: '切换快速输出模式',
    category: 'settings',
  },
  {
    command: '/context',
    label: '上下文占用',
    description: '查看当前上下文窗口分布与占用',
    category: 'session',
  },
  {
    command: '/cost',
    label: '费用统计',
    description: '查看当前会话 Token 与费用',
    category: 'session',
  },
  {
    command: '/mcp',
    label: 'MCP 服务',
    description: '查看与管理 MCP 连接状态',
    category: 'settings',
    opensInteractiveMenu: true,
  },
  {
    command: '/agents',
    label: '子代理',
    description: '查看或管理自定义子代理配置',
    category: 'workflow',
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
    command: '/status',
    label: '状态',
    description: '查看当前模型、登录与环境状态',
    category: 'session',
  },
  {
    command: '/diff',
    label: '查看 Diff',
    description: '查看当前工作区变更差异',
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
    command: '/fork',
    label: '分叉会话',
    description: '从当前节点分叉出独立会话',
    category: 'workflow',
    opensInteractiveMenu: true,
  },
  {
    command: '/doctor',
    label: '环境诊断',
    description: '检查安装、认证与运行时健康状态',
    category: 'session',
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
    command: '/permissions',
    label: '权限规则',
    description: '弹窗直接管理 ~/.codex/rules/default.rules',
    category: 'settings',
    directAction: 'open_permissions',
    managedAction: 'open_settings',
  },
  {
    command: '/approvals',
    label: '审批策略',
    description: '在终端交互菜单切换命令与文件审批策略',
    category: 'settings',
    opensInteractiveMenu: true,
    managedAction: 'open_settings',
  },
  {
    command: '/review',
    label: '代码审查',
    description: '审查当前工作区改动',
    category: 'workflow',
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
    command: '/fast',
    label: '极速模式',
    description: '切换 Fast 输出加速档位',
    category: 'settings',
  },
  {
    command: '/new',
    label: '新对话',
    description: '清空当前上下文开始新任务',
    category: 'session',
    directAction: 'clear_chat',
  },
  {
    command: '/resume',
    label: '恢复会话',
    description: '选择并恢复历史 Codex 会话',
    category: 'session',
    opensInteractiveMenu: true,
  },
  {
    command: '/fork',
    label: '分叉会话',
    description: '从当前节点创建分支会话',
    category: 'workflow',
    opensInteractiveMenu: true,
  },
  {
    command: '/agent',
    label: '切换代理',
    description: '查看或切换协作中的子代理线程',
    category: 'workflow',
    opensInteractiveMenu: true,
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

const OPENCODE_COMMANDS: SlashCommandDef[] = [
  {
    command: '/model',
    label: '切换模型',
    description: '切换 provider/model 模型配置',
    category: 'settings',
    directAction: 'open_model_picker',
    managedAction: 'open_settings',
  },
  {
    command: '/compact',
    label: '压缩上下文',
    description: '总结并压缩当前会话上下文',
    category: 'session',
    directAction: 'run_compact',
  },
  {
    command: '/new',
    label: '新对话',
    description: '开启新的 OpenCode 会话',
    category: 'session',
    directAction: 'clear_chat',
  },
  {
    command: '/sessions',
    label: '会话列表',
    description: '打开 OpenCode 历史会话选择器',
    category: 'session',
    opensInteractiveMenu: true,
  },
  {
    command: '/undo',
    label: '撤销上步',
    description: '回滚上一轮改动与消息',
    category: 'workflow',
  },
  {
    command: '/redo',
    label: '重做',
    description: '恢复已撤销的步骤',
    category: 'workflow',
  },
  {
    command: '/status',
    label: '状态',
    description: '查看模型、MCP 与服务连接状态',
    category: 'session',
  },
  {
    command: '/help',
    label: '帮助',
    description: '查看 OpenCode 斜杠命令',
    category: 'session',
  },
];

const PI_OR_OMP_COMMANDS: SlashCommandDef[] = [
  {
    command: '/model',
    label: '切换模型',
    description: '选择或输入 provider/model 模型',
    category: 'settings',
    directAction: 'open_model_picker',
    managedAction: 'open_settings',
  },
  {
    command: '/thinking',
    label: '思考强度',
    description: '设置推理强度（off / low / medium / high）',
    category: 'settings',
    takesArgs: true,
  },
  {
    command: '/compact',
    label: '压缩上下文',
    description: '压缩当前对话历史并保留关键事实',
    category: 'session',
    directAction: 'run_compact',
  },
  {
    command: '/new',
    label: '新对话',
    description: '立即开启空白新会话',
    category: 'session',
    directAction: 'clear_chat',
  },
  {
    command: '/resume',
    label: '恢复会话',
    description: '选择历史 JSONL 会话继续',
    category: 'session',
    opensInteractiveMenu: true,
  },
  {
    command: '/tree',
    label: '会话分支树',
    description: '浏览和切换会话树节点',
    category: 'workflow',
    opensInteractiveMenu: true,
  },
  {
    command: '/fork',
    label: '分支会话',
    description: '从当前节点分叉出新会话',
    category: 'workflow',
    opensInteractiveMenu: true,
  },
  {
    command: '/settings',
    label: '设置',
    description: '打开交互设置菜单',
    category: 'settings',
    opensInteractiveMenu: true,
    managedAction: 'open_settings',
  },
  {
    command: '/mcp',
    label: 'MCP 服务',
    description: '管理已连接的 MCP 服务',
    category: 'settings',
    opensInteractiveMenu: true,
  },
  {
    command: '/reload',
    label: '热重载',
    description: '重新加载扩展、Skills 与配置',
    category: 'session',
  },
  {
    command: '/session',
    label: '会话信息',
    description: '查看当前会话统计与 Token 消耗',
    category: 'session',
  },
  {
    command: '/help',
    label: '帮助',
    description: '查看可用命令',
    category: 'session',
  },
];

const ZCODE_COMMANDS: SlashCommandDef[] = [
  {
    command: '/model',
    label: '切换模型',
    description: '切换当前 ZCode 会话模型',
    category: 'settings',
    directAction: 'open_model_picker',
    managedAction: 'open_settings',
  },
  {
    command: '/mode',
    label: '权限模式',
    description: '切换 build / edit / plan / yolo / guarded',
    category: 'settings',
    takesArgs: true,
  },
  {
    command: '/compact',
    label: '压缩上下文',
    description: '压缩历史对话以节省上下文',
    category: 'session',
    directAction: 'run_compact',
  },
  {
    command: '/new',
    label: '新对话',
    description: '立即开启新的 ZCode 会话',
    category: 'session',
    directAction: 'clear_chat',
  },
  {
    command: '/resume',
    label: '恢复会话',
    description: '按 sessionId 恢复历史会话',
    category: 'session',
    takesArgs: true,
    opensInteractiveMenu: true,
  },
  {
    command: '/fork',
    label: '从检查点分叉',
    description: '从工作区检查点分叉出新会话',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/rewind',
    label: '回退检查点',
    description: '查看或恢复到之前的工作区检查点',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/expert',
    label: '专家模式',
    description: '启动或管理 Expert 工作流',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/dwf',
    label: '动态工作流',
    description: '列出、恢复或取消动态工作流',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/goal',
    label: '会话目标',
    description: '查看或设定当前会话目标',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/mcp',
    label: 'MCP 服务',
    description: '查看或连接 MCP 服务',
    category: 'settings',
    takesArgs: true,
  },
  {
    command: '/skill',
    label: '技能列表',
    description: '列出或指定加载 Skill',
    category: 'workflow',
    takesArgs: true,
  },
  {
    command: '/help',
    label: '帮助',
    description: '查看 ZCode 全部命令',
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
  '/sessions',
  '/tree',
  '/fork',
  '/mode',
  '/thinking',
  '/effort',
  '/theme',
  '/agent',
  '/agents',
  '/skills',
]);

export function getSlashCommandsForEngine(engine?: string): SlashCommandDef[] {
  const norm = (engine || '').trim().toLowerCase();
  if (norm === 'claude') return CLAUDE_COMMANDS;
  if (norm === 'codex') return CODEX_COMMANDS;
  if (norm === 'opencode') return OPENCODE_COMMANDS;
  if (norm === 'pi' || norm === 'omp' || norm === 'oh-my-pi') return PI_OR_OMP_COMMANDS;
  if (norm === 'zcode') return ZCODE_COMMANDS;
  if (norm === 'agy' || norm === 'antigravity' || norm === 'antigravity_cli') return AGY_COMMANDS;
  if (norm === 'shell') return [];
  return GENERIC_COMMANDS;
}

const QUICK_TOOL_ALLOWLIST: Record<
  'agy' | 'claude' | 'codex' | 'opencode' | 'pi' | 'zcode' | 'generic',
  string[]
> = {
  agy: ['/plan', '/boost', '/goal', '/grill-me', '/status'],
  claude: ['/plan', '/effort', '/review', '/context', '/cost', '/status', '/memory'],
  codex: ['/plan', '/review', '/diff', '/resume', '/status', '/mcp', '/fast'],
  opencode: ['/sessions', '/undo', '/redo', '/status'],
  pi: ['/thinking', '/tree', '/fork', '/session', '/reload'],
  zcode: ['/mode', '/expert', '/rewind', '/goal', '/skill'],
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
        : norm === 'opencode'
          ? 'opencode'
          : norm === 'pi' || norm === 'omp' || norm === 'oh-my-pi'
            ? 'pi'
            : norm === 'zcode'
              ? 'zcode'
              : norm === 'agy' || norm === 'antigravity' || norm === 'antigravity_cli'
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
