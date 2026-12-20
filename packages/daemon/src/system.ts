import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AgentEngineInfo,
  GpuMetric,
  RemoteGpuProcess,
  RemoteGpuResponse,
  ServerInfo,
  SshHostEntry,
  SystemMetrics,
  TailscalePeer,
  TailscaleStatus,
  TmuxSessionInfo,
} from '@pocket-deck/shared';
import { getHerdrStatus } from './adapters/herdr.js';
import { isPathWithinRoot } from './config.js';
import { DAEMON_VERSION } from './version.js';

const execFileAsync = promisify(execFile);

async function safeExec(
  cmd: string,
  args: string[],
  timeoutMs = 2500,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: process.env,
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    return { ok: false, stdout: (e.stdout ?? '').trim(), stderr: (e.stderr ?? '').trim() };
  }
}

const binaryCache = new Map<string, { ts: number; path: string | undefined }>();
const BINARY_CACHE_TTL_MS = 5 * 60_000;

async function resolveBinary(name: string): Promise<string | undefined> {
  const cached = binaryCache.get(name);
  if (cached && Date.now() - cached.ts < BINARY_CACHE_TTL_MS) {
    return cached.path;
  }
  const res = await safeExec('which', [name], 1500);
  const resolved = res.ok && res.stdout ? res.stdout.split('\n')[0]?.trim() : undefined;
  binaryCache.set(name, { ts: Date.now(), path: resolved });
  return resolved;
}

let cachedEngines: { ts: number; list: AgentEngineInfo[] } | null = null;

export async function detectEngines(force = false): Promise<AgentEngineInfo[]> {
  if (!force && cachedEngines && Date.now() - cachedEngines.ts < 60_000) {
    return cachedEngines.list;
  }

  const [agyPath, claudePath, codexPath, opencodePath, piPath, ompPath, zcodePath] = await Promise.all([
    resolveBinary('agy'),
    resolveBinary('claude'),
    resolveBinary('codex'),
    resolveBinary('opencode'),
    resolveBinary('pi'),
    resolveBinary('omp'),
    resolveBinary('zcode'),
  ]);

  const [agyVer, claudeVer, codexVer, opencodeVer, piVer, ompVer, zcodeVer] = await Promise.all([
    agyPath ? safeExec(agyPath, ['--version'], 2000) : Promise.resolve({ ok: false, stdout: '', stderr: '' }),
    claudePath
      ? safeExec(claudePath, ['--version'], 2000)
      : Promise.resolve({ ok: false, stdout: '', stderr: '' }),
    codexPath
      ? safeExec(codexPath, ['--version'], 2000)
      : Promise.resolve({ ok: false, stdout: '', stderr: '' }),
    opencodePath
      ? safeExec(opencodePath, ['--version'], 2000)
      : Promise.resolve({ ok: false, stdout: '', stderr: '' }),
    piPath ? safeExec(piPath, ['--version'], 2000) : Promise.resolve({ ok: false, stdout: '', stderr: '' }),
    ompPath ? safeExec(ompPath, ['--version'], 2000) : Promise.resolve({ ok: false, stdout: '', stderr: '' }),
    zcodePath
      ? safeExec(zcodePath, ['--version'], 2000)
      : Promise.resolve({ ok: false, stdout: '', stderr: '' }),
  ]);

  const list: AgentEngineInfo[] = [
    {
      id: 'agy',
      label: 'Antigravity (agy)',
      available: Boolean(agyPath),
      path: agyPath,
      version: (agyVer.stdout || agyVer.stderr).split('\n')[0] || undefined,
      supportsResume: true,
      supportsImages: true,
      modes: ['accept-edits', 'plan', 'auto', 'default'],
    },
    {
      id: 'claude',
      label: 'Claude Code',
      available: Boolean(claudePath),
      path: claudePath,
      version: (claudeVer.stdout || claudeVer.stderr).split('\n')[0] || undefined,
      supportsResume: true,
      supportsImages: true,
      modes: ['accept-edits', 'plan', 'auto', 'default'],
    },
    {
      id: 'codex',
      label: 'Codex CLI',
      available: Boolean(codexPath),
      path: codexPath,
      version: (codexVer.stdout || codexVer.stderr).split('\n')[0] || undefined,
      supportsResume: true,
      supportsImages: true,
      modes: ['accept-edits', 'plan', 'auto', 'default'],
    },
    {
      id: 'opencode',
      label: 'OpenCode',
      available: Boolean(opencodePath),
      path: opencodePath,
      version: (opencodeVer.stdout || opencodeVer.stderr).split('\n')[0] || undefined,
      supportsResume: true,
      supportsImages: false,
      modes: ['accept-edits', 'auto', 'default'],
    },
    {
      id: 'pi',
      label: 'Pi',
      available: Boolean(piPath),
      path: piPath,
      version: (piVer.stdout || piVer.stderr).split('\n')[0] || undefined,
      supportsResume: true,
      supportsImages: false,
      modes: ['accept-edits', 'default'],
    },
    {
      id: 'omp',
      label: 'Oh My Pi (omp)',
      available: Boolean(ompPath),
      path: ompPath,
      version: (ompVer.stdout || ompVer.stderr).split('\n')[0] || undefined,
      supportsResume: true,
      supportsImages: false,
      modes: ['accept-edits', 'default'],
    },
    {
      id: 'zcode',
      label: 'ZCode',
      available: Boolean(zcodePath),
      path: zcodePath,
      version: (zcodeVer.stdout || zcodeVer.stderr).split('\n')[0] || undefined,
      supportsResume: true,
      supportsImages: true,
      modes: ['accept-edits', 'plan', 'auto', 'default'],
    },
    {
      id: 'shell',
      label: 'Direct Shell',
      available: true,
      path: process.env.SHELL || '/bin/bash',
      version: 'bash',
      supportsResume: false,
      supportsImages: false,
      modes: ['default'],
    },
  ];

  cachedEngines = { ts: Date.now(), list };
  return list;
}

