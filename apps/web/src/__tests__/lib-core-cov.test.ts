import { Capacitor } from '@capacitor/core';
import type { SshHostEntry } from '@pocket-deck/shared';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetBackBridgeForTests,
  registerAndroidBackHandler,
  syncNativeSystemBars,
  useAndroidBack,
} from '../lib/android-bridge';
import { ApiError, detectSameOriginBaseUrl, PocketDeckApi, parsePairingUri, probeHealth } from '../lib/api';
import { diagnoseConnectionError } from '../lib/connection-help';
import {
  buildConversationDraftKey,
  loadAgentGroupBy,
  loadCollapsedGroups,
  loadDraftMap,
  loadViewedAtMap,
  markConversationViewed,
  markManyConversationsViewed,
  saveAgentGroupBy,
  saveCollapsedGroups,
  saveConversationDraft,
} from '../lib/drafts';
import { getParentRelDir, parseFileRefTarget, resolveWorkspaceFileTarget } from '../lib/file-ref';
import { dedupeSshHosts, getGpuHostCandidates } from '../lib/ssh-hosts';
import {
  DEFAULT_LOCAL_NOTIFY_PREFS,
  getServerDisplayName,
  isMachineIpLike,
  loadActiveServerId,
  loadLocalNotifyPrefs,
  loadSelectedCwd,
  loadServers,
  normalizeBaseUrl,
  pickFallbackNodeName,
  removeServer,
  renameServer,
  saveActiveServerId,
  saveLocalNotifyPrefs,
  saveSelectedCwd,
  saveServers,
  upsertServer,
} from '../lib/storage';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSseResponse(chunks: string[], init?: ResponseInit): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
    ...init,
  });
}

