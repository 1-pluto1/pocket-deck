import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NotifyConfig, Snippet, UsageConfig } from '@pocket-deck/shared';

export interface DaemonConfig {
  host: string;
  port: number;
  nodeName?: string;
  authToken: string;
  defaultCwd: string;
  allowedRoot: string;
  dataDir: string;
  notify: NotifyConfig;
  usage: UsageConfig;
  snippets: Snippet[];
}

export const DEFAULT_SNIPPETS: Snippet[] = [
  {
    id: 'git-status',
    name: 'Git Status',
    command: 'git status -sb && git log -n 5 --oneline',
    category: 'Git',
    description: 'Check working tree and recent commits',
  },
  {
    id: 'sys-resources',
    name: 'CPU & Memory',
    command: 'uptime && free -h && df -h .',
    category: 'System',
    description: 'Quick load, memory, and disk overview',
  },
  {
    id: 'tmux-list',
    name: 'Tmux Sessions',
    command: 'tmux ls 2>&1 || echo "No active tmux sessions"',
    category: 'Terminal',
    description: 'List active tmux sessions',
  },
  {
    id: 'gpu-status',
    name: 'GPU Status',
    command: 'if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi; elif grep -qiE "^Host[[:space:]]+(.*[[:space:]])?gpu([[:space:]]|$)" ~/.ssh/config 2>/dev/null; then ssh -o BatchMode=yes -o ConnectTimeout=5 gpu nvidia-smi; else echo "No local NVIDIA GPU and no Host gpu in ~/.ssh/config"; fi',
    category: 'Compute',
    description: 'Inspect local NVIDIA GPUs, or auto-fallback to ssh gpu',
  },
  {
    id: 'tailscale-peers',
    name: 'Tailscale Status',
    command: 'tailscale status 2>&1 || echo "Tailscale unavailable"',
    category: 'Network',
    description: 'Check Tailscale mesh peers',
  },
];

export const DEFAULT_NOTIFY: NotifyConfig = {
  ntfyUrl: 'https://ntfy.sh',
  ntfyTopic: '',
  ntfyToken: '',
  webhookUrl: '',
  serverChanKey: '',
  actionBaseUrl: '',
  notifyOnComplete: true,
  notifyOnBlocked: true,
  notifyOnError: true,
};

export const DEFAULT_USAGE: UsageConfig = {
  feedUrl: '',
};

export function getConfigDir(): string {
  return process.env.POCKET_DECK_CONFIG_DIR || path.join(os.homedir(), '.config', 'pocket-deck');
}

export function getDataDir(): string {
  return process.env.POCKET_DECK_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'pocket-deck');
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), 'config.json');
}

function ensureDir(dir: string, mode = 0o700): void {
  fs.mkdirSync(dir, { recursive: true, mode });
}

