import { useCallback, useEffect, useState } from 'react';

interface VendorFullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface VendorFullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export function isNativeOrStandaloneDisplay(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.PocketDeckAndroid) return true;
  try {
    if (
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.matchMedia?.('(display-mode: fullscreen)').matches
    ) {
      return true;
    }
    const nav = window.navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true) return true;
  } catch {
    // ignore
  }
  return false;
}

export function getFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  const doc = document as VendorFullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined' || isNativeOrStandaloneDisplay()) return false;
  const doc = document as VendorFullscreenDocument;
  if (doc.fullscreenEnabled === false && doc.webkitFullscreenEnabled === false) {
    return false;
  }
  const el = document.documentElement as VendorFullscreenElement | null;
  const body = document.body as VendorFullscreenElement | null;
  return Boolean(
    typeof el?.requestFullscreen === 'function' ||
      typeof el?.webkitRequestFullscreen === 'function' ||
      typeof body?.requestFullscreen === 'function' ||
      typeof body?.webkitRequestFullscreen === 'function',
  );
}

async function requestElementFullscreen(el: VendorFullscreenElement | null): Promise<boolean> {
  if (!el) return false;
  if (typeof el.requestFullscreen === 'function') {
    try {
      await el.requestFullscreen({ navigationUI: 'hide' });
      return true;
    } catch {
      try {
        await el.requestFullscreen();
        return true;
      } catch {
        // Fall through to vendor prefix
      }
    }
  }
  if (typeof el.webkitRequestFullscreen === 'function') {
    try {
      await el.webkitRequestFullscreen();
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function enterBrowserFullscreen(): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  if (getFullscreenElement()) return true;

  const rootOk = await requestElementFullscreen(
    document.documentElement as VendorFullscreenElement | null,
  );
  if (rootOk) return true;

  return requestElementFullscreen(document.body as VendorFullscreenElement | null);
}

export async function toggleBrowserFullscreen(): Promise<{
  ok: boolean;
  active: boolean;
}> {
  if (typeof document === 'undefined') {
    return { ok: false, active: false };
  }
  const doc = document as VendorFullscreenDocument;
  if (getFullscreenElement()) {
    try {
      if (typeof doc.exitFullscreen === 'function') {
        await doc.exitFullscreen();
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        await doc.webkitExitFullscreen();
      }
      return { ok: true, active: false };
    } catch {
      return { ok: false, active: Boolean(getFullscreenElement()) };
    }
  }

  const entered = await enterBrowserFullscreen();
  return { ok: entered, active: entered };
}

export function useBrowserFullscreen(): {
  supported: boolean;
  isFullscreen: boolean;
  toggle: () => Promise<{ ok: boolean; active: boolean }>;
} {
  const [supported] = useState<boolean>(() => isFullscreenSupported());
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => Boolean(getFullscreenElement()));

  useEffect(() => {
    if (typeof document === 'undefined' || !supported) return;
    const sync = () => setIsFullscreen(Boolean(getFullscreenElement()));
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, [supported]);

  const toggle = useCallback(async () => {
    const res = await toggleBrowserFullscreen();
    setIsFullscreen(Boolean(getFullscreenElement()) || res.active);
    return res;
  }, []);

  return { supported, isFullscreen, toggle };
}