let cachedTailscale: { ts: number; value: TailscaleStatus } | null = null;
let tailscaleInFlight: Promise<TailscaleStatus> | null = null;

export async function getTailscaleStatus(force = false): Promise<TailscaleStatus> {
  if (!force && cachedTailscale && Date.now() - cachedTailscale.ts < 60_000) {
    return cachedTailscale.value;
  }
  if (!force && tailscaleInFlight) {
    return tailscaleInFlight;
  }
  const run = (async (): Promise<TailscaleStatus> => {
    const bin = await resolveBinary('tailscale');
    if (!bin) {
      return { available: false, online: false, peers: [] };
    }
    const res = await safeExec(bin, ['status', '--json'], 2500);
    if (!res.ok || !res.stdout) {
      return { available: true, online: false, peers: [] };
    }
    try {
      const parsed = JSON.parse(res.stdout) as {
        Self?: {
          ID?: string;
          HostName?: string;
          DNSName?: string;
          TailscaleIPs?: string[];
          OS?: string;
          Online?: boolean;
        };
        Peer?: Record<
          string,
          {
            ID?: string;
            HostName?: string;
            DNSName?: string;
            TailscaleIPs?: string[];
            OS?: string;
            Online?: boolean;
          }
        >;
      };
      const self = parsed.Self;
      const selfIp = self?.TailscaleIPs?.find((ip) => !ip.includes(':')) ?? self?.TailscaleIPs?.[0];
      const selfDns = self?.DNSName?.replace(/\.$/, '');
      const peers: TailscalePeer[] = [];

      if (self && selfIp) {
        peers.push({
          id: self.ID || 'self',
          hostname: self.HostName || os.hostname(),
          dnsName: selfDns || selfIp,
          ip: selfIp,
          os: self.OS || process.platform,
          online: Boolean(self.Online),
          isSelf: true,
        });
      }

      for (const [key, peer] of Object.entries(parsed.Peer ?? {})) {
        const ip = peer.TailscaleIPs?.find((x) => !x.includes(':')) ?? peer.TailscaleIPs?.[0];
        if (!ip) continue;
        peers.push({
          id: peer.ID || key,
          hostname: peer.HostName || key,
          dnsName: (peer.DNSName || ip).replace(/\.$/, ''),
          ip,
          os: peer.OS || 'unknown',
          online: Boolean(peer.Online),
        });
      }

      peers.sort(
        (a, b) =>
          Number(Boolean(b.isSelf)) - Number(Boolean(a.isSelf)) || Number(b.online) - Number(a.online),
      );

      return {
        available: true,
        online: Boolean(self?.Online),
        hostname: self?.HostName,
        dnsName: selfDns,
        selfIp,
        peers,
      };
    } catch {
      return { available: true, online: false, peers: [] };
    }
  })();

  tailscaleInFlight = run;
  try {
    const value = await run;
    cachedTailscale = { ts: Date.now(), value };
    return value;
  } finally {
    if (tailscaleInFlight === run) {
      tailscaleInFlight = null;
    }
  }
}