export function generateAuthToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function loadConfig(
  overrides?: Partial<Pick<DaemonConfig, 'host' | 'port' | 'nodeName' | 'defaultCwd' | 'allowedRoot' | 'authToken' | 'dataDir'>>,
): DaemonConfig {
  const configDir = getConfigDir();
  const configPath = getConfigPath();
  ensureDir(configDir);

  let saved: Partial<DaemonConfig> = {};
  let needsSave = false;

  if (fs.existsSync(configPath)) {
    try {
      saved = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<DaemonConfig>;
    } catch {
      saved = {};
      needsSave = true;
    }
  } else {
    needsSave = true;
  }

  const authToken =
    overrides?.authToken ||
    process.env.POCKET_DECK_TOKEN ||
    saved.authToken ||
    generateAuthToken();

  if (!saved.authToken && !process.env.POCKET_DECK_TOKEN && !overrides?.authToken) {
    needsSave = true;
  }

  const defaultCwd = path.resolve(
    overrides?.defaultCwd ||
      process.env.POCKET_DECK_CWD ||
      saved.defaultCwd ||
      process.cwd(),
  );

  const allowedRoot = path.resolve(
    overrides?.allowedRoot ||
      process.env.POCKET_DECK_ALLOWED_ROOT ||
      saved.allowedRoot ||
      defaultCwd,
  );

  if (
    !saved.allowedRoot &&
    !process.env.POCKET_DECK_ALLOWED_ROOT &&
    !overrides?.allowedRoot &&
    !overrides?.defaultCwd
  ) {
    needsSave = true;
  }

  const dataDir = path.resolve(
    overrides?.dataDir ||
      saved.dataDir ||
      getDataDir(),
  );

  const portEnv = process.env.POCKET_DECK_PORT ? Number(process.env.POCKET_DECK_PORT) : undefined;
  const port = overrides?.port ?? (Number.isFinite(portEnv) ? portEnv : undefined) ?? saved.port ?? 8787;
  const host = overrides?.host || process.env.POCKET_DECK_HOST || saved.host || '0.0.0.0';
  const rawNodeName = overrides?.nodeName ?? process.env.POCKET_DECK_NAME ?? saved.nodeName;
  const nodeName = typeof rawNodeName === 'string' && rawNodeName.trim() ? rawNodeName.trim().slice(0, 48) : undefined;

  const savedNotify = saved.notify ?? ({} as Partial<NotifyConfig>);
  const notify: NotifyConfig = {
    ntfyUrl:
      typeof savedNotify.ntfyUrl === 'string' ? savedNotify.ntfyUrl : DEFAULT_NOTIFY.ntfyUrl,
    ntfyTopic:
      typeof savedNotify.ntfyTopic === 'string' ? savedNotify.ntfyTopic : DEFAULT_NOTIFY.ntfyTopic,
    ntfyToken:
      typeof savedNotify.ntfyToken === 'string' ? savedNotify.ntfyToken : DEFAULT_NOTIFY.ntfyToken,
    webhookUrl:
      typeof savedNotify.webhookUrl === 'string'
        ? savedNotify.webhookUrl
        : DEFAULT_NOTIFY.webhookUrl,
    serverChanKey:
      typeof savedNotify.serverChanKey === 'string'
        ? savedNotify.serverChanKey
        : DEFAULT_NOTIFY.serverChanKey,
    actionBaseUrl:
      typeof savedNotify.actionBaseUrl === 'string'
        ? savedNotify.actionBaseUrl
        : DEFAULT_NOTIFY.actionBaseUrl,
    notifyOnComplete:
      typeof savedNotify.notifyOnComplete === 'boolean'
        ? savedNotify.notifyOnComplete
        : DEFAULT_NOTIFY.notifyOnComplete,
    notifyOnBlocked:
      typeof savedNotify.notifyOnBlocked === 'boolean'
        ? savedNotify.notifyOnBlocked
        : DEFAULT_NOTIFY.notifyOnBlocked,
    notifyOnError:
      typeof savedNotify.notifyOnError === 'boolean'
        ? savedNotify.notifyOnError
        : DEFAULT_NOTIFY.notifyOnError,
  };

  const envUsageUrl = process.env.POCKET_DECK_USAGE_URL?.trim() ?? '';
  const savedUsageUrl =
    typeof saved.usage?.feedUrl === 'string' ? saved.usage.feedUrl.trim() : '';
  const usage: UsageConfig = {
    feedUrl: envUsageUrl || savedUsageUrl,
  };

  const snippets: Snippet[] =
    Array.isArray(saved.snippets) && saved.snippets.length > 0
      ? saved.snippets
      : DEFAULT_SNIPPETS;

  const config: DaemonConfig = {
    host,
    port,
    ...(nodeName ? { nodeName } : {}),
    authToken,
    defaultCwd,
    allowedRoot,
    dataDir,
    notify,
    usage,
    snippets,
  };

  ensureDir(dataDir);

  if (needsSave) {
    saveConfig(config);
  }

  return config;
}

export function saveConfig(config: DaemonConfig): void {
  const configDir = getConfigDir();
  const configPath = getConfigPath();
  ensureDir(configDir);
  const tmpPath = `${configPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpPath, configPath);
}

export function timingSafeTokenEqual(provided: string | undefined | null, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

const MAX_SYMLINK_HOPS = 40;

function resolveWithSymlinks(target: string, hops = 0): string | null {
  if (hops > MAX_SYMLINK_HOPS) return null;
  const abs = path.resolve(target);
  const missingParts: string[] = [];
  let cur = abs;

  while (true) {
    let lstat: fs.Stats | null = null;
    try {
      lstat = fs.lstatSync(cur);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return null;
      }
    }

    if (lstat) {
      if (lstat.isSymbolicLink()) {
        let linkTarget: string;
        try {
          linkTarget = fs.readlinkSync(cur);
        } catch {
          return null;
        }
        const nextCur = path.resolve(path.dirname(cur), linkTarget);
        const nextFull = missingParts.length > 0 ? path.join(nextCur, ...missingParts) : nextCur;
        return resolveWithSymlinks(nextFull, hops + 1);
      }

      try {
        const realBase = fs.realpathSync(cur);
        return missingParts.length > 0 ? path.join(realBase, ...missingParts) : realBase;
      } catch {
        return null;
      }
    }

    const parent = path.dirname(cur);
    if (parent === cur) {
      return missingParts.length > 0 ? path.join(cur, ...missingParts) : cur;
    }
    missingParts.unshift(path.basename(cur));
    cur = parent;
  }
}

export function isPathWithinRoot(targetPath: string, allowedRoot: string): boolean {
  if (!targetPath || !allowedRoot || targetPath.includes('\0') || allowedRoot.includes('\0')) {
    return false;
  }
  const realRoot = resolveWithSymlinks(allowedRoot);
  const realTarget = resolveWithSymlinks(targetPath);
  if (!realRoot || !realTarget) return false;
  const rel = path.relative(realRoot, realTarget);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}
