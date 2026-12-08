import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { LocalNotifications } from '@capacitor/local-notifications';
import { loadLocalNotifyPrefs } from './storage';

const CHANNEL_ID = 'pocketdeck-agents';
let channelInitialized = false;
let notifCounter = 100;
const recentNotifyDedup = new Map<string, number>();
const NOTIFY_DEDUP_WINDOW_MS = 10_000;

export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export async function getLocalNotificationStatus(): Promise<'granted' | 'denied' | 'prompt' | 'unsupported'> {
  if (isNativePlatform()) {
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display === 'granted') return 'granted';
      if (perm.display === 'denied') return 'denied';
      return 'prompt';
    } catch {
      return 'unsupported';
    }
  }
  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';
    return 'prompt';
  }
  return 'unsupported';
}

export async function ensureLocalNotificationPermission(): Promise<
  'granted' | 'denied' | 'prompt' | 'unsupported'
> {
  if (isNativePlatform()) {
    try {
      let perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') {
        perm = await LocalNotifications.requestPermissions();
      }
      if (perm.display === 'granted' && !channelInitialized) {
        channelInitialized = true;
        await LocalNotifications.createChannel({
          id: CHANNEL_ID,
          name: 'Agent 状态提醒',
          description: 'AI Coding Agent 完成、阻塞审批或异常通知（零 GMS 本地推送）',
          importance: 4,
          visibility: 1,
          vibration: true,
        }).catch(() => {});
      }
      if (perm.display === 'granted') return 'granted';
      if (perm.display === 'denied') return 'denied';
      return 'prompt';
    } catch {
      return 'unsupported';
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window) {
    try {
      if (Notification.permission === 'granted') return 'granted';
      const result = await Notification.requestPermission();
      return result === 'granted' ? 'granted' : result === 'denied' ? 'denied' : 'prompt';
    } catch {
      return 'unsupported';
    }
  }

  return 'unsupported';
}

export async function triggerHaptic(
  kind: 'light' | 'medium' | 'success' | 'warning' | 'error' = 'light',
): Promise<void> {
  const prefs = loadLocalNotifyPrefs();
  if (!prefs.hapticsEnabled) return;

  if (isNativePlatform()) {
    try {
      if (kind === 'light') {
        await Haptics.impact({ style: ImpactStyle.Light });
      } else if (kind === 'medium') {
        await Haptics.impact({ style: ImpactStyle.Medium });
      } else if (kind === 'success') {
        await Haptics.notification({ type: NotificationType.Success });
      } else if (kind === 'warning') {
        await Haptics.notification({ type: NotificationType.Warning });
      } else {
        await Haptics.notification({ type: NotificationType.Error });
      }
      return;
    } catch {
      // fall through
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      if (kind === 'warning' || kind === 'error') {
        navigator.vibrate([40, 40, 60]);
      } else {
        navigator.vibrate(20);
      }
    } catch {
      // ignore
    }
  }
}

function hashTagPart(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function buildNotificationTag(
  kind: 'done' | 'blocked' | 'error',
  title: string,
  agentTarget?: string,
): string {
  const target = agentTarget?.trim();
  if (target) {
    return `pocketdeck-${kind}-${target}`;
  }
  const cleanTitle = title.trim();
  if (cleanTitle) {
    const asciiHint = cleanTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    const hash = hashTagPart(cleanTitle);
    return asciiHint ? `pocketdeck-${kind}-${asciiHint}-${hash}` : `pocketdeck-${kind}-${hash}`;
  }
  return `pocketdeck-${kind}-general`;
}

function resolveAppBasePath(): string {
  const raw =
    typeof import.meta !== 'undefined' &&
    typeof (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL === 'string'
      ? (import.meta as { env?: { BASE_URL?: string } }).env!.BASE_URL!
      : '/';
  const trimmed = raw.trim() || '/';
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

async function showWebSystemNotification(params: {
  title: string;
  body: string;
  kind: 'done' | 'blocked' | 'error';
  agentTarget?: string;
}): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') {
    return false;
  }

  const basePath = resolveAppBasePath();
  const targetUrl = params.agentTarget
    ? `${basePath}?agent=${encodeURIComponent(params.agentTarget)}`
    : basePath;
  const tag = buildNotificationTag(params.kind, params.title, params.agentTarget);
  const iconPath = `${basePath}icon-192.png`;
  const iconUrl =
    typeof window.location?.origin === 'string' && /^https?:\/\//i.test(window.location.origin)
      ? new URL(iconPath, window.location.origin).href
      : iconPath;

  // Android Chromium / Edge PWA requires ServiceWorkerRegistration.showNotification()
  // (calling `new Notification()` directly throws Illegal constructor on Android).
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const existingReg = await navigator.serviceWorker.getRegistration();
      let reg: ServiceWorkerRegistration | undefined = existingReg?.active ? existingReg : undefined;
      if (!reg) {
        let readyTimer: ReturnType<typeof setTimeout> | null = null;
        try {
          reg = await Promise.race([
            navigator.serviceWorker.ready,
            new Promise<undefined>((resolve) => {
              readyTimer = setTimeout(() => resolve(undefined), 1500);
            }),
          ]);
        } finally {
          if (readyTimer !== null) clearTimeout(readyTimer);
        }
      }
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(params.title, {
          body: params.body,
          icon: iconUrl,
          tag,
          renotify: true,
          vibrate: params.kind === 'done' ? [120, 60, 120] : [180, 80, 180, 80, 220],
          requireInteraction: params.kind === 'blocked',
          data: {
            url: targetUrl,
            agentTarget: params.agentTarget || '',
          },
        } as NotificationOptions);
        return true;
      }
    } catch {
      // Fall through to desktop Notification constructor fallback
    }
  }

  try {
    const notif = new Notification(params.title, {
      body: params.body,
      icon: iconUrl,
      tag,
    });
    notif.onclick = () => {
      try {
        window.focus?.();
      } catch {
        // ignore
      }
      if (params.agentTarget && typeof window.dispatchEvent === 'function') {
        try {
          window.dispatchEvent(
            new CustomEvent('pocketdeck:open-agent', {
              detail: { agentTarget: params.agentTarget },
            }),
          );
        } catch {
          // ignore
        }
      }
      try {
        notif.close?.();
      } catch {
        // ignore
      }
    };
    return true;
  } catch {
    return false;
  }
}

