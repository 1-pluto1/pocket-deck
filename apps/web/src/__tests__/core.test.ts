import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '@pocket-deck/shared';
import { parsePairingUri } from '../lib/api';
import {
  appendEventsToTimeline,
  buildChatTimelineState,
  mergeChatEvents,
  reduceChatEvents,
} from '../lib/chat-reducer';
import { escapeHtml, renderMarkdownToHtml } from '../lib/markdown';
import { detectCodeLanguage, highlightCodeLines } from '../lib/code-highlight';
import {
  isStaleWorkspacePath,
  pruneStaleRecentWorkspaces,
  recordRecentWorkspace,
} from '../lib/workspace-picker';
import { dedupeSshHosts, getGpuHostCandidates } from '../lib/ssh-hosts';
import {
  getServerDisplayName,
  isMachineIpLike,
  normalizeBaseUrl,
  pickFallbackNodeName,
} from '../lib/storage';

describe('chat-reducer', () => {
  it('reduces full turn lifecycle with thinking, text, tools, and usage', () => {
    const events: ChatEvent[] = [
      {
        seq: 1,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:00Z',
        payload: { type: 'user_message', text: '检查状态' },
      },
      {
        seq: 2,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:01Z',
        payload: { type: 'turn_start', turnId: 't1', engine: 'claude', mode: 'plan', model: 'sonnet' },
      },
      {
        seq: 3,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:02Z',
        payload: { type: 'thinking_delta', turnId: 't1', text: '先查看 ' },
      },
      {
        seq: 4,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:02Z',
        payload: { type: 'thinking_delta', turnId: 't1', text: 'git status' },
      },
      {
        seq: 5,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:03Z',
        payload: {
          type: 'tool_start',
          turnId: 't1',
          toolId: 'call_1',
          toolName: 'Bash',
          input: 'git status',
        },
      },
      {
        seq: 6,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:04Z',
        payload: { type: 'tool_result', turnId: 't1', toolId: 'call_1', output: 'clean', isError: false },
      },
      {
        seq: 7,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:05Z',
        payload: { type: 'text_delta', turnId: 't1', text: '一切' },
      },
      {
        seq: 8,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:05Z',
        payload: { type: 'text_delta', turnId: 't1', text: '正常' },
      },
      {
        seq: 9,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:06Z',
        payload: {
          type: 'turn_end',
          turnId: 't1',
          status: 'completed',
          exitCode: 0,
          durationMs: 5000,
          usage: { inputTokens: 120, outputTokens: 45, costUsd: 0.0021 },
          nativeSessionId: 'native-abc',
        },
      },
    ];

    const items = reduceChatEvents(events);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: 'user', text: '检查状态' });

    const turn = items[1]!;
    expect(turn.kind).toBe('turn');
    if (turn.kind === 'turn') {
      expect(turn.status).toBe('completed');
      expect(turn.engine).toBe('claude');
      expect(turn.mode).toBe('plan');
      expect(turn.durationMs).toBe(5000);
      expect(turn.nativeSessionId).toBe('native-abc');
      expect(turn.steps).toHaveLength(3);
      expect(turn.steps[0]).toMatchObject({ kind: 'thinking', text: '先查看 git status' });
      expect(turn.steps[1]).toMatchObject({
        kind: 'tool',
        tool: { toolId: 'call_1', toolName: 'Bash', status: 'done', output: 'clean' },
      });
      expect(turn.steps[2]).toMatchObject({ kind: 'text', text: '一切正常' });
    }
  });

  it('deduplicates replayed events by seq and orders them', () => {
    const initial: ChatEvent[] = [
      {
        seq: 2,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:01Z',
        payload: { type: 'text_delta', turnId: 't1', text: 'world' },
      },
      {
        seq: 1,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:00Z',
        payload: { type: 'text_delta', turnId: 't1', text: 'hello ' },
      },
    ];
    const state = buildChatTimelineState(initial);
    expect(state.lastSeq).toBe(2);

    const updated = appendEventsToTimeline(state, [
      initial[0]!,
      {
        seq: 3,
        sessionId: 's1',
        timestamp: '2026-12-04T00:00:02Z',
        payload: { type: 'text_delta', turnId: 't1', text: '!' },
      },
    ]);

    expect(updated.events).toHaveLength(3);
    expect(updated.lastSeq).toBe(3);
    const turn = updated.items[0];
    expect(turn?.kind).toBe('turn');
    if (turn?.kind === 'turn') {
      expect(turn.steps[0]).toMatchObject({ kind: 'text', text: 'hello world!' });
    }

    const merged = mergeChatEvents(initial, initial);
    expect(merged.map((e) => e.seq)).toEqual([1, 2]);
  });

  it('handles native transcript events without explicit turn_start/turn_end', () => {
    const nativeEvents: ChatEvent[] = [
      {
        seq: 1,
        sessionId: 'herdr:1',
        timestamp: '2026-12-04T00:00:00Z',
        payload: { type: 'user_message', text: 'hi' },
      },
      {
        seq: 2,
        sessionId: 'herdr:1',
        timestamp: '2026-12-04T00:00:01Z',
        payload: { type: 'text_delta', turnId: 'native-1', text: 'done' },
      },
      {
        seq: 3,
        sessionId: 'herdr:1',
        timestamp: '2026-12-04T00:00:02Z',
        payload: { type: 'user_message', text: 'next' },
      },
    ];
    const items = reduceChatEvents(nativeEvents);
    expect(items).toHaveLength(3);
    expect(items[1]).toMatchObject({ kind: 'turn', status: 'completed' });
    expect(items[2]).toMatchObject({ kind: 'user', text: 'next' });
  });
});

