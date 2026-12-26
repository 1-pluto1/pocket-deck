import type {
  DailyTpsPoint,
  ModelSpeedEntry,
  RecentSpeedSample,
  UsageMachineFeed,
  UsageRow,
} from '@pocket-deck/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PocketDeckApi } from '../lib/api';
import { isDemoMode } from '../lib/demo-env';
import {
  buildDemoGitDiff,
  buildDemoGitStatus,
  buildDemoPairingInfo,
  buildDemoRemoteGpu,
  buildDemoServerInfo,
  buildDemoUsageDashboard,
  createInitialDemoState,
  getDemoFileContent,
  listDemoFiles,
  renderChoiceScreenText,
} from '../lib/demo-fixtures';
import { DEMO_BASE_URL, DEMO_TOKEN, installDemoRuntime, uninstallDemoRuntime } from '../lib/demo-mode';
import {
  addDays,
  aggregateUsageRows,
  buildDailyDates,
  buildDailyTpsSeries,
  buildDailyUsageSeries,
  buildHeatmapMatrix,
  buildModelLeaderboard,
  buildStackedDailySeries,
  buildYearActivityGrid,
  classifySpeedTier,
  computeFilteredSpeedHeadline,
  computeHeatmapLeveler,
  computePeriodDelta,
  dateSpan,
  estimateRowCacheSavingsUsd,
  filterRowsByDate,
  filterRowsByRange,
  filterUsageRows,
  fmtInt,
  fmtMs,
  fmtPct,
  fmtRatePct,
  fmtTok,
  fmtTps,
  fmtTpsNum,
  fmtUsd,
  formatAxisValue,
  formatDailyTpsReadout,
  formatDailyUsageReadout,
  formatRelativeTimeShort,
  formatShortMd,
  formatSyncTime,
  getTodayShanghai,
  machineDisplayLabel,
  niceChartScale,
  resolveSpeedHeadlineForScope,
  selectMachineRows,
  speedTierLabel,
} from '../lib/usage-analytics';

describe('demo-env complete branch coverage', () => {
  const origLocation = window.location;

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    if (window.location !== origLocation) {
      Object.defineProperty(window, 'location', { configurable: true, value: origLocation });
    }
  });

  it('covers VITE_DEMO_MODE=1, malformed search error, and SSR no-window', () => {
    vi.stubEnv('VITE_DEMO_MODE', '1');
    expect(isDemoMode()).toBe(true);
    vi.unstubAllEnvs();

    const origUSP = globalThis.URLSearchParams;
    vi.stubGlobal(
      'URLSearchParams',
      class {
        constructor() {
          throw new Error('broken');
        }
      },
    );
    expect(isDemoMode()).toBe(false);
    vi.stubGlobal('URLSearchParams', origUSP);

    const origWindow = globalThis.window;
    vi.stubGlobal('window', undefined);
    try {
      expect(isDemoMode()).toBe(false);
    } finally {
      vi.stubGlobal('window', origWindow);
    }
  });
});

describe('demo-fixtures complete branch coverage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers formatYmdShanghai fallback, pairing without alias, H100 GPU, file/git helpers, and running session usage', () => {
    const origDtf = Intl.DateTimeFormat;
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
      throw new Error('tz unsupported');
    });
    const st = createInitialDemoState();
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(origDtf);

    st.alias = '';
    expect(buildDemoServerInfo(st).alias).toBeUndefined();
    const pairing = buildDemoPairingInfo(st);
    expect(pairing.alias).toBeUndefined();
    expect(listDemoFiles(st, '/', '').entries.length).toBeGreaterThan(0);
    expect(listDemoFiles(st, '/workspace', 'pocket-deck').entries.some((e) => e.name === 'src')).toBe(true);
    expect(getDemoFileContent(st, '/', 'README.md')?.path).toBe('README.md');

    const gpu = buildDemoRemoteGpu('h100-node');
    expect(gpu.gpus[0]?.name).toContain('H100');

    expect(buildDemoGitStatus(st, '/workspace/missing').cwd).toBe('/workspace/pocket-deck');
    expect(buildDemoGitDiff(st, '/workspace/missing')).toContain('diff --git');

    const rootList = listDemoFiles(st, '/workspace/', '');
    expect(rootList.entries.every((e) => e.isDir)).toBe(true);
    const subList = listDemoFiles(st, '/workspace', 'pocket-deck/src');
    expect(subList.entries.some((e) => e.name === 'router.ts')).toBe(true);
    const fallbackList = listDemoFiles(st, '/workspace/unknown', 'missing-sub');
    expect(fallbackList.entries).toEqual([]);
    const nested = listDemoFiles(st, '/workspace/pocket-deck', '');
    expect(nested.entries.some((e) => e.name === 'src' && e.isDir)).toBe(true);

    expect(getDemoFileContent(st, '/workspace/unknown', 'nope.ts')).toBeNull();
    expect(getDemoFileContent(st, '/workspace/pocket-deck', 'README.md')?.path).toBe('README.md');

    st.usageFeedUrl = 'https://feed.example.com';
    const sess = Array.from(st.managedSessions.values())[0]!;
    sess.session.status = 'running';
    const usage = buildDemoUsageDashboard(st);
    expect(usage.feed.feedUrlConfigured).toBe(true);
    expect(usage.live.runningSessions).toBe(1);

    const rendered = renderChoiceScreenText({
      toolId: 't1',
      turnId: 'tr1',
      question: 'Pick?',
      header: 'H',
      cursorIndex: 1,
      options: [
        { label: 'A', description: 'da', replyMarkdown: 'ra', previewSummary: 'pa' },
        { label: 'B', description: 'db', recommended: true, replyMarkdown: 'rb', previewSummary: 'pb' },
      ],
    });
    expect(rendered).toContain('(Recommended)');
  });
});

