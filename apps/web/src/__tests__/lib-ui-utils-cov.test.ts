const { mockHaptics, mockLocalNotifications } = vi.hoisted(() => ({
  mockHaptics: {
    impact: vi.fn(),
    notification: vi.fn(),
  },
  mockLocalNotifications: {
    checkPermissions: vi.fn(),
    requestPermissions: vi.fn(),
    createChannel: vi.fn(),
    schedule: vi.fn(),
  },
}));

vi.mock('@capacitor/haptics', () => ({
  Haptics: mockHaptics,
  ImpactStyle: { Light: 'LIGHT', Medium: 'MEDIUM' },
  NotificationType: { Success: 'SUCCESS', Warning: 'WARNING', Error: 'ERROR' },
}));

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: mockLocalNotifications,
}));

import { Capacitor } from '@capacitor/core';
import type { HerdrAgentInfo, ServerInfo } from '@pocket-deck/shared';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectCodeLanguage, highlightCodeLines, TOKEN_COLOR_VAR } from '../lib/code-highlight';
import {
  enterBrowserFullscreen,
  getFullscreenElement,
  isFullscreenSupported,
  isNativeOrStandaloneDisplay,
  toggleBrowserFullscreen,
  useBrowserFullscreen,
} from '../lib/fullscreen';
import { escapeHtml, renderMarkdownToHtml } from '../lib/markdown';
import {
  ensureLocalNotificationPermission,
  getLocalNotificationStatus,
  isNativePlatform,
  notifyAgentEvent,
  resolveAppBasePath,
  sendTestLocalNotification,
  triggerHaptic,
} from '../lib/notifications';
import {
  evaluateHerdrNotificationEvents,
  evaluateSystemHealthAlerts,
  formatExternalNotifyEvent,
  formatNotifySourceName,
  formatStructuredNotification,
  summarizeNotifyContent,
  type TrackedAgentSnapshot,
} from '../lib/notify-rules';
import { forceReloadWebApp } from '../lib/pwa-update';
import { saveLocalNotifyPrefs } from '../lib/storage';
import {
  consumeOneshotModifiers,
  cycleModifier,
  DEFAULT_MODIFIERS,
  encodePrintableKey,
  encodeSpecialKey,
  type SpecialTerminalKey,
} from '../lib/terminal-keys';
import {
  applyTerminalScrollStep,
  attachTerminalTouchScroll,
  computePxPerScrollStep,
  computeTouchVelocity,
  type TerminalScrollTarget,
} from '../lib/terminal-scroll';
import { applyTheme, loadThemePref, resolveTheme } from '../lib/theme';
import {
  buildWorkspaceSuggestions,
  buildWorkspaceTree,
  collectWorkspaceBranchPaths,
  computeRelativeBrowsePath,
  filterWorkspaceTree,
  getDefaultExpandedTreePaths,
  getParentDisplayPath,
  getPathBasename,
  getPinnedWorkspaceSuggestions,
  isStaleWorkspacePath,
  joinBrowsePath,
  loadRecentWorkspaces,
  normalizeDirPath,
  pruneStaleRecentWorkspaces,
  recordRecentWorkspace,
  removeRecentWorkspace,
  shortenPathForDisplay,
} from '../lib/workspace-picker';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeTerm(overrides?: Partial<TerminalScrollTarget>): TerminalScrollTarget {
  return {
    cols: 80,
    rows: 24,
    element: null,
    buffer: { active: { type: 'normal' } },
    modes: { mouseTrackingMode: 'none', applicationCursorKeysMode: false },
    scrollLines: vi.fn(),
    ...overrides,
  };
}

function makeTouchEvent(type: string, points: Array<{ x: number; y: number }>): TouchEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
  Object.defineProperty(ev, 'touches', {
    value: points.map((p) => ({ clientX: p.x, clientY: p.y })),
  });
  return ev;
}

describe('code-highlight complete coverage', () => {
  it('detects all supported languages and tokenizes multi-line comments, strings, escapes, props, and numbers', () => {
    expect(detectCodeLanguage('Dockerfile')).toBe('sh');
    expect(detectCodeLanguage('Makefile')).toBe('sh');
    expect(detectCodeLanguage('.env.local')).toBe('sh');
    expect(detectCodeLanguage('app.ts')).toBe('js');
    expect(detectCodeLanguage('mod.py')).toBe('py');
    expect(detectCodeLanguage('data.json')).toBe('json');
    expect(detectCodeLanguage('styles.css')).toBe('css');
    expect(detectCodeLanguage('cfg.yml')).toBe('yaml');
    expect(detectCodeLanguage('a.c')).toBe('c');
    expect(detectCodeLanguage('a.h')).toBe('c');
    expect(detectCodeLanguage('a.cc')).toBe('c');
    expect(detectCodeLanguage('a.cpp')).toBe('c');
    expect(detectCodeLanguage('a.hpp')).toBe('c');
    expect(detectCodeLanguage('styles.scss')).toBe('css');
    expect(detectCodeLanguage('App.vue')).toBe('markup');
    expect(detectCodeLanguage('Cargo.toml')).toBe('yaml');
    expect(detectCodeLanguage('lib.rs')).toBe('rust');
    expect(detectCodeLanguage('main.go')).toBe('go');
    expect(detectCodeLanguage('kernel.cu')).toBe('c');
    expect(detectCodeLanguage('schema.sql')).toBe('sql');
    expect(detectCodeLanguage('README')).toBe('plain');

    expect(TOKEN_COLOR_VAR.kw).toBe('var(--syn-kw)');

    // Plain empty & non-empty lines
    expect(highlightCodeLines('\nhello', 'plain')).toEqual([[], [{ kind: 'plain', text: 'hello' }]]);

    // Block comments spanning lines + inline block comments + line comments + escaped strings + props + hex nums
    const js = highlightCodeLines(
      '/* open\nmiddle\nclose */ const x = { key: "a\\"b", n: 0x1F }; // tail\n/* unclosed\nstill cm',
      'js',
    );
    expect(js[1]![0]?.kind).toBe('cm');
    expect(js[2]!.some((t) => t.kind === 'prop' && t.text === 'key')).toBe(true);
    expect(js[2]!.some((t) => t.kind === 'num' && t.text === '0x1F')).toBe(true);
    expect(js[4]![0]?.kind).toBe('cm');

    // Rust `::` must not be highlighted as prop
    const rs = highlightCodeLines('std::vec::Vec::new(); let a: i32 = 1;', 'rust');
    expect(rs[0]!.some((t) => t.kind === 'prop' && t.text === 'a')).toBe(true);

    // CSS hyphenated prop
    const css = highlightCodeLines('.a { background-color: #fff; /* ok */ }', 'css');
    expect(css[0]!.some((t) => t.kind === 'prop' && t.text === 'background-color')).toBe(true);

    // Unclosed markup comment
    const markup = highlightCodeLines('<div id="x"><!-- open comment\n<b>', 'markup');
    expect(markup[0]!.some((t) => t.kind === 'cm')).toBe(true);

    // Backtick template strings in js vs non-template in py, plus yaml key:value without space
    expect(highlightCodeLines('const s = `hi`;', 'js')[0]!.some((t) => t.kind === 'str')).toBe(true);
    expect(highlightCodeLines('`x`', 'py')[0]![0]?.kind).toBe('plain');
    expect(highlightCodeLines('key:val', 'yaml')[0]!.some((t) => t.kind === 'prop')).toBe(true);

    // YAML leading whitespace + key: value + comment
    const yaml = highlightCodeLines('  host: "localhost"\n  # cmt', 'yaml');
    expect(yaml[0]!.some((t) => t.kind === 'prop' && t.text === 'host')).toBe(true);
  });
});

