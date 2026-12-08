import type { ServerProfile } from '@pocket-deck/shared';

const SERVERS_KEY = 'pocketdeck.servers.v1';
const ACTIVE_SERVER_KEY = 'pocketdeck.activeServerId.v1';
const CWD_PREFIX = 'pocketdeck.cwd.v1.';
const NOTIFY_PREFS_KEY = 'pocketdeck.notifyPrefs.v1';

export interface LocalNotifyPrefs {
  enabled: boolean;
  hapticsEnabled: boolean;
  notifyOnDone: boolean;
  notifyOnBlocked: boolean;
}

export const DEFAULT_LOCAL_NOTIFY_PREFS: LocalNotifyPrefs = {
  enabled: true,
  hapticsEnabled: true,
  notifyOnDone: true,
  notifyOnBlocked: true,
};

function safeStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `http://${trimmed}`;
}

export function isMachineIpLike(raw?: string | null): boolean {
  const value = (raw ?? '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  if (!value) return true;
  const host = value.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1)$/i.test(host)) return true;
  // Raw IPv4 address
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  // Raw IPv6 address
  if (host.includes(':') && /^[0-9a-f:]+$/i.test(host)) return true;
  // Cloud provider IP-derived hostnames like ip-10-0-0-42, ip_10_0_0_5, ec2-198-51-100-4.compute...
  if (/^(?:ip|ec2|ecs|vm|host|node)[-_]\d{1,3}(?:[-_]\d{1,3}){3}(?:\..+)?$/i.test(host)) return true;
  return false;
}

export function pickFallbackNodeName(opts: {
  typed?: string | null;
  serverAlias?: string | null;
  hostname?: string | null;
  baseUrl?: string | null;
}): string {
  const typed = opts.typed?.trim();
  if (typed) return typed;
  const serverAlias = opts.serverAlias?.trim();
  if (serverAlias && !isMachineIpLike(serverAlias)) return serverAlias;
  const hostname = opts.hostname?.trim();
  if (hostname && !isMachineIpLike(hostname)) return hostname;
  if (opts.baseUrl) {
    try {
      const host = new URL(normalizeBaseUrl(opts.baseUrl)).hostname;
      if (host && !isMachineIpLike(host)) return host;
    } catch {
      // ignore invalid URL
    }
  }
  return '未命名节点';
}

export function getServerDisplayName(
  profile: Pick<ServerProfile, 'name' | 'baseUrl'>,
  serverAlias?: string | null,
): string {
  const localName = profile.name?.trim();
  if (localName && !isMachineIpLike(localName)) return localName;
  const remoteAlias = serverAlias?.trim();
  if (remoteAlias && !isMachineIpLike(remoteAlias)) return remoteAlias;
  return '未命名节点';
}

export function loadServers(): ServerProfile[] {
  const storage = safeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SERVERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is ServerProfile => {
        return (
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as ServerProfile).id === 'string' &&
          typeof (item as ServerProfile).baseUrl === 'string' &&
          typeof (item as ServerProfile).token === 'string'
        );
      })
      .map((item) => ({
        ...item,
        baseUrl: normalizeBaseUrl(item.baseUrl),
      }));
  } catch {
    return [];
  }
}

export function saveServers(servers: ServerProfile[]): void {
  const storage = safeStorage();
  if (!storage) return;
  try {
    storage.setItem(SERVERS_KEY, JSON.stringify(servers));
  } catch {
    // ignore storage quota errors
  }
}

export function loadActiveServerId(): string | null {
  const storage = safeStorage();
  if (!storage) return null;
  try {
    return storage.getItem(ACTIVE_SERVER_KEY);
  } catch {
    return null;
  }
}

export function saveActiveServerId(id: string | null): void {
  const storage = safeStorage();
  if (!storage) return;
  try {
    if (id) {
      storage.setItem(ACTIVE_SERVER_KEY, id);
    } else {
      storage.removeItem(ACTIVE_SERVER_KEY);
    }
  } catch {
    // ignore
  }
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `srv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function upsertServer(input: Omit<ServerProfile, 'id' | 'name'> & { id?: string; name?: string }): {
  servers: ServerProfile[];
  activeId: string;
  saved: ServerProfile;
} {
  const current = loadServers();
  const normalizedUrl = normalizeBaseUrl(input.baseUrl);
  const existingIndex = current.findIndex(
    (s) => (input.id && s.id === input.id) || s.baseUrl === normalizedUrl,
  );

  const id = existingIndex >= 0 ? current[existingIndex]!.id : input.id || generateId();
  const nextProfile: ServerProfile = {
    id,
    name: pickFallbackNodeName({ typed: input.name, baseUrl: normalizedUrl }),
    baseUrl: normalizedUrl,
    token: input.token.trim(),
    tailscaleIp:
      input.tailscaleIp?.trim() || (existingIndex >= 0 ? current[existingIndex]!.tailscaleIp : undefined),
    lastConnectedAt: input.lastConnectedAt ?? new Date().toISOString(),
  };

  const next = [...current];
  if (existingIndex >= 0) {
    next[existingIndex] = nextProfile;
  } else {
    next.unshift(nextProfile);
  }

  saveServers(next);
  saveActiveServerId(id);
  return { servers: next, activeId: id, saved: nextProfile };
}

export function renameServer(id: string, nextName: string): ServerProfile[] {
  const clean = nextName.trim();
  if (!clean) return loadServers();
  const current = loadServers();
  const next = current.map((srv) => (srv.id === id ? { ...srv, name: clean } : srv));
  saveServers(next);
  return next;
}

export function removeServer(id: string): { servers: ServerProfile[]; activeId: string | null } {
  const current = loadServers();
  const next = current.filter((s) => s.id !== id);
  saveServers(next);
  const active = loadActiveServerId();
  const nextActive = active === id ? (next[0]?.id ?? null) : active;
  saveActiveServerId(nextActive);
  return { servers: next, activeId: nextActive };
}

export function loadSelectedCwd(serverId?: string): string {
  const storage = safeStorage();
  if (!storage || !serverId) return '';
  try {
    return storage.getItem(`${CWD_PREFIX}${serverId}`) ?? '';
  } catch {
    return '';
  }
}

export function saveSelectedCwd(cwd: string, serverId?: string): void {
  const storage = safeStorage();
  if (!storage || !serverId) return;
  try {
    if (cwd) {
      storage.setItem(`${CWD_PREFIX}${serverId}`, cwd);
    } else {
      storage.removeItem(`${CWD_PREFIX}${serverId}`);
    }
  } catch {
    // ignore
  }
}

export function loadLocalNotifyPrefs(): LocalNotifyPrefs {
  const storage = safeStorage();
  if (!storage) return { ...DEFAULT_LOCAL_NOTIFY_PREFS };
  try {
    const raw = storage.getItem(NOTIFY_PREFS_KEY);
    if (!raw) return { ...DEFAULT_LOCAL_NOTIFY_PREFS };
    const parsed = JSON.parse(raw) as Partial<LocalNotifyPrefs>;
    return {
      ...DEFAULT_LOCAL_NOTIFY_PREFS,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_LOCAL_NOTIFY_PREFS };
  }
}

export function saveLocalNotifyPrefs(prefs: LocalNotifyPrefs): void {
  const storage = safeStorage();
  if (!storage) return;
  try {
    storage.setItem(NOTIFY_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}