describe('android-bridge full branch coverage', () => {
  beforeEach(() => {
    __resetBackBridgeForTests();
    window.history.replaceState(null, '', window.location.href);
  });

  afterEach(() => {
    __resetBackBridgeForTests();
    delete window.PocketDeckAndroid;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('handles getGuardDepth defaults, pushState errors, suppressNextPop timeout, and cleanup guards', async () => {
    vi.useFakeTimers();

    // Non-numeric / zero depth in guard state defaults to 1
    window.history.replaceState({ __pdBackGuard: true, depth: 0 }, '', window.location.href);
    const unsub0 = registerAndroidBackHandler(() => true);
    unsub0();
    vi.advanceTimersByTime(10);

    // history.state throwing inside getGuardDepth
    const stateDesc = Object.getOwnPropertyDescriptor(window.history, 'state');
    const protoStateDesc = Object.getOwnPropertyDescriptor(History.prototype, 'state');
    Object.defineProperty(window.history, 'state', {
      configurable: true,
      get() {
        throw new Error('denied');
      },
    });
    const unsubErrState = registerAndroidBackHandler(() => true);
    unsubErrState();
    vi.advanceTimersByTime(10);
    if (stateDesc) {
      Object.defineProperty(window.history, 'state', stateDesc);
    } else if (protoStateDesc) {
      delete (window.history as { state?: unknown }).state;
    }

    // pushState throwing breaks loop cleanly
    const pushSpy = vi.spyOn(window.history, 'pushState').mockImplementation(() => {
      throw new Error('quota');
    });
    const unsubPushFail = registerAndroidBackHandler(() => false);
    expect(pushSpy).toHaveBeenCalled();
    unsubPushFail();
    pushSpy.mockRestore();

    // Re-entering registerAndroidBackHandler cancels pending cleanupTimer
    const unsubA = registerAndroidBackHandler(() => false);
    unsubA();
    const unsubB = registerAndroidBackHandler(() => false);
    // Double unregister when sentinelDepth already <= backStack.length is safe
    unsubB();
    const unsubC = registerAndroidBackHandler(() => false);
    unsubC();
    // history.go throws -> clears suppressNextPop
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => {
      throw new Error('nav blocked');
    });
    vi.advanceTimersByTime(5);
    expect(goSpy).toHaveBeenCalled();
    goSpy.mockRestore();

    // suppressNextPop true then popstate clears it AND reset timer branch
    const goNoop = vi.spyOn(window.history, 'go').mockImplementation(() => {});
    const unsubD = registerAndroidBackHandler(() => true);
    unsubD();
    vi.advanceTimersByTime(5);
    window.dispatchEvent(new PopStateEvent('popstate'));
    // Second popstate with no active handlers & empty stack returns early
    window.dispatchEvent(new PopStateEvent('popstate'));
    // Also exercise suppressResetTimer firing when no popstate occurs
    const unsubE = registerAndroidBackHandler(() => true);
    unsubE();
    vi.advanceTimersByTime(5);
    vi.advanceTimersByTime(350);
    // Popstate while in native Android WebView mode is ignored
    window.PocketDeckAndroid = { setSystemTheme: vi.fn() };
    window.dispatchEvent(new PopStateEvent('popstate'));
    delete window.PocketDeckAndroid;
    goNoop.mockRestore();

    // Forward popstate (observedDepth >= prevDepth) and unhandled back return early
    const unsubF = registerAndroidBackHandler(() => false);
    const unsubG = registerAndroidBackHandler(() => false);
    // Forward event to deeper depth -> ignored
    window.history.replaceState({ __pdBackGuard: true, depth: 3 }, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
    // Backward event to depth 0 where handlers return false -> no rearm
    window.history.replaceState(null, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
    // Re-arm timer branch when sentinelDepth > backStack.length
    const unsubH = registerAndroidBackHandler(() => {
      unsubH();
      unsubG();
      unsubF();
      return true;
    });
    window.history.replaceState({ __pdBackGuard: true, depth: 2 }, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
    vi.advanceTimersByTime(10);

    // Trigger pushGuardDepthTo clearing an active cleanupTimer via rearmTimer
    const uCleanup1 = registerAndroidBackHandler(() => true);
    uCleanup1(); // schedules cleanupTimer
    const uRearm1 = registerAndroidBackHandler(() => true);
    const uRearm2 = registerAndroidBackHandler(() => true);
    const uRearm3 = registerAndroidBackHandler(() => true);
    window.history.replaceState({ __pdBackGuard: true, depth: 1 }, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate')); // queues rearmTimer with backStack=3, sentinel=1
    vi.advanceTimersByTime(10);
    uRearm3();
    uRearm2();
    uRearm1();

    // Trigger rearmTimer when sentinelDepth > backStack.length -> schedules excess cleanup
    const uS1 = registerAndroidBackHandler(() => true);
    const uS2 = registerAndroidBackHandler(() => true);
    const uS3 = registerAndroidBackHandler(() => true);
    window.history.replaceState({ __pdBackGuard: true, depth: 2 }, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
    uS3();
    uS2();
    vi.advanceTimersByTime(10);
    uS1();

    // Hit scheduleExcessSentinelCleanup early return (native toggled before rearmTimer) and excess <= 0
    const uX1 = registerAndroidBackHandler(() => true);
    const uX2 = registerAndroidBackHandler(() => true);
    uX2(); // queues cleanupTimer with sentinel=2, back=1
    window.history.replaceState(null, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate')); // sets sentinel=0 <= back=1
    vi.advanceTimersByTime(10);
    uX1();

    const uY1 = registerAndroidBackHandler(() => true);
    const uY2 = registerAndroidBackHandler(() => true);
    const uY3 = registerAndroidBackHandler(() => true);
    window.history.replaceState({ __pdBackGuard: true, depth: 2 }, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
    uY3();
    uY2();
    window.PocketDeckAndroid = {};
    vi.advanceTimersByTime(10);
    delete window.PocketDeckAndroid;
    uY1();

    // Cleanup timer when excess <= 0 or native toggled before timeout
    const unsubI = registerAndroidBackHandler(() => true);
    const unsubJ = registerAndroidBackHandler(() => true);
    unsubJ();
    window.PocketDeckAndroid = {};
    vi.advanceTimersByTime(10);
    delete window.PocketDeckAndroid;
    unsubI();

    // Reset with active timers clears suppressResetTimer, rearmTimer, cleanupTimer
    const unsubK = registerAndroidBackHandler(() => true);
    unsubK();
    vi.advanceTimersByTime(1);
    __resetBackBridgeForTests();

    const unsubL = registerAndroidBackHandler(() => true);
    const unsubM = registerAndroidBackHandler(() => true);
    window.history.replaceState({ __pdBackGuard: true, depth: 1 }, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
    unsubM();
    unsubL();
    __resetBackBridgeForTests();
  });

  it('covers stale initial guard cleanup, cleanup excess <= currentGuardDepth, and reset with suppressResetTimer', async () => {
    vi.resetModules();
    window.history.replaceState({ __pdBackGuard: true, depth: 2 }, '', window.location.href);
    const replaceSpy = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {
      throw new Error('replace blocked');
    });
    const mod = await import('../lib/android-bridge');
    const unsub = mod.registerAndroidBackHandler(() => true);
    expect(replaceSpy).toHaveBeenCalled();
    replaceSpy.mockRestore();
    mod.__resetBackBridgeForTests();
    unsub();

    // Exercise suppressResetTimer firing branch inside reset
    vi.useFakeTimers();
    vi.spyOn(window.history, 'go').mockImplementation(() => {});
    const u1 = mod.registerAndroidBackHandler(() => true);
    u1();
    vi.advanceTimersByTime(1);
    mod.__resetBackBridgeForTests();

    // Exercise syncNativeSystemBars throwing safely
    window.PocketDeckAndroid = {
      setSystemTheme() {
        throw new Error('bridge error');
      },
    };
    expect(() => syncNativeSystemBars('dark')).not.toThrow();
    delete window.PocketDeckAndroid;

    // Exercise cleanup when currentGuardDepth <= backStack.length
    const u2 = mod.registerAndroidBackHandler(() => true);
    u2();
    window.history.replaceState(null, '', window.location.href);
    vi.advanceTimersByTime(1);
    mod.__resetBackBridgeForTests();

    // Exercise duplicate cleanup timer replacement and rearm timer replacement
    const u3 = mod.registerAndroidBackHandler(() => true);
    const u4 = mod.registerAndroidBackHandler(() => true);
    u4();
    u3();
    mod.__resetBackBridgeForTests();

    const u5 = mod.registerAndroidBackHandler(() => true);
    const u6 = mod.registerAndroidBackHandler(() => true);
    window.history.replaceState({ __pdBackGuard: true, depth: 1 }, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
    window.history.replaceState(null, '', window.location.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
    mod.__resetBackBridgeForTests();
    u6();
    u5();
  });

  it('exercises useAndroidBack hook when enabled and disabled', async () => {
    const onBack = vi.fn();
    // biome-ignore lint/correctness/noComponentHookFactories: local hook harness for useAndroidBack test
    function Harness({ enabled }: { enabled: boolean }) {
      useAndroidBack(enabled, onBack);
      return null;
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(Harness, { enabled: false }));
    });
    expect(window.__pdAndroidBack?.()).toBe(false);

    await act(async () => {
      root.render(React.createElement(Harness, { enabled: true }));
    });
    expect(window.__pdAndroidBack?.()).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('handles missing window gracefully for SSR paths', async () => {
    const origWindow = globalThis.window;
    vi.stubGlobal('window', undefined);
    try {
      expect(() => syncNativeSystemBars('light')).not.toThrow();
      const unsub = registerAndroidBackHandler(() => true);
      expect(() => unsub()).not.toThrow();
    } finally {
      vi.stubGlobal('window', origWindow);
    }
  });
});

describe('PocketDeckApi complete endpoint & error branch coverage', () => {
  const origLocation = window.location;

  beforeEach(() => {
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    if (window.location !== origLocation) {
      Object.defineProperty(window, 'location', { configurable: true, value: origLocation });
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('parses pairing URIs from JSON, pocketdeck://, http(s), and rejects invalid/unsafe inputs', () => {
    expect(parsePairingUri('   ')).toBeNull();
    expect(parsePairingUri('plain-text')).toBeNull();

    // JSON formats
    expect(parsePairingUri('{bad')).toBeNull();
    expect(parsePairingUri('{"url":123,"token":456}')).toBeNull();
    expect(parsePairingUri('{"url":"javascript:alert(1)","token":"t"}')).toBeNull();
    expect(parsePairingUri('{"url":"","token":"t"}')).toBeNull();
    expect(parsePairingUri('{"baseUrl":"100.64.0.9:8787","token":"tok","name":"Lab"}')).toEqual({
      baseUrl: 'http://100.64.0.9:8787',
      token: 'tok',
      name: 'Lab',
      tailscaleIp: '100.64.0.9',
    });
    expect(parsePairingUri('{"baseUrl":"ftp://198.51.100.1","token":"tok"}')).toBeNull();
    expect(parsePairingUri('{"baseUrl":"http://","token":"tok"}')).toBeNull();
    expect(parsePairingUri('{"url":"   ","token":"tok"}')).toBeNull();
    expect(parsePairingUri('{"url":"https://[invalid","token":"tok"}')).toBeNull();

    // pocketdeck:// URI formats
    expect(parsePairingUri('pocketdeck://pair?url=https://deck.example.com&token=abc&name=Box')).toEqual({
      baseUrl: 'https://deck.example.com',
      token: 'abc',
      name: 'Box',
      tailscaleIp: undefined,
    });
    expect(parsePairingUri('pocketdeck://pair?baseUrl=http://100.64.1.2:8787&token=xyz')).toEqual({
      baseUrl: 'http://100.64.1.2:8787',
      token: 'xyz',
      name: undefined,
      tailscaleIp: '100.64.1.2',
    });
    expect(parsePairingUri('pocketdeck://pair?url=data:text/html,hi&token=abc')).toBeNull();
    expect(parsePairingUri('pocketdeck://pair?url=https://deck.example.com')).toBeNull();
    expect(parsePairingUri('pocketdeck://pair')).toBeNull();

    // Direct http(s) URL
    expect(parsePairingUri('https://100.64.2.3:8787/path?token=direct')).toEqual({
      baseUrl: 'https://100.64.2.3:8787',
      token: 'direct',
      name: '100.64.2.3',
      tailscaleIp: '100.64.2.3',
    });
    expect(parsePairingUri('https://deck.example.com?token=t1&name=Custom')).toEqual({
      baseUrl: 'https://deck.example.com',
      token: 't1',
      name: 'Custom',
      tailscaleIp: undefined,
    });
    expect(parsePairingUri('https://deck.example.com/no-token')).toBeNull();
    expect(parsePairingUri('https://[bad-url')).toBeNull();
  });

  it('detects same-origin base URL across web, native, non-http, and SSR', () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    expect(detectSameOriginBaseUrl()).toBe(normalizeBaseUrl(window.location.origin));

    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    expect(detectSameOriginBaseUrl()).toBeNull();

    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { protocol: 'file:', origin: 'null' },
    });
    expect(detectSameOriginBaseUrl()).toBeNull();

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { protocol: 'https:', origin: 'null' },
    });
    expect(detectSameOriginBaseUrl()).toBeNull();

    const origWindow = globalThis.window;
    vi.stubGlobal('window', undefined);
    try {
      expect(detectSameOriginBaseUrl()).toBeNull();
    } finally {
      vi.stubGlobal('window', origWindow);
    }
  });

  it('handles probeHealth edge cases (empty url, non-ok, ok:false, network error, abort)', async () => {
    expect(await probeHealth('   ')).toBeNull();

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('err', { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false }), { status: 200 }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(
        (_u: string, init?: RequestInit) =>
          new Promise((_res, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          }),
      );
    vi.stubGlobal('fetch', fetchMock);

    expect(await probeHealth('http://127.0.0.1:8787')).toBeNull();
    expect(await probeHealth('http://127.0.0.1:8787')).toBeNull();
    expect(await probeHealth('http://127.0.0.1:8787')).toBeNull();
    expect(await probeHealth('http://127.0.0.1:8787', 10)).toBeNull();
  });

  it('covers request error wrapping, retries, empty/non-JSON responses, URL helpers, and every API method', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = (init?.method ?? 'GET').toUpperCase();
      const p = url.pathname;

      if (p === '/api/health') {
        return new Response(JSON.stringify({ ok: true, hostname: 'box' }), { status: 200 });
      }
      if (p === '/api/info') {
        return new Response(JSON.stringify({ hostname: 'box', version: '0.3.2' }), { status: 200 });
      }
      if (p === '/api/pairing') {
        return new Response(JSON.stringify({ pairingUri: 'pocketdeck://pair' }), { status: 200 });
      }
      if (p === '/api/sessions' && method === 'GET') {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (p === '/api/sessions' && method === 'POST') {
        return new Response(JSON.stringify({ session: { id: 's1' } }), { status: 201 });
      }
      if (p === '/api/sessions/s1' && method === 'PATCH') {
        return new Response(JSON.stringify({ session: { id: 's1', title: 'Updated' } }), { status: 200 });
      }
      if (p === '/api/sessions/s1' && method === 'DELETE') {
        return new Response('', { status: 200 });
      }
      if (p === '/api/sessions/s1/events') {
        return new Response(JSON.stringify({ session: { id: 's1' }, events: [] }), { status: 200 });
      }
      if (p === '/api/sessions/s1/prompt') {
        return new Response(JSON.stringify({ turnId: 't1', session: { id: 's1' } }), { status: 200 });
      }
      if (p === '/api/sessions/s1/abort') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (p === '/api/sessions/s1/handoff-tmux') {
        return new Response(JSON.stringify({ command: 'codex resume x' }), { status: 200 });
      }
      if (p === '/api/native-sessions') {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (p === '/api/native-sessions/import') {
        return new Response(JSON.stringify({ session: { id: 's2' }, importedEvents: 2 }), { status: 200 });
      }
      if (p === '/api/herdr/status') {
        return new Response(JSON.stringify({ available: true, running: true }), { status: 200 });
      }
      if (p === '/api/herdr/agents/w1%3Ap1/transcript') {
        return new Response(JSON.stringify({ events: [], totalCount: 10, truncated: true, earliestSeq: 5 }), {
          status: 200,
        });
      }
      if (p === '/api/herdr/agents/w1%3Ap1/prompt') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (p === '/api/herdr/agents/w1%3Ap1/keys') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (p === '/api/herdr/agents/w1%3Ap1/screen') {
        return new Response(JSON.stringify({ ok: true, text: 'hi' }), { status: 200 });
      }
      if (p === '/api/herdr/agents/spawn') {
        return new Response(JSON.stringify({ ok: true, paneId: 'w2:p1' }), { status: 200 });
      }
      if (p === '/api/herdr/shells/spawn') {
        return new Response(JSON.stringify({ ok: true, paneId: 'w3:p1' }), { status: 200 });
      }
      if (p === '/api/herdr/panes/w3%3Ap1/close') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (p === '/api/ssh/a100/gpu') {
        return new Response(JSON.stringify({ online: true, gpus: [] }), { status: 200 });
      }
      if (p === '/api/git/status') {
        return new Response(JSON.stringify({ isGitRepo: true, files: [] }), { status: 200 });
      }
      if (p === '/api/git/diff') {
        return new Response(JSON.stringify({ cwd: '/workspace', diff: '' }), { status: 200 });
      }
      if (p === '/api/files') {
        return new Response(JSON.stringify({ cwd: '/workspace', rel: '', entries: [] }), { status: 200 });
      }
      if (p === '/api/files/content') {
        return new Response(JSON.stringify({ path: 'a.ts', content: 'x', rawUrl: '/r' }), { status: 200 });
      }
      if (p === '/api/upload') {
        return new Response(JSON.stringify({ attachment: { name: 'big.bin' } }), { status: 200 });
      }
      if (p === '/api/snippets' && method === 'GET') {
        return new Response(JSON.stringify([{ id: 'sn1', name: 'n', command: 'ls' }]), { status: 200 });
      }
      if (p === '/api/snippets' && method === 'POST') {
        return new Response(JSON.stringify({ id: 'sn2', name: 'n2', command: 'pwd' }), { status: 201 });
      }
      if (p === '/api/snippets/sn1' && method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (p === '/api/snippets/sn1/run') {
        return new Response(JSON.stringify({ exitCode: 0, stdout: 'ok', stderr: '' }), { status: 200 });
      }
      if (p === '/api/notify' && method === 'GET') {
        return new Response(JSON.stringify({ config: { notifyOnDone: true } }), { status: 200 });
      }
      if (p === '/api/notify' && method === 'PUT') {
        return new Response(JSON.stringify({ notifyOnDone: false }), { status: 200 });
      }
      if (p === '/api/notify/test') {
        return new Response(JSON.stringify({ ok: true, results: [] }), { status: 200 });
      }
      if (p === '/api/notify/events') {
        return new Response(JSON.stringify({ latestId: 0, events: [] }), { status: 200 });
      }
      if (p === '/api/auth/password') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (p === '/api/node/alias') {
        return new Response(JSON.stringify({ ok: true, alias: 'New' }), { status: 200 });
      }
      if (p === '/api/usage') {
        return new Response(JSON.stringify({ feed: { rows: [] } }), { status: 200 });
      }
      if (p === '/api/usage/config' && method === 'GET') {
        return new Response(JSON.stringify({ config: { feedUrl: 'https://feed.example.com' } }), {
          status: 200,
        });
      }
      if (p === '/api/usage/config' && method === 'PUT') {
        return new Response(JSON.stringify({ feedUrl: 123 }), { status: 200 });
      }
      if (p === '/api/cli-permissions') {
        return new Response(JSON.stringify({ engine: 'codex', scope: 'project', allow: [], deny: [] }), {
          status: 200,
        });
      }
      if (p === '/api/cli-permissions/rule') {
        return new Response(
          JSON.stringify({
            engine: 'codex',
            scope: 'global',
            allow: ['git status'],
            deny: [],
            changed: true,
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const api = new PocketDeckApi('https://deck.example.com', 'tok_1');
    const apiNoToken = new PocketDeckApi('http://127.0.0.1:8787', '');

    // getRawFileUrl branches
    expect(api.getRawFileUrl('/ws', 'a.ts', 'https://cdn.example.com/raw?x=1')).toBe(
      'https://cdn.example.com/raw?x=1&token=tok_1',
    );
    expect(api.getRawFileUrl('/ws', 'a.ts', '/api/files/raw?token=preset')).toBe(
      'https://deck.example.com/api/files/raw?token=preset',
    );
    expect(apiNoToken.buildWsUrl('/ws/terminal')).toBe('ws://127.0.0.1:8787/ws/terminal');
    expect(apiNoToken.getRawFileUrl('/ws', 'a.ts')).toBe(
      'http://127.0.0.1:8787/api/files/raw?cwd=%2Fws&rel=a.ts',
    );

    expect((await api.health()).ok).toBe(true);
    await api.getInfo(true);
    await api.getInfo(false);
    await api.getPairing();
    expect(await api.listSessions()).toEqual([]);
    await api.createSession({ engine: 'codex' });
    await api.updateSession('s1', { title: 'Updated' });
    expect(await api.deleteSession('s1')).toEqual({});
    await api.getSessionEvents('s1', 2);
    await api.getSessionEvents('s1');
    await api.sendPrompt('s1', { text: 'hi' });
    await api.abortSession('s1');
    await api.handoffTmux('s1');
    expect(await api.listNativeSessions(10)).toEqual([]);
    expect(await api.listNativeSessions()).toEqual([]);
    await api.importNativeSession({ engine: 'codex', nativeSessionId: 'c1', cwd: '/ws', title: 'T' });
    await api.getHerdrStatus(true);
    await api.getHerdrStatus(false);
    await api.getHerdrTranscript('w1:p1', {
      engine: 'codex',
      nativeSessionId: 'n1',
      afterSeq: 1,
      beforeSeq: 20,
      limit: 5,
    });
    await api.getHerdrTranscript('w1:p1');
    await api.sendHerdrPrompt('w1:p1', { text: 'run' });
    await api.sendHerdrKeys('w1:p1', ['Enter']);
    await api.getHerdrScreen('w1:p1', 40, 'recent');
    await api.getHerdrScreen('w1:p1');
    await api.spawnHerdrAgent({ kind: 'codex', cwd: '/ws' });
    await api.spawnHerdrShell({ cwd: '/ws', label: 'sh' });
    await api.closeHerdrPane('w3:p1');
    await api.getRemoteSshGpu('a100', true);
    await api.getRemoteSshGpu('a100');
    await api.getGitStatus('/ws');
    await api.getGitDiff('/ws', 'a.ts');
    await api.getGitDiff('/ws');
    await api.listFiles('/ws', 'src');
    await api.listFiles('/ws');
    await api.getFileContent('/ws', 'a.ts');

    // Upload > 32KB file to test chunked base64 loop (jsdom File lacks arrayBuffer)
    const bigBytes = new Uint8Array(0x8005);
    bigBytes.fill(65);
    const bigFile = {
      name: '',
      type: '',
      arrayBuffer: async () => bigBytes.buffer,
    } as unknown as File;
    await api.uploadFile('/ws', bigFile);

    expect(await api.listSnippets()).toHaveLength(1);
    expect((await api.createSnippet({ name: 'n2', command: 'pwd' })).id).toBe('sn2');
    await api.deleteSnippet('sn1');
    await api.runSnippet('sn1', '/ws');
    await api.runSnippet('sn1');
    expect(await api.getNotifyConfig()).toEqual({ notifyOnDone: true });
    expect(await api.updateNotifyConfig({ notifyOnDone: false } as never)).toEqual({ notifyOnDone: false });
    await api.testNotify();
    await api.getNotifyEvents(3);
    await api.getNotifyEvents(0);
    await api.changePassword('newpass');
    await api.updateNodeAlias('New');
    await api.getUsage(true);
    await api.getUsage(false);
    expect(await api.getUsageConfig()).toEqual({ feedUrl: 'https://feed.example.com' });
    expect(await api.updateUsageConfig({ feedUrl: 'https://x' })).toEqual({ feedUrl: '' });
    await api.getCliPermissions('codex', 'project', '/ws');
    await api.getCliPermissions('agy');
    await api.addCliPermissionRule({ engine: 'codex', scope: 'global', kind: 'allow', rule: 'git status' });
    await api.removeCliPermissionRule({
      engine: 'codex',
      scope: 'global',
      kind: 'allow',
      rule: 'git status',
    });
  });

  it('handles listSnippets/createSnippet object forms, 401 without JSON, retry exhaustion, non-Error throw, and AbortError', async () => {
    const api = new PocketDeckApi('http://127.0.0.1:8787', 'tok');
    const fetchMock = vi
      .fn()
      // listSnippets object with missing snippets
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
      // createSnippet wrapped object
      .mockResolvedValueOnce(new Response(JSON.stringify({ snippet: { id: 'wrapped' } }), { status: 200 }))
      // 401 with non-JSON body
      .mockResolvedValueOnce(new Response('not-json', { status: 401 }))
      // 500 with non-JSON body
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      // 503 exhausted retries
      .mockResolvedValueOnce(new Response('bad1', { status: 503 }))
      .mockResolvedValueOnce(new Response('bad2', { status: 503 }))
      // Network non-Error throw retried then fails
      .mockRejectedValueOnce('raw-fail')
      .mockRejectedValueOnce('raw-fail-2')
      // AbortError -> 408
      .mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      .mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      // Network Error -> 0
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockRejectedValueOnce(new Error('ECONNRESET'));

    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();

    expect(await api.listSnippets()).toEqual([]);
    expect((await api.createSnippet({ name: 'a', command: 'b' })).id).toBe('wrapped');
    await expect(api.getInfo()).rejects.toMatchObject({
      status: 401,
      message: '认证失败：Bearer Token 无效',
    });
    await expect(api.getInfo()).rejects.toMatchObject({ status: 500, message: '请求失败 (500)' });

    const p503 = api.getInfo();
    const c503 = p503.catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await c503).toMatchObject({ status: 503 });

    const pRaw = api.getInfo();
    const cRaw = pRaw.catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await cRaw).toMatchObject({ status: 0, message: '网络请求失败' });

    const pAbort = api.getInfo();
    const cAbort = pAbort.catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await cAbort).toMatchObject({ status: 408 });

    const pNet = api.getInfo();
    const cNet = pNet.catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await cNet).toMatchObject({ status: 0, message: '网络不可达: ECONNRESET' });

    // Notify config wrapped under `notify` and bare config
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ notify: { notifyOnDone: true } }), { status: 200 }),
    );
    expect(await api.getNotifyConfig()).toEqual({ notifyOnDone: true });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ notifyOnDone: false }), { status: 200 }));
    expect(await api.getNotifyConfig()).toEqual({ notifyOnDone: false });
    // Usage config without config wrapper and with non-string feedUrl
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ feedUrl: 'https://f' }), { status: 200 }));
    expect(await api.getUsageConfig()).toEqual({ feedUrl: 'https://f' });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ feedUrl: 42 }), { status: 200 }));
    expect(await api.getUsageConfig()).toEqual({ feedUrl: '' });
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ config: { feedUrl: 'https://u' } }), { status: 200 }),
    );
    expect(await api.updateUsageConfig({ feedUrl: 'https://u' })).toEqual({ feedUrl: 'https://u' });
  });

  it('streams QuickChat SSE for demo mode (claude/codex/abort/empty) and real SSE (CRLF, errors, chunks)', async () => {
    const api = new PocketDeckApi('https://deck.example.com', 'tok');
    const apiNoTok = new PocketDeckApi('https://deck.example.com', '');

    // Pre-aborted signal returns immediately
    const preAbort = new AbortController();
    preAbort.abort();
    const preDelta = vi.fn();
    await api.streamQuickChat(
      { engine: 'codex', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: preDelta },
      preAbort.signal,
    );
    expect(preDelta).not.toHaveBeenCalled();

    // Demo mode streaming: long message with model, empty message without model, and mid-stream abort
    window.history.replaceState({}, '', '/?demo=1');
    vi.useFakeTimers();

    const chunks: string[] = [];
    const onDone = vi.fn();
    const okCtrl = new AbortController();
    const longText = '这是一个超过三十六个字符的长提示词用于测试演示模式的流式切片输出逻辑是否正常完成！';
    const demoPromise = api.streamQuickChat(
      { engine: 'codex', model: 'gpt-5.4', messages: [{ role: 'user', text: longText }] },
      { onDelta: (t) => chunks.push(t), onDone },
      okCtrl.signal,
    );
    await vi.runAllTimersAsync();
    await demoPromise;
    expect(chunks.join('')).toContain('codex · gpt-5.4');
    expect(onDone).toHaveBeenCalledTimes(1);

    const emptyChunks: string[] = [];
    const demoEmpty = api.streamQuickChat(
      { engine: 'claude', messages: [] },
      { onDelta: (t) => emptyChunks.push(t) },
    );
    await vi.runAllTimersAsync();
    await demoEmpty;
    expect(emptyChunks.join('')).toContain('claude');

    const abortCtrl = new AbortController();
    const abortChunks: string[] = [];
    const demoAbort = api.streamQuickChat(
      { engine: 'claude', messages: [{ role: 'user', text: 'hello' }] },
      {
        onDelta: (t) => {
          abortChunks.push(t);
          abortCtrl.abort();
        },
      },
      abortCtrl.signal,
    );
    await vi.advanceTimersByTimeAsync(10);
    await demoAbort;
    expect(abortChunks.length).toBeGreaterThanOrEqual(1);

    // Also cover abort inside loop timer callback
    const abortCtrl2 = new AbortController();
    const abortChunks2: string[] = [];
    const demoAbort2 = api.streamQuickChat(
      { engine: 'codex', messages: [{ role: 'user', text: 'hello world' }] },
      { onDelta: (t) => abortChunks2.push(t) },
      abortCtrl2.signal,
    );
    await vi.advanceTimersByTimeAsync(10);
    abortCtrl2.abort();
    await demoAbort2;
    expect(abortChunks2.length).toBeGreaterThanOrEqual(1);

    vi.useRealTimers();
    window.history.replaceState({}, '', '/');

    // Real SSE: error JSON, 401 non-JSON, 500 statusText fallback, missing body
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Quota hit' }), { status: 429 }))
      .mockResolvedValueOnce(new Response('not-json', { status: 401 }))
      .mockResolvedValueOnce(new Response('', { status: 500, statusText: 'Server Down' }))
      .mockResolvedValueOnce(new Response('', { status: 502, statusText: '' }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const errs: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      await apiNoTok.streamQuickChat(
        { engine: 'codex', messages: [{ role: 'user', text: 'q' }] },
        { onDelta: () => {}, onError: (m) => errs.push(m) },
      );
    }
    expect(errs).toEqual([
      'Quota hit',
      '认证失败：Bearer Token 无效',
      'Server Down',
      '请求失败 (502)',
      '响应不支持流式读取',
    ]);

    // Real SSE: valid deltas across chunks, CRLF, comments, blank data, invalid JSON, unknown event, done
    const deltas: string[] = [];
    const doneSpy = vi.fn();
    fetchMock.mockResolvedValueOnce(
      makeSseResponse([
        ': keepalive\r\n\r\n',
        'data:\r\n',
        'data: {not-json}\r\n',
        'data: {"type":"unknown"}\r\n',
        'data: {"type":"delta","text":""}\r\n',
        'data: {"type":"delta","text":"Hello "}\r\n',
        'data: {"type":"delta","text":"Codex"}\n',
        'data: {"type":"done"}\n',
      ]),
    );
    await api.streamQuickChat(
      { engine: 'codex', model: 'gpt-5.4', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: (t) => deltas.push(t), onDone: doneSpy },
    );
    expect(deltas).toEqual(['Hello ', 'Codex']);
    expect(doneSpy).toHaveBeenCalledTimes(1);

    // Real SSE: stream ends with trailing buffered line (no newline) containing error
    const errSpy = vi.fn();
    fetchMock.mockResolvedValueOnce(makeSseResponse(['data: {"type":"error","message":"boom"}']));
    await api.streamQuickChat(
      { engine: 'claude', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: () => {}, onError: errSpy },
    );
    expect(errSpy).toHaveBeenCalledWith('boom');

    // Real SSE: stream ends with empty error message -> default message
    const errSpy2 = vi.fn();
    fetchMock.mockResolvedValueOnce(makeSseResponse(['data: {"type":"error","message":""}\n']));
    await api.streamQuickChat(
      { engine: 'claude', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: () => {}, onError: errSpy2 },
    );
    expect(errSpy2).toHaveBeenCalledWith('流式对话出错');

    // Real SSE: trailing buffered delta without newline then EOF -> finishDone
    const eofDeltas: string[] = [];
    const eofDone = vi.fn();
    fetchMock.mockResolvedValueOnce(makeSseResponse(['data: {"type":"delta","text":"tail"}']));
    const eofCtrl = new AbortController();
    await api.streamQuickChat(
      { engine: 'claude', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: (t) => eofDeltas.push(t), onDone: eofDone },
      eofCtrl.signal,
    );
    expect(eofDeltas).toEqual(['tail']);
    expect(eofDone).toHaveBeenCalledTimes(1);

    // Real SSE: abort signal fires before fetch settles (non-AbortError still ignored when aborted)
    const preSignalErrCtrl = new AbortController();
    fetchMock.mockImplementationOnce(async () => {
      preSignalErrCtrl.abort();
      throw new Error('aborted-generic');
    });
    const ignoredErr = vi.fn();
    await api.streamQuickChat(
      { engine: 'codex', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: () => {}, onError: ignoredErr },
      preSignalErrCtrl.signal,
    );
    expect(ignoredErr).not.toHaveBeenCalled();

    // Real SSE: aborted mid-stream during reader.read()
    const midCtrl = new AbortController();
    fetchMock.mockImplementationOnce(async () => {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            midCtrl.abort();
            controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"skip"}\n'));
            controller.close();
          },
        }),
        { status: 200 },
      );
    });
    const midDelta = vi.fn();
    await api.streamQuickChat(
      { engine: 'codex', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: midDelta },
      midCtrl.signal,
    );
    expect(midDelta).not.toHaveBeenCalled();

    // Real SSE: fetch rejects with AbortError, Error, and non-Error
    const errSpy3 = vi.fn();
    fetchMock
      .mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      .mockRejectedValueOnce(new Error('drop'))
      .mockRejectedValueOnce('weird');
    await api.streamQuickChat(
      { engine: 'codex', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: () => {}, onError: errSpy3 },
    );
    await api.streamQuickChat(
      { engine: 'codex', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: () => {}, onError: errSpy3 },
    );
    await api.streamQuickChat(
      { engine: 'codex', messages: [{ role: 'user', text: 'hi' }] },
      { onDelta: () => {}, onError: errSpy3 },
    );
    expect(errSpy3).toHaveBeenNthCalledWith(1, '网络不可达: drop');
    expect(errSpy3).toHaveBeenNthCalledWith(2, '流式请求失败');
  });
});

