import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetBackBridgeForTests,
  registerAndroidBackHandler,
  syncNativeSystemBars,
} from '../lib/android-bridge';
import { ApiError, PocketDeckApi, probeHealth } from '../lib/api';
import { detectCodeLanguage, highlightCodeLines } from '../lib/code-highlight';
import {
  DEFAULT_LOCAL_NOTIFY_PREFS,
  isMachineIpLike,
  loadActiveServerId,
  loadLocalNotifyPrefs,
  loadSelectedCwd,
  loadServers,
  removeServer,
  renameServer,
  saveLocalNotifyPrefs,
  saveSelectedCwd,
  upsertServer,
} from '../lib/storage';
import { applyTheme, loadThemePref, resolveTheme } from '../lib/theme';

describe('android-bridge LIFO back stack and system bars sync', () => {
  beforeEach(() => {
    __resetBackBridgeForTests();
    window.history.replaceState(null, '', window.location.href);
  });

  afterEach(() => {
    __resetBackBridgeForTests();
    delete window.PocketDeckAndroid;
    vi.restoreAllMocks();
  });

  it('evaluates back handlers in LIFO order and respects fallthrough and errors', () => {
    const order: string[] = [];
    const unsub1 = registerAndroidBackHandler(() => {
      order.push('base');
      return true;
    });
    const unsub2 = registerAndroidBackHandler(() => {
      order.push('passthrough');
      return false;
    });
    const unsub3 = registerAndroidBackHandler(() => {
      order.push('throwing');
      throw new Error('boom');
    });

    expect(window.__pdAndroidBack?.()).toBe(true);
    expect(order).toEqual(['throwing', 'passthrough', 'base']);

    unsub3();
    unsub2();
    unsub1();
    expect(window.__pdAndroidBack?.()).toBe(false);
  });

  it('intercepts mobile browser back via per-layer History guards, handles multi-step back, and cleans up on UI close', async () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => {
      window.history.replaceState(null, '', window.location.href);
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });

    let modalOpen = true;
    let chatOpen = true;
    let unsubModal: (() => void) | null = null;
    let unsubChat: (() => void) | null = null;

    unsubChat = registerAndroidBackHandler(() => {
      chatOpen = false;
      unsubChat?.();
      return true;
    });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual({ __pdBackGuard: true, depth: 1 });

    unsubModal = registerAndroidBackHandler(() => {
      modalOpen = false;
      unsubModal?.();
      return true;
    });
    // Nested layer gets its own genuine user-activated history entry (depth 2)
    expect(pushSpy).toHaveBeenCalledTimes(2);
    expect(window.history.state).toEqual({ __pdBackGuard: true, depth: 2 });

    // 1st browser Back pops depth 2 -> depth 1: closes modal, keeps chat open with depth 1 intact
    window.history.replaceState({ __pdBackGuard: true, depth: 1 }, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate', { state: { __pdBackGuard: true, depth: 1 } }));
    expect(modalOpen).toBe(false);
    expect(chatOpen).toBe(true);

    await new Promise((r) => setTimeout(r, 15));
    expect(pushSpy).toHaveBeenCalledTimes(2);
    expect(goSpy).not.toHaveBeenCalled();

    // 2nd browser Back pops depth 1 -> null: closes chat, returns to Home cleanly
    window.history.replaceState(null, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    expect(chatOpen).toBe(false);

    await new Promise((r) => setTimeout(r, 15));
    expect(pushSpy).toHaveBeenCalledTimes(2);
    expect(goSpy).not.toHaveBeenCalled();

    // Closing via UI button pops the unused guard via history.go(-1)
    const unsubUi = registerAndroidBackHandler(() => true);
    expect(pushSpy).toHaveBeenCalledTimes(3);
    unsubUi();
    await new Promise((r) => setTimeout(r, 15));
    expect(goSpy).toHaveBeenCalledWith(-1);

    // Stay-mounted handler (e.g. stepping up nested folder) re-arms its guard entry
    let folderLevel = 2;
    let unsubFolder: (() => void) | null = null;
    unsubFolder = registerAndroidBackHandler(() => {
      folderLevel -= 1;
      if (folderLevel <= 0) unsubFolder?.();
      return true;
    });
    expect(pushSpy).toHaveBeenCalledTimes(4);
    window.history.replaceState(null, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    expect(folderLevel).toBe(1);
    await new Promise((r) => setTimeout(r, 15));
    expect(pushSpy).toHaveBeenCalledTimes(5);
    unsubFolder();
  });

  it('skips browser history manipulation when running inside native PocketDeckAndroid WebView', () => {
    window.PocketDeckAndroid = { setSystemTheme: vi.fn() };
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const unsub = registerAndroidBackHandler(() => true);
    expect(pushSpy).not.toHaveBeenCalled();
    unsub();
  });

  it('syncs light and dark theme hex to PocketDeckAndroid native bridge', () => {
    const spy = vi.fn();
    window.PocketDeckAndroid = { setSystemTheme: spy };

    syncNativeSystemBars('dark');
    expect(spy).toHaveBeenCalledWith(true, '#17171c');

    syncNativeSystemBars('light');
    expect(spy).toHaveBeenCalledWith(false, '#faf6f3');
  });
});

describe('storage persistence and server profile lifecycle', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('supports upsert, deduplication by baseUrl, rename, cwd memory, and active fallback on delete', () => {
    const r1 = upsertServer({ name: 'Node A', baseUrl: 'http://100.64.0.1:8787/', token: 'tok1' });
    expect(r1.servers).toHaveLength(1);
    expect(r1.saved.baseUrl).toBe('http://100.64.0.1:8787');
    expect(loadActiveServerId()).toBe(r1.activeId);

    // Upserting same normalized URL updates existing profile instead of duplicating
    const r1Updated = upsertServer({ name: 'Node A+', baseUrl: 'http://100.64.0.1:8787', token: 'tok1b' });
    expect(r1Updated.servers).toHaveLength(1);
    expect(r1Updated.saved.id).toBe(r1.activeId);
    expect(r1Updated.saved.token).toBe('tok1b');

    const r2 = upsertServer({ name: 'Node B', baseUrl: 'https://b.example.com', token: 'tok2' });
    expect(r2.servers).toHaveLength(2);
    expect(loadActiveServerId()).toBe(r2.activeId);

    // Rename
    const renamed = renameServer(r2.activeId, '  Workstation  ');
    expect(renamed.find((s) => s.id === r2.activeId)?.name).toBe('Workstation');

    // CWD persistence per server
    saveSelectedCwd('/workspace/proj', r2.activeId);
    expect(loadSelectedCwd(r2.activeId)).toBe('/workspace/proj');
    saveSelectedCwd('', r2.activeId);
    expect(loadSelectedCwd(r2.activeId)).toBe('');

    // Deleting active server falls back to remaining server
    const afterDel = removeServer(r2.activeId);
    expect(afterDel.servers).toHaveLength(1);
    expect(afterDel.activeId).toBe(r1.activeId);
  });

  it('handles corrupt localStorage payloads gracefully and persists local notify prefs', () => {
    window.localStorage.setItem('pocketdeck.servers.v1', '{bad-json');
    expect(loadServers()).toEqual([]);

    expect(loadLocalNotifyPrefs()).toEqual(DEFAULT_LOCAL_NOTIFY_PREFS);
    saveLocalNotifyPrefs({
      enabled: false,
      hapticsEnabled: false,
      notifyOnDone: false,
      notifyOnBlocked: true,
    });
    expect(loadLocalNotifyPrefs()).toEqual({
      enabled: false,
      hapticsEnabled: false,
      notifyOnDone: false,
      notifyOnBlocked: true,
    });

    expect(isMachineIpLike('::1')).toBe(true);
    expect(isMachineIpLike('ec2-198-51-100-1.compute-1.amazonaws.com')).toBe(true);
    expect(isMachineIpLike('dev-box.example.com')).toBe(false);
  });
});

