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
  throw new HttpError(`Unsupported permissions engine: ${String(raw ?? '')} (supported: agy, claude)`, 400);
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

function writeSettingsJsonAtomic(target: ResolvedPermissionsTarget, data: Record<string, unknown>): void {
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
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, writeTarget);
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
