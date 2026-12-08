/// <reference types="vite/client" />
import type { ServerProfile } from '@pocket-deck/shared';

export const DEMO_BASE_URL = 'https://demo.pocketdeck.local';
export const DEMO_TOKEN = 'demo-token';

export const DEMO_SERVER_PROFILE: ServerProfile = {
  id: 'demo-tokyo-box',
  name: 'Dev Box (Demo)',
  baseUrl: DEMO_BASE_URL,
  token: DEMO_TOKEN,
  tailscaleIp: '100.64.0.10',
  lastConnectedAt: new Date().toISOString(),
};

export function isDemoMode(): boolean {
  if (import.meta.env?.VITE_DEMO_MODE === '1') {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    try {
      return new URLSearchParams(window.location.search).get('demo') === '1';
    } catch {
      return false;
    }
  }
  return false;
}