describe('theme preference persistence and DOM sync', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.head.innerHTML = '<meta name="theme-color" content="#faf6f3" />';
  });

  it('applies light, dark, and system themes to DOM attributes and meta tags', () => {
    expect(loadThemePref()).toBe('system');
    expect(applyTheme('dark')).toBe('dark');
    expect(loadThemePref()).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe('#17171c');

    expect(applyTheme('light')).toBe('light');
    expect(resolveTheme('light')).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe('#faf6f3');

    applyTheme('system');
    expect(loadThemePref()).toBe('system');
  });
});

describe('PocketDeckApi client retries, URL builders, and errors', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('builds WebSocket and raw file URLs with token and query parameters', () => {
    const api = new PocketDeckApi('https://deck.example.com/', 'tok_secret');
    const wsUrl = api.buildWsUrl('/ws/chat', { sessionId: 's_1', afterSeq: 5, empty: '' });
    expect(wsUrl).toBe('wss://deck.example.com/ws/chat?token=tok_secret&sessionId=s_1&afterSeq=5');

    const rawUrl = api.getRawFileUrl('/ws', 'a/b.png');
    expect(rawUrl).toContain('https://deck.example.com/api/files/raw?');
    expect(rawUrl).toContain('token=tok_secret');
    expect(rawUrl).toContain('rel=a%2Fb.png');
  });

  it('retries GET requests once on transient 502 gateway errors but never retries 401 or POST', async () => {
    let getCalls = 0;
    let postCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.endsWith('/api/sessions') && method === 'GET') {
          getCalls += 1;
          if (getCalls === 1) {
            return new Response(JSON.stringify({ error: 'Bad Gateway' }), { status: 502 });
          }
          return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
        }
        if (url.endsWith('/api/sessions') && method === 'POST') {
          postCalls += 1;
          return new Response(JSON.stringify({ error: 'Bad Gateway' }), { status: 502 });
        }
        if (url.endsWith('/api/info')) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        }
        return new Response(JSON.stringify({ ok: true, hostname: 'demo' }), { status: 200 });
      }),
    );

    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    const sessions = await api.listSessions();
    expect(sessions).toEqual([]);
    expect(getCalls).toBe(2);

    await expect(api.createSession({ engine: 'shell' })).rejects.toBeInstanceOf(ApiError);
    expect(postCalls).toBe(1);

    await expect(api.getInfo()).rejects.toMatchObject({ status: 401 });

    const health = await probeHealth('http://127.0.0.1:8787');
    expect(health?.ok).toBe(true);
    expect(health?.hostname).toBe('demo');
  });
});

