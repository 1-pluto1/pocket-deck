import type { TerminalClientMsg, TerminalServerMsg } from '@pocket-deck/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectAgentChoicePrompt, parseTerminalChoicePrompt } from '../lib/agent-choice';
import { PocketDeckApi } from '../lib/api';
import { reduceChatEvents } from '../lib/chat-reducer';
import {
  DEMO_BASE_URL,
  DEMO_SERVER_PROFILE,
  DEMO_TOKEN,
  installDemoRuntime,
  isDemoMode,
  uninstallDemoRuntime,
} from '../lib/demo-mode';

function createDemoApi(): PocketDeckApi {
  return new PocketDeckApi(DEMO_BASE_URL, DEMO_TOKEN);
}

describe('Interactive Live Demo Mode runtime', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    uninstallDemoRuntime();
  });

  afterEach(() => {
    uninstallDemoRuntime();
    if (window.location !== originalLocation) {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
    vi.restoreAllMocks();
  });

  it('detects demo mode from ?demo=1 query parameter and defaults to false otherwise', () => {
    window.history.replaceState({}, '', '/');
    expect(isDemoMode()).toBe(false);

    window.history.replaceState({}, '', '/?demo=1');
    expect(isDemoMode()).toBe(true);

    window.history.replaceState({}, '', '/');
    expect(isDemoMode()).toBe(false);
  });

  it('passes non-demo fetch requests through untouched and restores globals on uninstall', async () => {
    const passthroughFetch = vi.fn(
      async () => new Response(JSON.stringify({ external: true }), { status: 200 }),
    );
    const savedFetch = globalThis.fetch;
    globalThis.fetch = passthroughFetch as unknown as typeof globalThis.fetch;

    try {
      installDemoRuntime();
      expect(globalThis.fetch).not.toBe(passthroughFetch);

      // External request must bypass demo interceptor completely
      const extRes = await fetch('https://api.example.com/v1/ping');
      expect(passthroughFetch).toHaveBeenCalledTimes(1);
      expect(await extRes.json()).toEqual({ external: true });

      // Demo request must NOT invoke passthrough fetch
      const demoRes = await fetch(`${DEMO_BASE_URL}/api/health`);
      expect(passthroughFetch).toHaveBeenCalledTimes(1);
      expect(await demoRes.json()).toMatchObject({ ok: true, hostname: 'tokyo-demo-box' });

      uninstallDemoRuntime();
      expect(globalThis.fetch).toBe(passthroughFetch);
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  it('serves /api/health with simulated RTT and /api/info with synthetic privacy-safe fixtures', async () => {
    installDemoRuntime();
    const api = createDemoApi();

    const health = await api.health();
    expect(health.ok).toBe(true);
    expect(health.version).toBe('0.3.2');
    expect(health.hostname).toBe('tokyo-demo-box');
    expect(health.alias).toBe('Dev Box (Demo)');
    expect(health.latencyMs).toBeGreaterThanOrEqual(1);

    const info = await api.getInfo();
    expect(info.defaultCwd).toBe('/workspace/pocket-deck');
    expect(info.allowedRoot).toBe('/workspace');
    expect(info.tailscale.selfIp).toBe('100.64.0.10');
    expect(info.herdr.agents).toHaveLength(3);
    expect(DEMO_SERVER_PROFILE.baseUrl).toBe(DEMO_BASE_URL);
  });

  it('triggers AgentChoiceModal on w1:p1 and resolves blocked -> done via /keys', async () => {
    installDemoRuntime();
    const api = createDemoApi();

    const initialStatus = await api.getHerdrStatus();
    const w1 = initialStatus.agents.find((a) => a.paneId === 'w1:p1');
    const w2 = initialStatus.agents.find((a) => a.paneId === 'w2:p1');
    const w3 = initialStatus.agents.find((a) => a.paneId === 'w3:p1');
    expect(w1?.agentStatus).toBe('blocked');
    expect(w2?.agentStatus).toBe('done');
    expect(w3?.agentStatus).toBe('idle');

    // Verify w1:p1 transcript + screen both parse into a crisp 3-option choice prompt
    const [transcript, screen] = await Promise.all([
      api.getHerdrTranscript('w1:p1', { afterSeq: 0 }),
      api.getHerdrScreen('w1:p1', 44, 'visible'),
    ]);
    expect(screen.ok).toBe(true);
    const screenPrompt = parseTerminalChoicePrompt(screen.text);
    expect(screenPrompt?.options).toHaveLength(3);

    const items = reduceChatEvents(transcript.events);
    const detected = detectAgentChoicePrompt({
      items,
      screenText: screen.text,
      agentStatus: w1?.agentStatus,
    });
    expect(detected).not.toBeNull();
    expect(detected?.options.length).toBeGreaterThanOrEqual(3);

    const lastSeqBefore = transcript.events[transcript.events.length - 1]?.seq ?? 0;

    // Approve option 1 via /keys
    const keyRes = await api.sendHerdrKeys('w1:p1', ['1']);
    expect(keyRes.ok).toBe(true);

    // Verify blocked cleared -> done and incremental transcript appended assistant reply
    const nextStatus = await api.getHerdrStatus();
    const w1After = nextStatus.agents.find((a) => a.paneId === 'w1:p1');
    expect(w1After?.agentStatus).toBe('done');

    const delta = await api.getHerdrTranscript('w1:p1', { afterSeq: lastSeqBefore });
    expect(delta.events.some((e) => e.payload.type === 'tool_result')).toBe(true);
    expect(delta.events.some((e) => e.payload.type === 'text_delta')).toBe(true);
    expect(delta.events.some((e) => e.payload.type === 'turn_end')).toBe(true);

    const fullAfter = await api.getHerdrTranscript('w1:p1', { afterSeq: 0 });
    const screenAfter = await api.getHerdrScreen('w1:p1', 44, 'visible');
    const detectedAfter = detectAgentChoicePrompt({
      items: reduceChatEvents(fullAfter.events),
      screenText: screenAfter.text,
      agentStatus: w1After?.agentStatus,
    });
    expect(detectedAfter).toBeNull();
  });

  it('supports cursor navigation (down + enter) and cancel (esc) on blocked choice prompt', async () => {
    installDemoRuntime();
    const api = createDemoApi();

    const navRes = await api.sendHerdrKeys('w1:p1', ['down', 'enter']);
    expect(navRes.ok).toBe(true);
    const status = await api.getHerdrStatus();
    expect(status.agents.find((a) => a.paneId === 'w1:p1')?.agentStatus).toBe('done');
    const transcript = await api.getHerdrTranscript('w1:p1', { afterSeq: 0 });
    const lastText = [...transcript.events].reverse().find((e) => e.payload.type === 'text_delta');
    expect(lastText?.payload.type === 'text_delta' ? lastText.payload.text : '').toContain('Blue-Green');

    // Re-install for clean state and test Esc cancellation
    uninstallDemoRuntime();
    installDemoRuntime();
    const cancelRes = await api.sendHerdrKeys('w1:p1', ['esc']);
    expect(cancelRes.ok).toBe(true);
    const cancelledStatus = await api.getHerdrStatus();
    expect(cancelledStatus.agents.find((a) => a.paneId === 'w1:p1')?.agentStatus).toBe('done');
  });

  it('handles /model, /compact, user prompts, and spawning new demo agents', async () => {
    installDemoRuntime();
    const api = createDemoApi();

    // w2:p1 starts with rich KaTeX + Markdown table transcript
    const w2Initial = await api.getHerdrTranscript('w2:p1', { afterSeq: 0 });
    const w2Markdown = w2Initial.events
      .map((e) => (e.payload.type === 'text_delta' ? e.payload.text : ''))
      .join('\n');
    expect(w2Markdown).toContain('$O(N \\log N)$');
    expect(w2Markdown).toContain('| **Radix Trie (新)**');

    const seq0 = w2Initial.events[w2Initial.events.length - 1]?.seq ?? 0;

    // /model switch
    const modelRes = await api.sendHerdrPrompt('w2:p1', { text: '/model opus' });
    expect(modelRes.ok).toBe(true);

    // /compact
    const compactRes = await api.sendHerdrPrompt('w2:p1', { text: '/compact' });
    expect(compactRes.ok).toBe(true);

    // Normal user prompt appends user_message + assistant reply turn
    const promptRes = await api.sendHerdrPrompt('w2:p1', { text: '检查路由缓存命中率' });
    expect(promptRes.ok).toBe(true);

    const delta = await api.getHerdrTranscript('w2:p1', { afterSeq: seq0 });
    expect(
      delta.events.some((e) => e.payload.type === 'system_note' && e.payload.text.includes('opus')),
    ).toBe(true);
    expect(delta.events.some((e) => e.payload.type === 'user_message')).toBe(true);
    expect(delta.events.some((e) => e.payload.type === 'tool_start')).toBe(true);
    expect(delta.events.some((e) => e.payload.type === 'text_delta')).toBe(true);

    // Spawn new agent
    const spawned = await api.spawnHerdrAgent({
      kind: 'codex',
      cwd: '/workspace/pocket-deck',
      label: 'qa-runner',
    });
    expect(spawned.ok).toBe(true);
    expect(spawned.paneId).toBeTruthy();

    const updatedHerdr = await api.getHerdrStatus();
    expect(updatedHerdr.agents.length).toBe(4);
    expect(updatedHerdr.agents.some((a) => a.paneId === spawned.paneId)).toBe(true);
  });

  it('serves Git status/diff, workspace files, snippets, usage, notify, GPU, and managed sessions', async () => {
    installDemoRuntime();
    const api = createDemoApi();

    const gitStatus = await api.getGitStatus('/workspace/pocket-deck');
    expect(gitStatus.isGitRepo).toBe(true);
    expect(gitStatus.files.length).toBeGreaterThanOrEqual(2);

    const gitDiff = await api.getGitDiff('/workspace/pocket-deck', 'src/router.ts');
    expect(gitDiff.diff).toContain('diff --git a/src/router.ts b/src/router.ts');
    expect(gitDiff.diff).toContain('+export interface RadixNode');

    const rootListing = await api.listFiles('/workspace/pocket-deck', '');
    expect(rootListing.entries.some((e) => e.name === 'README.md')).toBe(true);
    expect(rootListing.entries.some((e) => e.name === 'src' && e.isDir)).toBe(true);

    const fileContent = await api.getFileContent('/workspace/pocket-deck', 'src/server.ts');
    expect(fileContent.content).toContain('keepAliveTimeout = 95_000');

    const snippets = await api.listSnippets();
    expect(snippets.length).toBeGreaterThanOrEqual(3);
    const runRes = await api.runSnippet(snippets[0]!.id);
    expect(runRes.exitCode).toBe(0);
    expect(runRes.stdout).toContain('feat/radix-router');

    const usage = await api.getUsage();
    expect(usage.feed.rows.length).toBeGreaterThan(0);
    expect(usage.speed.models.length).toBeGreaterThanOrEqual(3);

    const notify = await api.getNotifyConfig();
    expect(notify.notifyOnBlocked).toBe(true);
    const testNotify = await api.testNotify();
    expect(testNotify.ok).toBe(true);

    const gpu = await api.getRemoteSshGpu('a100-train-01');
    expect(gpu.online).toBe(true);
    expect(gpu.gpus.length).toBeGreaterThanOrEqual(1);

    const aliasRes = await api.updateNodeAlias('Tokyo Lab (Demo)');
    expect(aliasRes.alias).toBe('Tokyo Lab (Demo)');
    const clearedAlias = await api.updateNodeAlias('');
    expect(clearedAlias).toEqual({ ok: true, alias: '' });

    const sessions = await api.listSessions();
    expect(sessions.length).toBeGreaterThanOrEqual(1);
    const created = await api.createSession({ engine: 'agy', title: 'Demo Check' });
    expect(created.title).toBe('Demo Check');
    const nativeList = await api.listNativeSessions();
    expect(nativeList.length).toBeGreaterThanOrEqual(3);
  });

  it('runs interactive mock ANSI shell commands over virtual /ws/terminal WebSocket', async () => {
    installDemoRuntime();
    const api = createDemoApi();
    const wsUrl = api.buildWsUrl('/ws/terminal');
    const ws = new WebSocket(wsUrl);

    const messages: TerminalServerMsg[] = [];
    const outputChunks: string[] = [];

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for demo WebSocket')), 3000);
      ws.onopen = () => {
        const attach: TerminalClientMsg = {
          type: 'attach',
          backend: 'herdr-agent',
          herdrTarget: 'w1:p1',
          cwd: '/workspace/pocket-deck',
          cols: 80,
          rows: 24,
        };
        ws.send(JSON.stringify(attach));
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as TerminalServerMsg;
        messages.push(msg);
        if (msg.type === 'output') {
          outputChunks.push(msg.data);
          if (outputChunks.join('').includes('pocketdeck@demo:/workspace/pocket-deck $ ')) {
            clearTimeout(timeout);
            resolve();
          }
        }
      };
    });

    expect(messages.some((m) => m.type === 'ready')).toBe(true);
    expect(outputChunks.join('')).toContain('PocketDeck Interactive Demo Shell');
    expect(outputChunks.join('')).toContain('pocketdeck@demo:/workspace/pocket-deck $ ');

    // Type `whoamx` + Backspace + `i` + Enter -> should run `whoami`
    ws.send(JSON.stringify({ type: 'input', data: 'whoamx\x7fi\r' } satisfies TerminalClientMsg));
    // Run `uname -a`, `git status`, `ls`, `pwd`, `help`, Ctrl+C, and ping
    ws.send(JSON.stringify({ type: 'input', data: 'uname -a\r' } satisfies TerminalClientMsg));
    ws.send(JSON.stringify({ type: 'input', data: 'git status\r' } satisfies TerminalClientMsg));
    ws.send(JSON.stringify({ type: 'input', data: 'ls\r' } satisfies TerminalClientMsg));
    ws.send(JSON.stringify({ type: 'input', data: 'pwd\r' } satisfies TerminalClientMsg));
    ws.send(JSON.stringify({ type: 'input', data: 'help\r' } satisfies TerminalClientMsg));
    ws.send(JSON.stringify({ type: 'input', data: 'abc\x03' } satisfies TerminalClientMsg));
    ws.send(JSON.stringify({ type: 'input', data: '\x1b[A\r' } satisfies TerminalClientMsg));
    ws.send(JSON.stringify({ type: 'ping' } satisfies TerminalClientMsg));

    const combined = outputChunks.join('');
    expect(combined).toContain('pocketdeck');
    expect(combined).toContain('Linux tokyo-demo-box');
    expect(combined).toContain('feat/radix-router');
    expect(combined).toContain('README.md');
    expect(combined).toContain('/workspace/pocket-deck');
    expect(combined).toContain('Available Demo Commands');
    expect(combined).toContain('^C');
    expect(messages.some((m) => m.type === 'pong')).toBe(true);

    ws.close();
  });

  it('streams managed session snapshots and prompt replies over virtual /ws/chat WebSocket', async () => {
    installDemoRuntime();
    const api = createDemoApi();
    const sessions = await api.listSessions();
    const sess = sessions[0]!;
    const ws = new WebSocket(api.buildWsUrl('/ws/chat', { sessionId: sess.id, afterSeq: 0 }));

    const received: Array<{ type: string }> = [];
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for chat snapshot')), 3000);
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as { type: string };
        received.push(msg);
        if (msg.type === 'snapshot') {
          clearTimeout(timeout);
          resolve();
        }
      };
    });

    expect(received.some((m) => m.type === 'snapshot')).toBe(true);

    const promptRes = await api.sendPrompt(sess.id, { text: '测试托管会话实时回复' });
    expect(promptRes.turnId).toBeTruthy();
    expect(received.filter((m) => m.type === 'event').length).toBeGreaterThanOrEqual(3);

    ws.close();
  });

  it('supports POST /api/notify/event, GET /api/notify/events, and notifyEventSeq on /api/herdr/status', async () => {
    installDemoRuntime();
    const api = createDemoApi();

    const herdrBefore = await api.getHerdrStatus();
    expect(herdrBefore.notifyEventSeq).toBe(0);

    const initialEvents = await api.getNotifyEvents(0);
    expect(initialEvents).toEqual({ latestId: 0, events: [] });

    const badRes = await fetch(`${DEMO_BASE_URL}/api/notify/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(badRes.status).toBe(400);

    const pushRes = await fetch(`${DEMO_BASE_URL}/api/notify/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'eval-runner',
        reason: '评测完成',
        summary: 'pass@1 = 94.2%',
        level: 'ok',
        source: 'ci-bot',
        agentTarget: 'w1:p1',
      }),
    });
    expect(pushRes.status).toBe(201);
    const pushed = (await pushRes.json()) as {
      ok: boolean;
      event: {
        id: number;
        title: string;
        reason?: string;
        summary?: string;
        level: string;
        agentTarget?: string;
      };
      external: unknown[];
    };
    expect(pushed.ok).toBe(true);
    expect(pushed.event.id).toBe(1);
    expect(pushed.event.title).toBe('eval-runner');
    expect(pushed.event.reason).toBe('评测完成');
    expect(pushed.event.summary).toBe('pass@1 = 94.2%');
    expect(pushed.event.level).toBe('ok');
    expect(pushed.event.agentTarget).toBe('w1:p1');
    expect(pushed.external.length).toBeGreaterThan(0);

    const herdrAfter = await api.getHerdrStatus();
    expect(herdrAfter.notifyEventSeq).toBe(1);

    const eventsAfter0 = await api.getNotifyEvents(0);
    expect(eventsAfter0.latestId).toBe(1);
    expect(eventsAfter0.events).toHaveLength(1);
    expect(eventsAfter0.events[0]?.id).toBe(1);

    const eventsAfter1 = await api.getNotifyEvents(1);
    expect(eventsAfter1).toEqual({ latestId: 1, events: [] });
  });
});
