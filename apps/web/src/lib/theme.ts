import { syncNativeSystemBars } from './android-bridge';

export type ThemePref = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'pd_theme';

export function loadThemePref(): ThemePref {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // ignore
  }
  return 'system';
}

export function resolveTheme(pref: ThemePref): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') return pref;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function applyTheme(pref: ThemePref): ResolvedTheme {
  try {
    if (pref === 'system') {
      localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      localStorage.setItem(THEME_STORAGE_KEY, pref);
    }
  } catch {
    // ignore
  }
  const resolved = resolveTheme(pref);
  if (typeof document !== 'undefined') {
    const bgHex = resolved === 'dark' ? '#17171c' : '#faf6f3';
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
    metas.forEach((m) => {
      m.content = bgHex;
    });
    syncNativeSystemBars(resolved);
  }
  return resolved;
}
