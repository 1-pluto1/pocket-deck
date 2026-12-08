/**
 * Force-check Service Worker updates, clear stale shell caches (keeping fonts),
 * and reload the current standalone PWA / web client cleanly.
 */
export async function forceReloadWebApp(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.update().catch(() => {})));
    }
  } catch {
    // ignore SW update errors
  }
  try {
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('pocketdeck-shell-'))
          .map((key) => window.caches.delete(key).catch(() => false)),
      );
    }
  } catch {
    // ignore cache cleanup errors
  }
  window.location.reload();
}
