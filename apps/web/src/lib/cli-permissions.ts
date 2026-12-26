import type { CliPermissionEngine, CliPermissionKind } from '@pocket-deck/shared';

export function resolvePermissionEngine(engine?: string): CliPermissionEngine | null {
  const norm = (engine || '').trim().toLowerCase();
  if (norm === 'agy' || norm === 'antigravity' || norm === 'antigravity_cli') return 'agy';
  if (norm === 'claude') return 'claude';
  if (norm === 'codex') return 'codex';
  return null;
}

export interface PermissionPresetChip {
  rule: string;
  label: string;
}

const AGY_ALLOW_PRESETS: PermissionPresetChip[] = [
  { rule: 'command(pnpm test)', label: 'pnpm test' },
  { rule: 'command(pytest)', label: 'pytest' },
  { rule: 'command(git status)', label: 'git status' },
  { rule: 'command(git diff)', label: 'git diff' },
  { rule: 'command(make)', label: 'make' },
];

const AGY_DENY_PRESETS: PermissionPresetChip[] = [
  { rule: 'command(rm -rf)', label: 'rm -rf' },
  { rule: 'command(sudo)', label: 'sudo' },
  { rule: 'command(git reset --hard)', label: 'git reset --hard' },
  { rule: 'command(git push --force)', label: 'git push --force' },
];

const CLAUDE_ALLOW_PRESETS: PermissionPresetChip[] = [
  { rule: 'Bash(pnpm test*)', label: 'pnpm test' },
  { rule: 'Bash(pytest*)', label: 'pytest' },
  { rule: 'Bash(git status)', label: 'git status' },
  { rule: 'Bash(git diff*)', label: 'git diff' },
  { rule: 'Read', label: 'Read' },
  { rule: 'Edit', label: 'Edit' },
  { rule: 'Write', label: 'Write' },
  { rule: 'Glob', label: 'Glob' },
  { rule: 'Grep', label: 'Grep' },
];

const CLAUDE_DENY_PRESETS: PermissionPresetChip[] = [
  { rule: 'Bash(rm -rf*)', label: 'rm -rf' },
  { rule: 'Bash(sudo*)', label: 'sudo' },
  { rule: 'Bash(git reset --hard*)', label: 'git reset --hard' },
  { rule: 'Bash(git push --force*)', label: 'git push --force' },
];

const CODEX_ALLOW_PRESETS: PermissionPresetChip[] = [
  { rule: 'git status', label: 'git status' },
  { rule: 'git diff', label: 'git diff' },
  { rule: 'pnpm test', label: 'pnpm test' },
  { rule: 'pytest', label: 'pytest' },
  { rule: 'curl', label: 'curl' },
  { rule: 'git log', label: 'git log' },
  { rule: 'make', label: 'make' },
];

const CODEX_DENY_PRESETS: PermissionPresetChip[] = [
  { rule: 'rm -rf', label: 'rm -rf' },
  { rule: 'sudo', label: 'sudo' },
  { rule: 'git reset --hard', label: 'git reset --hard' },
  { rule: 'git push --force', label: 'git push --force' },
];

export function getPermissionPresets(
  engine: CliPermissionEngine,
  kind: CliPermissionKind,
): PermissionPresetChip[] {
  if (engine === 'agy') {
    return kind === 'allow' ? AGY_ALLOW_PRESETS : AGY_DENY_PRESETS;
  }
  if (engine === 'codex') {
    return kind === 'allow' ? CODEX_ALLOW_PRESETS : CODEX_DENY_PRESETS;
  }
  return kind === 'allow' ? CLAUDE_ALLOW_PRESETS : CLAUDE_DENY_PRESETS;
}

/**
 * When typing a bare command like `pytest` on a mobile keyboard without parentheses,
 * suggest the native rule syntax (`command(pytest)` for AGY, `Bash(pytest*)` for Claude).
 */
export function buildWrappedCommandSuggestion(engine: CliPermissionEngine, rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.includes('(') || trimmed.includes(')')) return null;
  if (engine === 'codex') {
    return null;
  }
  if (engine === 'agy') {
    return `command(${trimmed})`;
  }
  if (
    /^(?:Read|Edit|Write|Glob|Grep|WebFetch|WebSearch|NotebookEdit|TodoWrite|Task|Agent|Bash|Skill)$/i.test(
      trimmed,
    )
  ) {
    return null;
  }
  return `Bash(${trimmed})`;
}