describe('fullscreen 100% coverage', () => {
  const origMatchMedia = window.matchMedia;

  afterEach(() => {
    delete window.PocketDeckAndroid;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMatchMedia });
    for (const k of [
      'fullscreenElement',
      'webkitFullscreenElement',
      'fullscreenEnabled',
      'webkitFullscreenEnabled',
      'exitFullscreen',
      'webkitExitFullscreen',
    ]) {
      delete (document as unknown as Record<string, unknown>)[k];
    }
    for (const el of [document.documentElement, document.body]) {
      delete (el as unknown as Record<string, unknown>).requestFullscreen;
      delete (el as unknown as Record<string, unknown>).webkitRequestFullscreen;
    }
    vi.restoreAllMocks();
  });

  it('covers native/standalone detection, support check, enter fallbacks, toggle, and hook', async () => {
    // Native Android
    window.PocketDeckAndroid = {};
    expect(isNativeOrStandaloneDisplay()).toBe(true);
    expect(isFullscreenSupported()).toBe(false);
    delete window.PocketDeckAndroid;

    // matchMedia standalone / throw
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((q: string) => ({ matches: q.includes('standalone') })),
    });
    expect(isNativeOrStandaloneDisplay()).toBe(true);

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => {
        throw new Error('mm err');
      }),
    });
    expect(isNativeOrStandaloneDisplay()).toBe(false);

    // iOS navigator.standalone (restore working matchMedia first)
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    });
    Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: true });
    expect(isNativeOrStandaloneDisplay()).toBe(true);
    Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: false });

    // Disabled fullscreen flags
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false });
    Object.defineProperty(document, 'webkitFullscreenEnabled', { configurable: true, value: false });
    expect(isFullscreenSupported()).toBe(false);

    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(async (opts?: unknown) => {
        if (opts) throw new Error('opts rejected');
      }),
    });
    expect(isFullscreenSupported()).toBe(true);
    expect(await enterBrowserFullscreen()).toBe(true);

    // Already fullscreen returns true immediately
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: document.documentElement,
    });
    expect(getFullscreenElement()).toBe(document.documentElement);
    expect(await enterBrowserFullscreen()).toBe(true);

    // Toggle exit via standard exitFullscreen
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: vi.fn(async () => {
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
      }),
    });
    expect(await toggleBrowserFullscreen()).toEqual({ ok: true, active: false });

    // Webkit exit fallback & exit failure
    Object.defineProperty(document, 'webkitFullscreenElement', {
      configurable: true,
      value: document.body,
    });
    delete (document as unknown as Record<string, unknown>).exitFullscreen;
    Object.defineProperty(document, 'webkitExitFullscreen', {
      configurable: true,
      value: vi.fn(async () => {
        throw new Error('exit failed');
      }),
    });
    expect(await toggleBrowserFullscreen()).toEqual({ ok: false, active: true });

    Object.defineProperty(document, 'webkitExitFullscreen', {
      configurable: true,
      value: vi.fn(async () => {
        Object.defineProperty(document, 'webkitFullscreenElement', { configurable: true, value: null });
      }),
    });
    expect(await toggleBrowserFullscreen()).toEqual({ ok: true, active: false });

    // Root fails both standard + webkit -> falls back to body
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(async () => {
        throw new Error('no root');
      }),
    });
    Object.defineProperty(document.documentElement, 'webkitRequestFullscreen', {
      configurable: true,
      value: vi.fn(async () => {
        throw new Error('no root webkit');
      }),
    });
    Object.defineProperty(document.body, 'webkitRequestFullscreen', {
      configurable: true,
      value: vi.fn(async () => {}),
    });
    expect(await toggleBrowserFullscreen()).toEqual({ ok: true, active: true });

    // Neither element has fullscreen API -> false; also check each vendor/body branch individually
    delete (document.documentElement as unknown as Record<string, unknown>).requestFullscreen;
    delete (document.documentElement as unknown as Record<string, unknown>).webkitRequestFullscreen;
    delete (document.body as unknown as Record<string, unknown>).webkitRequestFullscreen;
    expect(isFullscreenSupported()).toBe(false);
    Object.defineProperty(document.documentElement, 'webkitRequestFullscreen', {
      configurable: true,
      value: vi.fn(),
    });
    expect(isFullscreenSupported()).toBe(true);
    delete (document.documentElement as unknown as Record<string, unknown>).webkitRequestFullscreen;
    Object.defineProperty(document.body, 'requestFullscreen', { configurable: true, value: vi.fn() });
    expect(isFullscreenSupported()).toBe(true);
    delete (document.body as unknown as Record<string, unknown>).requestFullscreen;
    Object.defineProperty(document.body, 'webkitRequestFullscreen', { configurable: true, value: vi.fn() });
    expect(isFullscreenSupported()).toBe(true);
    delete (document.body as unknown as Record<string, unknown>).webkitRequestFullscreen;
    expect(await enterBrowserFullscreen()).toBe(false);

    // React hook test (both supported=true and supported=false)
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(async () => {}),
    });
    let latest: ReturnType<typeof useBrowserFullscreen> | null = null;
    // biome-ignore lint/correctness/noComponentHookFactories: local hook harness for useBrowserFullscreen test
    function Harness() {
      latest = useBrowserFullscreen();
      return null;
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(Harness));
    });
    expect(latest!.supported).toBe(true);
    await act(async () => {
      await latest!.toggle();
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    await act(async () => {
      root.unmount();
    });
    // Also mount when unsupported
    delete (document.documentElement as unknown as Record<string, unknown>).requestFullscreen;
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(React.createElement(Harness));
    });
    expect(latest!.supported).toBe(false);
    await act(async () => {
      root2.unmount();
    });
    container.remove();

    // Missing document.documentElement hits requestElementFullscreen(!el)
    const docElDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'documentElement');
    const bodyDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'body');
    Object.defineProperty(document, 'documentElement', { configurable: true, value: null });
    Object.defineProperty(document, 'body', { configurable: true, value: null });
    expect(await enterBrowserFullscreen()).toBe(false);
    if (docElDesc) Object.defineProperty(document, 'documentElement', docElDesc);
    else delete (document as { documentElement?: unknown }).documentElement;
    if (bodyDesc) Object.defineProperty(document, 'body', bodyDesc);
    else delete (document as { body?: unknown }).body;

    // SSR no-document guards
    const origDoc = globalThis.document;
    const origWin = globalThis.window;
    vi.stubGlobal('document', undefined);
    vi.stubGlobal('window', undefined);
    try {
      expect(isNativeOrStandaloneDisplay()).toBe(false);
      expect(getFullscreenElement()).toBeNull();
      expect(isFullscreenSupported()).toBe(false);
      expect(await enterBrowserFullscreen()).toBe(false);
      expect(await toggleBrowserFullscreen()).toEqual({ ok: false, active: false });
    } finally {
      vi.stubGlobal('document', origDoc);
      vi.stubGlobal('window', origWin);
    }
  });
});

