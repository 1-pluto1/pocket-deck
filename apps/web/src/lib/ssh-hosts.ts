import type { SshHostEntry } from '@pocket-deck/shared';

export interface CanonicalSshHost {
  alias: string;
  otherAliases: string[];
  hostname?: string;
  user?: string;
  port?: number;
  proxyJump?: string;
  isJumpHost: boolean;
  isGpuLikely: boolean;
}

const GIT_HOST_RE =
  /^(?:ssh\.)?(?:github\.com|gitlab\.com|gitee\.com|bitbucket\.org|codeberg\.org|ssh\.dev\.azure\.com)$/i;
const JUMP_ALIAS_RE = /^(?:jump|bastion|relay|proxy)(?:[-_0-9].*)?$/i;
const GPU_HINT_RE =
  /(?:^|[-_])(?:gpu|cuda|a40|a100|a800|h100|h200|h800|l40|l40s|v100|t4|3090|4090|5090|rtx|train|compute)(?:$|[-_0-9])/i;

function isGitRemoteHost(entry: SshHostEntry): boolean {
  if (entry.user?.toLowerCase() === 'git') return true;
  if (GIT_HOST_RE.test(entry.alias.trim())) return true;
  if (entry.hostname && GIT_HOST_RE.test(entry.hostname.trim())) return true;
  return false;
}

function buildTargetKey(entry: SshHostEntry): string {
  const host = (entry.hostname || '').trim().toLowerCase();
  if (!host) return `alias:${entry.alias.trim().toLowerCase()}`;
  const port = entry.port ?? 22;
  const user = (entry.user || '').trim().toLowerCase();
  const jump = (entry.proxyJump || '').trim().toLowerCase();
  return `${host}|${port}|${user}|${jump}`;
}

function pickPreferredPrimaryAlias(aliases: string[]): string {
  // Prefer specific hardware/machine alias (e.g. "A40", "H100") over generic "gpu"
  const specific = aliases.find((a) => !/^gpu$/i.test(a));
  return specific ?? aliases[0]!;
}

/**
 * Deduplicate ~/.ssh/config entries pointing to the same physical machine
 * (e.g. `Host A40 gpu` -> single canonical host `A40` with `otherAliases: ['gpu']`)
 * and filter out non-shell Git remotes such as `github.com`.
 */
export function dedupeSshHosts(entries: SshHostEntry[] | undefined | null): CanonicalSshHost[] {
  if (!entries || entries.length === 0) return [];

  const referencedJumps = new Set<string>();
  for (const entry of entries) {
    if (!entry.proxyJump) continue;
    for (const hop of entry.proxyJump.split(',')) {
      const cleaned = hop
        .trim()
        .replace(/^[^@]+@/, '')
        .replace(/:\d+$/, '')
        .toLowerCase();
      if (cleaned) referencedJumps.add(cleaned);
    }
  }

  const groups = new Map<string, { entries: SshHostEntry[]; aliases: string[] }>();
  for (const entry of entries) {
    if (isGitRemoteHost(entry)) continue;
    const key = buildTargetKey(entry);
    const existing = groups.get(key);
    if (existing) {
      if (!existing.aliases.includes(entry.alias)) {
        existing.aliases.push(entry.alias);
      }
      existing.entries.push(entry);
    } else {
      groups.set(key, { entries: [entry], aliases: [entry.alias] });
    }
  }

  const result: CanonicalSshHost[] = [];
  for (const { entries: groupEntries, aliases } of groups.values()) {
    const primary = pickPreferredPrimaryAlias(aliases);
    const otherAliases = aliases.filter((a) => a !== primary);
    const first = groupEntries[0]!;
    const isJumpHost = aliases.some((a) => referencedJumps.has(a.toLowerCase()) || JUMP_ALIAS_RE.test(a));
    const isGpuLikely = !isJumpHost && aliases.some((a) => GPU_HINT_RE.test(a));

    result.push({
      alias: primary,
      otherAliases,
      hostname: first.hostname,
      user: first.user,
      port: first.port,
      proxyJump: first.proxyJump,
      isJumpHost,
      isGpuLikely,
    });
  }

  return result;
}

/**
 * Compute machines suitable for the GPU selector dropdown:
 * strictly deduplicated GPU-capable hosts (excluding Git remotes,
 * pure jump/bastion hosts, and non-GPU personal machines like `mac`).
 */
export function getGpuHostCandidates(entries: SshHostEntry[] | undefined | null): CanonicalSshHost[] {
  return dedupeSshHosts(entries).filter((h) => !h.isJumpHost && h.isGpuLikely);
}