describe('markdown', () => {
  it('escapes XSS payloads and strips unsafe javascript links', () => {
    const raw = [
      '<script>alert(1)</script>',
      '[click](javascript:alert(1))',
      '[safe](https://tailscale.com/kb)',
    ].join('\n\n');

    const html = renderMarkdownToHtml(raw);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('href="https://tailscale.com/kb"');
  });

  it('renders fenced code blocks, tables, lists, and inline formatting', () => {
    const md = [
      '# Title',
      '',
      'Use `pnpm test` and **bold** text.',
      '',
      '```ts',
      'const x = "<tag>";',
      '```',
      '',
      '| ColA | ColB |',
      '| --- | --- |',
      '| 1 | 2 |',
    ].join('\n');

    const html = renderMarkdownToHtml(md);
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<code class="pd-inline-code">pnpm test</code>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('data-pd-copy="1"');
    expect(html).toContain('&lt;tag&gt;');
    expect(html).toContain('<table><thead><tr><th>ColA</th><th>ColB</th></tr></thead>');
  });

  it('escapes HTML entities deterministically', () => {
    expect(escapeHtml(`a & "b" <c> 'd'`)).toBe('a &amp; &quot;b&quot; &lt;c&gt; &#39;d&#39;');
  });

  it('preserves ordered list numbering across blank lines, nested sub-bullets, and interleaved blocks', () => {
    // 1. Loose ordered list with nested sub-bullets -> single <ol> with nested <ul>
    const nestedMd = [
      '1. **First point**',
      '   - detail A',
      '   - detail B',
      '',
      '2. **Second point**',
      '   - detail C',
      '',
      '3. **Third point**',
    ].join('\n');
    const nestedHtml = renderMarkdownToHtml(nestedMd);
    expect(nestedHtml.match(/<ol\b/g)).toHaveLength(1);
    expect(nestedHtml).toContain(
      '<li><strong>First point</strong>\n<ul><li>detail A</li><li>detail B</li></ul></li>',
    );
    expect(nestedHtml).toContain('<li><strong>Second point</strong>\n<ul><li>detail C</li></ul></li>');
    expect(nestedHtml).toContain('<li><strong>Third point</strong></li>');

    // 2. Loose list without sub-bullets -> stays a single <ol>
    const looseHtml = renderMarkdownToHtml('1. Alpha\n\n2. Beta\n\n3. Gamma');
    expect(looseHtml).toBe('<ol><li>Alpha</li><li>Beta</li><li>Gamma</li></ol>');

    // 3. Ordered items interrupted by a code block -> second <ol> preserves start="2"
    const interruptedMd = ['1. Run tests:', '```bash', 'pnpm test', '```', '', '2. Build artifacts'].join(
      '\n',
    );
    const interruptedHtml = renderMarkdownToHtml(interruptedMd);
    expect(interruptedHtml).toContain('<ol><li>Run tests:</li></ol>');
    expect(interruptedHtml).toContain('<ol start="2"><li>Build artifacts</li></ol>');

    // 4. Unindented sub-bullets between numbered items -> preserves start="2"
    const flatSubMd = ['1. Step one', '- note A', '', '2. Step two', '- note B'].join('\n');
    const flatSubHtml = renderMarkdownToHtml(flatSubMd);
    expect(flatSubHtml).toContain('<ol><li>Step one</li></ol>');
    expect(flatSubHtml).toContain('<ol start="2"><li>Step two</li></ol>');

    // 5. CommonMark lazy 1. / 1. / 1. stays single <ol> without forcing value="1"
    const lazyHtml = renderMarkdownToHtml('1. One\n\n1. Two\n\n1. Three');
    expect(lazyHtml).toBe('<ol><li>One</li><li>Two</li><li>Three</li></ol>');
  });
});