describe('markdown remaining branch coverage', () => {
  it('covers file refs, chip lists, currency/math edge cases, nested lists, blockquotes, and tables', () => {
    expect(renderMarkdownToHtml('')).toBe('');
    expect(escapeHtml('<&>"\'')).toBe('&lt;&amp;&gt;&quot;&#39;');

    // file:// edge cases: malformed percent-encoding, remote host, empty path, hash range
    expect(renderMarkdownToHtml('[bad](file://remote/a.ts)')).toContain('bad');
    expect(renderMarkdownToHtml('[empty](file:///%00)')).toContain('data-pd-file-path="/"');
    expect(renderMarkdownToHtml('[blank]()')).toContain('[blank]()');
    expect(renderMarkdownToHtml('a · ')).toContain('a ·');
    expect(renderMarkdownToHtml('普通：[bad](javascript:void) · `x`')).not.toContain('pd-chip-line');
    expect(renderMarkdownToHtml('Use $10XYZ$ and $$$a$$ and \\[unclosed and \\(unclosed')).toContain(
      '$10XYZ$',
    );
    expect(renderMarkdownToHtml('prefix \\[x\\] suffix and $12-1,$')).toContain('pd-math-block');
    expect(renderMarkdownToHtml('> a\n> b\n> $$\n> x=1\n> $$\n> \n> $$\n> y=2\n> $$')).toContain(
      '<blockquote>',
    );
    expect(renderMarkdownToHtml('Trailing $12,$ and $x$ and \\[\n\\]\n\\[   \\]')).toContain('$12,$');
    expect(renderMarkdownToHtml('Plain: foo · bar · baz')).not.toContain('pd-chip-line');
    expect(renderMarkdownToHtml('`a.ts` · `b.ts`')).toContain('pd-chip-row');
    expect(renderMarkdownToHtml('alpha_1.json · beta_2.json · gamma')).toContain('pd-chip-row');
    expect(renderMarkdownToHtml('Table\n| a | b |\n| --- | --- |\n| 1 |')).toContain('pd-table-card');
    expect(renderMarkdownToHtml('$$first\nmid\nlast$$')).toContain('pd-math-block');
    expect(renderMarkdownToHtml('$$\nmid\n```\ncode\n```')).toContain('pd-code-block');
    expect(renderMarkdownToHtml('\\[first\nmid\nlast\\]')).toContain('pd-math-block');
    expect(renderMarkdownToHtml('产物：[a](file:///ws/a.ts) · alpha_1.json')).toContain('pd-chip-line');
    expect(renderMarkdownToHtml('[enc](file:///workspace/a%E0%A4%A.ts#L2-L4)')).toContain(
      'data-pd-file-path="/workspace/a%E0%A4%A.ts:2-4"',
    );
    expect(renderMarkdownToHtml('[rel](/relative/link)')).toContain('href="/relative/link"');
    expect(renderMarkdownToHtml('[js](javascript:alert(1))')).not.toContain('href=');
    expect(renderMarkdownToHtml('[badurl](http://[invalid)')).not.toContain('href=');

    // Chip list variations
    expect(
      renderMarkdownToHtml('产物：[a](file:///ws/a.ts) · [web](https://example.com) · `b.ts` · foo_bar.json'),
    ).toContain('pd-chip-line');
    expect(renderMarkdownToHtml('结果：alpha_1.json · beta_2.json · gamma_3')).toContain('pd-chip-row');
    expect(renderMarkdownToHtml('普通：[bad](javascript:alert(1)) · `x`')).not.toContain('pd-chip-line');
    expect(renderMarkdownToHtml('只有一项：foo_bar.json · 普通中文说明')).not.toContain('pd-chip-line');

    // Math edge cases: escaped dollar, unmatched $$, \[...\] multi-line + unclosed, math inside blockquote
    expect(renderMarkdownToHtml('Price is \\$10 and $$unclosed')).toContain('$10');
    expect(
      renderMarkdownToHtml('Use $PATH/ and $PATH,$s and $10USD$ and $12 foo$ and $12,$ and $10$'),
    ).toContain('pd-math-inline');
    expect(renderMarkdownToHtml('| col |\n| --- |\n| \\[x\\] and $10USD$ |')).toContain('pd-math-block');
    expect(renderMarkdownToHtml('Inline $$a+b$$ and \\(c+d\\) and \\[e+f\\]')).toContain('pd-math-block');
    expect(renderMarkdownToHtml('$$\nx=1\n$$\n\n---\n\n- item\n\n\t  continuation\n\t  - nested')).toContain(
      '<hr',
    );
    expect(renderMarkdownToHtml('\\[\na + b\n\\]')).toContain('pd-math-block');
    expect(renderMarkdownToHtml('\\[x^2\\]')).toContain('pd-math-block');
    expect(renderMarkdownToHtml('\\[\nunclosed\n```\ncode\n```')).toContain('pd-code-block');
    expect(renderMarkdownToHtml('> line 1\n> $$\nx=1\n$$\n> line 2')).toContain('<blockquote>');

    // Table with escaped pipe, math pipe, alignments, and inline HTML tags
    const tableMd = [
      '| Left | Center | Right | Plain |',
      '| :--- | :---: | ---: | --- |',
      '| `a\\|b` | $x\\|y$ | <b>ok</b> <i>i</i> <del>d</del> <code>c</code> | <kbd>K</kbd><br/>2 |',
    ].join('\n');
    expect(renderMarkdownToHtml(tableMd)).toContain('text-align:center');

    // Ordered list with explicit start & jump value, loose nested sublist, tabs, and unclosed fence
    const listMd = '3. first\n\n\t- child\n\n6. jumped\n\n```ts\nconst x = 1';
    const html = renderMarkdownToHtml(listMd);
    expect(html).toContain('<ol start="3">');
    expect(html).toContain('<li value="6">');
    expect(html).toContain('<ul>');
    expect(html).toContain('pd-code-block');
  });
});