describe('connection-help, drafts, file-ref, ssh-hosts, and storage complete coverage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('diagnoses all error categories and blank node names', () => {
    expect(diagnoseConnectionError(new ApiError('bad', 401, '/'), '  ').title).toContain('当前节点');
    expect(diagnoseConnectionError(new ApiError('', 429, '/'), 'N1').hint).toBe('尝试次数过多，请稍后再试');
    expect(diagnoseConnectionError(new ApiError('slow', 408, '/'), 'N1').kind).toBe('timeout');
    expect(diagnoseConnectionError(new ApiError('err', 502, '/'), 'N1').kind).toBe('server');
    expect(diagnoseConnectionError(new ApiError('other', 400, '/'), 'N1').kind).toBe('network');
  });

  it('covers drafts, viewed-at LRU eviction, collapsed groups, group-by, and storage errors', () => {
    expect(buildConversationDraftKey('herdr', 'w1:p1')).toBe('herdr:w1:p1');

    // Non-object JSON ignored
    window.localStorage.setItem('pd_conv_drafts_v1', '[]');
    expect(loadDraftMap()).toEqual({});
    window.localStorage.setItem('pd_conv_drafts_v1', JSON.stringify({ a: 'hi', b: '', c: 1 }));
    expect(loadDraftMap()).toEqual({ a: 'hi' });

    let drafts: Record<string, string> = {};
    for (let i = 0; i < 52; i += 1) {
      drafts = saveConversationDraft(drafts, `k${i}`, `draft ${i}`);
    }
    expect(Object.keys(drafts)).toHaveLength(50);
    expect(drafts.k0).toBeUndefined();
    drafts = saveConversationDraft(drafts, 'k51', '   ');
    expect(drafts.k51).toBeUndefined();

    window.localStorage.setItem('pd_agent_viewed_at_v1', JSON.stringify({ ok: 10, zero: 0, nan: 'x' }));
    expect(loadViewedAtMap()).toEqual({ ok: 10 });

    let viewed: Record<string, number> = {};
    for (let i = 0; i < 122; i += 1) {
      viewed = markConversationViewed(viewed, `v${i}`, 100 + i);
    }
    expect(Object.keys(viewed)).toHaveLength(120);
    expect(markManyConversationsViewed(viewed, [])).toBe(viewed);
    const bulk = markManyConversationsViewed(viewed, ['b1', 'b2', 'b3'], 999);
    expect(Object.keys(bulk)).toHaveLength(120);

    window.localStorage.setItem('pd_collapsed_groups_v1', JSON.stringify({ g1: true, g2: 'no' }));
    expect(loadCollapsedGroups()).toEqual({ g1: true });
    saveCollapsedGroups({ g1: false });
    expect(loadCollapsedGroups()).toEqual({ g1: false });

    expect(loadAgentGroupBy()).toBe('status');
    saveAgentGroupBy('project');
    expect(loadAgentGroupBy()).toBe('project');

    // Storage throws are swallowed
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(loadDraftMap()).toEqual({});
    expect(saveConversationDraft({}, 'a', 'b')).toEqual({ a: 'b' });
    expect(loadAgentGroupBy()).toBe('status');
    expect(() => saveAgentGroupBy('project')).not.toThrow();
  });

  it('covers file-ref parsing edge cases, malformed percent-encoding, and root resolution', () => {
    expect(parseFileRefTarget('')).toBeNull();
    expect(parseFileRefTarget('file://remotehost/workspace/a.ts')).toBeNull();
    expect(parseFileRefTarget('file://localhost/workspace/a%E0%A4%A.ts#L10-L20')).toEqual({
      path: '/workspace/a%E0%A4%A.ts',
      line: 10,
      endLine: 20,
    });
    expect(parseFileRefTarget('file:///workspace/a.ts#L5')).toEqual({ path: '/workspace/a.ts', line: 5 });
    expect(parseFileRefTarget('file:///workspace/a.ts#L10-L5')).toEqual({
      path: '/workspace/a.ts',
      line: 10,
    });
    expect(parseFileRefTarget('file://[invalid')).toBeNull();
    expect(parseFileRefTarget('/workspace/a.ts:12-20')).toEqual({
      path: '/workspace/a.ts',
      line: 12,
      endLine: 20,
    });
    expect(parseFileRefTarget('/workspace/a.ts:0')).toEqual({ path: '/workspace/a.ts:0' });
    expect(parseFileRefTarget('/workspace/a.ts:15-5')).toEqual({ path: '/workspace/a.ts', line: 15 });
    expect(parseFileRefTarget('/workspace/../etc/passwd')).toBeNull();
    expect(parseFileRefTarget('/')).toBeNull();
    expect(parseFileRefTarget('relative/path.ts')).toBeNull();
    expect(parseFileRefTarget('/workspace/dir/')).toEqual({ path: '/workspace/dir' });

    expect(resolveWorkspaceFileTarget('/')).toBeNull();
    expect(resolveWorkspaceFileTarget('/workspace/a.ts', { preferredCwd: '/' })).toEqual({
      cwd: '/',
      rel: 'workspace/a.ts',
    });
    expect(resolveWorkspaceFileTarget('/workspace/a.ts', { preferredCwd: '/workspace/a.ts' })).toEqual({
      cwd: '/workspace',
      rel: 'a.ts',
    });
    expect(resolveWorkspaceFileTarget('/workspace/a.ts', { preferredCwd: 'relative' })).toEqual({
      cwd: '/workspace',
      rel: 'a.ts',
    });
    expect(
      resolveWorkspaceFileTarget('/workspace/repo/src/x.ts', {
        knownCwds: [undefined, '/workspace', '/workspace/repo'],
      }),
    ).toEqual({ cwd: '/workspace/repo', rel: 'src/x.ts' });
    expect(resolveWorkspaceFileTarget('/topfile.txt')).toEqual({ cwd: '/', rel: 'topfile.txt' });
    expect(getParentRelDir('a/b/c.ts')).toBe('a/b');
    expect(getParentRelDir('single.ts')).toBe('');
  });

  it('covers ssh-hosts deduplication, git remotes, jump hosts, and empty entries', () => {
    expect(dedupeSshHosts(undefined)).toEqual([]);
    expect(getGpuHostCandidates(null)).toEqual([]);
    const entries: SshHostEntry[] = [
      { alias: 'git-box', user: 'git', hostname: '198.51.100.5' },
      { alias: 'github.com', hostname: '198.51.100.6' },
      { alias: 'gh-mirror', hostname: 'gitlab.com' },
      { alias: 'bastion-1', hostname: '198.51.100.1' },
      { alias: 'alias-only' },
      { alias: 'gpu', hostname: '198.51.100.20', user: 'mlops', proxyJump: ' , user@bastion-1:22' },
      { alias: 'A40', hostname: '198.51.100.20', user: 'mlops', proxyJump: ' , user@bastion-1:22' },
      { alias: 'A40', hostname: '198.51.100.20', user: 'mlops', proxyJump: ' , user@bastion-1:22' },
      { alias: 'gpu', hostname: '198.51.100.21', user: 'mlops' },
    ];
    const deduped = dedupeSshHosts(entries);
    expect(deduped.find((h) => h.alias === 'A40')?.otherAliases).toEqual(['gpu']);
    expect(deduped.find((h) => h.alias === 'bastion-1')?.isJumpHost).toBe(true);
    expect(getGpuHostCandidates(entries).map((h) => h.alias)).toEqual(['A40', 'gpu']);
  });

  it('covers storage edge cases, invalid URLs, crypto fallback, and storage exception paths', () => {
    expect(normalizeBaseUrl('   ')).toBe('');
    expect(isMachineIpLike(null)).toBe(true);
    expect(isMachineIpLike('[]')).toBe(true);
    expect(isMachineIpLike('')).toBe(true);
    expect(isMachineIpLike('https:///')).toBe(true);
    expect(isMachineIpLike('127.0.0.1')).toBe(true);
    expect(isMachineIpLike('203.0.113.5')).toBe(true);

    expect(pickFallbackNodeName({ serverAlias: 'srv-a' })).toBe('srv-a');
    expect(pickFallbackNodeName({ hostname: 'workbox' })).toBe('workbox');
    expect(pickFallbackNodeName({ baseUrl: 'https://deck.example.com' })).toBe('deck.example.com');
    expect(pickFallbackNodeName({ baseUrl: 'http://[bad' })).toBe('未命名节点');
    expect(pickFallbackNodeName({ baseUrl: 'http://127.0.0.1:8787' })).toBe('未命名节点');

    expect(getServerDisplayName({ name: 'My Box', baseUrl: 'http://127.0.0.1' }, 'lab')).toBe('My Box');
    expect(getServerDisplayName({ name: '127.0.0.1', baseUrl: 'http://127.0.0.1' }, 'lab')).toBe('lab');
    expect(getServerDisplayName({ name: '127.0.0.1', baseUrl: 'http://127.0.0.1' }, '127.0.0.1')).toBe(
      '未命名节点',
    );

    window.localStorage.setItem('pocketdeck.servers.v1', '{"not":"array"}');
    expect(loadServers()).toEqual([]);

    // crypto.randomUUID fallback
    const origCrypto = globalThis.crypto;
    vi.stubGlobal('crypto', undefined);
    const created = upsertServer({
      baseUrl: 'https://one.example.com',
      token: 't1',
      tailscaleIp: '100.64.0.1',
    });
    expect(created.saved.id).toMatch(/^srv_/);
    // Preserve tailscaleIp when updating without providing one
    const updated = upsertServer({ id: created.activeId, baseUrl: 'https://one.example.com', token: 't2' });
    expect(updated.saved.tailscaleIp).toBe('100.64.0.1');
    vi.stubGlobal('crypto', origCrypto);

    // renameServer blank name returns current list
    expect(renameServer(created.activeId, '   ')).toHaveLength(1);
    // removeServer for non-active id keeps activeServerId
    const second = upsertServer({ baseUrl: 'https://two.example.com', token: 't2' });
    expect(removeServer(created.activeId).activeId).toBe(second.activeId);
    // removeServer for last server sets activeId null
    expect(removeServer(second.activeId).activeId).toBeNull();
    saveActiveServerId(null);
    expect(loadActiveServerId()).toBeNull();
    expect(loadSelectedCwd()).toBe('');
    saveSelectedCwd('/ws');

    // Throwing localStorage branches
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('err');
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('err');
    });
    const remSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('err');
    });
    expect(loadServers()).toEqual([]);
    saveServers([]);
    expect(loadActiveServerId()).toBeNull();
    saveActiveServerId('a');
    saveActiveServerId(null);
    expect(loadSelectedCwd('a')).toBe('');
    saveSelectedCwd('/ws', 'a');
    saveSelectedCwd('', 'a');
    expect(loadLocalNotifyPrefs()).toEqual(DEFAULT_LOCAL_NOTIFY_PREFS);
    saveLocalNotifyPrefs(DEFAULT_LOCAL_NOTIFY_PREFS);
    getSpy.mockRestore();
    setSpy.mockRestore();
    remSpy.mockRestore();

    // Missing window.localStorage returns safe defaults
    const origLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { configurable: true, value: undefined });
    try {
      expect(loadServers()).toEqual([]);
      saveServers([]);
      expect(loadActiveServerId()).toBeNull();
      saveActiveServerId('x');
      expect(loadSelectedCwd('x')).toBe('');
      saveSelectedCwd('/ws', 'x');
      expect(loadLocalNotifyPrefs()).toEqual(DEFAULT_LOCAL_NOTIFY_PREFS);
      saveLocalNotifyPrefs(DEFAULT_LOCAL_NOTIFY_PREFS);
    } finally {
      if (origLocalStorage) {
        Object.defineProperty(window, 'localStorage', origLocalStorage);
      }
    }

    // Throwing window.localStorage getter hits safeStorage catch
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('security error');
      },
    });
    try {
      expect(loadServers()).toEqual([]);
    } finally {
      if (origLocalStorage) {
        Object.defineProperty(window, 'localStorage', origLocalStorage);
      }
    }
  });
});
