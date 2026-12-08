import { useEffect, useRef } from 'react';
import type { ResolvedTheme } from './theme';

interface PocketDeckAndroidBridge {
  setSystemTheme?: (isDark: boolean, bgHex: string) => void;
}

declare global {
  interface Window {
    PocketDeckAndroid?: PocketDeckAndroidBridge;
    __pdAndroidBack?: () => boolean;
  }
}

type BackHandler = () => boolean;
const BACK_GUARD_KEY = '__pdBackGuard';

const backStack: BackHandler[] = [];
let browserBackInitialized = false;
let sentinelDepth = 0;
let suppressNextPop = false;
let suppressResetTimer: ReturnType<typeof setTimeout> | null = null;
let rearmTimer: ReturnType<typeof setTimeout> | null = null;
let cleanupTimer: ReturnType<typeof setTimeout> | null = null;

function isBrowserHistoryBackMode(): boolean {
  return (
    typeof window !== 'undefined' &&
    !window.PocketDeckAndroid &&
    typeof window.history?.pushState === 'function'
  );
}

function getGuardDepth(): number {
  try {
    const st = window.history.state as Record<string, unknown> | null;
    if (st && st[BACK_GUARD_KEY] === true) {
      const d = Number(st.depth);
      return Number.isFinite(d) && d > 0 ? Math.floor(d) : 1;
    }
  } catch {
    // ignore
  }
  return 0;
}

function dispatchBack(): boolean {
  for (let i = backStack.length - 1; i >= 0; i -= 1) {
    try {
      if (backStack[i]!()) return true;
    } catch {
      // ignore handler error
    }
  }
  return false;
}

function pushGuardDepthTo(targetDepth: number): void {
  if (!isBrowserHistoryBackMode()) return;
  if (cleanupTimer) {
    clearTimeout(cleanupTimer);
    cleanupTimer = null;
  }
  while (sentinelDepth < targetDepth) {
    const nextDepth = sentinelDepth + 1;
    try {
      window.history.pushState(
        { [BACK_GUARD_KEY]: true, depth: nextDepth },
        '',
        window.location.href,
      );
      sentinelDepth = nextDepth;
    } catch {
      break;
    }
  }
}

function scheduleExcessSentinelCleanup(): void {
  if (!isBrowserHistoryBackMode() || sentinelDepth <= backStack.length) return;
  if (cleanupTimer) clearTimeout(cleanupTimer);
  cleanupTimer = setTimeout(() => {
    cleanupTimer = null;
    if (!isBrowserHistoryBackMode()) return;
    const excess = sentinelDepth - backStack.length;
    if (excess <= 0) return;

    const currentGuardDepth = getGuardDepth();
    if (currentGuardDepth <= backStack.length) {
      sentinelDepth = currentGuardDepth;
      return;
    }

    const delta = Math.min(excess, currentGuardDepth - backStack.length);
    sentinelDepth = currentGuardDepth - delta;
    suppressNextPop = true;
    if (suppressResetTimer) clearTimeout(suppressResetTimer);
    suppressResetTimer = setTimeout(() => {
      suppressNextPop = false;
      suppressResetTimer = null;
    }, 300);
    try {
      window.history.go(-delta);
    } catch {
      suppressNextPop = false;
    }
  }, 0);
}

function ensureGlobalBackDispatcher(): void {
  if (typeof window === 'undefined') return;
  if (!window.__pdAndroidBack) {
    window.__pdAndroidBack = dispatchBack;
  }
  if (!browserBackInitialized) {
    browserBackInitialized = true;
    // Clear any stale pre-reload guard state when landing fresh on Home
    if (isBrowserHistoryBackMode() && backStack.length === 0 && getGuardDepth() > 0) {
      try {
        window.history.replaceState(null, '', window.location.href);
      } catch {
        // ignore
      }
    }
    window.addEventListener('popstate', () => {
      if (suppressNextPop) {
        suppressNextPop = false;
        if (suppressResetTimer) {
          clearTimeout(suppressResetTimer);
          suppressResetTimer = null;
        }
        return;
      }
      if (!isBrowserHistoryBackMode()) return;

      const observedDepth = getGuardDepth();
      const prevDepth = sentinelDepth;
      sentinelDepth = observedDepth;

      // Forward navigation into a deeper guard entry must NOT trigger Back
      if (observedDepth >= prevDepth && prevDepth > 0) {
        return;
      }
      if (backStack.length === 0) return;

      const handled = dispatchBack();
      if (!handled) return;

      // Wait for React state commit & effect cleanups. If a handler stayed
      // mounted (e.g. stepping up a nested folder), re-arm a guard entry.
      if (rearmTimer) clearTimeout(rearmTimer);
      rearmTimer = setTimeout(() => {
        rearmTimer = null;
        if (backStack.length > sentinelDepth) {
          pushGuardDepthTo(backStack.length);
        } else if (sentinelDepth > backStack.length) {
          scheduleExcessSentinelCleanup();
        }
      }, 0);
    });
  }
}

/**
 * Reset internal browser-back sentinel flags (for deterministic unit testing).
 */
export function __resetBackBridgeForTests(): void {
  if (suppressResetTimer) clearTimeout(suppressResetTimer);
  if (rearmTimer) clearTimeout(rearmTimer);
  if (cleanupTimer) clearTimeout(cleanupTimer);
  suppressResetTimer = null;
  rearmTimer = null;
  cleanupTimer = null;
  sentinelDepth = 0;
  suppressNextPop = false;
  backStack.length = 0;
}

export function registerAndroidBackHandler(handler: BackHandler): () => void {
  ensureGlobalBackDispatcher();
  if (cleanupTimer) {
    clearTimeout(cleanupTimer);
    cleanupTimer = null;
  }
  backStack.push(handler);
  // Synchronously push a user-activated history guard for each nested layer
  // so Android Chrome's Back-gesture interception always honors multi-step back.
  pushGuardDepthTo(backStack.length);

  return () => {
    const idx = backStack.lastIndexOf(handler);
    if (idx >= 0) backStack.splice(idx, 1);
    if (sentinelDepth > backStack.length) {
      scheduleExcessSentinelCleanup();
    }
  };
}

/**
 * Register a scoped Back-gesture handler (works in both Android APK WebView
 * and mobile browsers / PWAs via History API depth guards).
 * Handlers are evaluated LIFO (most recently mounted active view/modal wins).
 */
export function useAndroidBack(enabled: boolean, onBack: () => void): void {
  const cbRef = useRef(onBack);
  cbRef.current = onBack;

  useEffect(() => {
    if (!enabled) return;
    return registerAndroidBackHandler(() => {
      cbRef.current();
      return true;
    });
  }, [enabled]);
}

export function syncNativeSystemBars(theme: ResolvedTheme): void {
  if (typeof window === 'undefined') return;
  const isDark = theme === 'dark';
  const bgHex = isDark ? '#17171c' : '#faf6f3';
  try {
    window.PocketDeckAndroid?.setSystemTheme?.(isDark, bgHex);
  } catch {
    // ignore outside Android WebView
  }
}