let gpuCache: { ts: number; value: GpuMetric[] } | null = null;
let gpuInFlight: Promise<GpuMetric[]> | null = null;
const GPU_CACHE_TTL_MS = 5000;

export async function getGpuMetrics(force = false): Promise<GpuMetric[]> {
  if (!force) {
    if (gpuCache && Date.now() - gpuCache.ts < GPU_CACHE_TTL_MS) {
      return gpuCache.value;
    }
    if (gpuInFlight) {
      return gpuInFlight;
    }
  }

  const run = (async (): Promise<GpuMetric[]> => {
    const bin = await resolveBinary('nvidia-smi');
    if (!bin) return [];
    const res = await safeExec(
      bin,
      [
        '--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu',
        '--format=csv,noheader,nounits',
      ],
      2000,
    );
    if (!res.ok || !res.stdout) return [];
    const gpus: GpuMetric[] = [];
    for (const line of res.stdout.split('\n')) {
      const parts = line.split(',').map((s) => s.trim());
      if (parts.length < 5) continue;
      const rawTemp = parts[5] ? Number(parts[5]) : Number.NaN;
      gpus.push({
        index: Number(parts[0]) || 0,
        name: parts[1] || 'GPU',
        utilPercent: Number(parts[2]) || 0,
        memUsedMiB: Number(parts[3]) || 0,
        memTotalMiB: Number(parts[4]) || 0,
        tempC: Number.isFinite(rawTemp) ? rawTemp : undefined,
      });
    }
    return gpus;
  })();

  gpuInFlight = run;
  try {
    const value = await run;
    gpuCache = { ts: Date.now(), value };
    return value;
  } finally {
    if (gpuInFlight === run) {
      gpuInFlight = null;
    }
  }
}

let tmuxCache: { ts: number; value: TmuxSessionInfo[] } | null = null;
let tmuxInFlight: Promise<TmuxSessionInfo[]> | null = null;
const TMUX_CACHE_TTL_MS = 3000;

export async function getTmuxSessions(force = false): Promise<TmuxSessionInfo[]> {
  if (!force) {
    if (tmuxCache && Date.now() - tmuxCache.ts < TMUX_CACHE_TTL_MS) {
      return tmuxCache.value;
    }
    if (tmuxInFlight) {
      return tmuxInFlight;
    }
  }

  const run = (async (): Promise<TmuxSessionInfo[]> => {
    const bin = await resolveBinary('tmux');
    if (!bin) return [];
    const res = await safeExec(
      bin,
      ['list-sessions', '-F', '#{session_name}\t#{session_windows}\t#{session_attached}\t#{session_created}'],
      1500,
    );
    if (!res.ok || !res.stdout) return [];
    const list: TmuxSessionInfo[] = [];
    for (const line of res.stdout.split('\n')) {
      const [name, windows, attached, created] = line.split('\t');
      if (!name) continue;
      list.push({
        name,
        windows: Number(windows) || 1,
        attached: attached === '1',
        createdAt: created ? new Date(Number(created) * 1000).toISOString() : undefined,
      });
    }
    return list;
  })();

  tmuxInFlight = run;
  try {
    const value = await run;
    tmuxCache = { ts: Date.now(), value };
    return value;
  } finally {
    if (tmuxInFlight === run) {
      tmuxInFlight = null;
    }
  }
}