describe('code-highlight multi-language tokenization', () => {
  it('tokenizes Python, JSON, YAML, HTML, SQL, Rust, Go, and plain text accurately', () => {
    expect(detectCodeLanguage('config.yaml')).toBe('yaml');
    expect(detectCodeLanguage('main.rs')).toBe('rust');
    expect(detectCodeLanguage('server.go')).toBe('go');
    expect(detectCodeLanguage('query.sql')).toBe('sql');
    expect(detectCodeLanguage('index.html')).toBe('markup');
    expect(detectCodeLanguage('notes.unknown')).toBe('plain');

    const py = highlightCodeLines('def run(x):\n  # comment\n  return x + 1', 'py');
    expect(py[0]!.some((t) => t.kind === 'kw' && t.text === 'def')).toBe(true);
    expect(py[0]!.some((t) => t.kind === 'fn' && t.text === 'run')).toBe(true);
    expect(py[1]!.some((t) => t.kind === 'cm')).toBe(true);

    const json = highlightCodeLines('{"host": "localhost", "port": 8787}', 'json');
    expect(json[0]!.some((t) => t.kind === 'prop' && t.text === '"host"')).toBe(true);
    expect(json[0]!.some((t) => t.kind === 'str' && t.text === '"localhost"')).toBe(true);
    expect(json[0]!.some((t) => t.kind === 'num' && t.text === '8787')).toBe(true);

    const yaml = highlightCodeLines('port: 8787 # listen', 'yaml');
    expect(yaml[0]!.some((t) => t.kind === 'prop' && t.text === 'port')).toBe(true);
    expect(yaml[0]!.some((t) => t.kind === 'cm')).toBe(true);

    const sql = highlightCodeLines('select * from users -- all', 'sql');
    expect(sql[0]!.some((t) => t.kind === 'kw' && t.text === 'select')).toBe(true);
    expect(sql[0]!.some((t) => t.kind === 'cm')).toBe(true);

    const html = highlightCodeLines('<div class="a"><!-- note --></div>', 'markup');
    expect(html[0]!.some((t) => t.kind === 'type' && t.text === 'div')).toBe(true);
    expect(html[0]!.some((t) => t.kind === 'prop' && t.text === 'class')).toBe(true);
    expect(html[0]!.some((t) => t.kind === 'cm')).toBe(true);
  });
});
