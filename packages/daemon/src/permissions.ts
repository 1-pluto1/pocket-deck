import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CliPermissionEngine,
  CliPermissionKind,
  CliPermissionScope,
  CliPermissionsResponse,
} from '@pocket-deck/shared';
import { isPathWithinRoot } from './config.js';
import { resolveWorkspaceCwd } from './files.js';
import { HttpError } from './server/http-utils.js';

const MAX_RULE_LEN = 240;

export function parseCliPermissionEngine(raw: unknown): CliPermissionEngine {
  const norm = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (norm === 'agy' || norm === 'antigravity') return 'agy';
  if (norm === 'claude') return 'claude';
  if (norm === 'codex') return 'codex';
  throw new HttpError(
    `Unsupported permissions engine: ${String(raw ?? '')} (supported: agy, claude, codex)`,
    400,
  );
}

export function parseCliPermissionScope(raw: unknown, engine: CliPermissionEngine): CliPermissionScope {
  if (engine === 'agy') return 'global';
  const norm = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (norm === 'project') return 'project';
  return 'global';
}

export function parseCliPermissionKind(raw: unknown): CliPermissionKind {
  const norm = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (norm === 'allow' || norm === 'deny') return norm;
  throw new HttpError(`Invalid permission kind: ${String(raw ?? '')} (expected allow or deny)`, 400);
}

export function validatePermissionRule(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new HttpError('Permission rule must be a string', 400);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new HttpError('Permission rule cannot be empty', 400);
  }
  if (trimmed.length > MAX_RULE_LEN) {
    throw new HttpError(`Permission rule exceeds ${MAX_RULE_LEN} characters`, 400);
  }
  // Reject NUL bytes, newlines, and ASCII control chars
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new HttpError('Permission rule contains invalid control characters', 400);
  }
  return trimmed;
}

interface ResolvedPermissionsTarget {
  engine: CliPermissionEngine;
  scope: CliPermissionScope;
  absPath: string;
  displayPath: string;
  confinementRoot?: string;
}

function resolvePermissionsTarget(options: {
  engine: CliPermissionEngine;
  scope: CliPermissionScope;
  cwd?: string;
  allowedRoot: string;
  homeDir: string;
}): ResolvedPermissionsTarget {
  if (options.engine === 'agy') {
    return {
      engine: 'agy',
      scope: 'global',
      absPath: path.join(options.homeDir, '.gemini', 'antigravity-cli', 'settings.json'),
      displayPath: '~/.gemini/antigravity-cli/settings.json',
    };
  }

  if (options.engine === 'codex') {
    if (options.scope === 'project') {
      if (!options.cwd?.trim()) {
        throw new HttpError('cwd is required for project-scoped Codex permissions', 400);
      }
      const resolvedCwd = resolveWorkspaceCwd(options.cwd, options.allowedRoot);
      const absPath = path.join(resolvedCwd, '.codex', 'rules', 'default.rules');
      if (!isPathWithinRoot(absPath, options.allowedRoot)) {
        throw new HttpError('Project permissions path escapes allowed root', 403);
      }
      return {
        engine: 'codex',
        scope: 'project',
        absPath,
        displayPath: '.codex/rules/default.rules',
        confinementRoot: options.allowedRoot,
      };
    }
    return {
      engine: 'codex',
      scope: 'global',
      absPath: path.join(options.homeDir, '.codex', 'rules', 'default.rules'),
      displayPath: '~/.codex/rules/default.rules',
    };
  }

  if (options.scope === 'project') {
    if (!options.cwd?.trim()) {
      throw new HttpError('cwd is required for project-scoped Claude permissions', 400);
    }
    const resolvedCwd = resolveWorkspaceCwd(options.cwd, options.allowedRoot);
    const absPath = path.join(resolvedCwd, '.claude', 'settings.local.json');
    if (!isPathWithinRoot(absPath, options.allowedRoot)) {
      throw new HttpError('Project permissions path escapes allowed root', 403);
    }
    return {
      engine: 'claude',
      scope: 'project',
      absPath,
      displayPath: '.claude/settings.local.json',
      confinementRoot: options.allowedRoot,
    };
  }

  return {
    engine: 'claude',
    scope: 'global',
    absPath: path.join(options.homeDir, '.claude', 'settings.json'),
    displayPath: '~/.claude/settings.json',
  };
}