const diskCache = new Map<string, { ts: number; value: { total?: number; used?: number } }>();

async function getDiskMetrics(cwd: string, force = false): Promise<{ total?: number; used?: number }> {
  if (!force) {
    const cached = diskCache.get(cwd);
    if (cached && Date.now() - cached.ts < 15_000) {
      return cached.value;
    }
  }
  const res = await safeExec('df', ['-Pk', '--', cwd], 1500);
  if (!res.ok || !res.stdout) return {};
  const lines = res.stdout.split('\n');
  const dataLine = lines[lines.length - 1];
  if (!dataLine) return {};
  const parts = dataLine.trim().split(/\s+/);
  const totalK = Number(parts[1]);
  const usedK = Number(parts[2]);
  if (!Number.isFinite(totalK) || !Number.isFinite(usedK)) return {};
  const value = { total: totalK * 1024, used: usedK * 1024 };
  diskCache.set(cwd, { ts: Date.now(), value });
  return value;
}

function stripSshQuotes(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function stripSshComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function isWildcardHostPattern(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?') || pattern.startsWith('!');
}

export function parseSshConfig(sshConfigPath?: string): SshHostEntry[] {
  const targetPath = sshConfigPath ?? path.join(os.homedir(), '.ssh', 'config');
  let raw: string;
  try {
    if (!fs.existsSync(targetPath)) return [];
    raw = fs.readFileSync(targetPath, 'utf8');
  } catch {
    return [];
  }

  const entries: SshHostEntry[] = [];
  const seenAliases = new Set<string>();
  let currentEntries: SshHostEntry[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const clean = stripSshComment(rawLine).trim();
    if (!clean) continue;

    // Support both "Key Value" and "Key=Value"
    const match = clean.match(/^([A-Za-z][A-Za-z0-9]*)\s*(?:=|\s)\s*(.+)$/);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const val = match[2]!.trim();

    if (key === 'match') {
      currentEntries = [];
      continue;
    }

    if (key === 'host') {
      currentEntries = [];
      const tokens = val.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
      for (const tok of tokens) {
        const alias = stripSshQuotes(tok);
        if (!alias || isWildcardHostPattern(alias) || seenAliases.has(alias)) continue;
        seenAliases.add(alias);
        const entry: SshHostEntry = { alias };
        entries.push(entry);
        currentEntries.push(entry);
      }
      continue;
    }

    if (currentEntries.length === 0) continue;

    const cleanVal = stripSshQuotes(val);
    if (!cleanVal) continue;

    if (key === 'hostname') {
      for (const entry of currentEntries) {
        if (!entry.hostname) entry.hostname = cleanVal;
      }
    } else if (key === 'user') {
      for (const entry of currentEntries) {
        if (!entry.user) entry.user = cleanVal;
      }
    } else if (key === 'port') {
      const portNum = Number.parseInt(cleanVal, 10);
      if (Number.isInteger(portNum) && portNum > 0 && portNum <= 65535) {
        for (const entry of currentEntries) {
          if (entry.port === undefined) entry.port = portNum;
        }
      }
    } else if (key === 'proxyjump') {
      if (cleanVal.toLowerCase() !== 'none') {
        for (const entry of currentEntries) {
          if (!entry.proxyJump) entry.proxyJump = cleanVal;
        }
      }
    }
  }

  return entries;
}

export function discoverWorkspaces(defaultCwd: string, allowedRoot?: string): string[] {
  const dirs = new Set<string>();
  const resolvedDefault = path.resolve(defaultCwd);
  if (!allowedRoot || isPathWithinRoot(resolvedDefault, allowedRoot)) {
    dirs.add(resolvedDefault);
  }
  try {
    const entries = fs
      .readdirSync(resolvedDefault, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const candidate = path.join(resolvedDefault, entry.name);
      if (allowedRoot && !isPathWithinRoot(candidate, allowedRoot)) continue;
      dirs.add(candidate);

      // For grouping folders (e.g. oss/, research/) that are not Git repos themselves,
      // also surface immediate child Git repositories (depth 2).
      if (!fs.existsSync(path.join(candidate, '.git'))) {
        try {
          const children = fs
            .readdirSync(candidate, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
          for (const child of children) {
            if (!child.isDirectory() || child.name.startsWith('.')) continue;
            const nested = path.join(candidate, child.name);
            if (allowedRoot && !isPathWithinRoot(nested, allowedRoot)) continue;
            if (fs.existsSync(path.join(nested, '.git'))) {
              dirs.add(nested);
            }
          }
        } catch {
          // Ignore unreadable nested directory
        }
      }
    }
  } catch {
    // Ignore unreadable root
  }
  return Array.from(dirs).slice(0, 60);
}

export async function getSystemMetrics(defaultCwd: string, force = false): Promise<SystemMetrics> {
  const [gpus, tmuxSessions, disk] = await Promise.all([
    getGpuMetrics(force),
    getTmuxSessions(force),
    getDiskMetrics(defaultCwd, force),
  ]);
  const load = os.loadavg();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  return {
    cpuCount: os.cpus().length,
    loadAvg: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0],
    memTotalBytes: totalMem,
    memUsedBytes: Math.max(0, totalMem - freeMem),
    diskTotalBytes: disk.total,
    diskUsedBytes: disk.used,
    uptimeSec: Math.floor(os.uptime()),
    gpus,
    tmuxSessions,
  };
}

export function parseNvidiaSmiOutput(raw: string): { gpus: GpuMetric[]; processes: RemoteGpuProcess[] } {
  const [gpuPart = '', procPart = ''] = raw.split('---PROCS---');
  const gpus: GpuMetric[] = [];
  for (const line of gpuPart.split('\n')) {
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 5 || !/^\d+$/.test(parts[0] || '')) continue;
    const rawTemp = parts[5] ? Number(parts[5]) : Number.NaN;
    gpus.push({
      index: Number(parts[0]) || 0,
      name: parts[1] || 'GPU',
      utilPercent: Number(parts[2]) || 0,
      memUsedMiB: Number(parts[3]) || 0,
      memTotalMiB: Number(parts[4]) || 0,
      tempC: Number.isFinite(rawTemp) ? rawTemp : undefined,
    });
  }
  const processes: RemoteGpuProcess[] = [];
  for (const line of procPart.split('\n')) {
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 3 || !/^\d+$/.test(parts[0] || '')) continue;
    processes.push({
      pid: Number(parts[0]) || 0,
      name: path.basename(parts[1] || 'proc'),
      usedMemMiB: Number(parts[2]) || 0,
    });
  }
  return { gpus, processes };
}