describe('notifications 100% coverage', () => {
  const origNotification = globalThis.Notification;

  afterEach(() => {
    window.localStorage.clear();
    Object.defineProperty(globalThis, 'Notification', { configurable: true, value: origNotification });
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    delete (navigator as unknown as Record<string, unknown>).vibrate;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('covers native Capacitor notification & haptic paths', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockImplementation(() => {
      throw new Error('cap err');
    });
    expect(isNativePlatform()).toBe(false);

    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    mockLocalNotifications.checkPermissions
      .mockResolvedValueOnce({ display: 'granted' })
      .mockResolvedValueOnce({ display: 'denied' })
      .mockResolvedValueOnce({ display: 'prompt' })
      .mockRejectedValueOnce(new Error('err'));

    expect(await getLocalNotificationStatus()).toBe('granted');
    expect(await getLocalNotificationStatus()).toBe('denied');
    expect(await getLocalNotificationStatus()).toBe('prompt');
    expect(await getLocalNotificationStatus()).toBe('unsupported');

    mockLocalNotifications.createChannel.mockRejectedValueOnce(new Error('ch err'));
    mockLocalNotifications.requestPermissions
      .mockResolvedValueOnce({ display: 'granted' })
      .mockResolvedValueOnce({ display: 'denied' })
      .mockResolvedValueOnce({ display: 'prompt' });
    mockLocalNotifications.checkPermissions
      .mockResolvedValueOnce({ display: 'prompt' })
      .mockResolvedValueOnce({ display: 'denied' })
      .mockResolvedValueOnce({ display: 'prompt' })
      .mockRejectedValueOnce(new Error('perm err'));

    expect(await ensureLocalNotificationPermission()).toBe('granted');
    expect(mockLocalNotifications.createChannel).toHaveBeenCalled();
    expect(await ensureLocalNotificationPermission()).toBe('denied');
    expect(await ensureLocalNotificationPermission()).toBe('prompt');
    expect(await ensureLocalNotificationPermission()).toBe('unsupported');

    // Haptics all 5 kinds + disabled + throw fallback
    mockHaptics.impact.mockResolvedValue(undefined);
    mockHaptics.notification.mockResolvedValue(undefined);
    for (const k of ['light', 'medium', 'success', 'warning', 'error'] as const) {
      await triggerHaptic(k);
    }
    expect(mockHaptics.impact).toHaveBeenCalledTimes(2);
    expect(mockHaptics.notification).toHaveBeenCalledTimes(3);

    mockHaptics.impact.mockRejectedValueOnce(new Error('haptic err'));
    mockHaptics.notification
      .mockRejectedValueOnce(new Error('haptic warn err'))
      .mockRejectedValueOnce(new Error('haptic err'));
    const vibrateSpy = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrateSpy });
    await triggerHaptic('light');
    await triggerHaptic('warning');
    expect(vibrateSpy).toHaveBeenCalledWith(20);
    expect(vibrateSpy).toHaveBeenCalledWith([40, 40, 60]);
    vibrateSpy.mockImplementationOnce(() => {
      throw new Error('vib err');
    });
    await triggerHaptic('error');

    saveLocalNotifyPrefs({ enabled: true, hapticsEnabled: false, notifyOnDone: true, notifyOnBlocked: true });
    await triggerHaptic('light');

    // Native sendTestLocalNotification: ok, fail, denied, unsupported
    mockLocalNotifications.checkPermissions
      .mockResolvedValueOnce({ display: 'granted' })
      .mockResolvedValueOnce({ display: 'granted' })
      .mockResolvedValueOnce({ display: 'denied' })
      .mockRejectedValueOnce(new Error('err'));
    mockLocalNotifications.requestPermissions.mockResolvedValueOnce({ display: 'denied' });
    mockLocalNotifications.schedule
      .mockResolvedValueOnce({ notifications: [] })
      .mockRejectedValueOnce(new Error('sched fail'));

    expect((await sendTestLocalNotification()).ok).toBe(true);
    expect((await sendTestLocalNotification()).ok).toBe(false);
    expect((await sendTestLocalNotification()).permission).toBe('denied');
    expect((await sendTestLocalNotification()).permission).toBe('unsupported');

    // notifyAgentEvent native: granted, denied, schedule throws, prefs gates, dedup & >60 clear
    mockLocalNotifications.checkPermissions
      .mockResolvedValueOnce({ display: 'denied' })
      .mockResolvedValueOnce({ display: 'granted' })
      .mockRejectedValueOnce(new Error('err'));
    mockLocalNotifications.schedule.mockResolvedValue({ notifications: [] });
    await notifyAgentEvent({ title: 'T1', body: 'B1', kind: 'done' });
    await notifyAgentEvent({ title: 'T2', body: 'B2', kind: 'blocked' });
    await notifyAgentEvent({ title: 'T2', body: 'B2', kind: 'blocked' }); // dedup hit
    await notifyAgentEvent({ title: 'T3', body: 'B3', kind: 'error' });

    // >60 dedup entries clears map cleanly
    for (let i = 0; i < 62; i += 1) {
      await notifyAgentEvent({ title: `D${i}`, body: 'B', kind: 'done' });
    }
    saveLocalNotifyPrefs({ enabled: false, hapticsEnabled: true, notifyOnDone: true, notifyOnBlocked: true });
    await notifyAgentEvent({ title: 'off', body: 'b', kind: 'done' });
    saveLocalNotifyPrefs({
      enabled: true,
      hapticsEnabled: true,
      notifyOnDone: false,
      notifyOnBlocked: false,
    });
    await notifyAgentEvent({ title: 'done-off', body: 'b', kind: 'done' });
    await notifyAgentEvent({ title: 'blk-off', body: 'b', kind: 'blocked' });
  });

  it('covers web Notification API, SW registration paths, onclick handler, and unsupported guards', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    delete (globalThis as unknown as Record<string, unknown>).Notification;
    expect(await getLocalNotificationStatus()).toBe('unsupported');
    expect(await ensureLocalNotificationPermission()).toBe('unsupported');

    let perm: NotificationPermission = 'default';
    let lastNotif: { onclick?: () => void; close: ReturnType<typeof vi.fn> } | null = null;
    class FakeNotification {
      static get permission() {
        return perm;
      }
      static requestPermission = vi.fn(async () => perm);
      onclick?: () => void;
      close = vi.fn();
      constructor() {
        lastNotif = this;
      }
    }
    Object.defineProperty(globalThis, 'Notification', { configurable: true, value: FakeNotification });

    expect(await getLocalNotificationStatus()).toBe('prompt');
    perm = 'denied';
    expect(await getLocalNotificationStatus()).toBe('denied');
    expect(await ensureLocalNotificationPermission()).toBe('denied');
    perm = 'default';
    expect(await ensureLocalNotificationPermission()).toBe('prompt');
    expect((await sendTestLocalNotification()).permission).toBe('prompt');
    FakeNotification.requestPermission.mockResolvedValueOnce('granted');
    expect(await ensureLocalNotificationPermission()).toBe('granted');
    FakeNotification.requestPermission.mockRejectedValueOnce(new Error('req err'));
    expect(await ensureLocalNotificationPermission()).toBe('unsupported');
    perm = 'granted';
    expect(await getLocalNotificationStatus()).toBe('granted');
    expect(await ensureLocalNotificationPermission()).toBe('granted');

    // SW active showNotification succeeds + resolveAppBasePath branches
    expect(resolveAppBasePath('deck')).toBe('/deck/');
    expect(resolveAppBasePath('/app/')).toBe('/app/');
    expect(resolveAppBasePath('')).toBe('/');
    expect(resolveAppBasePath('   ')).toBe('/');
    saveLocalNotifyPrefs({ enabled: true, hapticsEnabled: true, notifyOnDone: true, notifyOnBlocked: true });
    const showNotification = vi.fn(async () => {});
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => ({ active: {}, showNotification })),
        ready: Promise.resolve({ showNotification }),
      },
    });
    expect((await sendTestLocalNotification()).ok).toBe(true);
    expect(showNotification).toHaveBeenCalled();

    // Flip Notification.permission to denied on second read so showWebSystemNotification returns false
    let readCount = 0;
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      value: {
        get permission() {
          readCount += 1;
          return readCount === 1 ? 'granted' : 'denied';
        },
        requestPermission: async () => 'granted',
      },
    });
    expect((await sendTestLocalNotification()).ok).toBe(false);
    Object.defineProperty(globalThis, 'Notification', { configurable: true, value: FakeNotification });

    // Reset modules so notifyAgentEvent hits !channelInitialized in native mode
    vi.resetModules();
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    mockLocalNotifications.checkPermissions.mockResolvedValueOnce({ display: 'granted' });
    mockLocalNotifications.createChannel.mockRejectedValueOnce(new Error('ch'));
    mockLocalNotifications.schedule.mockResolvedValueOnce({ notifications: [] });
    const freshNotif = await import('../lib/notifications');
    await freshNotif.notifyAgentEvent({ title: 'FreshInit', body: 'b', kind: 'error' });
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);

    // SW not active -> ready timeout -> falls back to Notification constructor
    vi.useFakeTimers();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => undefined),
        ready: new Promise(() => {}),
      },
    });
    const notifyPromise = notifyAgentEvent({
      title: '完成!',
      body: 'ok',
      kind: 'blocked',
      agentTarget: 'w1:p1',
      forceWhenVisible: true,
    });
    await vi.advanceTimersByTimeAsync(1600);
    await notifyPromise;
    vi.useRealTimers();
    expect(lastNotif).not.toBeNull();
    const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {
      throw new Error('no focus');
    });
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent').mockImplementation(() => {
      throw new Error('no dispatch');
    });
    lastNotif!.close.mockImplementation(() => {
      throw new Error('no close');
    });
    lastNotif!.onclick?.();
    focusSpy.mockRestore();
    dispatchSpy.mockRestore();

    // Hidden document guard skips notification when !forceWhenVisible
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    await notifyAgentEvent({ title: 'SkipVisible', body: 'b', kind: 'done', forceWhenVisible: false });

    // Non-ASCII title tag & empty title tag & SW throw & Notification constructor throw
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => {
          throw new Error('sw err');
        }),
      },
    });
    await notifyAgentEvent({ title: '中文标题', body: 'b', kind: 'error', forceWhenVisible: true });
    await notifyAgentEvent({ title: '   ', body: 'b', kind: 'error', forceWhenVisible: true });

    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      value: class {
        static permission = 'granted';
        static requestPermission = async () => 'granted';
        constructor() {
          throw new Error('Illegal constructor');
        }
      },
    });
    expect((await sendTestLocalNotification()).ok).toBe(false);
  });
});