function readSettingsJson(absPath: string): { exists: boolean; data: Record<string, unknown> } {
  if (!fs.existsSync(absPath)) {
    return { exists: false, data: {} };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(absPath, 'utf8');
  } catch (err) {
    throw new HttpError(`Failed to read settings file: ${(err as Error).message}`, 500);
  }
  if (!raw.trim()) {
    return { exists: true, data: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError('Existing settings.json contains invalid JSON; refusing to overwrite', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError('Existing settings.json root must be a JSON object', 400);
  }
  return { exists: true, data: parsed as Record<string, unknown> };
}

function normalizeRuleArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function writeTextFileAtomic(target: ResolvedPermissionsTarget, content: string): void {
  const parentDir = path.dirname(target.absPath);
  if (target.confinementRoot && !isPathWithinRoot(parentDir, target.confinementRoot)) {
    throw new HttpError('Project permissions directory escapes allowed root', 403);
  }
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });

  let writeTarget = target.absPath;
  if (fs.existsSync(target.absPath)) {
    const lstat = fs.lstatSync(target.absPath);
    if (lstat.isSymbolicLink()) {
      const resolved = fs.realpathSync(target.absPath);
      if (target.confinementRoot && !isPathWithinRoot(resolved, target.confinementRoot)) {
        throw new HttpError('Permissions symlink target escapes allowed root', 403);
      }
      writeTarget = resolved;
    } else if (!lstat.isFile()) {
      throw new HttpError('Permissions target path is not a regular file', 400);
    }
  }

  const tmp = `${writeTarget}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, writeTarget);
}

function writeSettingsJsonAtomic(target: ResolvedPermissionsTarget, data: Record<string, unknown>): void {
  writeTextFileAtomic(target, `${JSON.stringify(data, null, 2)}\n`);
}

function readQuotedToken(text: string, start: number): { value: string; end: number } | null {
  const quote = text[start];
  if (quote !== '"' && quote !== "'") return null;
  let value = '';
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '\\' && i + 1 < text.length) {
      i += 1;
      const esc = text[i]!;
      value += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc;
      continue;
    }
    if (ch === quote) {
      return { value, end: i + 1 };
    }
    value += ch;
  }
  return null;
}

function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depthParen = 0;
  let depthBracket = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      const q = readQuotedToken(text, i);
      if (!q) return [];
      i = q.end - 1;
      continue;
    }
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen -= 1;
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket -= 1;
    else if (ch === sep && depthParen === 0 && depthBracket === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function parseStarlarkStringList(raw: string): string[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  const parts = splitTopLevel(inner, ',');
  const out: string[] = [];
  for (const part of parts) {
    const item = part.trim();
    if (!item) continue;
    const q = readQuotedToken(item, 0);
    if (!q || q.end !== item.length) return null;
    if (q.value.length > 0) out.push(q.value);
  }
  return out;
}

function parseCodexPrefixRuleLine(line: string): { kind: CliPermissionKind; label: string } | null {
  const startMatch = /^\s*prefix_rule\s*\(/.exec(line);
  if (!startMatch) return null;
  const openIdx = startMatch[0].length - 1;
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"' || ch === "'") {
      const q = readQuotedToken(line, i);
      if (!q) return null;
      i = q.end - 1;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx < 0) return null;
  const trailing = line.slice(closeIdx + 1).trim();
  if (trailing && !trailing.startsWith('#')) return null;

  const args = splitTopLevel(line.slice(openIdx + 1, closeIdx), ',');
  let tokens: string[] | null = null;
  let decision: string | null = null;

  for (const arg of args) {
    const trimmed = arg.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) return null;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key === 'pattern') {
      tokens = parseStarlarkStringList(val);
    } else if (key === 'decision') {
      const q = readQuotedToken(val, 0);
      if (q && q.end === val.length) {
        decision = q.value;
      }
    }
    // Optional Starlark kwargs (justification, match, not_match, etc.) are preserved verbatim.
  }

  if (!tokens || tokens.length === 0) return null;
  if (decision !== 'allow' && decision !== 'forbidden') return null;

  return {
    kind: decision === 'forbidden' ? 'deny' : 'allow',
    label: formatCodexRuleLabel(tokens),
  };
}

function tokenizeCodexCommand(rule: string): string[] {
  const trimmed = rule.trim();
  if (/^prefix_rule\s*\(/.test(trimmed)) {
    const openIdx = trimmed.indexOf('(');
    const closeIdx = trimmed.lastIndexOf(')');
    if (closeIdx > openIdx) {
      for (const arg of splitTopLevel(trimmed.slice(openIdx + 1, closeIdx), ',')) {
        const t = arg.trim();
        const eq = t.indexOf('=');
        if (eq > 0 && t.slice(0, eq).trim() === 'pattern') {
          const parsed = parseStarlarkStringList(t.slice(eq + 1));
          if (parsed) return parsed;
        }
      }
    }
  }
  const tokens: string[] = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(trimmed)) !== null) {
    const tok = m[1] !== undefined ? m[1].replace(/\\"/g, '"') : (m[2] ?? m[3]!);
    if (tok) tokens.push(tok);
  }
  return tokens;
}

function formatCodexRuleLabel(tokens: string[]): string {
  return tokens.map((t) => (/\s|"/.test(t) ? JSON.stringify(t) : t)).join(' ');
}

function parseCodexRulesText(raw: string): {
  lines: string[];
  entries: Array<{ lineIdx: number; kind: CliPermissionKind; label: string }>;
} {
  const lines = raw ? raw.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const entries: Array<{ lineIdx: number; kind: CliPermissionKind; label: string }> = [];

  for (let i = 0; i < lines.length; i += 1) {
    const parsed = parseCodexPrefixRuleLine(lines[i]!);
    if (parsed) {
      entries.push({ lineIdx: i, ...parsed });
    }
  }
  return { lines, entries };
}

function readCodexPermissions(target: ResolvedPermissionsTarget): CliPermissionsResponse {
  const exists = fs.existsSync(target.absPath);
  const raw = exists ? fs.readFileSync(target.absPath, 'utf8') : '';
  const { entries } = parseCodexRulesText(raw);
  const allow: string[] = [];
  const deny: string[] = [];
  for (const e of entries) {
    const list = e.kind === 'allow' ? allow : deny;
    if (!list.includes(e.label)) list.push(e.label);
  }
  return {
    engine: 'codex',
    scope: target.scope,
    supported: true,
    filePath: target.displayPath,
    exists,
    allow,
    deny,
  };
}

function mutateCodexPermissions(options: {
  action: 'add' | 'remove';
  kind: CliPermissionKind;
  rule: string;
  target: ResolvedPermissionsTarget;
}): CliPermissionsResponse & { changed: boolean } {
  const { action, kind, rule, target } = options;
  const tokens = tokenizeCodexCommand(rule);
  if (tokens.length === 0) {
    throw new HttpError('Permission rule cannot be empty', 400);
  }
  const normalizedLabel = formatCodexRuleLabel(tokens);
  const exists = fs.existsSync(target.absPath);
  const raw = exists ? fs.readFileSync(target.absPath, 'utf8') : '';
  const parsed = parseCodexRulesText(raw);

  let changed = false;
  let nextLines = [...parsed.lines];

  if (action === 'add') {
    const alreadyExists = parsed.entries.some((e) => e.kind === kind && e.label === normalizedLabel);
    if (!alreadyExists) {
      const decision = kind === 'deny' ? 'forbidden' : 'allow';
      nextLines.push(`prefix_rule(pattern=${JSON.stringify(tokens)}, decision="${decision}")`);
      changed = true;
    }
  } else {
    const removeIndices = new Set(
      parsed.entries.filter((e) => e.kind === kind && e.label === normalizedLabel).map((e) => e.lineIdx),
    );
    if (removeIndices.size > 0) {
      nextLines = nextLines.filter((_, idx) => !removeIndices.has(idx));
      changed = true;
    }
  }

  if (changed) {
    const content = nextLines.length > 0 ? `${nextLines.join('\n')}\n` : '';
    writeTextFileAtomic(target, content);
    return { ...readCodexPermissions(target), exists: true, changed: true };
  }

  return { ...readCodexPermissions(target), changed: false };
}

function buildResponse(
  target: ResolvedPermissionsTarget,
  exists: boolean,
  data: Record<string, unknown>,
): CliPermissionsResponse {
  const permsObj =
    data.permissions && typeof data.permissions === 'object' && !Array.isArray(data.permissions)
      ? (data.permissions as Record<string, unknown>)
      : {};
  const allow = normalizeRuleArray(permsObj.allow);
  const deny = normalizeRuleArray(permsObj.deny);
  const toolPermission =
    typeof data.toolPermission === 'string' && data.toolPermission.trim()
      ? data.toolPermission.trim()
      : undefined;

  return {
    engine: target.engine,
    scope: target.scope,
    supported: true,
    filePath: target.displayPath,
    exists,
    allow,
    deny,
    ...(toolPermission ? { toolPermission } : {}),
  };
}

export function readCliPermissions(options: {
  engine: unknown;
  scope?: unknown;
  cwd?: string;
  allowedRoot: string;
  homeDir?: string;
}): CliPermissionsResponse {
  const engine = parseCliPermissionEngine(options.engine);
  const scope = parseCliPermissionScope(options.scope, engine);
  const target = resolvePermissionsTarget({
    engine,
    scope,
    cwd: options.cwd,
    allowedRoot: options.allowedRoot,
    homeDir: options.homeDir ?? os.homedir(),
  });
  if (engine === 'codex') {
    return readCodexPermissions(target);
  }
  const { exists, data } = readSettingsJson(target.absPath);
  return buildResponse(target, exists, data);
}

export function mutateCliPermissionRule(options: {
  action: 'add' | 'remove';
  engine: unknown;
  scope?: unknown;
  cwd?: string;
  kind: unknown;
  rule: unknown;
  allowedRoot: string;
  homeDir?: string;
}): CliPermissionsResponse & { changed: boolean } {
  const engine = parseCliPermissionEngine(options.engine);
  const scope = parseCliPermissionScope(options.scope, engine);
  const kind = parseCliPermissionKind(options.kind);
  const rule = validatePermissionRule(options.rule);
  const target = resolvePermissionsTarget({
    engine,
    scope,
    cwd: options.cwd,
    allowedRoot: options.allowedRoot,
    homeDir: options.homeDir ?? os.homedir(),
  });

  if (engine === 'codex') {
    return mutateCodexPermissions({ action: options.action, kind, rule, target });
  }

  const { exists, data } = readSettingsJson(target.absPath);
  const existingPerms =
    data.permissions && typeof data.permissions === 'object' && !Array.isArray(data.permissions)
      ? { ...(data.permissions as Record<string, unknown>) }
      : {};

  const currentList = normalizeRuleArray(existingPerms[kind]);
  let nextList = currentList;
  let changed = false;

  if (options.action === 'add') {
    if (!currentList.includes(rule)) {
      nextList = [...currentList, rule];
      changed = true;
    }
  } else {
    const filtered = currentList.filter((item) => item !== rule);
    if (filtered.length !== currentList.length) {
      nextList = filtered;
      changed = true;
    }
  }

  if (changed) {
    existingPerms[kind] = nextList;
    const nextData: Record<string, unknown> = {
      ...data,
      permissions: existingPerms,
    };
    writeSettingsJsonAtomic(target, nextData);
    return { ...buildResponse(target, true, nextData), changed: true };
  }

  return { ...buildResponse(target, exists, data), changed: false };
}