const remoteGpuCache = new Map<string, { ts: number; value: RemoteGpuResponse }>();
const remoteGpuInFlight = new Map<string, Promise<RemoteGpuResponse>>();
const REMOTE_GPU_CACHE_TTL_MS = 12_000;

export async function getRemoteSshGpuStatus(alias: string, force = false): Promise<RemoteGpuResponse> {
  if (!force) {
    const cached = remoteGpuCache.get(alias);
    if (cached && Date.now() - cached.ts < REMOTE_GPU_CACHE_TTL_MS) {
      return cached.value;
    }
    const pending = remoteGpuInFlight.get(alias);
    if (pending) return pending;
  }

  const run = (async (): Promise<RemoteGpuResponse> => {
    const checkedAt = new Date().toISOString();
    const knownHosts = parseSshConfig();
    const allowed = knownHosts.some((h) => h.alias === alias);
    if (!allowed || alias.startsWith('-') || !/^[a-zA-Z0-9._-]+$/.test(alias)) {
      return {
        alias,
        online: false,
        gpus: [],
        processes: [],
        checkedAt,
        error: `SSH host "${alias}" is not in ~/.ssh/config`,
      };
    }

    const remoteCmd =
      "nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits && echo '---PROCS---' && nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader,nounits";
    const res = await safeExec(
      'ssh',
      [
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=6',
        '-o',
        'StrictHostKeyChecking=accept-new',
        '--',
        alias,
        remoteCmd,
      ],
      9500,
    );
    if (!res.ok) {
      return {
        alias,
        online: false,
        gpus: [],
        processes: [],
        checkedAt,
        error: res.stderr || res.stdout || 'Unable to query remote nvidia-smi over SSH',
      };
    }
    const { gpus, processes } = parseNvidiaSmiOutput(res.stdout);
    const result: RemoteGpuResponse = {
      alias,
      online: true,
      gpus,
      processes,
      checkedAt,
    };
    remoteGpuCache.set(alias, { ts: Date.now(), value: result });
    return result;
  })();

  remoteGpuInFlight.set(alias, run);
  try {
    return await run;
  } finally {
    if (remoteGpuInFlight.get(alias) === run) {
      remoteGpuInFlight.delete(alias);
    }
  }
}