describe('notify-rules complete branch coverage', () => {
  const makeAgent = (overrides: Partial<HerdrAgentInfo> = {}): HerdrAgentInfo => ({
    paneId: 'w1:p1',
    workspaceId: 'w1',
    workspaceLabel: 'repo',
    tabId: 't1',
    terminalId: 'tm1',
    agent: 'codex',
    agentStatus: 'working',
    cwd: '/workspace/repo',
    focused: false,
    ...overrides,
  });

  it('covers formatters, external events, herdr diffs, and critical health alerts', () => {
    expect(formatNotifySourceName('')).toBe('PocketDeck');
    expect(formatNotifySourceName('codex')).toBe('Codex');
    expect(formatNotifySourceName('claude')).toBe('Claude');
    expect(formatNotifySourceName('custom')).toBe('custom');

    expect(summarizeNotifyContent('', 'fb')).toBe('fb');
    expect(summarizeNotifyContent('a'.repeat(100), 'fb', 20).endsWith('…')).toBe(true);
    expect(formatStructuredNotification({ source: 'Codex', targetLabel: 'codex', reason: '' }).title).toBe(
      '[Codex] 提醒',
    );

    expect(
      formatExternalNotifyEvent({
        id: 1,
        timestamp: '',
        title: 't',
        reason: 'r',
        body: 'b',
        level: 'error',
      }).kind,
    ).toBe('error');
    expect(
      formatExternalNotifyEvent({
        id: 2,
        timestamp: '',
        title: 't',
        body: 'b',
        level: 'warn',
      }).kind,
    ).toBe('blocked');
    expect(
      formatExternalNotifyEvent({
        id: 3,
        timestamp: '',
        title: 't',
        body: 'b',
        level: 'ok',
        source: 'ci',
      }).kind,
    ).toBe('done');

    const prevMap = new Map<string, TrackedAgentSnapshot>([
      ['w1:p1', { status: 'working', label: 'repo', agent: 'claude', lastActivityMs: 0 }],
      ['w2:p1', { status: 'done', label: 'r2', agent: 'codex', lastActivityMs: 1000 }],
      ['w3:p1', { status: 'blocked', label: 'r3', agent: 'codex', lastActivityMs: 0 }],
      ['w4:p1', { status: 'idle', label: 'r4', agent: 'agy', lastActivityMs: 0 }],
      ['w6:p1', { status: 'blocked', label: 'r6', agent: 'codex', lastActivityMs: 0 }],
    ]);

    const events = evaluateHerdrNotificationEvents({
      prevMap,
      initialized: true,
      documentHidden: true,
      activeChatPaneId: null,
      nextAgents: [
        makeAgent({ paneId: '', workspaceLabel: 'skip' }),
        makeAgent({ paneId: 'w1:p1', agent: 'claude', agentStatus: 'idle' }),
        makeAgent({
          paneId: 'w2:p1',
          agent: 'codex',
          agentStatus: 'done',
          lastActivityAt: new Date(9000).toISOString(),
        }),
        makeAgent({ paneId: 'w3:p1', agent: 'codex', agentStatus: 'blocked' }),
        makeAgent({
          paneId: 'w5:p1',
          agent: 'codex',
          agentStatus: 'blocked',
          workspaceLabel: undefined,
          lastActivityAt: 'bad',
        }),
      ],
    });
    expect(events.map((e) => e.kind)).toEqual(['done', 'done', 'blocked', 'error']);

    // Health alerts under threshold, over threshold, and cooldown-suppressed
    const cooldown = new Map<string, number>();
    const info = {
      system: {
        diskTotalBytes: 100,
        diskUsedBytes: 98,
        memTotalBytes: 100,
        memUsedBytes: 97,
      },
    } as ServerInfo;
    expect(
      evaluateSystemHealthAlerts({ serverInfo: info, nodeLabel: 'n1', cooldownMap: cooldown, nowMs: 1000 }),
    ).toHaveLength(2);
    expect(
      evaluateSystemHealthAlerts({ serverInfo: info, nodeLabel: 'n1', cooldownMap: cooldown, nowMs: 2000 }),
    ).toHaveLength(0);
    expect(
      evaluateSystemHealthAlerts({
        serverInfo: info,
        nodeLabel: 'n1',
        cooldownMap: cooldown,
        nowMs: 1000 + 3600_001,
      }),
    ).toHaveLength(2);
  });
});