describe('pairing URI and URL normalization', () => {
  it('parses pocketdeck://pair URIs with tailscale IP', () => {
    const parsed = parsePairingUri(
      'pocketdeck://pair?url=http%3A%2F%2F100.64.0.12%3A8787&token=tok_xyz_123&name=GPU-Box',
    );
    expect(parsed).toEqual({
      baseUrl: 'http://100.64.0.12:8787',
      token: 'tok_xyz_123',
      name: 'GPU-Box',
      tailscaleIp: '100.64.0.12',
    });
  });

  it('parses direct HTTP URL with token query and JSON payload', () => {
    const fromHttp = parsePairingUri('https://my-mac.ts.net:8787/?token=abc&name=Mac');
    expect(fromHttp).toEqual({
      baseUrl: 'https://my-mac.ts.net:8787',
      token: 'abc',
      name: 'Mac',
      tailscaleIp: undefined,
    });

    const fromJson = parsePairingUri('{"url":"100.101.102.103:8787/","token":"t99","name":"Dev"}');
    expect(fromJson).toEqual({
      baseUrl: 'http://100.101.102.103:8787',
      token: 't99',
      name: 'Dev',
      tailscaleIp: '100.101.102.103',
    });
  });

  it('returns null for malformed or tokenless pairing strings', () => {
    expect(parsePairingUri('')).toBeNull();
    expect(parsePairingUri('pocketdeck://pair?url=http%3A%2F%2F127.0.0.1%3A8787')).toBeNull();
    expect(parsePairingUri('https://example.com')).toBeNull();
    expect(normalizeBaseUrl('100.64.1.2:8787///')).toBe('http://100.64.1.2:8787');
  });

  it('rejects IP addresses and AWS IP hostnames as machine display names', () => {
    expect(isMachineIpLike('ip-10-0-0-42')).toBe(true);
    expect(isMachineIpLike('100.64.0.12:8787')).toBe(true);
    expect(isMachineIpLike('127.0.0.1')).toBe(true);
    expect(isMachineIpLike('主力开发机')).toBe(false);
    expect(isMachineIpLike('gpu-node-1')).toBe(false);

    expect(
      getServerDisplayName({ name: 'ip-10-0-0-42', baseUrl: 'https://deck.example.com' }, '主力机'),
    ).toBe('主力机');
    expect(getServerDisplayName({ name: 'ip-10-0-0-42', baseUrl: 'http://100.64.0.1:8787' })).toBe(
      '未命名节点',
    );
    expect(
      pickFallbackNodeName({
        typed: '',
        serverAlias: '',
        hostname: 'ip-10-0-0-42',
        baseUrl: 'http://100.64.0.1:8787',
      }),
    ).toBe('未命名节点');
  });

  it('deduplicates multi-alias SSH hosts (A40/gpu) and filters git/jump hosts for GPU selector', () => {
    const raw = [
      { alias: 'A40', hostname: '10.0.1.20', port: 2220, user: 'dev', proxyJump: 'jump_server2' },
      { alias: 'gpu', hostname: '10.0.1.20', port: 2220, user: 'dev', proxyJump: 'jump_server2' },
      { alias: 'jump_server1', hostname: '198.51.100.10', port: 2200, user: 'ops' },
      { alias: 'jump_server2', hostname: '127.0.0.1', port: 2201, user: 'relay', proxyJump: 'jump_server1' },
      { alias: 'github.com', hostname: 'github.com', user: 'git' },
      { alias: 'mac', hostname: '127.0.0.1', port: 2222, user: 'alice' },
    ];

    const deduped = dedupeSshHosts(raw);
    expect(deduped.map((h) => h.alias)).toEqual(['A40', 'jump_server1', 'jump_server2', 'mac']);
    expect(deduped[0]!.otherAliases).toEqual(['gpu']);
    expect(deduped[0]!.isGpuLikely).toBe(true);

    const gpuCandidates = getGpuHostCandidates(raw);
    expect(gpuCandidates.map((h) => h.alias)).toEqual(['A40']);
  });

  it('detects languages and tokenizes syntax with multi-line block comments', () => {
    expect(detectCodeLanguage('src/App.tsx')).toBe('js');
    expect(detectCodeLanguage('train.py')).toBe('py');
    expect(detectCodeLanguage('Dockerfile')).toBe('sh');

    const lines = highlightCodeLines('/* comment\nstill comment */\nconst x = "hi" + 42;', 'js');
    expect(lines).toHaveLength(3);
    expect(lines[0]![0]).toEqual({ kind: 'cm', text: '/* comment' });
    expect(lines[1]![0]).toEqual({ kind: 'cm', text: 'still comment */' });
    expect(lines[2]!.some((t) => t.kind === 'kw' && t.text === 'const')).toBe(true);
    expect(lines[2]!.some((t) => t.kind === 'str' && t.text === '"hi"')).toBe(true);
    expect(lines[2]!.some((t) => t.kind === 'num' && t.text === '42')).toBe(true);
  });

  it('prunes stale migrated workspace paths from cached suggestions while keeping valid nested dirs', () => {
    const ctx = {
      defaultCwd: '/workspace',
      allowedRoot: '/workspace',
      workspaces: [
        '/workspace',
        '/workspace/oss',
        '/workspace/oss/pocket-deck',
        '/workspace/research',
        '/workspace/research/demo',
      ],
      agentCwds: ['/workspace/oss/pocket-deck'],
    };

    expect(isStaleWorkspacePath('/workspace/pocket-deck', ctx)).toBe(true);
    expect(isStaleWorkspacePath('/workspace/old-dir/sub', ctx)).toBe(true);
    expect(isStaleWorkspacePath('/other/repo', ctx)).toBe(true);
    expect(isStaleWorkspacePath('/workspace/oss/pocket-deck', ctx)).toBe(false);
    expect(isStaleWorkspacePath('/workspace/oss/pocket-deck/apps/web', ctx)).toBe(false);

    window.localStorage.clear();
    recordRecentWorkspace('/workspace/pocket-deck');
    recordRecentWorkspace('/workspace/oss/pocket-deck');
    const pruned = pruneStaleRecentWorkspaces(ctx);
    expect(pruned).toEqual(['/workspace/oss/pocket-deck']);
  });
});