const serverInfoCache = new Map<string, { ts: number; value: ServerInfo }>();
const serverInfoInFlight = new Map<string, Promise<ServerInfo>>();
const SERVER_INFO_FRESH_TTL_MS = 3000;
const SERVER_INFO_STALE_TTL_MS = 60_000;

export async function getServerInfo(
  defaultCwd: string,
  allowedRoot?: string,
  nodeName?: string,
  force = false,
): Promise<ServerInfo> {
  const resolvedDefaultCwd = path.resolve(defaultCwd);
  const resolvedAllowedRoot = path.resolve(allowedRoot || resolvedDefaultCwd);
  const cacheKey = `${resolvedDefaultCwd}|${resolvedAllowedRoot}`;
  const cleanAlias = nodeName?.trim() || undefined;

  const stampAlias = (info: ServerInfo): ServerInfo => {
    if (cleanAlias) {
      return { ...info, alias: cleanAlias };
    }
    const copy = { ...info };
    delete copy.alias;
    return copy;
  };

  const startRefresh = (refreshForce: boolean): Promise<ServerInfo> => {
    const run = (async (): Promise<ServerInfo> => {
      const [engines, tailscale, system, herdr] = await Promise.all([
        detectEngines(refreshForce),
        getTailscaleStatus(refreshForce),
        getSystemMetrics(resolvedDefaultCwd, refreshForce),
        getHerdrStatus(refreshForce),
      ]);

      const info: ServerInfo = {
        version: DAEMON_VERSION,
        hostname: os.hostname(),
        ...(cleanAlias ? { alias: cleanAlias } : {}),
        platform: process.platform,
        arch: process.arch,
        defaultCwd: resolvedDefaultCwd,
        allowedRoot: resolvedAllowedRoot,
        workspaces: discoverWorkspaces(resolvedDefaultCwd, resolvedAllowedRoot),
        engines,
        sshHosts: parseSshConfig(),
        herdr,
        tailscale,
        system,
      };
      serverInfoCache.set(cacheKey, { ts: Date.now(), value: info });
      return info;
    })();

    serverInfoInFlight.set(cacheKey, run);
    run
      .finally(() => {
        if (serverInfoInFlight.get(cacheKey) === run) {
          serverInfoInFlight.delete(cacheKey);
        }
      })
      .catch(() => {});
    return run;
  };

  if (!force) {
    const cached = serverInfoCache.get(cacheKey);
    if (cached) {
      const age = Date.now() - cached.ts;
      if (age < SERVER_INFO_FRESH_TTL_MS) {
        return stampAlias(cached.value);
      }
      // Stale-while-revalidate: return cached snapshot immediately and refresh in background
      if (age < SERVER_INFO_STALE_TTL_MS) {
        if (!serverInfoInFlight.has(cacheKey)) {
          startRefresh(false).catch(() => {});
        }
        return stampAlias(cached.value);
      }
    }
    const pending = serverInfoInFlight.get(cacheKey);
    if (pending) {
      return stampAlias(await pending);
    }
  }

  return stampAlias(await startRefresh(force));
}