describe('pwa-update 100% coverage', () => {
  afterEach(() => {
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    delete (window as unknown as Record<string, unknown>).caches;
    vi.restoreAllMocks();
  });

  it('updates SW, deletes only pocketdeck-shell-* caches, ignores errors, and reloads', async () => {
    const reloadSpy = vi.fn();
    const origLocation = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { reload: reloadSpy } });

    try {
      const updateOk = vi.fn(async () => {});
      const updateFail = vi.fn(async () => {
        throw new Error('upd fail');
      });
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: { getRegistrations: vi.fn(async () => [{ update: updateOk }, { update: updateFail }]) },
      });
      const delCache = vi.fn(async (k: string) => {
        if (k.includes('err')) throw new Error('del fail');
        return true;
      });
      Object.defineProperty(window, 'caches', {
        configurable: true,
        value: {
          keys: vi.fn(async () => ['pocketdeck-shell-v1', 'pocketdeck-shell-err', 'fonts-v1']),
          delete: delCache,
        },
      });
      await forceReloadWebApp();
      expect(updateOk).toHaveBeenCalled();
      expect(delCache).toHaveBeenCalledTimes(2);
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      // Outer catch blocks when getRegistrations / keys throw
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: {
          getRegistrations: vi.fn(async () => {
            throw new Error('sw');
          }),
        },
      });
      Object.defineProperty(window, 'caches', {
        configurable: true,
        value: {
          keys: vi.fn(async () => {
            throw new Error('cache');
          }),
        },
      });
      await forceReloadWebApp();
      expect(reloadSpy).toHaveBeenCalledTimes(2);

      // SSR guard
      const origWin = globalThis.window;
      vi.stubGlobal('window', undefined);
      await forceReloadWebApp();
      vi.stubGlobal('window', origWin);
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: origLocation });
    }
  });
});

describe('terminal-keys complete branch coverage', () => {
  it('covers modifier cycling, printable Ctrl/Alt/Shift combos, and all special keys', () => {
    expect(cycleModifier('off')).toBe('oneshot');
    expect(cycleModifier('oneshot')).toBe('locked');
    expect(cycleModifier('locked')).toBe('off');
    expect(consumeOneshotModifiers(DEFAULT_MODIFIERS)).toBe(DEFAULT_MODIFIERS);
    expect(consumeOneshotModifiers({ ctrl: 'oneshot', alt: 'locked', shift: 'oneshot' })).toEqual({
      ctrl: 'off',
      alt: 'locked',
      shift: 'off',
    });
    expect(consumeOneshotModifiers({ ctrl: 'locked', alt: 'oneshot', shift: 'locked' })).toEqual({
      ctrl: 'locked',
      alt: 'off',
      shift: 'locked',
    });

    const ctrl = { ...DEFAULT_MODIFIERS, ctrl: 'locked' as const };
    const alt = { ...DEFAULT_MODIFIERS, alt: 'locked' as const };
    const shift = { ...DEFAULT_MODIFIERS, shift: 'locked' as const };
    expect(encodePrintableKey('a', shift)).toBe('A');
    expect(encodePrintableKey('a', shift, '!')).toBe('!');
    expect(encodePrintableKey(' ', ctrl)).toBe('\x00');
    expect(encodePrintableKey('[', ctrl)).toBe('\x1b');
    expect(encodePrintableKey('\\', ctrl)).toBe('\x1c');
    expect(encodePrintableKey(']', ctrl)).toBe('\x1d');
    expect(encodePrintableKey('^', ctrl)).toBe('\x1e');
    expect(encodePrintableKey('_', ctrl)).toBe('\x1f');
    expect(encodePrintableKey('?', ctrl)).toBe('\x7f');
    expect(encodePrintableKey('x', { ctrl: 'locked', alt: 'locked', shift: 'off' })).toBe('\x1b\x18');

    expect(encodeSpecialKey('Tab', shift)).toBe('\x1b[Z');
    expect(encodeSpecialKey('Tab', alt)).toBe('\x1b\t');
    expect(encodeSpecialKey('Enter', shift)).toBe('\x1b\r');
    expect(encodeSpecialKey('Backspace', ctrl)).toBe('\x17');
    expect(encodeSpecialKey('Backspace', alt)).toBe('\x1b\x7f');
    expect(encodeSpecialKey('Space', ctrl)).toBe('\x00');
    expect(encodeSpecialKey('Space', alt)).toBe('\x1b ');
    expect(encodeSpecialKey('Space', DEFAULT_MODIFIERS)).toBe(' ');
    expect(encodeSpecialKey('F1', DEFAULT_MODIFIERS)).toBe('\x1bOP');
    expect(encodeSpecialKey('F1', ctrl)).toBe('\x1b[1;5P');
    expect(encodeSpecialKey('PageUp', shift)).toBe('\x1b[5;2~');
    expect(encodeSpecialKey('Unknown' as SpecialTerminalKey, DEFAULT_MODIFIERS)).toBe('');
  });
});