describe('demo-mode complete route, Codex/Claude permissions, paging, and virtual WS coverage', () => {
  beforeEach(() => {
    uninstallDemoRuntime();
    installDemoRuntime();
    // Double install is a no-op
    installDemoRuntime();
  });

  afterEach(() => {
    uninstallDemoRuntime();
    uninstallDemoRuntime();
    vi.restoreAllMocks();
  });

  it('supports Codex & Claude global/project CLI permissions, handoff-tmux per engine, and transcript paging', async () => {
    const api = new PocketDeckApi(DEMO_BASE_URL, DEMO_TOKEN);

    // Codex global & project permissions
    const codexGlobal = await api.getCliPermissions('codex', 'global');
    expect(codexGlobal.engine).toBe('codex');
    expect(codexGlobal.scope).toBe('global');
    expect(codexGlobal.filePath).toBe('~/.codex/rules/default.rules');
    expect(codexGlobal.allow).toContain('git status');

    const codexProject = await api.getCliPermissions('codex', 'project', '/workspace/pocket-deck');
    expect(codexProject.engine).toBe('codex');
    expect(codexProject.scope).toBe('project');
    expect(codexProject.filePath).toBe('.codex/rules/default.rules');
    expect(codexProject.allow).toContain('pytest');

    // Add duplicate & new rule, deny rule, remove present & missing rule, empty rule 400
    const addDup = await api.addCliPermissionRule({
      engine: 'codex',
      scope: 'global',
      kind: 'allow',
      rule: 'git status',
    });
    expect(addDup.changed).toBe(false);

    const addNew = await api.addCliPermissionRule({
      engine: 'codex',
      scope: 'project',
      kind: 'deny',
      rule: 'rm -rf',
    });
    expect(addNew.changed).toBe(true);
    expect(addNew.deny).toContain('rm -rf');

    const rmNew = await api.removeCliPermissionRule({
      engine: 'codex',
      scope: 'project',
      kind: 'deny',
      rule: 'rm -rf',
    });
    expect(rmNew.changed).toBe(true);

    const rmMiss = await api.removeCliPermissionRule({
      engine: 'codex',
      scope: 'project',
      kind: 'deny',
      rule: 'nonexistent',
    });
    expect(rmMiss.changed).toBe(false);

    const emptyRuleRes = await fetch(`${DEMO_BASE_URL}/api/cli-permissions/rule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'codex', kind: 'allow', rule: '   ' }),
    });
    expect(emptyRuleRes.status).toBe(400);

    // Claude & AGY permissions
    const claudeProj = await api.getCliPermissions('claude', 'project');
    expect(claudeProj.filePath).toBe('.claude/settings.local.json');
    const claudeGlob = await api.getCliPermissions('claude', 'global');
    expect(claudeGlob.filePath).toBe('~/.claude/settings.json');
    const agyGlob = await api.getCliPermissions('agy', 'project');
    expect(agyGlob.scope).toBe('global');
    expect(agyGlob.filePath).toBe('~/.gemini/antigravity-cli/settings.json');

    // Transcript paging with limit, beforeSeq, afterSeq, and missing target
    const page1 = await api.getHerdrTranscript('w2:p1', { limit: 3 });
    expect(page1.events).toHaveLength(3);
    expect(page1.truncated).toBe(true);
    expect(page1.totalCount).toBe(11);
    const page2 = await api.getHerdrTranscript('w2:p1', { beforeSeq: page1.earliestSeq, limit: 3 });
    expect(page2.events).toHaveLength(3);
    expect(page2.events[page2.events.length - 1]!.seq).toBeLessThan(page1.earliestSeq!);
    const missingT = await api.getHerdrTranscript('missing:p1');
    expect(missingT).toEqual({ events: [], totalCount: 0, truncated: false });

    // Managed session handoff-tmux for codex, agy, claude, and missing session
    const codexSess = await api.createSession({ engine: 'codex', nativeSessionId: 'cx-123' });
    expect((await api.handoffTmux(codexSess.id)).command).toBe('codex resume cx-123');
    const agySess = await api.createSession({ engine: 'agy', nativeSessionId: 'ag-456' });
    expect((await api.handoffTmux(agySess.id)).command).toBe('agy --conversation ag-456');
    const claudeSess = await api.createSession({ engine: 'claude', nativeSessionId: 'cl-789' });
    expect((await api.handoffTmux(claudeSess.id)).command).toBe('claude --resume cl-789');
    expect((await api.handoffTmux('missing-id')).command).toBe('claude --resume missing-id');

    // Managed session prompt default fallback model for codex & agy
    expect((await api.sendPrompt(codexSess.id, { text: 'run codex' })).session.model).toBe('gpt-5.4');
    expect((await api.sendPrompt(agySess.id, { text: 'run agy' })).session.model).toBe('gemini-4-neon-xhigh');
  });

  it('covers all remaining REST endpoints, error paths, Request-body fetches, and abort', async () => {
    const api = new PocketDeckApi(DEMO_BASE_URL, DEMO_TOKEN);

    // Invalid URLs bypass interceptor safely
    const badRes = await fetch('not-a-valid-url').catch(() => null);
    expect(badRes).toBeNull();

    // Request object with POST body
    const reqObj = new Request(`${DEMO_BASE_URL}/api/node/alias`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alias: 'a'.repeat(50) }),
    });
    expect((await fetch(reqObj)).status).toBe(400);

    // Health abort (both pre-aborted and mid-wait abort)
    const ac = new AbortController();
    ac.abort();
    await expect(fetch(`${DEMO_BASE_URL}/api/health`, { signal: ac.signal })).rejects.toThrow();
    const ac2 = new AbortController();
    const pHealthAbort = fetch(`${DEMO_BASE_URL}/api/health`, { signal: ac2.signal });
    setTimeout(() => ac2.abort(), 2);
    await expect(pHealthAbort).rejects.toThrow();

    // Pairing, password, shells, panes
    await api.getPairing();
    await api.changePassword('newpw');
    const sh = await api.spawnHerdrShell({ cwd: '/workspace/pocket-deck', label: 's' });
    expect(sh.ok).toBe(true);
    const ag = await api.spawnHerdrAgent({
      kind: 'claude',
      cwd: '/workspace/pocket-deck',
      name: 'named-claude',
    });
    await api.sendHerdrPrompt(ag.paneId!, { text: 'hello claude' });
    expect((await api.getHerdrTranscript(ag.paneId!, { afterSeq: 1 })).events).toHaveLength(7);
    expect((await api.getHerdrTranscript(ag.paneId!, { afterSeq: 99 })).earliestSeq).toBeUndefined();
    const agAgy = await api.spawnHerdrAgent({ kind: 'agy', cwd: '' });
    await api.sendHerdrPrompt(agAgy.paneId!, { text: 'hello agy' });
    await api.closeHerdrPane(ag.paneId!);

    // Herdr keys edge cases
    await expect(api.sendHerdrKeys('missing:p9', ['1'])).rejects.toThrow();
    expect((await api.sendHerdrKeys('w1:p1', [])).ok).toBe(true);
    expect((await api.sendHerdrKeys('w1:p1', ['down'])).ok).toBe(true);
    expect((await api.sendHerdrKeys('w1:p1', ['up', 'down', '9', '2'])).ok).toBe(true);
    uninstallDemoRuntime();
    installDemoRuntime();
    expect((await api.sendHerdrKeys('w1:p1', ['return'])).ok).toBe(true);
    // POST on agy:global covers toolPermission branch on mutation response
    expect(
      (await api.addCliPermissionRule({ engine: 'agy', kind: 'allow', rule: 'command(ls)' })).toolPermission,
    ).toBe('always-proceed');
    // Test remaining non-blocked keys and missing-key cli-permissions
    expect((await fetch(`${DEMO_BASE_URL}/api/cli-permissions?engine=codex&scope=missing`)).status).toBe(200);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/cli-permissions/rule`, {
          method: 'POST',
          body: JSON.stringify({ engine: 'codex', scope: 'project', kind: 'allow', rule: 'make' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/sessions`, {
          method: 'POST',
          body: JSON.stringify({ engine: 'codex', cwd: '/workspace/api-gateway' }),
        })
      ).status,
    ).toBe(201);
    expect((await fetch(`${DEMO_BASE_URL}/api/sessions/sess-demo-arch/events?afterSeq=1`)).status).toBe(200);
    expect((await fetch(`${DEMO_BASE_URL}/api/native-sessions`)).status).toBe(200);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/notify/event`, {
          method: 'POST',
          body: JSON.stringify({ title: 'WS', source: '   ', summary: '   ' }),
        })
      ).status,
    ).toBe(201);
    expect((await api.sendHerdrKeys('w2:p1', ['esc'])).ok).toBe(true);
    expect((await api.sendHerdrKeys('w2:p1', ['x'])).ok).toBe(true);

    // Herdr screen missing
    await expect(api.getHerdrScreen('missing:p9', 20, 'recent')).rejects.toThrow();

    // Herdr prompt branches: missing, empty, custom on blocked, /settings, /mcp, /clear
    await expect(api.sendHerdrPrompt('missing:p9', { text: 'hi' })).rejects.toThrow();
    await expect(api.sendHerdrPrompt('w2:p1', { text: '   ' })).rejects.toThrow();
    await api.sendHerdrPrompt('w2:p1', { text: '/settings' });
    await api.sendHerdrPrompt('w2:p1', { text: '/mcp' });
    await api.sendHerdrPrompt('w2:p1', { text: '/clear' });

    // Custom text on blocked prompt
    uninstallDemoRuntime();
    installDemoRuntime();
    const customRes = await api.sendHerdrPrompt('w1:p1', { text: 'ship with canary 5%' });
    expect(customRes.ok).toBe(true);

    // Managed session CRUD + error paths + import
    const s = await api.createSession({ engine: 'shell', title: 'S', model: 'm1' });
    await api.getSessionEvents(s.id, 0);
    await expect(api.getSessionEvents('nope')).rejects.toThrow();
    await expect(api.sendPrompt('nope', { text: 'hi' })).rejects.toThrow();
    await expect(api.sendPrompt(s.id, { text: '   ' })).rejects.toThrow();
    await api.abortSession(s.id);
    await api.abortSession('nope');
    await api.updateSession(s.id, { title: 'S2', mode: 'plan', model: '', cwd: '/workspace/api-gateway' });
    await expect(api.updateSession('nope', { title: 'x' })).rejects.toThrow();
    await api.deleteSession(s.id);
    await api.importNativeSession({ engine: 'codex', nativeSessionId: 'imp-1' });

    // Files content/raw 404 & upload
    await expect(api.getFileContent('/workspace/pocket-deck', 'missing.ts')).rejects.toThrow();
    expect(
      (await fetch(`${DEMO_BASE_URL}/api/files/raw?cwd=/workspace/pocket-deck&rel=README.md`)).status,
    ).toBe(200);
    expect((await fetch(`${DEMO_BASE_URL}/api/files/raw?cwd=/workspace/pocket-deck&rel=nope`)).status).toBe(
      404,
    );
    const fakeUpload = {
      name: 'note.txt',
      type: 'text/plain',
      arrayBuffer: async () => new TextEncoder().encode('abc').buffer,
    } as unknown as File;
    const up = await api.uploadFile('/workspace/pocket-deck', fakeUpload);
    expect(up.name).toBe('note.txt');

    // Snippets create, run all templates, missing 404, delete
    const snList = await api.listSnippets();
    for (const sn of snList) {
      expect((await api.runSnippet(sn.id)).exitCode).toBe(0);
    }
    const customSn = await api.createSnippet({ name: 'Echo', command: 'echo hi' });
    expect((await api.runSnippet(customSn.id)).stdout).toContain('echo hi');
    await expect(api.runSnippet('missing-sn')).rejects.toThrow();
    await api.deleteSnippet(customSn.id);

    // Usage config & notify config + external events cap (>60) & dispatchExternal:false & invalid target
    expect((await api.getUsageConfig()).feedUrl).toBe('');
    expect((await api.updateUsageConfig({ feedUrl: 'https://u.example.com' })).feedUrl).toBe(
      'https://u.example.com',
    );
    await api.updateNotifyConfig({ notifyOnDone: false } as never);
    for (let i = 0; i < 62; i += 1) {
      await fetch(`${DEMO_BASE_URL}/api/notify/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: `r${i}`,
          level: i % 2 === 0 ? 'warn' : 'bogus',
          agentTarget: i === 0 ? 'bad target!' : 'w1:p1',
          dispatchExternal: i !== 0,
        }),
      });
    }
    const evs = await api.getNotifyEvents(0);
    expect(evs.events.length).toBe(60);

    // Also test empty / fallback query params, URL object input, PATCH partial, upload defaults, snippet defaults
    expect((await fetch(new URL(`${DEMO_BASE_URL}/api/info`))).status).toBe(200);
    expect((await fetch(`${DEMO_BASE_URL}/api/git/status`)).status).toBe(200);
    expect((await fetch(`${DEMO_BASE_URL}/api/git/diff`)).status).toBe(200);
    expect((await fetch(`${DEMO_BASE_URL}/api/files`)).status).toBe(200);
    expect((await fetch(`${DEMO_BASE_URL}/api/files/content`)).status).toBe(404);
    expect((await fetch(`${DEMO_BASE_URL}/api/files/raw`)).status).toBe(404);
    expect(
      (await fetch(`${DEMO_BASE_URL}/api/upload`, { method: 'POST', body: JSON.stringify({}) })).status,
    ).toBe(200);
    expect(
      (await fetch(`${DEMO_BASE_URL}/api/snippets`, { method: 'POST', body: JSON.stringify({}) })).status,
    ).toBe(201);
    expect((await fetch(`${DEMO_BASE_URL}/api/native-sessions?limit=0`)).status).toBe(200);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/herdr/agents/spawn`, {
          method: 'POST',
          body: JSON.stringify({ cwd: '/' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await fetch(`${DEMO_BASE_URL}/api/herdr/shells/spawn`, { method: 'POST', body: JSON.stringify({}) }))
        .status,
    ).toBe(200);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/herdr/agents/w2:p1/keys`, {
          method: 'POST',
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(200);
    expect(
      (await fetch(`${DEMO_BASE_URL}/api/herdr/agents/w2:p1/prompt`, { method: 'POST', body: '' })).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/sessions`, {
          method: 'POST',
          body: JSON.stringify({ engine: 'codex' }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/sessions/sess-demo-arch`, {
          method: 'PATCH',
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/sessions/sess-demo-arch`, {
          method: 'PATCH',
          body: JSON.stringify({ model: 'opus' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/sessions/sess-demo-arch/prompt`, {
          method: 'POST',
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/usage/config`, {
          method: 'PUT',
          body: JSON.stringify({ feedUrl: 123 }),
        })
      ).status,
    ).toBe(200);
    expect((await fetch(`${DEMO_BASE_URL}/api/cli-permissions?engine=unknown`)).status).toBe(200);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/cli-permissions/rule`, {
          method: 'POST',
          body: JSON.stringify({ engine: 123, rule: 456 }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/node/alias`, {
          method: 'PUT',
          body: JSON.stringify({ alias: 123 }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/notify/event`, {
          method: 'POST',
          body: JSON.stringify({
            title: 'OnlyTitle',
            body: 'B',
            source: 'S',
            summary: 'Sum',
            agentTarget: 'w1:p1',
          }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await fetch(`${DEMO_BASE_URL}/api/notify/event`, {
          method: 'POST',
          body: JSON.stringify({ title: 'Minimal', body: 1, source: 2, summary: 3, agentTarget: 4 }),
        })
      ).status,
    ).toBe(201);

    // Unhandled route -> 404
    expect((await fetch(`${DEMO_BASE_URL}/api/does-not-exist`)).status).toBe(404);
  });

  it('covers virtual WebSocket terminal editing/commands, chat missing session, and non-demo WS passthrough', async () => {
    const api = new PocketDeckApi(DEMO_BASE_URL, DEMO_TOKEN);

    // Terminal WS: listener object, removeEventListener, dispatchEvent, invalid JSON, resize, all keys & commands
    const ws = new WebSocket(new URL(api.buildWsUrl('/ws/terminal').replace(/^wss:/, 'ws:')));
    ws.onerror = () => {};
    ws.onclose = () => {};
    const out: string[] = [];
    const listenerObj = { handleEvent: (ev: Event) => void ev };
    ws.addEventListener('open', listenerObj);
    ws.addEventListener('open', null as unknown as EventListener);
    ws.removeEventListener('open', null as unknown as EventListener);
    const msgFn = (ev: Event) => {
      const data = JSON.parse(String((ev as MessageEvent).data)) as { type: string; data?: string };
      if (data.type === 'output' && data.data) out.push(data.data);
    };
    ws.addEventListener('message', msgFn);

    await new Promise<void>((resolve) => {
      ws.onopen = () => resolve();
    });
    ws.dispatchEvent(new Event('error'));
    ws.send(new Uint8Array([1, 2]));
    ws.send('{bad-json');
    ws.send(JSON.stringify({ type: 'resize', cols: 80, rows: 24 }));
    ws.send(JSON.stringify({ type: 'attach', cwd: '/unknown' }));

    const inputs = [
      'abc\x1b[D\x7f\r', // mid-line backspace
      '\x1b[A\x1b[A\x1b[A\x1b[B\x1b[B\x1b[B', // history up/down bounds
      'hello\x1b[D\x1b[DX\x1b[C\x1b[H\x1b[F\x1b[D\x1b[3~\x7f', // cursor edits & delete & mid-backspace
      '\x1b[1;5A\x1bOP\x1b', // CSI skip, SS3 skip, bare esc
      'abc\x0c\x17\x15', // Ctrl+L, Ctrl+W, Ctrl+U
      'git st\t\r', // Tab complete -> git status
      '\r\n', // empty CRLF
      'whoami\r', // duplicate history check
      'whoami\r',
      'date\r',
      'uptime\r',
      'nvidia-smi\r',
      'uname\r',
      'git diff\r',
      'cd ..\r',
      'cd /workspace/pocket-deck\r',
      'cd api-gateway\r',
      'cd nonexistent\r',
      'cat README.md\r',
      'cat missing.md\r',
      'echo hello-demo\r',
      'notacmd\r',
      'clear\r',
    ];
    for (const data of inputs) {
      ws.send(JSON.stringify({ type: 'input', data }));
    }
    ws.removeEventListener('message', msgFn);
    const joined = out.join('');
    expect(joined).toContain('NVIDIA RTX 4090');
    expect(joined).toContain('hello-demo');
    expect(joined).toContain('command not found');
    // Close without CloseEvent global AND uninstall with an active socket open
    const origCloseEvent = globalThis.CloseEvent;
    vi.stubGlobal('CloseEvent', undefined);
    ws.close();
    ws.close();
    vi.stubGlobal('CloseEvent', origCloseEvent);

    const openSock = new WebSocket(api.buildWsUrl('/ws/terminal'));
    uninstallDemoRuntime();
    expect(openSock.readyState).toBe(3);
    installDemoRuntime();

    // Chat WS missing session returns error message
    const chatMissing = new WebSocket(api.buildWsUrl('/ws/chat', { sessionId: 'no-such' }));
    const errMsg = await new Promise<string>((resolve) => {
      chatMissing.onmessage = (ev) => {
        resolve(String(ev.data));
      };
    });
    expect(errMsg).toContain('not found');
    chatMissing.close();

    // Non-demo WS delegates to original WebSocket constructor (both string and URL object)
    const earlyCloseWs = new WebSocket(api.buildWsUrl('/ws/terminal'));
    earlyCloseWs.close();
    earlyCloseWs.send(JSON.stringify({ type: 'ping' }));
    const emptyChatWs = new WebSocket(api.buildWsUrl('/ws/chat'));
    const emptyChatErr = await new Promise<string>((resolve) => {
      emptyChatWs.onmessage = (ev) => resolve(String(ev.data));
    });
    expect(emptyChatErr).toContain('not found');
    emptyChatWs.close();

    uninstallDemoRuntime();
    const fakeWs = vi.fn(function (this: object) {
      return { close: vi.fn() };
    });
    const savedWs = globalThis.WebSocket;
    globalThis.WebSocket = fakeWs as unknown as typeof globalThis.WebSocket;
    try {
      installDemoRuntime();
      new WebSocket('wss://other.example.com/ws');
      new WebSocket(new URL('wss://other.example.com/ws'));
      expect(fakeWs).toHaveBeenCalledTimes(2);
      // Invalid WS URL and non-string/non-URL arg also delegate
      new WebSocket('not-a-ws-url');
      new WebSocket({} as unknown as string);
      expect(fakeWs).toHaveBeenCalledTimes(4);
    } finally {
      uninstallDemoRuntime();
      globalThis.WebSocket = savedWs;
    }

    // Missing WebSocket global fallback
    const savedWs2 = globalThis.WebSocket;
    globalThis.WebSocket = undefined as unknown as typeof globalThis.WebSocket;
    try {
      installDemoRuntime();
      expect(typeof globalThis.WebSocket).toBe('function');
    } finally {
      uninstallDemoRuntime();
      globalThis.WebSocket = savedWs2;
    }
  });
});

describe('usage-analytics complete branch coverage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const makeRow = (overrides: Partial<UsageRow> = {}): UsageRow => ({
    date: '2026-12-20',
    harness: 'codex',
    model: 'gpt-5.4',
    inputTokens: 1000,
    cacheReadTokens: 2000,
    cacheWriteTokens: 500,
    outputTokens: 300,
    costUsd: 0.5,
    turns: 4,
    sessions: 1,
    ...overrides,
  });

  it('covers date helpers, Intl fallbacks, filters, savings, and aggregation', () => {
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
      throw new Error('no intl');
    });
    expect(getTodayShanghai(new Date('2026-12-20T00:00:00Z'))).toBe('2026-12-20');
    expect(formatSyncTime('2026-12-20T02:05:00Z')).toBe('Dec 20, 10:05');
    vi.restoreAllMocks();

    expect(formatSyncTime(undefined)).toBe('UTC+8');
    expect(formatSyncTime('invalid')).toBe('UTC+8');
    expect(formatSyncTime('2026-12-20T16:00:00Z')).toContain('Dec 21');

    expect(dateSpan('2026-12-20', '2026-12-19')).toEqual([]);
    expect(
      filterRowsByRange(
        [makeRow({ date: '2026-12-01' }), makeRow({ date: '2026-12-20' })],
        'today',
        '2026-12-20',
      ),
    ).toHaveLength(1);
    expect(filterRowsByRange([makeRow({ date: '2026-12-18' })], '7d', '2026-12-20')).toHaveLength(1);
    expect(filterRowsByRange([makeRow({ date: '2026-12-01' })], '30d', '2026-12-20')).toHaveLength(1);
    expect(filterRowsByRange([makeRow({ date: '2020-01-01' })], 'all', '2026-12-20')).toHaveLength(1);

    expect(buildDailyDates('today', '2026-12-20', null)).toHaveLength(14);
    expect(buildDailyDates('7d', '2026-12-20', null)).toHaveLength(7);
    expect(buildDailyDates('30d', '2026-12-20', null)).toHaveLength(30);
    expect(buildDailyDates('all', '2026-12-20', '2026-01-01')).toHaveLength(90);
    expect(buildDailyDates('all', '2026-12-20', '2026-12-18')).toHaveLength(14);
    expect(buildDailyDates('all', '2026-12-20', '2026-11-25')).toHaveLength(26);
    expect(buildDailyDates('all', '2026-12-20', null)).toHaveLength(30);

    expect(machineDisplayLabel({ id: 'm1', label: '  ' })).toBe('m1');
    expect(selectMachineRows(undefined, 'm1')).toEqual({ rows: [], activeMachine: null });
    const feed = {
      source: 'local' as const,
      feedUrlConfigured: false,
      updatedAt: '',
      timezone: 'UTC',
      rows: [makeRow()],
      machines: [{ id: 'm1', label: 'M1', updatedAt: '', rows: [makeRow()] }],
    };
    expect(selectMachineRows(feed, 'm1').activeMachine?.id).toBe('m1');
    expect(selectMachineRows(feed, 'missing').activeMachine).toBeNull();

    // Case-insensitive harness filter
    expect(
      filterUsageRows([makeRow({ harness: 'Codex' })], { harness: 'codex', model: 'gpt-5.4' }),
    ).toHaveLength(1);
    expect(filterUsageRows([makeRow()], { range: '7d', todayYmd: '2026-12-20' })).toHaveLength(1);
    expect(filterUsageRows([makeRow()], {})).toHaveLength(1);

    expect(estimateRowCacheSavingsUsd(makeRow({ cacheReadTokens: 0 }))).toBe(0);
    expect(estimateRowCacheSavingsUsd(makeRow({ costUsd: 0 }))).toBe(0);

    const aggCost = aggregateUsageRows(
      [
        makeRow({
          harness: 'claude',
          model: 'claude-sonnet-4-5',
          costUsd: 10,
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
        }),
        makeRow({ harness: 'codex', model: 'gpt-5.4', costUsd: 2 }),
      ],
      'cost',
    );
    expect(aggCost.byHarness[0]?.name).toBe('claude');
    expect(aggCost.byModel[0]?.cacheHitRate).toBe(0);
    expect(aggregateUsageRows([]).cacheHitRate).toBe(0);

    expect(buildDailyUsageSeries([makeRow()], '7d', '2026-12-20')).toHaveLength(7);
  });

  it('covers heatmap, TPS series, leaderboard, speed headlines, and formatting helpers', () => {
    expect(computeHeatmapLeveler([0, 0])(0)).toBe(0);
    const maxLeveler = computeHeatmapLeveler([10, 10, 10, 10]);
    expect([maxLeveler(0), maxLeveler(2), maxLeveler(5), maxLeveler(7), maxLeveler(10)]).toEqual([
      0, 1, 2, 3, 4,
    ]);
    const qLeveler = computeHeatmapLeveler([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(qLeveler(8)).toBe(4);

    const hm = buildHeatmapMatrix([makeRow({ date: '2026-12-20', costUsd: 2 })], 'cost', '2026-12-20', 4);
    expect(hm.cells.length).toBe(28);

    const dailyTps: DailyTpsPoint[] = [
      { date: '2026-12-19', samples: 2, p50Tps: 80, p90Tps: 100, avgTtftMs: 250, outputTokens: 500 },
      { date: '2026-12-20', samples: 3, p50Tps: 90, p90Tps: 120, outputTokens: 600 },
      { date: 'bad', samples: 1, p50Tps: 50, p90Tps: 60, outputTokens: 10 },
    ];
    const samples: RecentSpeedSample[] = [
      {
        timestamp: '',
        date: '2026-12-19',
        harness: 'Codex',
        model: 'm1',
        outputTokens: 100,
        durationMs: 1000,
        effectiveTps: 90,
        ttftMs: 200,
        source: 'local-log',
      },
      {
        timestamp: '',
        date: '2026-12-19',
        harness: 'codex',
        model: 'm2',
        outputTokens: 120,
        durationMs: 1000,
        effectiveTps: 110,
        decodeTps: 120,
        source: 'local-log',
      },
      {
        timestamp: '',
        date: '2026-12-20',
        harness: 'codex',
        model: 'm1',
        outputTokens: 80,
        durationMs: 1000,
        effectiveTps: 100,
        source: 'local-log',
      },
      {
        timestamp: '',
        date: '2026-12-01',
        harness: 'claude',
        model: 'm3',
        outputTokens: 50,
        durationMs: 1000,
        effectiveTps: 70,
        source: 'local-log',
      },
    ];
    expect(buildDailyTpsSeries(dailyTps, samples, 'today', '2026-12-20', { harness: 'codex' })).toHaveLength(
      2,
    );
    expect(buildDailyTpsSeries(dailyTps, samples, 'all', '2026-12-20', { model: 'm1' })).toHaveLength(2);
    expect(buildDailyTpsSeries(dailyTps, samples, '7d', '2026-12-20')).toHaveLength(2);
    expect(buildDailyTpsSeries(dailyTps, samples, '30d', '2026-12-20')).toHaveLength(2);
    expect(buildDailyTpsSeries(dailyTps, samples, 'all', '2026-12-20')).toHaveLength(2);

    expect(classifySpeedTier(undefined)).toBe('none');
    expect(classifySpeedTier(200)).toBe('fast');
    expect(classifySpeedTier(80)).toBe('smooth');
    expect(classifySpeedTier(20)).toBe('slow');
    expect(['fast', 'smooth', 'slow', 'none'].map((t) => speedTierLabel(t as never))).toEqual([
      '极速',
      '流畅',
      '偏慢',
      '无测速',
    ]);

    const speedModels: ModelSpeedEntry[] = [
      {
        model: 'gpt-5.4',
        samples: 10,
        p10Tps: 50,
        p50Tps: 100,
        p90Tps: 140,
        avgDurationMs: 2000,
        decodeSamples: 10,
        avgTtftMs: 300,
        p50TtftMs: 280,
        decodeP50Tps: 110,
        inputTokens: 1000,
        cacheReadTokens: 2000,
        cacheWriteTokens: 100,
        outputTokens: 500,
        totalTokens: 3600,
        cacheHitRate: 0.66,
        outputShare: 0.14,
        costUsd: 1.5,
        usdPer1MOut: 3000,
        lastSeenAt: '',
        harnesses: [
          {
            harness: 'codex',
            samples: 6,
            p50Tps: 100,
            p90Tps: 140,
            avgDurationMs: 2000,
            avgTtftMs: 300,
            decodeP50Tps: 110,
            decodeSamples: 6,
            outputTokens: 300,
            totalTokens: 2000,
            cacheHitRate: 0.6,
            costUsd: 1,
          },
          {
            harness: 'claude',
            samples: 4,
            p50Tps: 90,
            p90Tps: 130,
            avgDurationMs: 2100,
            avgTtftMs: 320,
            decodeP50Tps: 95,
            decodeSamples: 4,
            outputTokens: 200,
            totalTokens: 1600,
            cacheHitRate: 0.5,
            costUsd: 0.5,
          },
        ],
      },
      {
        model: 'solo',
        samples: 2,
        p10Tps: 40,
        p50Tps: 70,
        p90Tps: 80,
        avgDurationMs: 1000,
        decodeSamples: 2,
        avgTtftMs: 200,
        p50TtftMs: 190,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 100,
        totalTokens: 100,
        cacheHitRate: 0,
        outputShare: 1,
        costUsd: 0,
        lastSeenAt: '',
        harnesses: [
          {
            harness: 'codex',
            samples: 2,
            p50Tps: 70,
            p90Tps: 80,
            avgDurationMs: 1000,
            outputTokens: 100,
            totalTokens: 100,
            cacheHitRate: 0,
            costUsd: 0,
          },
        ],
      },
      {
        model: 'no-speed',
        samples: 0,
        p10Tps: 0,
        p50Tps: 0,
        p90Tps: 0,
        avgDurationMs: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        cacheHitRate: 0,
        outputShare: 0,
        costUsd: 0,
        lastSeenAt: '',
        harnesses: [],
      },
    ];

    const lbTps = buildModelLeaderboard([], speedModels, 'tps', { harnessFilter: 'codex' });
    expect(lbTps[0]?.model).toBe('gpt-5.4');
    // Tie-breaker checks for tps, cost, and tokens
    const tieModels: ModelSpeedEntry[] = [
      {
        ...speedModels[1]!,
        model: 'b-tie',
        samples: 2,
        p50Tps: 70,
        totalTokens: 100,
        costUsd: 1,
        avgTtftMs: undefined,
      },
      {
        ...speedModels[1]!,
        model: 'a-tie',
        samples: 2,
        p50Tps: 70,
        totalTokens: 100,
        costUsd: 1,
        avgTtftMs: undefined,
      },
    ];
    expect(buildModelLeaderboard([], tieModels, 'tps').map((r) => r.model)).toEqual(['a-tie', 'b-tie']);
    expect(buildModelLeaderboard([], tieModels, 'cost').map((r) => r.model)).toEqual(['a-tie', 'b-tie']);
    expect(buildModelLeaderboard([], tieModels, 'tokens').map((r) => r.model)).toEqual(['a-tie', 'b-tie']);
    const lbNoTtft = buildModelLeaderboard([], tieModels, 'tps');
    expect(computeFilteredSpeedHeadline(undefined, lbNoTtft, { harness: 'codex' }).avgTtftMs).toBeUndefined();
    const lbCost = buildModelLeaderboard([], speedModels, 'cost');
    expect(lbCost[0]?.model).toBe('gpt-5.4');
    const lbTok = buildModelLeaderboard([], speedModels, 'tokens', { includeSpeedOnly: false });
    expect(lbTok).toHaveLength(3);

    const hNone = computeFilteredSpeedHeadline(undefined, lbTps, {});
    expect(hNone.samples).toBe(0);
    const hModel = computeFilteredSpeedHeadline(undefined, lbTps, { model: 'gpt-5.4' });
    expect(hModel.p50Tps).toBe(100);
    const hHarness = computeFilteredSpeedHeadline(undefined, lbTps, { harness: 'codex' });
    expect(hHarness.samples).toBe(8);
    const hEmpty = computeFilteredSpeedHeadline(undefined, [], { harness: 'none' });
    expect(hEmpty.tier).toBe('none');

    // resolveSpeedHeadlineForScope
    expect(resolveSpeedHeadlineForScope(hHarness, dailyTps, { range: 'all', todayYmd: '2026-12-20' })).toBe(
      hHarness,
    );
    expect(
      resolveSpeedHeadlineForScope(hHarness, dailyTps, {
        range: '7d',
        todayYmd: '2026-12-20',
        pinnedDate: '2026-12-19',
      }).samples,
    ).toBe(2);
    expect(
      resolveSpeedHeadlineForScope(hHarness, dailyTps, { range: 'today', todayYmd: '2026-12-20' }).avgTtftMs,
    ).toBeUndefined();
    expect(
      resolveSpeedHeadlineForScope(hHarness, dailyTps, { range: '30d', todayYmd: '2026-12-20' }).samples,
    ).toBe(5);
    expect(resolveSpeedHeadlineForScope(hHarness, [], { range: '7d', todayYmd: '2026-12-20' }).tier).toBe(
      'none',
    );

    // Formatting functions
    expect(fmtTok(-1)).toBe('0');
    expect(fmtTok(500)).toBe('500');
    expect(fmtTok(999_999)).toBe('1M');
    expect(fmtTok(1_234_567_890_000)).toBe('1.23T');
    expect(fmtUsd(0)).toBe('$0.00');
    expect(fmtUsd(0.001)).toBe('<$0.01');
    expect(fmtUsd(1234.5, true)).toBe('$1,235');
    expect(fmtUsd(12.3)).toBe('$12.30');
    expect(fmtInt(Number.NaN)).toBe('0');
    expect(fmtPct(0, 100)).toBe('0%');
    expect(fmtPct(1, 2000)).toBe('<0.1%');
    expect(fmtPct(10, 100)).toBe('10.0%');
    expect(fmtRatePct(undefined)).toBe('—');
    expect(fmtRatePct(0)).toBe('0%');
    expect(fmtRatePct(0.0005)).toBe('<0.1%');
    expect(fmtRatePct(0.5)).toBe('50.0%');
    expect(fmtTpsNum(0)).toBe('—');
    expect(fmtTpsNum(5.23)).toBe('5.2');
    expect(fmtTpsNum(42.8)).toBe('43');
    expect(fmtTps(0)).toBe('—');
    expect(fmtTps(42)).toBe('42 tok/s');
    expect(fmtMs(undefined)).toBe('—');
    expect(fmtMs(450)).toBe('450ms');
    expect(fmtMs(2500)).toBe('2.5s');
    expect(fmtMs(120_000)).toBe('2.0m');
    expect(formatDailyUsageReadout(undefined, '2026-12-20')).toContain('0 tokens');
    expect(formatDailyTpsReadout(undefined, '2026-12-20')).toContain('无测速样本');
    expect(
      formatDailyTpsReadout(
        {
          date: '2026-12-20',
          samples: 2,
          p50Tps: 80,
          p90Tps: 90,
          avgTtftMs: 120,
          outputTokens: 100,
          topModel: 'gpt-5.4',
        },
        '2026-12-20',
      ),
    ).toContain('gpt-5.4');
    expect(formatRelativeTimeShort('bad')).toBe('');
    expect(formatRelativeTimeShort('2026-12-20T00:00:00Z', Date.parse('2026-12-20T00:00:10Z'))).toBe('刚刚');
    expect(formatRelativeTimeShort('2026-12-20T00:00:00Z', Date.parse('2026-12-20T00:05:00Z'))).toBe('5m 前');
    expect(formatRelativeTimeShort('2026-12-20T00:00:00Z', Date.parse('2026-12-20T03:00:00Z'))).toBe('3h 前');
    expect(formatRelativeTimeShort('2026-12-10T00:00:00Z', Date.parse('2026-12-20T03:00:00Z'))).toContain(
      'Dec 10',
    );
    expect(formatAxisValue(0, 'cost')).toBe('$0');
    expect(formatAxisValue(150, 'cost')).toBe('$150');
    expect(formatAxisValue(5.5, 'cost')).toBe('$5.5');
    expect(formatAxisValue(0.25, 'cost')).toBe('$0.25');
    expect(formatAxisValue(1500, 'tokens')).toBe('1.5K');
  });

  it('covers period delta, nice scale, stacked daily series (all splits & other), and year activity grid', () => {
    expect(formatShortMd('2026-12-20', '2026-12-20')).toBe('今天');
    expect(formatShortMd('bad-date')).toBe('bad-date');
    expect(formatShortMd('2026-12-05')).toBe('12/5');
    expect(filterRowsByDate([makeRow()], null)).toHaveLength(1);
    expect(filterRowsByDate([makeRow()], '2026-12-20')).toHaveLength(1);

    expect(computePeriodDelta([], 'all', '2026-12-20', 'tokens').text).toBeNull();
    expect(
      computePeriodDelta([makeRow({ date: '2026-12-20' })], 'today', '2026-12-20', 'tokens').text,
    ).toBeNull();
    expect(
      computePeriodDelta(
        [makeRow({ date: '2026-12-20', costUsd: 10 }), makeRow({ date: '2026-12-19', costUsd: 10 })],
        'today',
        '2026-12-20',
        'cost',
      ).trend,
    ).toBe('flat');
    expect(
      computePeriodDelta(
        [makeRow({ date: '2026-12-20', costUsd: 15 }), makeRow({ date: '2026-12-13', costUsd: 10 })],
        '7d',
        '2026-12-20',
        'cost',
      ).trend,
    ).toBe('up');
    expect(
      computePeriodDelta(
        [makeRow({ date: '2026-12-20', costUsd: 5 }), makeRow({ date: '2026-11-10', costUsd: 10 })],
        '30d',
        '2026-12-20',
        'cost',
      ).trend,
    ).toBe('down');
    expect(computePeriodDelta([makeRow({ date: 'bad' })], '7d', '2026-12-20', 'tokens').current).toBe(0);

    expect(niceChartScale(0)).toEqual({ top: 1, mid: 0.5 });
    expect(niceChartScale(1)).toEqual({ top: 1, mid: 0.5 });
    expect(niceChartScale(1.8)).toEqual({ top: 2, mid: 1 });
    expect(niceChartScale(2.3)).toEqual({ top: 2.5, mid: 1.25 });
    expect(niceChartScale(4)).toEqual({ top: 5, mid: 2.5 });
    expect(niceChartScale(8)).toEqual({ top: 10, mid: 5 });

    // > 5 models triggers `__other__` bucket + pinnedDate
    const manyRows: UsageRow[] = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((m, i) =>
      makeRow({ date: '2026-12-20', model: m, costUsd: 10 - i, harness: i % 2 === 0 ? 'Codex' : 'claude' }),
    );
    const stacked = buildStackedDailySeries({
      rows: manyRows,
      splitBy: 'model',
      metric: 'cost',
      range: 'all',
      todayYmd: '2026-12-20',
      pinnedDate: '2026-12-20',
    });
    expect(stacked.series.some((s) => s.isOther)).toBe(true);

    const machines: UsageMachineFeed[] = [
      { id: 'box-1', label: 'Box 1', updatedAt: '', rows: manyRows },
      {
        id: 'box-2',
        label: 'Box 2',
        updatedAt: '',
        rows: [makeRow({ date: '2026-12-19', harness: 'claude' })],
      },
    ];
    const stackedMachine = buildStackedDailySeries({
      rows: manyRows,
      machines,
      splitBy: 'machine',
      metric: 'tokens',
      range: '30d',
      todayYmd: '2026-12-20',
      harnessFilter: 'codex',
      modelFilter: 'm1',
    });
    expect(stackedMachine.days).toHaveLength(30);

    const stackedHarness = buildStackedDailySeries({
      rows: manyRows,
      splitBy: 'harness',
      metric: 'tokens',
      range: 'today',
      todayYmd: '2026-12-20',
    });
    expect(stackedHarness.days).toHaveLength(7);

    // Year activity grid covering cost metric and >1 month header
    const grid = buildYearActivityGrid(
      [
        makeRow({ date: '2026-12-20', costUsd: 3 }),
        makeRow({ date: addDays('2026-12-20', -40), costUsd: 1 }),
      ],
      'cost',
      '2026-12-20',
      10,
    );
    expect(grid.months.length).toBeGreaterThanOrEqual(2);
    expect(grid.maxWeekValue).toBeGreaterThan(0);
    expect(buildYearActivityGrid([], 'tokens', '2026-12-20', 8).maxDayValue).toBe(0);
    // More branch checks for usage-analytics
    const baseFeed = {
      source: 'local' as const,
      feedUrlConfigured: false,
      updatedAt: '',
      timezone: 'UTC',
      rows: [makeRow()],
      machines: [{ id: 'm1', label: 'M1', updatedAt: '', rows: [makeRow()] }],
    };
    expect(
      selectMachineRows({ ...baseFeed, machines: undefined as unknown as UsageMachineFeed[] }, 'x')
        .activeMachine,
    ).toBeNull();
    expect(
      selectMachineRows(
        {
          ...baseFeed,
          rows: undefined as unknown as UsageRow[],
          machines: [{ id: 'm2', label: 'M2', updatedAt: '', rows: undefined as unknown as UsageRow[] }],
        },
        'm2',
      ).rows,
    ).toEqual([]);
    expect(
      selectMachineRows({ ...baseFeed, rows: undefined as unknown as UsageRow[], machines: [] }, null).rows,
    ).toEqual([]);
    expect(
      estimateRowCacheSavingsUsd(
        makeRow({ inputTokens: -1, cacheReadTokens: 1, cacheWriteTokens: 0, outputTokens: 0, costUsd: 1 }),
      ),
    ).toBe(0);
    expect(
      estimateRowCacheSavingsUsd(
        makeRow({
          inputTokens: 0,
          cacheReadTokens: 1,
          cacheWriteTokens: 0,
          outputTokens: 0,
          costUsd: Number.POSITIVE_INFINITY,
        }),
      ),
    ).toBe(0);
    expect(
      aggregateUsageRows(
        [
          makeRow({
            model: 'b',
            costUsd: 1,
            inputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
          }),
          makeRow({
            model: 'a',
            costUsd: 1,
            inputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
          }),
        ],
        'cost',
      ).byModel[0]?.name,
    ).toBe('a');
    expect(
      aggregateUsageRows([makeRow({ model: 'b', costUsd: 1 }), makeRow({ model: 'a', costUsd: 1 })], 'tokens')
        .byModel[0]?.name,
    ).toBe('a');
    const dailyTps2: DailyTpsPoint[] = [
      { date: '2026-12-20', samples: 2, p50Tps: 80, p90Tps: 0, avgTtftMs: 100, outputTokens: 100 },
    ];
    const samples2: RecentSpeedSample[] = [
      {
        timestamp: '',
        date: '2026-12-20',
        harness: 'codex',
        model: 'm1',
        outputTokens: 80,
        durationMs: 1000,
        effectiveTps: 100,
        source: 'local-log',
      },
    ];
    const hBase = { samples: 2, recent1hSamples: 0, tier: 'smooth' as const, p50Tps: 80 };
    expect(buildDailyTpsSeries(dailyTps2, undefined, 'today', '2026-12-20', { model: 'm1' })).toEqual([]);
    expect(buildDailyTpsSeries(dailyTps2, samples2, '7d', '2026-12-20', { harness: 'codex' })).toHaveLength(
      1,
    );
    expect(
      buildModelLeaderboard([aggregateUsageRows([makeRow({ model: 'usage-only' })]).byModel[0]!], [], 'tps', {
        harnessFilter: 'codex',
      }),
    ).toHaveLength(1);
    const lbMissingSpeed = buildModelLeaderboard(
      [],
      [
        {
          model: 'm-miss',
          samples: 1,
          p10Tps: 0,
          p50Tps: undefined as unknown as number,
          p90Tps: undefined as unknown as number,
          avgDurationMs: 0,
          avgTtftMs: 100,
          decodeSamples: undefined,
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          cacheHitRate: 0,
          outputShare: 0,
          costUsd: 0,
          lastSeenAt: '',
          harnesses: [
            {
              harness: 'codex',
              samples: 1,
              p50Tps: 0,
              p90Tps: 0,
              avgDurationMs: 100,
              outputTokens: 0,
              totalTokens: 0,
              cacheHitRate: 0,
              costUsd: 0,
            },
          ],
        },
      ],
      'tps',
    );
    expect(lbMissingSpeed[0]?.tier).toBe('none');
    expect(computeFilteredSpeedHeadline(undefined, lbMissingSpeed, { model: 'missing' }).samples).toBe(0);
    expect(
      resolveSpeedHeadlineForScope(hBase, dailyTps2, { range: '7d', todayYmd: '2026-12-20' }).p90Tps,
    ).toBe(80);
    expect(
      computePeriodDelta(
        [makeRow({ date: '2026-12-20', costUsd: 10.2 }), makeRow({ date: '2026-12-19', costUsd: 10 })],
        'today',
        '2026-12-20',
        'cost',
      ).text,
    ).toBe('↑2%');
    expect(
      buildStackedDailySeries({
        rows: [
          makeRow({
            date: '2026-12-20',
            costUsd: 0,
            inputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
          }),
          makeRow({ date: '2020-01-01' }),
        ],
        machines: [{ id: 'm1', label: 'M1', updatedAt: '', rows: [makeRow({ date: '2020-01-01' })] }],
        splitBy: 'machine',
        metric: 'cost',
        range: '7d',
        todayYmd: '2026-12-20',
      }).series,
    ).toEqual([]);
    expect(
      buildYearActivityGrid(
        [
          makeRow({ date: '2026-12-20', costUsd: 3 }),
          makeRow({ date: addDays('2026-12-20', -40), costUsd: 1 }),
        ],
        'cost',
        '2026-12-20',
        10,
      ).totalValue,
    ).toBe(4);
    // Exercise buildDailyTpsSeries out-of-range sample & single-sample percentile, buildModelLeaderboard usage-only & no-harnessFilter, formatSyncTime hour 24, buildStackedDailySeries pinned + zero-value row
    expect(
      buildDailyTpsSeries(
        [],
        [
          {
            timestamp: '',
            date: '2020-01-01',
            harness: 'codex',
            model: 'm1',
            outputTokens: 10,
            durationMs: 1000,
            effectiveTps: 10,
            source: 'local-log',
          },
        ],
        '7d',
        '2026-12-20',
        { model: 'm1' },
      ),
    ).toEqual([]);
    expect(
      buildDailyTpsSeries(
        [],
        [
          {
            timestamp: '',
            date: '2026-12-20',
            harness: 'codex',
            model: 'm1',
            outputTokens: 10,
            durationMs: 1000,
            effectiveTps: 50,
            source: 'local-log',
          },
        ],
        '7d',
        '2026-12-20',
        { model: 'm1' },
      )[0]?.p50Tps,
    ).toBe(50);
    const usageOnlyBucket = aggregateUsageRows([
      makeRow({
        model: 'u-only',
        inputTokens: 100,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 50,
        costUsd: 1,
      }),
    ]).byModel[0]!;
    expect(buildModelLeaderboard([usageOnlyBucket], [], 'tps')[0]?.tier).toBe('none');
    const lbSingleNoTtft = buildModelLeaderboard(
      [],
      [
        {
          model: 'm-no',
          samples: 1,
          p10Tps: 0,
          p50Tps: 50,
          p90Tps: undefined as unknown as number,
          avgDurationMs: 0,
          decodeSamples: undefined,
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          cacheHitRate: 0,
          outputShare: 0,
          costUsd: 0,
          lastSeenAt: '',
          harnesses: [
            {
              harness: 'codex',
              samples: 1,
              p50Tps: 50,
              p90Tps: undefined as unknown as number,
              avgDurationMs: 0,
              outputTokens: 0,
              totalTokens: 0,
              cacheHitRate: 0,
              costUsd: 0,
            },
          ],
        },
      ],
      'tps',
    );
    expect(computeFilteredSpeedHeadline(undefined, lbSingleNoTtft, { harness: 'codex' }).p90Tps).toBe(50);
    const dtfOrig = Intl.DateTimeFormat;
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(
      () =>
        ({
          formatToParts: () => [
            { type: 'month', value: 'Dec' },
            { type: 'day', value: '20' },
            { type: 'hour', value: '24' },
            { type: 'minute', value: '05' },
          ],
        }) as unknown as Intl.DateTimeFormat,
    );
    expect(formatSyncTime('2026-12-20T16:05:00Z')).toBe('Dec 20, 00:05');
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(dtfOrig);
    expect(
      buildStackedDailySeries({
        rows: [
          makeRow({
            date: '2026-12-20',
            model: 'm1',
            costUsd: 0,
            inputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
          }),
        ],
        splitBy: 'model',
        metric: 'cost',
        range: '7d',
        todayYmd: '2026-12-20',
        pinnedDate: '2026-12-20',
      }).days[6]?.segments,
    ).toEqual([]);
    // Exercise remaining branches in buildModelLeaderboard, computeFilteredSpeedHeadline, buildStackedDailySeries
    const usageNoSpeed = aggregateUsageRows([
      makeRow({
        model: 'no-sp',
        inputTokens: 10,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 5,
        costUsd: 1,
      }),
    ]).byModel[0]!;
    expect(buildModelLeaderboard([usageNoSpeed], [], 'tps', { harnessFilter: 'codex' })[0]?.samples).toBe(0);
    expect(
      buildModelLeaderboard(
        [],
        [
          {
            model: 'sp-only',
            samples: 1,
            p10Tps: 0,
            p50Tps: 40,
            p90Tps: 50,
            avgDurationMs: 100,
            inputTokens: 10,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 5,
            totalTokens: 15,
            cacheHitRate: 0,
            outputShare: 0.3,
            costUsd: 0.5,
            lastSeenAt: '',
            harnesses: [
              {
                harness: 'codex',
                samples: 1,
                p50Tps: 40,
                p90Tps: 50,
                avgDurationMs: 100,
                outputTokens: 5,
                totalTokens: 15,
                cacheHitRate: 0,
                costUsd: 0.5,
              },
            ],
          },
        ],
        'tps',
        { harnessFilter: 'codex' },
      )[0]?.outputTokens,
    ).toBe(5);
    expect(
      buildModelLeaderboard(
        [],
        [
          {
            model: 'sp-all',
            samples: 1,
            p10Tps: 0,
            p50Tps: 40,
            p90Tps: 50,
            avgDurationMs: 100,
            inputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 5,
            totalTokens: 5,
            cacheHitRate: 0,
            outputShare: 1,
            costUsd: 0.5,
            lastSeenAt: '',
            harnesses: [],
          },
        ],
        'tps',
      )[0]?.totalTokens,
    ).toBe(5);
    expect(
      computeFilteredSpeedHeadline(
        undefined,
        [
          {
            model: 'd1',
            inputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            costUsd: 0,
            turns: 0,
            sessions: 0,
            cacheHitRate: 0,
            outputShare: 0,
            hasSpeed: true,
            samples: 4,
            p50Tps: 60,
            p90Tps: 80,
            avgTtftMs: 200,
            decodeSamples: 4,
            tier: 'smooth',
            harnesses: [],
          },
          {
            model: 'd2',
            inputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            costUsd: 0,
            turns: 0,
            sessions: 0,
            cacheHitRate: 0,
            outputShare: 0,
            hasSpeed: true,
            samples: 2,
            p50Tps: 60,
            p90Tps: 80,
            avgTtftMs: 100,
            decodeSamples: undefined,
            tier: 'smooth',
            harnesses: [],
          },
        ],
        { harness: 'codex' },
      ).avgTtftMs,
    ).toBeCloseTo(166.67, 1);
    expect(
      buildStackedDailySeries({
        rows: [makeRow({ date: '2020-01-01', model: 'm1' }), makeRow({ date: '2026-12-20', model: 'm1' })],
        machines: [
          { id: 'm1', label: 'M1', updatedAt: '', rows: [makeRow({ date: '2026-12-20', model: 'm1' })] },
        ],
        splitBy: 'machine',
        metric: 'cost',
        range: '7d',
        todayYmd: '2026-12-20',
      }).days[6]?.costUsd,
    ).toBeGreaterThan(0);
    expect(
      buildStackedDailySeries({
        rows: ['a', 'b', 'c', 'd', 'e', 'f'].map((m) =>
          makeRow({ date: '2026-12-20', model: m, costUsd: 1 }),
        ),
        splitBy: 'model',
        metric: 'cost',
        range: '7d',
        todayYmd: '2026-12-20',
      }).series.find((s) => s.isOther)?.pinnedValue,
    ).toBeUndefined();
    expect(
      buildStackedDailySeries({
        rows: [makeRow({ date: '2020-01-01', model: 'm1' }), makeRow({ date: '2026-12-20', model: 'm1' })],
        machines: [
          { id: 'm1', label: 'M1', updatedAt: '', rows: [makeRow({ date: '2026-12-20', model: 'm1' })] },
        ],
        splitBy: 'model',
        metric: 'tokens',
        range: '7d',
        todayYmd: '2026-12-20',
      }).days[6]?.totalTokens,
    ).toBeGreaterThan(0);
    expect(
      buildStackedDailySeries({
        rows: [makeRow({ date: '2026-12-20', model: 'm1' }), makeRow({ date: '2026-12-19', model: 'm1' })],
        machines: [
          { id: 'm1', label: 'M1', updatedAt: '', rows: [makeRow({ date: '2026-12-20', model: 'm1' })] },
        ],
        splitBy: 'machine',
        metric: 'tokens',
        range: '7d',
        todayYmd: '2026-12-20',
      }).days[6]?.segments[0]?.share,
    ).toBe(1);
    const stackedMulti = buildStackedDailySeries({
      rows: ['a', 'b', 'c', 'd', 'e', 'f'].map((m) => makeRow({ date: '2026-12-20', model: m, costUsd: 1 })),
      splitBy: 'model',
      metric: 'cost',
      range: '7d',
      todayYmd: '2026-12-20',
      pinnedDate: '2026-12-20',
    });
    expect(stackedMulti.series.find((s) => s.isOther)?.pinnedValue).toBe(2);
  });
});