export async function sendTestLocalNotification(): Promise<{
  ok: boolean;
  permission: 'granted' | 'denied' | 'prompt' | 'unsupported';
  message: string;
}> {
  const perm = await ensureLocalNotificationPermission();
  if (perm === 'denied') {
    return {
      ok: false,
      permission: perm,
      message: '通知权限已被拒绝，请在手机「设置 → 应用 → Edge → 通知」里开启',
    };
  }
  if (perm !== 'granted') {
    return {
      ok: false,
      permission: perm,
      message: perm === 'unsupported' ? '当前浏览器不支持系统通知' : '尚未授予通知权限',
    };
  }

  await triggerHaptic('success');

  if (isNativePlatform()) {
    try {
      notifCounter = (notifCounter + 1) % 100000;
      await LocalNotifications.schedule({
        notifications: [
          {
            id: notifCounter,
            title: 'PocketDeck 通知测试',
            body: '系统通知已就绪，Agent 需要审批或完成时会及时提醒你。',
            channelId: CHANNEL_ID,
            schedule: { at: new Date(Date.now() + 80) },
          },
        ],
      });
      return { ok: true, permission: perm, message: '已发送系统通知' };
    } catch {
      return { ok: false, permission: perm, message: '发送本地通知失败' };
    }
  }

  const shown = await showWebSystemNotification({
    title: '[PocketDeck] 通知测试',
    body: '系统通知已就绪（格式：[来源] 原因 + 内容缩略），点击横幅可直达对应页面。',
    kind: 'done',
  });
  return shown
    ? { ok: true, permission: perm, message: '已发送系统通知，请查看顶部通知栏' }
    : { ok: false, permission: perm, message: '无法弹起系统通知，请确认已在 Edge 中允许本站通知' };
}

export async function notifyAgentEvent(params: {
  title: string;
  body: string;
  kind: 'done' | 'blocked' | 'error';
  agentTarget?: string;
  forceWhenVisible?: boolean;
}): Promise<void> {
  const prefs = loadLocalNotifyPrefs();
  if (!prefs.enabled) return;
  if (params.kind === 'done' && !prefs.notifyOnDone) return;
  if (params.kind === 'blocked' && !prefs.notifyOnBlocked) return;

  const dedupKey = `${params.kind}:${params.agentTarget || ''}:${params.title}:${params.body}`;
  const now = Date.now();
  const prevTs = recentNotifyDedup.get(dedupKey);
  if (prevTs && now - prevTs < NOTIFY_DEDUP_WINDOW_MS) {
    return;
  }
  if (recentNotifyDedup.size > 60) {
    recentNotifyDedup.clear();
  }
  recentNotifyDedup.set(dedupKey, now);

  await triggerHaptic(params.kind === 'done' ? 'success' : params.kind === 'blocked' ? 'warning' : 'error');

  if (isNativePlatform()) {
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') return;
      if (!channelInitialized) {
        channelInitialized = true;
        await LocalNotifications.createChannel({
          id: CHANNEL_ID,
          name: 'Agent 状态提醒',
          importance: 4,
          vibration: true,
        }).catch(() => {});
      }
      notifCounter = (notifCounter + 1) % 100000;
      await LocalNotifications.schedule({
        notifications: [
          {
            id: notifCounter,
            title: params.title,
            body: params.body,
            channelId: CHANNEL_ID,
            schedule: { at: new Date(Date.now() + 80) },
          },
        ],
      });
    } catch {
      // ignore native schedule errors
    }
    return;
  }

  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    if (!params.forceWhenVisible && typeof document !== 'undefined' && !document.hidden) {
      return;
    }
    await showWebSystemNotification({
      title: params.title,
      body: params.body,
      kind: params.kind,
      agentTarget: params.agentTarget,
    });
  }
}
