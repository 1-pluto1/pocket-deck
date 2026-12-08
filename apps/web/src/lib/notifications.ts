import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { LocalNotifications } from '@capacitor/local-notifications';
import { loadLocalNotifyPrefs } from './storage';

const CHANNEL_ID = 'pocketdeck-agents';
let channelInitialized = false;
let notifCounter = 100;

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

export async function notifyAgentEvent(params: {
  title: string;
  body: string;
  kind: 'done' | 'blocked' | 'error';
  forceWhenVisible?: boolean;
}): Promise<void> {
  const prefs = loadLocalNotifyPrefs();
  if (!prefs.enabled) return;
  if (params.kind === 'done' && !prefs.notifyOnDone) return;
  if (params.kind === 'blocked' && !prefs.notifyOnBlocked) return;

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
    try {
      new Notification(params.title, {
        body: params.body,
        icon: '/icon.svg',
      });
    } catch {
      // ignore browser notification errors
    }
  }
}
