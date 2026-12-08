import fs from 'node:fs';

function readPackageVersion(): string {
  try {
    const raw = fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
  } catch {
    // Fallback if package.json is unavailable in a custom bundle layout
  }
  return '0.3.2';
}

export const DAEMON_VERSION = readPackageVersion();
