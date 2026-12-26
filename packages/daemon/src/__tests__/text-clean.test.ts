import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { peekNativeTranscriptSummary, readNativeTranscriptEvents } from '../adapters/transcripts.js';
import { cleanTruncationMarkers, stripTerminalEscapes, trimIncompleteUtf8Tail } from '../text-clean.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('text-clean: UTF-8 boundary, ANSI escape, and AGY truncation sanitization', () => {
  it('trims incomplete trailing multi-byte UTF-8 sequences without emitting U+FFFD', () => {
    // 3-byte Chinese char '中' (E4 B8 AD) and 4-byte emoji '🚀' (F0 9F 9A 80)
    const full = Buffer.from('hello中文🚀', 'utf8');
    for (let cut = 0; cut <= full.length; cut += 1) {
      const sliced = full.subarray(0, cut);
      const decoded = trimIncompleteUtf8Tail(sliced).toString('utf8');
      expect(decoded).not.toContain('\uFFFD');
    }
    expect(trimIncompleteUtf8Tail(full).toString('utf8')).toBe('hello中文🚀');
    // Cutting 1 byte into '中' drops only the incomplete byte and keeps 'hello'
    expect(trimIncompleteUtf8Tail(full.subarray(0, 6)).toString('utf8')).toBe('hello');
    // Cutting 2 bytes into '中' also cleanly keeps 'hello'
    expect(trimIncompleteUtf8Tail(full.subarray(0, 7)).toString('utf8')).toBe('hello');
    // Complete 'hello中' (8 bytes) is preserved intact
    expect(trimIncompleteUtf8Tail(full.subarray(0, 8)).toString('utf8')).toBe('hello中');
    // Empty buffer, 2-byte UTF-8 ('é' = C3 A9), and stray continuation bytes
    expect(trimIncompleteUtf8Tail(Buffer.alloc(0)).length).toBe(0);
    const twoByte = Buffer.from('é', 'utf8');
    expect(trimIncompleteUtf8Tail(twoByte.subarray(0, 1)).length).toBe(0);
    expect(trimIncompleteUtf8Tail(twoByte).toString('utf8')).toBe('é');
    const strayCont = Buffer.from([0x80, 0x80, 0x80, 0x80]);
    expect(trimIncompleteUtf8Tail(strayCont)).toEqual(strayCont);
    // 4-byte emoji split at 1, 2, 3 bytes drops incomplete lead sequence
    const emoji = Buffer.from('🚀', 'utf8');
    expect(trimIncompleteUtf8Tail(emoji.subarray(0, 1)).length).toBe(0);
    expect(trimIncompleteUtf8Tail(emoji.subarray(0, 2)).length).toBe(0);
    expect(trimIncompleteUtf8Tail(emoji.subarray(0, 3)).length).toBe(0);
    expect(trimIncompleteUtf8Tail(emoji).toString('utf8')).toBe('🚀');
  });

  it('strips CSI, OSC, DCS, 2-byte ESC, C0 control chars, and resolves carriage-return overwrites', () => {
    expect(stripTerminalEscapes('')).toBe('');
    const messy = [
      '\x1b]0;Window Title\x07\x1b[?2026h\x1b[38;2;120;200;255mRunning tests...\x1b[0m\x1b(B',
      'Progress 10%\rProgress 50%\rProgress 100%',
      '\r\r',
      'Done\x07\x1bPignored-dcs\x1b\\ ok',
    ].join('\r\n');
    const clean = stripTerminalEscapes(messy);
    expect(clean).toBe('Running tests...\nProgress 100%\n\nDone ok');
    expect(clean).not.toContain('\x1b');
    expect(clean).not.toContain('\r');
  });

  it('cleans both complete <truncated N bytes> and sliced truncated N bytes> fragments', () => {
    expect(cleanTruncationMarkers('')).toBe('');
    expect(cleanTruncationMarkers('前面内容\n<truncated 2790 bytes>\n后面内容', 'pretty')).toBe(
      '前面内容\n…（已省略 2790 字节）…\n后面内容',
    );
    expect(cleanTruncationMarkers('部分截断 truncated 2790 bytes> 末尾', 'pretty')).toBe(
      '部分截断 \n…（已省略 2790 字节）…\n 末尾',
    );
    expect(cleanTruncationMarkers('部分截断 truncated 2790 bytes> 末尾', 'strip')).toBe('部分截断   末尾');
    // Normal prose without angle brackets is untouched
    expect(cleanTruncationMarkers('buffer truncated 12 bytes in test', 'pretty')).toBe(
      'buffer truncated 12 bytes in test',
    );
  });

  it('hydrates truncated AGY PLANNER_RESPONSE & USER_INPUT lines from transcript_full.jsonl without garbled markers', async () => {
    const geminiDir = makeTempDir('pd-agy-hydrate-');
    const sessionId = 'sess-hydrate-001';
    const logsDir = path.join(geminiDir, 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });

    const compactLines = [
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-04T09:00:00Z',
        content: '<USER_REQUEST>\n请帮我总结\n<truncated 120 bytes>\n所有改动\n</USER_REQUEST>',
        truncated_fields: ['content'],
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-04T09:00:05Z',
        thinking: '先分析需求\n<truncated 512 bytes>\n确认修复方案',
        content: '已完成全部修复：\n<truncated 2790 bytes>\n请查收结果。',
        tool_calls: [{ id: 'tc1', name: 'read_file', args: { Path: '/ws/a.ts' } }],
        truncated_fields: ['thinking', 'content'],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        created_at: '2026-12-04T09:00:06Z',
        content: 'line 1\n<truncated 4096 bytes>\nline 99',
        truncated_fields: ['content'],
      }),
    ];

    const fullLines = [
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-04T09:00:00Z',
        content: '<USER_REQUEST>\n请帮我总结这次开源发布冲刺的所有改动\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-04T09:00:05Z',
        thinking: '先分析需求，再核对 UTF-8 和截断问题，确认修复方案。',
        content: '已完成全部修复：完整中文说明与代码块均未截断，请查收结果。',
        tool_calls: [{ id: 'tc1', name: 'read_file', args: { Path: '/ws/a.ts' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        created_at: '2026-12-04T09:00:06Z',
        content: 'super large tool output that stays compact on purpose',
      }),
    ];

    fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), `${compactLines.join('\n')}\n`, 'utf8');
    fs.writeFileSync(path.join(logsDir, 'transcript_full.jsonl'), `${fullLines.join('\n')}\n`, 'utf8');

    const events = await readNativeTranscriptEvents('agy', sessionId, 0, {
      geminiDir,
      claudeDirs: [],
      codexDirs: [],
    });

    const userEv = events.find((e) => e.payload.type === 'user_message');
    const thinkEv = events.find((e) => e.payload.type === 'thinking_delta');
    const textEv = events.find((e) => e.payload.type === 'text_delta');
    const toolResEv = events.find((e) => e.payload.type === 'tool_result');

    expect(userEv?.payload.type === 'user_message' && userEv.payload.text).toBe(
      '请帮我总结这次开源发布冲刺的所有改动',
    );
    expect(thinkEv?.payload.type === 'thinking_delta' && thinkEv.payload.text).toBe(
      '先分析需求，再核对 UTF-8 和截断问题，确认修复方案。',
    );
    expect(textEv?.payload.type === 'text_delta' && textEv.payload.text).toBe(
      '已完成全部修复：完整中文说明与代码块均未截断，请查收结果。',
    );
    // Tool result remains compact (fast) and formats truncation marker cleanly
    expect(toolResEv?.payload.type === 'tool_result' && toolResEv.payload.output).toContain(
      '已省略 4096 字节',
    );
    expect(toolResEv?.payload.type === 'tool_result' && toolResEv.payload.output).not.toContain('<truncated');

    // Peek summary also strips truncation markers cleanly
    const peek = peekNativeTranscriptSummary('agy', sessionId, {
      geminiDir,
      claudeDirs: [],
      codexDirs: [],
    });
    expect(peek.lastPreview).toBeDefined();
    expect(peek.lastPreview).not.toContain('truncated');
    expect(peek.lastPreview).not.toContain('bytes>');
  });
});