describe('terminal-scroll 100% coverage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers step calibration, velocity edge cases, and SGR mouse fallback', () => {
    expect(computePxPerScrollStep('mouse', -1)).toBeGreaterThanOrEqual(22);
    expect(computeTouchVelocity([{ y: 0, ts: 1 }], 2)).toBe(0);
    expect(
      computeTouchVelocity(
        [
          { y: 0, ts: 10 },
          { y: 5, ts: 12 },
        ],
        13,
      ),
    ).toBe(0);
    expect(
      computeTouchVelocity(
        [
          { y: 0, ts: 100 },
          { y: 10, ts: 220 },
          { y: 20, ts: 240 },
        ],
        245,
      ),
    ).toBeCloseTo(0.5, 2);

    const sendInput = vi.fn();
    applyTerminalScrollStep(
      makeTerm({ element: null, modes: { mouseTrackingMode: 'vt200', applicationCursorKeysMode: false } }),
      'up',
      2,
      10,
      10,
      sendInput,
    );
    expect(sendInput).toHaveBeenCalledWith('\x1b[<64;40;12M\x1b[<64;40;12M');
    applyTerminalScrollStep(
      makeTerm({
        cols: 0,
        rows: 0,
        element: null,
        modes: { mouseTrackingMode: 'vt200', applicationCursorKeysMode: false },
      }),
      'down',
      1,
      0,
      0,
      sendInput,
    );
    expect(sendInput).toHaveBeenLastCalledWith('\x1b[<65;40;12M');

    const root = document.createElement('div');
    applyTerminalScrollStep(
      makeTerm({
        cols: 0,
        rows: 0,
        element: root,
        modes: { mouseTrackingMode: 'any', applicationCursorKeysMode: false },
      }),
      'down',
      1,
      5,
      5,
      sendInput,
    );
  });

  it('covers attachTerminalTouchScroll across viewport, mouse pacing, momentum, cancel, and cleanup', () => {
    let nowMs = 1000;
    let rafId = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = rafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue.delete(id);
    });
    const runNextRaf = (advanceMs: number) => {
      nowMs += advanceMs;
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) cb(nowMs);
    };

    const container = document.createElement('div');
    Object.defineProperty(container, 'clientHeight', { value: 240 });
    const termRoot = document.createElement('div');
    const vp = document.createElement('div');
    vp.className = 'xterm-viewport';
    Object.defineProperty(vp, 'scrollHeight', { value: 500 });
    Object.defineProperty(vp, 'clientHeight', { value: 200 });
    vp.scrollTop = 100;
    const rowsEl = document.createElement('div');
    rowsEl.className = 'xterm-rows';
    vi.spyOn(rowsEl, 'getBoundingClientRect').mockReturnValue({ height: 360 } as DOMRect);
    termRoot.appendChild(vp);
    termRoot.appendChild(rowsEl);

    const onDidScroll = vi.fn();
    const sendInput = vi.fn();
    const term = makeTerm({ element: termRoot });
    const detach = attachTerminalTouchScroll(container, term, sendInput, onDidScroll);

    // Non-tracking touchmove ignored
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 120 }]));
    // Multi-touch ignored
    container.dispatchEvent(
      makeTouchEvent('touchstart', [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ]),
    );
    // Small drag < 4px and horizontal abort
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 100 }]));
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 102 }]));
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 30, y: 105 }]));
    container.dispatchEvent(makeTouchEvent('touchend', []));

    // Vertical drag with viewport + >24 dense samples + double touchmove (dragRaf != null)
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 100 }]));
    for (let i = 1; i <= 26; i += 1) {
      nowMs += 2;
      container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 100 + i * 5 }]));
    }
    runNextRaf(16);
    expect(vp.scrollTop).toBeLessThan(100);
    expect(onDidScroll).toHaveBeenCalled();

    // Hit momentum edge-stop branch (vp.scrollTop === 0 while dragging DOWN -> moved=false)
    vp.scrollTop = 0;
    container.dispatchEvent(makeTouchEvent('touchend', []));
    runNextRaf(16);

    // Sparse slow drag (>130ms span) exercises samples.shift() cutoff pruning
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 100 }]));
    for (let i = 1; i <= 10; i += 1) {
      nowMs += 25;
      container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 100 + i * 8 }]));
    }
    // touchend starts momentum; interrupt mid-momentum with touchstart (cancels momentumRaf)
    container.dispatchEvent(makeTouchEvent('touchend', []));
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 100 }]));
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 160 }]));
    container.dispatchEvent(makeTouchEvent('touchend', []));
    runNextRaf(16);

    // Drag with no viewport falls back to scrollLines (both small <1 line and larger >1 line)
    termRoot.removeChild(vp);
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 100 }]));
    nowMs += 16;
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 105 }]));
    runNextRaf(16);
    nowMs += 16;
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 140 }]));
    runNextRaf(16);
    expect(term.scrollLines).toHaveBeenCalled();
    container.dispatchEvent(makeTouchEvent('touchcancel', []));

    // Remote mouse mode pacing (>6 steps clamped, deferred flush, momentum decay + final flush)
    term.modes.mouseTrackingMode = 'vt200';
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 100 }]));
    nowMs += 10;
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 200 }]));
    runNextRaf(50); // first flush sets lastRemoteFlushTs = nowMs
    nowMs += 10;
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 320 }]));
    runNextRaf(10); // throttled under 32ms -> returns false and re-schedules dragRaf
    runNextRaf(40); // flushes clamped steps
    nowMs += 10;
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 460 }]));
    container.dispatchEvent(makeTouchEvent('touchend', []));
    for (let i = 0; i < 40 && rafQueue.size > 0; i += 1) {
      runNextRaf(32);
    }

    // Small movement flush (< 0.25) and tiny velocity abort
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 100 }]));
    nowMs += 200;
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 105 }]));
    nowMs += 200;
    container.dispatchEvent(makeTouchEvent('touchend', []));

    // Drag UP (negative accumPx -> direction = 'down') in both viewport fallback and mouse mode
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 200 }]));
    nowMs += 40;
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 80 }]));
    runNextRaf(50);
    // Zero-height rows/container + non-scrollable viewport
    term.modes.mouseTrackingMode = 'none';
    const smallVp = document.createElement('div');
    smallVp.className = 'xterm-viewport';
    Object.defineProperty(smallVp, 'scrollHeight', { value: 100 });
    Object.defineProperty(smallVp, 'clientHeight', { value: 100 });
    termRoot.appendChild(smallVp);
    vi.spyOn(rowsEl, 'getBoundingClientRect').mockReturnValue({ height: 0 } as DOMRect);
    term.rows = 0;
    const zeroContainer = document.createElement('div');
    const detachZero = attachTerminalTouchScroll(zeroContainer, term, sendInput);
    zeroContainer.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 200 }]));
    nowMs += 20;
    zeroContainer.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 100 }]));
    runNextRaf(30);
    detachZero();
    // Positive container height with zero-height rowsEl hits container.clientHeight / rows
    const detachNonZero = attachTerminalTouchScroll(container, term, sendInput);
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 200 }]));
    nowMs += 20;
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 100 }]));
    runNextRaf(30);
    detachNonZero();
    termRoot.removeChild(smallVp);

    // Cleanup cancels any pending drag/momentum RAF
    container.dispatchEvent(makeTouchEvent('touchstart', [{ x: 10, y: 100 }]));
    container.dispatchEvent(makeTouchEvent('touchmove', [{ x: 10, y: 150 }]));
    detach();
    expect(rafQueue.size).toBe(0);
  });
});

describe('theme and workspace-picker complete branch coverage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers theme matchMedia dark and storage throw branches', () => {
    const origMm = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: true })),
    });
    expect(resolveTheme('system')).toBe('dark');
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMm });

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('err');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('err');
    });
    expect(loadThemePref()).toBe('system');
    expect(applyTheme('dark')).toBe('dark');
  });

  it('covers all workspace-picker path, tree, filter, recent, and stale checks', () => {
    expect(normalizeDirPath('/')).toBe('/');
    expect(normalizeDirPath('')).toBe('');
    expect(shortenPathForDisplay('')).toBe('');
    expect(shortenPathForDisplay('/' + 'Users/dev/proj')).toBe('~/proj');
    expect(getPathBasename('')).toBe('');
    expect(getPathBasename('/')).toBe('/');
    expect(getPathBasename('//')).toBe('');
    expect(getParentDisplayPath('/')).toBe('/');
    expect(getParentDisplayPath('solo')).toBe('solo');
    expect(getParentDisplayPath('/solo')).toBe('/');
    expect(computeRelativeBrowsePath('/ws', '/ws')).toBe('');
    expect(computeRelativeBrowsePath('/ws', '/other')).toBe('');
    expect(buildWorkspaceSuggestions({})).toEqual([]);
    expect(
      buildWorkspaceSuggestions({ recentCwds: ['/ws/r'], agentCwds: ['/ws/a'], workspaces: ['/ws/w'] }),
    ).toHaveLength(3);
    expect(
      buildWorkspaceSuggestions({
        workspaces: ['/ws/z', '/ws/b'],
        recentCwds: ['/ws/r'],
        activeCwd: '/ws/c',
      }).map((s) => s.name),
    ).toEqual(['c', 'r', 'b', 'z']);
    expect(
      buildWorkspaceSuggestions({
        workspaces: ['/ws/a', '/ws/b', '/ws/c', '/ws/d', '/ws/e'],
        recentCwds: ['/ws/r1', '/ws/r2'],
        activeCwd: '/ws/z',
      })[0]?.isCurrent,
    ).toBe(true);
    expect(
      buildWorkspaceSuggestions({
        workspaces: ['/ws/a', '/ws/b', '/ws/c', '/ws/d', '/ws/e', '/ws/f', '/ws/g', '/ws/h'],
        agentCwds: ['/ws/ag1', '/ws/ag2'],
        recentCwds: ['/ws/r1', '/ws/r2'],
        activeCwd: '/ws/z',
      })[0]?.isCurrent,
    ).toBe(true);
    expect(
      getDefaultExpandedTreePaths(buildWorkspaceTree(buildWorkspaceSuggestions({ workspaces: ['/ws/a'] })))
        .size,
    ).toBeGreaterThanOrEqual(0);
    expect(
      buildWorkspaceTree([
        {
          path: 'plain',
          name: 'plain',
          shortPath: 'plain',
          parentPath: 'plain',
          isCurrent: false,
          isRecent: false,
          activeAgents: 0,
        },
      ]),
    ).toHaveLength(1);
    expect(
      buildWorkspaceTree([
        {
          path: '/',
          name: '/',
          shortPath: '/',
          parentPath: '/',
          isCurrent: false,
          isRecent: false,
          activeAgents: 0,
        },
        {
          path: '/sub',
          name: 'sub',
          shortPath: '/sub',
          parentPath: '/',
          isCurrent: false,
          isRecent: false,
          activeAgents: 0,
        },
      ])[0]?.children,
    ).toHaveLength(1);
    expect(isStaleWorkspacePath('/a', { allowedRoot: '/' })).toBe(false);
    expect(isStaleWorkspacePath('/ws/a', { defaultCwd: '/ws', workspaces: [] })).toBe(false);
    expect(isStaleWorkspacePath('/ws/a', { defaultCwd: '/ws' })).toBe(false);
    expect(computeRelativeBrowsePath('/', '/etc')).toBe('etc');
    expect(joinBrowsePath('/ws', '')).toBe('/ws');
    expect(joinBrowsePath('', 'sub')).toBe('sub');
    expect(joinBrowsePath('/', 'sub')).toBe('/sub');

    const suggestions = buildWorkspaceSuggestions({
      activeCwd: '/ws/a',
      defaultCwd: '/ws',
      workspaces: ['/ws/a', '/ws/b', '/ws/b', '/ws/sub/c'],
      agentCwds: ['/ws/b', ''],
      recentCwds: ['/ws/sub/c', '/ws/a'],
    });
    expect(getPinnedWorkspaceSuggestions(suggestions, 3)).toHaveLength(3);

    const tree = buildWorkspaceTree([...suggestions, suggestions[0]!, { ...suggestions[0]!, path: '' }]);
    expect(getDefaultExpandedTreePaths(tree, '/ws/sub/c').size).toBeGreaterThan(0);
    expect(collectWorkspaceBranchPaths(tree, 0).length).toBeGreaterThanOrEqual(1);
    expect(filterWorkspaceTree(tree, '').nodes).toBe(tree);
    expect(filterWorkspaceTree(tree, 'sub/c').autoExpandPaths.size).toBeGreaterThan(0);

    // Recent workspaces & storage errors
    window.localStorage.setItem('pd_recent_workspaces_v1', '{}');
    expect(loadRecentWorkspaces()).toEqual([]);
    expect(recordRecentWorkspace('')).toEqual([]);
    recordRecentWorkspace('/ws/old');
    recordRecentWorkspace('/ws/keep');
    expect(removeRecentWorkspace('')).toHaveLength(2);
    expect(removeRecentWorkspace('/ws/old')).toEqual(['/ws/keep']);
    expect(removeRecentWorkspace('/ws/missing')).toEqual(['/ws/keep']);

    // Stale workspace checks
    expect(isStaleWorkspacePath('', {})).toBe(false);
    expect(isStaleWorkspacePath('/ws/keep', { workspaces: ['/ws/keep'] })).toBe(false);
    expect(isStaleWorkspacePath('/outside', { allowedRoot: '/ws' })).toBe(true);
    expect(isStaleWorkspacePath('/ws/moved', { defaultCwd: '/ws', workspaces: ['/ws/oss'] })).toBe(true);
    expect(isStaleWorkspacePath('/moved', { defaultCwd: '/', workspaces: ['/oss'] })).toBe(true);
    expect(isStaleWorkspacePath('/ws/.hidden', { defaultCwd: '/ws', workspaces: ['/ws/oss'] })).toBe(false);
    recordRecentWorkspace('/outside');
    const setThrow = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('err');
    });
    expect(removeRecentWorkspace('/outside')).toEqual(['/ws/keep']);
    expect(pruneStaleRecentWorkspaces({ allowedRoot: '/ws' })).toEqual(['/ws/keep']);
    setThrow.mockRestore();
    expect(pruneStaleRecentWorkspaces({ allowedRoot: '/ws' })).toEqual(['/ws/keep']);

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('err');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('err');
    });
    expect(loadRecentWorkspaces()).toEqual([]);
    expect(recordRecentWorkspace('/ws/x')).toEqual(['/ws/x']);
  });
});
