import type { AgentEngine, ChatEventPayload, UsageInfo } from '@pocket-deck/shared';

export interface ParsedStreamOutput {
  events: ChatEventPayload[];
  nativeSessionId?: string;
  usage?: UsageInfo;
  error?: string;
  finalText?: string;
}

interface ActiveToolBlock {
  kind: 'tool_use';
  toolId: string;
  toolName: string;
  inputJson: string;
  initialInput?: unknown;
}

interface ActiveTextOrThinkingBlock {
  kind: 'text' | 'thinking';
}

type ActiveBlock = ActiveToolBlock | ActiveTextOrThinkingBlock;

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function asString(val: unknown): string | undefined {
  return typeof val === 'string' ? val : undefined;
}

function asNumber(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function stringifyInput(val: unknown): string {
  if (typeof val === 'string') return val;
  if (val === undefined || val === null) return '{}';
  return JSON.stringify(val);
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
        continue;
      }
      const rec = asRecord(item);
      if (!rec) continue;
      if (typeof rec.text === 'string') {
        parts.push(rec.text);
      } else if (typeof rec.content === 'string') {
        parts.push(rec.content);
      }
    }
    return parts.join('\n');
  }
  const rec = asRecord(content);
  if (rec) {
    if (typeof rec.text === 'string') return rec.text;
    if (typeof rec.output === 'string') return rec.output;
    if (typeof rec.stdout === 'string') return rec.stdout;
    if (rec.content !== undefined) return extractTextContent(rec.content);
    return stringifyInput(rec);
  }
  return content === undefined || content === null ? '' : String(content);
}

function extractSessionId(obj: Record<string, unknown>): string | undefined {
  return (
    asString(obj.session_id) ||
    asString(obj.sessionId) ||
    asString(obj.conversation_id) ||
    asString(obj.conversationId) ||
    asString(obj.thread_id) ||
    asString(obj.threadId) ||
    undefined
  );
}

function extractUsage(
  raw: unknown,
  topObj: Record<string, unknown>,
  modelHint?: string,
): UsageInfo | undefined {
  const u = asRecord(raw);
  const inputTokens = u ? (asNumber(u.input_tokens) ?? asNumber(u.inputTokens)) : undefined;
  const cacheReadTokens = u
    ? (asNumber(u.cache_read_input_tokens) ??
      asNumber(u.cache_read_tokens) ??
      asNumber(u.cached_input_tokens) ??
      asNumber(u.cacheReadTokens) ??
      asNumber(u.cachedInputTokens))
    : undefined;
  const cacheWriteTokens = u
    ? (asNumber(u.cache_creation_input_tokens) ??
      asNumber(u.cache_creation_tokens) ??
      asNumber(u.cache_write_input_tokens) ??
      asNumber(u.cache_write_tokens) ??
      asNumber(u.cacheWriteTokens))
    : undefined;
  const outputTokens = u ? (asNumber(u.output_tokens) ?? asNumber(u.outputTokens)) : undefined;
  const costUsd =
    asNumber(topObj.total_cost_usd) ??
    asNumber(topObj.cost_usd) ??
    asNumber(topObj.costUsd) ??
    (u ? (asNumber(u.cost_usd) ?? asNumber(u.total_cost_usd) ?? asNumber(u.costUsd)) : undefined);

  let rawModel = asString(modelHint) ?? (u ? asString(u.model) : undefined) ?? asString(topObj.model);

  if (!rawModel) {
    const modelUsage = asRecord(topObj.modelUsage);
    if (modelUsage) {
      const keys = Object.keys(modelUsage).filter((k) => k.trim().length > 0);
      if (keys.length > 0) {
        rawModel = keys[0];
      }
    }
  }
  const model = rawModel?.trim() || undefined;

  if (
    inputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined &&
    outputTokens === undefined &&
    costUsd === undefined &&
    model === undefined
  ) {
    return undefined;
  }
  const out: UsageInfo = {};
  if (inputTokens !== undefined) out.inputTokens = inputTokens;
  if (cacheReadTokens !== undefined) out.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens !== undefined) out.cacheWriteTokens = cacheWriteTokens;
  if (outputTokens !== undefined) out.outputTokens = outputTokens;
  if (costUsd !== undefined) out.costUsd = costUsd;
  if (model !== undefined) out.model = model;
  return out;
}

export class NdjsonStreamParser {
  private buffer = '';
  private nativeSessionId: string | undefined;
  private usage: UsageInfo | undefined;
  private finalTextParts: string[] = [];
  private seqCounter = 0;

  // Claude / Agy SSE & dedup state
  private activeBlocks = new Map<number, ActiveBlock>();
  private sawTextPartials = false;
  private sawThinkingPartials = false;
  private sawAnyTextInTurn = false;
  private emittedToolIds = new Set<string>();
  private toolNamesById = new Map<string, string>();
  private reportedToolProgressIds = new Set<string>();

  // Agy PLANNER_RESPONSE -> GENERIC pairing queue
  private pendingAgyTools: { toolId: string; toolName: string }[] = [];

  // Codex incremental state
  private codexTextByItem = new Map<string, string>();
  private codexReasoningByItem = new Map<string, string>();
  private codexStartedTools = new Set<string>();
  private codexCompletedTools = new Set<string>();

  constructor(
    private readonly engine: Exclude<AgentEngine, 'shell'>,
    private readonly turnId: string,
  ) {}

  getNativeSessionId(): string | undefined {
    return this.nativeSessionId;
  }

  getUsage(): UsageInfo | undefined {
    return this.usage;
  }

  getFinalText(): string | undefined {
    const joined = this.finalTextParts.join('');
    return joined.trim() ? joined : undefined;
  }

  private nextToolId(prefix = 'tool'): string {
    this.seqCounter += 1;
    return `${prefix}_${this.turnId}_${this.seqCounter}`;
  }

  private mergeUsage(next?: UsageInfo): UsageInfo | undefined {
    if (!next) return undefined;
    this.usage = {
      ...(this.usage ?? {}),
      ...next,
    };
    return this.usage;
  }

  private recordText(events: ChatEventPayload[], text: string): void {
    if (!text) return;
    this.sawAnyTextInTurn = true;
    this.finalTextParts.push(text);
    events.push({ type: 'text_delta', turnId: this.turnId, text });
  }

  private recordThinking(events: ChatEventPayload[], text: string): void {
    events.push({ type: 'thinking_delta', turnId: this.turnId, text });
  }

  private recordToolStart(events: ChatEventPayload[], toolId: string, toolName: string, input: string): void {
    if (this.emittedToolIds.has(toolId)) return;
    this.emittedToolIds.add(toolId);
    this.toolNamesById.set(toolId, toolName);
    events.push({
      type: 'tool_start',
      turnId: this.turnId,
      toolId,
      toolName,
      input,
    });
  }

  private flushPendingBlocks(events: ChatEventPayload[]): void {
    for (const [idx, block] of this.activeBlocks.entries()) {
      if (block.kind === 'tool_use' && !this.emittedToolIds.has(block.toolId)) {
        const trimmed = block.inputJson.trim();
        let input = trimmed;
        if (!input) {
          const initObj = asRecord(block.initialInput);
          input = initObj && Object.keys(initObj).length > 0 ? stringifyInput(initObj) : '{}';
        }
        this.recordToolStart(events, block.toolId, block.toolName, input);
      }
      this.activeBlocks.delete(idx);
    }
  }

  feedChunk(chunk: string): ParsedStreamOutput {
    this.buffer += chunk;
    const events: ChatEventPayload[] = [];
    let latestSessionId: string | undefined;
    let latestUsage: UsageInfo | undefined;
    let latestError: string | undefined;

    while (true) {
      const idx = this.buffer.indexOf('\n');
      if (idx === -1) break;
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      const res = this.feedLine(line);
      if (res.events.length > 0) events.push(...res.events);
      if (res.nativeSessionId) latestSessionId = res.nativeSessionId;
      if (res.usage) latestUsage = res.usage;
      if (res.error) latestError = res.error;
    }

    return {
      events,
      nativeSessionId: latestSessionId ?? this.nativeSessionId,
      usage: latestUsage ?? this.usage,
      error: latestError,
      finalText: this.getFinalText(),
    };
  }

  flush(): ParsedStreamOutput {
    const events: ChatEventPayload[] = [];
    let latestSessionId: string | undefined;
    let latestUsage: UsageInfo | undefined;
    let latestError: string | undefined;

    if (this.buffer.trim()) {
      const trailing = this.buffer.replace(/\r$/, '');
      this.buffer = '';
      const res = this.feedLine(trailing);
      events.push(...res.events);
      latestSessionId = res.nativeSessionId;
      latestUsage = res.usage;
      latestError = res.error;
    } else {
      this.buffer = '';
    }

    this.flushPendingBlocks(events);

    return {
      events,
      nativeSessionId: latestSessionId ?? this.nativeSessionId,
      usage: latestUsage ?? this.usage,
      error: latestError,
      finalText: this.getFinalText(),
    };
  }

  feedLine(line: string): ParsedStreamOutput {
    const trimmed = line.trim();
    if (!trimmed) {
      return { events: [] };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const events: ChatEventPayload[] = [];
      this.recordText(events, `${line}\n`);
      return { events, finalText: this.getFinalText() };
    }

    const obj = asRecord(parsed);
    if (!obj) {
      const events: ChatEventPayload[] = [];
      this.recordText(events, `${line}\n`);
      return { events, finalText: this.getFinalText() };
    }

    if (this.engine === 'codex') {
      return this.parseCodexObject(obj);
    }
    if (this.engine === 'pi' || this.engine === 'omp') {
      return this.parsePiObject(obj);
    }
    if (this.engine === 'opencode' || this.engine === 'zcode') {
      return this.parseOpenCodeOrZcodeObject(obj);
    }
    return this.parseAnthropicOrAgyObject(obj);
  }

  private parseAnthropicOrAgyObject(obj: Record<string, unknown>): ParsedStreamOutput {
    const events: ChatEventPayload[] = [];
    const sid = extractSessionId(obj);
    if (sid) {
      this.nativeSessionId = sid;
    }

    const type = asString(obj.type) ?? '';
    let lineUsage: UsageInfo | undefined;
    let lineError: string | undefined;

    // Native AGY CLI stream-json format uses top-level `event`: "init" | "step_update" | "result"
    const agyEvent = asString(obj.event);
    if (!type && agyEvent) {
      if (agyEvent === 'init') {
        const initRec = asRecord(obj.init);
        const convId = asString(obj.conversation_id) ?? asString(initRec?.conversation_id);
        if (convId) this.nativeSessionId = convId;
        return { events, nativeSessionId: this.nativeSessionId, finalText: this.getFinalText() };
      }
      if (agyEvent === 'step_update') {
        const step = asRecord(obj.step_update);
        const convId = asString(step?.conversation_id);
        if (convId) this.nativeSessionId = convId;
        if (step && asString(step.step_type) === 'agent_response') {
          const delta = asString(step.text_delta);
          if (delta) {
            this.sawTextPartials = true;
            this.recordText(events, delta);
          }
          if (step.usage) {
            lineUsage = this.mergeUsage(extractUsage(step.usage, step));
          }
        }
        return {
          events,
          nativeSessionId: this.nativeSessionId,
          usage: lineUsage,
          finalText: this.getFinalText(),
        };
      }
      if (agyEvent === 'result') {
        const resRec = asRecord(obj.result);
        const convId = asString(resRec?.conversation_id) ?? asString(obj.conversation_id);
        if (convId) this.nativeSessionId = convId;
        if (resRec?.usage) {
          lineUsage = this.mergeUsage(extractUsage(resRec.usage, resRec));
        }
        const status = asString(resRec?.status)?.toUpperCase();
        if (status === 'ERROR' || status === 'FAILED') {
          lineError =
            asString(resRec?.error) ??
            asString(resRec?.message) ??
            asString(resRec?.response) ??
            'AGY execution failed';
        } else if (!this.sawTextPartials && !this.sawAnyTextInTurn) {
          const resp = asString(resRec?.response);
          if (resp) this.recordText(events, resp);
        }
        return {
          events,
          nativeSessionId: this.nativeSessionId,
          usage: lineUsage,
          error: lineError,
          finalText: this.getFinalText(),
        };
      }
    }

    if (type === 'system') {
      const subtype = asString(obj.subtype);
      const msg = asString(obj.message) || asString(obj.text);
      lineUsage = this.mergeUsage(extractUsage(obj.usage, obj));
      if (subtype === 'error') {
        lineError = msg || asString(obj.error) || 'System error';
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level: 'error',
          text: lineError,
          nativeSessionId: sid,
        });
      } else if (subtype === 'compact_boundary') {
        const meta = asRecord(obj.compact_metadata);
        const trigger = meta ? asString(meta.trigger) : undefined;
        const preTokens = meta ? asNumber(meta.pre_tokens) : undefined;
        const details: string[] = [];
        if (trigger) details.push(trigger);
        if (preTokens !== undefined) details.push(`${preTokens} tokens`);
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level: 'info',
          text:
            msg || (details.length > 0 ? `Context compacted (${details.join(', ')})` : 'Context compacted'),
          nativeSessionId: sid,
        });
      } else if (subtype === 'task_started') {
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level: 'info',
          text: msg || asString(obj.description) || 'Background task started',
          nativeSessionId: sid,
        });
      } else if (subtype === 'task_progress') {
        const lastTool = asString(obj.last_tool_name);
        const progressText =
          msg ||
          asString(obj.summary) ||
          asString(obj.description) ||
          (lastTool ? `Task running: ${lastTool}` : '');
        if (progressText) {
          events.push({
            type: 'system_note',
            turnId: this.turnId,
            level: 'info',
            text: progressText,
            nativeSessionId: sid,
          });
        }
      } else if (subtype === 'task_notification') {
        const status = asString(obj.status);
        const level = status === 'failed' || status === 'error' ? 'error' : 'info';
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level,
          text: msg || asString(obj.summary) || (status ? `Task ${status}` : 'Background task updated'),
          nativeSessionId: sid,
        });
      } else if (msg) {
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level: 'info',
          text: msg,
          nativeSessionId: sid,
        });
      }
      return {
        events,
        nativeSessionId: sid,
        usage: lineUsage,
        error: lineError,
        finalText: this.getFinalText(),
      };
    }

    if (type === 'tool_progress') {
      const toolId = asString(obj.tool_use_id) || asString(obj.tool_id);
      const toolName = asString(obj.tool_name) || asString(obj.name);
      if (toolId && toolName && !this.toolNamesById.has(toolId)) {
        this.toolNamesById.set(toolId, toolName);
      }
      if (toolId && !this.emittedToolIds.has(toolId) && !this.reportedToolProgressIds.has(toolId)) {
        this.reportedToolProgressIds.add(toolId);
        const elapsed = asNumber(obj.elapsed_time_seconds);
        const label = toolName || 'tool';
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level: 'info',
          text: elapsed !== undefined ? `${label} running (${Math.round(elapsed)}s)` : `${label} running`,
          nativeSessionId: sid,
        });
      }
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'rate_limit_event') {
      const info = asRecord(obj.rate_limit_info) ?? obj;
      const status = asString(info.status);
      if (status === 'allowed_warning' || status === 'rejected') {
        const limitType = asString(info.rateLimitType);
        const utilization = asNumber(info.utilization);
        const details: string[] = [];
        if (limitType) details.push(limitType);
        if (utilization !== undefined) details.push(`${Math.round(utilization * 100)}%`);
        const base = status === 'rejected' ? 'Rate limit reached' : 'Rate limit warning';
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level: status === 'rejected' ? 'error' : 'warn',
          text: details.length > 0 ? `${base} (${details.join(', ')})` : base,
          nativeSessionId: sid,
        });
      }
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'stream_event') {
      const ev = asRecord(obj.event) ?? obj;
      const evType = asString(ev.type);
      const index = asNumber(ev.index) ?? 0;

      if (evType === 'message_start') {
        this.flushPendingBlocks(events);
        this.sawTextPartials = false;
        this.sawThinkingPartials = false;
        const msg = asRecord(ev.message);
        if (msg) {
          lineUsage = this.mergeUsage(extractUsage(msg.usage, msg, asString(msg.model)));
        }
      } else if (evType === 'content_block_start') {
        const block = asRecord(ev.content_block);
        const blockType = block ? asString(block.type) : undefined;
        if (block && blockType === 'text') {
          this.activeBlocks.set(index, { kind: 'text' });
          const text = asString(block.text);
          if (text) {
            this.sawTextPartials = true;
            this.recordText(events, text);
          }
        } else if (block && blockType === 'thinking') {
          this.activeBlocks.set(index, { kind: 'thinking' });
          const thinking = asString(block.thinking) ?? asString(block.text);
          if (thinking) {
            this.sawThinkingPartials = true;
            this.recordThinking(events, thinking);
          }
        } else if (block && (blockType === 'tool_use' || blockType === 'server_tool_use')) {
          const toolId = asString(block.id) || this.nextToolId('tool');
          const toolName = asString(block.name) || 'tool';
          this.activeBlocks.set(index, {
            kind: 'tool_use',
            toolId,
            toolName,
            inputJson: '',
            initialInput: block.input,
          });
        }
      } else if (evType === 'content_block_delta') {
        const delta = asRecord(ev.delta);
        const deltaType = delta ? asString(delta.type) : undefined;
        if (delta && deltaType === 'text_delta') {
          const text = asString(delta.text);
          if (text) {
            this.sawTextPartials = true;
            this.recordText(events, text);
          }
        } else if (delta && deltaType === 'thinking_delta') {
          const thinking = asString(delta.thinking) ?? asString(delta.text);
          if (thinking) {
            this.sawThinkingPartials = true;
            this.recordThinking(events, thinking);
          }
        } else if (delta && deltaType === 'input_json_delta') {
          const partial = asString(delta.partial_json);
          const block = this.activeBlocks.get(index);
          if (partial && block && block.kind === 'tool_use') {
            block.inputJson += partial;
          }
        } else if (delta && deltaType === 'signature_delta') {
          // Thinking block cryptographic signatures are intentionally ignored in transcript deltas.
        }
      } else if (evType === 'content_block_stop') {
        const block = this.activeBlocks.get(index);
        if (block) {
          if (block.kind === 'tool_use' && !this.emittedToolIds.has(block.toolId)) {
            const trimmedJson = block.inputJson.trim();
            let input = trimmedJson;
            if (!input) {
              const initObj = asRecord(block.initialInput);
              input = initObj && Object.keys(initObj).length > 0 ? stringifyInput(initObj) : '{}';
            }
            this.recordToolStart(events, block.toolId, block.toolName, input);
          }
          this.activeBlocks.delete(index);
        }
      } else if (evType === 'message_delta') {
        lineUsage = this.mergeUsage(extractUsage(ev.usage, ev));
      } else if (evType === 'message_stop') {
        this.flushPendingBlocks(events);
      }

      return { events, nativeSessionId: sid, usage: lineUsage, finalText: this.getFinalText() };
    }

    if (type === 'assistant') {
      const msg = asRecord(obj.message) ?? obj;
      lineUsage = this.mergeUsage(
        extractUsage(msg.usage ?? obj.usage, obj, asString(msg.model) ?? asString(obj.model)),
      );
      const content = msg.content;

      if (typeof content === 'string') {
        const topThinking =
          asString(msg.thinking) ?? asString(msg.thought) ?? asString(obj.thinking) ?? asString(obj.thought);
        if (!this.sawThinkingPartials && topThinking) {
          this.recordThinking(events, topThinking);
        }
        if (!this.sawTextPartials && content) {
          this.recordText(events, content);
        }
      } else if (Array.isArray(content)) {
        const topThinking =
          asString(msg.thinking) ?? asString(msg.thought) ?? asString(obj.thinking) ?? asString(obj.thought);
        if (!this.sawThinkingPartials && topThinking) {
          this.recordThinking(events, topThinking);
        }
        for (const rawBlock of content) {
          const block = asRecord(rawBlock);
          if (!block) continue;
          const bType = asString(block.type);
          if (bType === 'thinking') {
            if (!this.sawThinkingPartials) {
              const thinking = asString(block.thinking) ?? asString(block.text);
              if (thinking) this.recordThinking(events, thinking);
            }
          } else if (bType === 'text') {
            if (!this.sawTextPartials) {
              const text = asString(block.text);
              if (text) this.recordText(events, text);
            }
          } else if (bType === 'tool_use' || bType === 'server_tool_use') {
            const toolId = asString(block.id) || this.nextToolId('tool');
            const toolName = asString(block.name) || 'tool';
            const input = stringifyInput(block.input);
            this.recordToolStart(events, toolId, toolName, input);
          }
        }
      }

      this.sawTextPartials = false;
      this.sawThinkingPartials = false;
      return { events, nativeSessionId: sid, usage: lineUsage, finalText: this.getFinalText() };
    }

    if (type === 'user') {
      const msg = asRecord(obj.message) ?? obj;
      const content = msg.content;
      if (Array.isArray(content)) {
        for (const rawBlock of content) {
          const block = asRecord(rawBlock);
          if (!block) continue;
          if (asString(block.type) === 'tool_result') {
            const toolId = asString(block.tool_use_id) || asString(block.id) || 'tool';
            let output = extractTextContent(block.content);
            if (!output && obj.tool_use_result !== undefined) {
              output = extractTextContent(obj.tool_use_result);
            }
            events.push({
              type: 'tool_result',
              turnId: this.turnId,
              toolId,
              toolName: this.toolNamesById.get(toolId),
              output,
              isError: Boolean(block.is_error),
            });
          }
        }
      }
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'result') {
      lineUsage = this.mergeUsage(extractUsage(obj.usage, obj));
      const subtype = asString(obj.subtype);
      const isError = Boolean(obj.is_error) || Boolean(subtype && subtype.startsWith('error'));
      if (isError) {
        const errs = Array.isArray(obj.errors)
          ? obj.errors.filter((e): e is string => typeof e === 'string')
          : [];
        lineError = asString(obj.error) || errs.join('; ') || asString(obj.result) || 'Execution failed';
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level: 'error',
          text: lineError,
          nativeSessionId: sid,
        });
      } else if (!this.sawAnyTextInTurn) {
        const resText = asString(obj.result) ?? asString(obj.text);
        if (resText) {
          this.recordText(events, resText);
        }
      }
      return {
        events,
        nativeSessionId: sid,
        usage: lineUsage,
        error: lineError,
        finalText: this.getFinalText(),
      };
    }

    // Agy transcript / PLANNER_RESPONSE / USER_INPUT / GENERIC / ERROR_MESSAGE variants
    if (type === 'PLANNER_RESPONSE') {
      lineUsage = this.mergeUsage(
        extractUsage(
          obj.usage ?? {
            input_tokens: obj.input_tokens,
            cache_read_tokens: obj.cache_read_tokens,
            cache_creation_tokens: obj.cache_creation_tokens,
            output_tokens: obj.output_tokens,
          },
          obj,
          asString(obj.model),
        ),
      );

      const thinking = asString(obj.thinking) ?? asString(obj.thought);
      if (thinking) {
        this.recordThinking(events, thinking);
      }

      const content = asString(obj.content) ?? asString(obj.response) ?? asString(obj.text);
      if (content) {
        this.recordText(events, content);
      }

      if (Array.isArray(obj.tool_calls)) {
        for (const rawCall of obj.tool_calls) {
          const call = asRecord(rawCall);
          if (!call) continue;
          const toolId = asString(call.id) || asString(call.call_id) || this.nextToolId('agy_tool');
          const toolName = asString(call.name) || asString(call.tool_name) || 'tool';
          const rawArgs = call.args ?? call.input ?? call.arguments;
          const input = stringifyInput(rawArgs);
          this.pendingAgyTools.push({ toolId, toolName });
          this.recordToolStart(events, toolId, toolName, input);
        }
      }

      return { events, nativeSessionId: sid, usage: lineUsage, finalText: this.getFinalText() };
    }

    if (type === 'USER_INPUT' || type === 'SYSTEM_MESSAGE' || type === 'CHECKPOINT') {
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'GENERIC') {
      const content = asString(obj.content) ?? asString(obj.output) ?? asString(obj.text) ?? '';
      const explicitToolId = asString(obj.tool_call_id) || asString(obj.tool_id);
      if (explicitToolId) {
        events.push({
          type: 'tool_result',
          turnId: this.turnId,
          toolId: explicitToolId,
          toolName: asString(obj.tool_name) || this.toolNamesById.get(explicitToolId),
          output: content,
          isError: Boolean(obj.is_error),
        });
      } else if (this.pendingAgyTools.length > 0) {
        const pending = this.pendingAgyTools.shift()!;
        events.push({
          type: 'tool_result',
          turnId: this.turnId,
          toolId: pending.toolId,
          toolName: pending.toolName,
          output: content,
          isError: Boolean(obj.is_error),
        });
      } else if (content && asString(obj.source) !== 'SYSTEM') {
        this.recordText(events, content);
      }
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'ERROR_MESSAGE' || type === 'error') {
      const errObj = asRecord(obj.error);
      lineError =
        asString(obj.error) ||
        (errObj ? asString(errObj.message) : undefined) ||
        asString(obj.message) ||
        asString(obj.content) ||
        'Unknown error';
      if (this.pendingAgyTools.length > 0) {
        const pending = this.pendingAgyTools.shift()!;
        events.push({
          type: 'tool_result',
          turnId: this.turnId,
          toolId: pending.toolId,
          toolName: pending.toolName,
          output: lineError,
          isError: true,
        });
      } else {
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level: 'error',
          text: lineError,
          nativeSessionId: sid,
        });
      }
      return { events, nativeSessionId: sid, error: lineError, finalText: this.getFinalText() };
    }

    // Defensive support for flat agy tool_call / tool_result / text / thinking events
    if (type === 'tool_call') {
      const toolId = asString(obj.id) || asString(obj.tool_id) || this.nextToolId('agy_tool');
      const toolName = asString(obj.name) || asString(obj.tool_name) || 'tool';
      const input = stringifyInput(obj.input ?? obj.args ?? obj.arguments);
      this.recordToolStart(events, toolId, toolName, input);
    } else if (type === 'tool_result') {
      const toolId = asString(obj.tool_use_id) || asString(obj.tool_id) || asString(obj.id) || 'tool';
      events.push({
        type: 'tool_result',
        turnId: this.turnId,
        toolId,
        toolName: asString(obj.tool_name) || this.toolNamesById.get(toolId),
        output: extractTextContent(obj.output ?? obj.content),
        isError: Boolean(obj.is_error),
      });
    } else if (
      type === 'thinking' ||
      type === 'thought' ||
      type === 'reasoning' ||
      type === 'thinking_delta'
    ) {
      const t =
        asString(obj.thinking) ??
        asString(obj.thought) ??
        asString(obj.reasoning) ??
        asString(obj.delta) ??
        asString(obj.text) ??
        asString(obj.content);
      if (t) this.recordThinking(events, t);
    } else if (type === 'text' || type === 'text_delta') {
      const t = asString(obj.text) ?? asString(obj.delta) ?? asString(obj.content);
      if (t) this.recordText(events, t);
    }

    return {
      events,
      nativeSessionId: sid,
      usage: lineUsage,
      error: lineError,
      finalText: this.getFinalText(),
    };
  }

  private emitCodexDelta(
    events: ChatEventPayload[],
    cache: Map<string, string>,
    itemId: string,
    fullText: string,
    kind: 'text' | 'thinking',
  ): void {
    if (!fullText) return;
    const prev = cache.get(itemId) ?? '';
    let delta = '';
    if (fullText.startsWith(prev)) {
      delta = fullText.slice(prev.length);
    } else if (fullText !== prev) {
      delta = fullText;
    }
    cache.set(itemId, fullText);
    if (!delta) return;
    if (kind === 'text') {
      this.recordText(events, delta);
    } else {
      this.recordThinking(events, delta);
    }
  }

  private parseCodexObject(obj: Record<string, unknown>): ParsedStreamOutput {
    const events: ChatEventPayload[] = [];
    const type = asString(obj.type) ?? '';
    let sid = extractSessionId(obj);
    if (sid) {
      this.nativeSessionId = sid;
    }

    if (type === 'thread.started') {
      sid = asString(obj.thread_id) || asString(obj.threadId) || sid;
      if (sid) this.nativeSessionId = sid;
      const usage = this.mergeUsage(extractUsage(undefined, obj));
      return { events, nativeSessionId: sid, usage, finalText: this.getFinalText() };
    }

    if (type === 'turn.started') {
      this.codexTextByItem.clear();
      this.codexReasoningByItem.clear();
      this.codexStartedTools.clear();
      this.codexCompletedTools.clear();
      const usage = this.mergeUsage(extractUsage(undefined, obj));
      return { events, nativeSessionId: sid, usage, finalText: this.getFinalText() };
    }

    if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
      const item = asRecord(obj.item);
      if (!item) {
        return { events, nativeSessionId: sid, finalText: this.getFinalText() };
      }

      const itemType = asString(item.type) ?? '';
      const itemId = asString(item.id) || this.nextToolId('codex_item');
      const status = asString(item.status);
      const isCompleted = type === 'item.completed' || status === 'completed' || status === 'failed';

      if (itemType === 'agent_message') {
        const text = asString(item.text) ?? extractTextContent(item.content);
        this.emitCodexDelta(events, this.codexTextByItem, itemId, text, 'text');
      } else if (itemType === 'reasoning') {
        let text = asString(item.text) ?? '';
        if (!text && Array.isArray(item.summary)) {
          text = item.summary
            .map((s) => extractTextContent(s))
            .filter(Boolean)
            .join('\n');
        }
        this.emitCodexDelta(events, this.codexReasoningByItem, itemId, text, 'thinking');
      } else if (itemType === 'command_execution') {
        const command = asString(item.command) || '';
        if (!this.codexStartedTools.has(itemId)) {
          this.codexStartedTools.add(itemId);
          this.recordToolStart(events, itemId, 'shell', command);
        }
        if (isCompleted && !this.codexCompletedTools.has(itemId)) {
          this.codexCompletedTools.add(itemId);
          const exitCode = asNumber(item.exit_code);
          const isError = status === 'failed' || (exitCode !== undefined && exitCode !== 0);
          let output = asString(item.aggregated_output) ?? asString(item.output) ?? '';
          if (!output && exitCode !== undefined && exitCode !== 0) {
            output = `Exit code: ${exitCode}`;
          }
          events.push({
            type: 'tool_result',
            turnId: this.turnId,
            toolId: itemId,
            toolName: 'shell',
            output,
            isError,
          });
        }
      } else if (itemType === 'file_change') {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const summary = changes
          .map((raw) => {
            const c = asRecord(raw);
            if (!c) return '';
            const kind = asString(c.kind) || 'update';
            const p = asString(c.path) || '';
            return p ? `${kind}: ${p}` : '';
          })
          .filter(Boolean)
          .join('\n');
        if (!this.codexStartedTools.has(itemId)) {
          this.codexStartedTools.add(itemId);
          this.recordToolStart(events, itemId, 'file_change', summary || 'file_change');
        }
        if (isCompleted && !this.codexCompletedTools.has(itemId)) {
          this.codexCompletedTools.add(itemId);
          events.push({
            type: 'tool_result',
            turnId: this.turnId,
            toolId: itemId,
            toolName: 'file_change',
            output: summary || status || 'completed',
            isError: status === 'failed',
          });
        }
      } else if (itemType === 'mcp_tool_call') {
        const server = asString(item.server);
        const tool = asString(item.tool) || asString(item.name);
        const toolName = server && tool ? `${server}.${tool}` : tool || server || 'mcp_tool';
        const input = stringifyInput(item.arguments ?? item.input);
        if (!this.codexStartedTools.has(itemId)) {
          this.codexStartedTools.add(itemId);
          this.recordToolStart(events, itemId, toolName, input);
        }
        if (isCompleted && !this.codexCompletedTools.has(itemId)) {
          this.codexCompletedTools.add(itemId);
          const errRec = asRecord(item.error);
          const errMsg = asString(item.error) ?? (errRec ? asString(errRec.message) : undefined);
          const isError = Boolean(item.error) || status === 'failed';
          const output =
            errMsg ?? (item.result !== undefined ? extractTextContent(item.result) : status || 'completed');
          events.push({
            type: 'tool_result',
            turnId: this.turnId,
            toolId: itemId,
            toolName,
            output,
            isError,
          });
        }
      } else if (itemType === 'web_search') {
        const query = asString(item.query) || '';
        if (!this.codexStartedTools.has(itemId)) {
          this.codexStartedTools.add(itemId);
          this.recordToolStart(events, itemId, 'web_search', query);
        }
        if (isCompleted && !this.codexCompletedTools.has(itemId)) {
          this.codexCompletedTools.add(itemId);
          const actionOutput =
            asString(item.action) || (asRecord(item.action) ? stringifyInput(item.action) : undefined);
          events.push({
            type: 'tool_result',
            turnId: this.turnId,
            toolId: itemId,
            toolName: 'web_search',
            output: actionOutput || query || 'completed',
            isError: status === 'failed',
          });
        }
      } else if (itemType === 'todo_list') {
        const entries = Array.isArray(item.items) ? item.items : [];
        const summary = entries
          .map((raw) => {
            const entry = asRecord(raw);
            if (!entry) return '';
            const text = asString(entry.text) || '';
            return text ? `[${entry.completed ? 'x' : ' '}] ${text}` : '';
          })
          .filter(Boolean)
          .join('\n');
        if (!this.codexStartedTools.has(itemId)) {
          this.codexStartedTools.add(itemId);
          this.recordToolStart(events, itemId, 'todo_list', summary || 'todo_list');
        }
        if (isCompleted && !this.codexCompletedTools.has(itemId)) {
          this.codexCompletedTools.add(itemId);
          events.push({
            type: 'tool_result',
            turnId: this.turnId,
            toolId: itemId,
            toolName: 'todo_list',
            output: summary || status || 'completed',
            isError: status === 'failed',
          });
        }
      } else if (itemType === 'plan') {
        const text = asString(item.text) ?? extractTextContent(item.content);
        this.emitCodexDelta(events, this.codexTextByItem, itemId, text, 'text');
      } else if (itemType === 'collab_tool_call') {
        const subTool = asString(item.tool);
        const toolName = subTool ? `collab.${subTool}` : 'collab_tool_call';
        const input =
          asString(item.prompt) ||
          stringifyInput(item.arguments ?? item.input ?? item.receiver_thread_ids ?? subTool);
        if (!this.codexStartedTools.has(itemId)) {
          this.codexStartedTools.add(itemId);
          this.recordToolStart(events, itemId, toolName, input);
        }
        if (isCompleted && !this.codexCompletedTools.has(itemId)) {
          this.codexCompletedTools.add(itemId);
          const statesRec = asRecord(item.agents_states);
          const stateSummary = statesRec
            ? Object.entries(statesRec)
                .map(([agentId, rawState]) => {
                  const stRec = asRecord(rawState);
                  if (!stRec) return '';
                  const st = asString(stRec.status) || 'unknown';
                  const stMsg = asString(stRec.message);
                  return stMsg ? `${agentId}: ${st} (${stMsg})` : `${agentId}: ${st}`;
                })
                .filter(Boolean)
                .join('\n')
            : '';
          events.push({
            type: 'tool_result',
            turnId: this.turnId,
            toolId: itemId,
            toolName,
            output: stateSummary || status || 'completed',
            isError: status === 'failed',
          });
        }
      } else if (itemType === 'error') {
        const errRec = asRecord(item.error);
        const errMsg =
          asString(item.message) ||
          asString(item.text) ||
          asString(item.error) ||
          (errRec ? asString(errRec.message) : undefined) ||
          'Codex item error';
        events.push({
          type: 'system_note',
          turnId: this.turnId,
          level: 'error',
          text: errMsg,
          nativeSessionId: sid,
        });
      }

      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'turn.completed') {
      const usage = this.mergeUsage(extractUsage(obj.usage, obj, asString(obj.model)));
      return { events, nativeSessionId: sid, usage, finalText: this.getFinalText() };
    }

    if (type === 'turn.failed' || type === 'error') {
      const errRec = asRecord(obj.error);
      const errMsg =
        asString(obj.message) ||
        asString(obj.error) ||
        (errRec ? asString(errRec.message) : undefined) ||
        'Codex turn failed';
      events.push({
        type: 'system_note',
        turnId: this.turnId,
        level: 'error',
        text: errMsg,
        nativeSessionId: sid,
      });
      return { events, nativeSessionId: sid, error: errMsg, finalText: this.getFinalText() };
    }

    return { events, nativeSessionId: sid, finalText: this.getFinalText() };
  }

  private parsePiObject(obj: Record<string, unknown>): ParsedStreamOutput {
    const events: ChatEventPayload[] = [];
    const type = asString(obj.type) ?? '';
    let sid = extractSessionId(obj);
    if (type === 'session') {
      sid = asString(obj.id) ?? sid;
    }
    if (sid) this.nativeSessionId = sid;

    if (type === 'message_start') {
      this.sawTextPartials = false;
      this.sawThinkingPartials = false;
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'message_update') {
      const ev = asRecord(obj.assistantMessageEvent);
      const evType = asString(ev?.type);
      const delta = asString(ev?.delta);
      if (evType === 'text_delta' && delta) {
        this.sawTextPartials = true;
        this.recordText(events, delta);
      } else if (evType === 'thinking_delta' && delta) {
        this.sawThinkingPartials = true;
        this.recordThinking(events, delta);
      }
      const usage = this.mergeUsage(extractUsage(obj.usage, obj));
      return { events, nativeSessionId: sid, usage, finalText: this.getFinalText() };
    }

    if (type === 'message_end') {
      const msg = asRecord(obj.message);
      const role = asString(msg?.role);
      const usage = this.mergeUsage(extractUsage(msg?.usage ?? obj.usage, msg ?? obj, asString(msg?.model)));
      if (role === 'assistant') {
        const content = msg?.content;
        if (typeof content === 'string' && !this.sawTextPartials) {
          this.recordText(events, content);
        } else if (Array.isArray(content)) {
          for (const rawBlk of content) {
            const blk = asRecord(rawBlk);
            if (!blk) continue;
            const bt = asString(blk.type);
            if (bt === 'thinking' && !this.sawThinkingPartials) {
              const t = asString(blk.thinking) ?? asString(blk.text);
              if (t) this.recordThinking(events, t);
            } else if (bt === 'text' && !this.sawTextPartials) {
              const t = asString(blk.text);
              if (t) this.recordText(events, t);
            }
          }
        }
        const errMsg = asString(msg?.errorMessage);
        if (errMsg) {
          events.push({ type: 'system_note', turnId: this.turnId, level: 'error', text: errMsg });
          return { events, nativeSessionId: sid, usage, error: errMsg, finalText: this.getFinalText() };
        }
      }
      return { events, nativeSessionId: sid, usage, finalText: this.getFinalText() };
    }

    if (type === 'tool_execution_start') {
      const toolId = asString(obj.toolCallId) ?? this.nextToolId('pi_tool');
      const toolName = asString(obj.toolName) ?? 'tool';
      this.recordToolStart(events, toolId, toolName, stringifyInput(obj.args));
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'tool_execution_end') {
      const toolId = asString(obj.toolCallId) ?? this.nextToolId('pi_tool');
      const toolName = asString(obj.toolName) ?? this.toolNamesById.get(toolId);
      const res = asRecord(obj.result);
      const output = extractTextContent(res?.content ?? obj.result) || stringifyInput(obj.result);
      events.push({
        type: 'tool_result',
        turnId: this.turnId,
        toolId,
        toolName,
        output,
        isError: Boolean(obj.isError),
      });
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'error') {
      const errMsg = asString(obj.errorMessage) ?? asString(obj.message) ?? asString(obj.error) ?? 'Error';
      events.push({ type: 'system_note', turnId: this.turnId, level: 'error', text: errMsg });
      return { events, nativeSessionId: sid, error: errMsg, finalText: this.getFinalText() };
    }

    return { events, nativeSessionId: sid, finalText: this.getFinalText() };
  }

  private parseOpenCodeOrZcodeObject(obj: Record<string, unknown>): ParsedStreamOutput {
    const events: ChatEventPayload[] = [];
    const sid = extractSessionId(obj) ?? asString(obj.sessionID);
    if (sid) this.nativeSessionId = sid;

    const type = asString(obj.type) ?? '';
    const part = asRecord(obj.part);

    if (type === 'text' || (part && asString(part.type) === 'text')) {
      const txt = asString(part?.text) ?? asString(obj.text) ?? asString(obj.delta) ?? '';
      if (txt) this.recordText(events, txt);
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'reasoning' || type === 'thinking' || (part && asString(part.type) === 'reasoning')) {
      const txt = asString(part?.text) ?? asString(obj.text) ?? asString(obj.thinking) ?? '';
      if (txt) this.recordThinking(events, txt);
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'tool_use' || (part && asString(part.type) === 'tool')) {
      const src = part ?? obj;
      const toolId =
        asString(src.callID) ?? asString(src.call_id) ?? asString(src.id) ?? this.nextToolId('oc');
      const toolName = asString(src.tool) ?? asString(src.name) ?? 'tool';
      const state = asRecord(src.state);
      const status = asString(state?.status);
      if (!this.emittedToolIds.has(toolId)) {
        this.recordToolStart(events, toolId, toolName, stringifyInput(state?.input ?? src.input));
      }
      if (status === 'completed' || status === 'error') {
        events.push({
          type: 'tool_result',
          turnId: this.turnId,
          toolId,
          toolName,
          output: stringifyInput(state?.output ?? state?.error ?? ''),
          isError: status === 'error',
        });
      }
      return { events, nativeSessionId: sid, finalText: this.getFinalText() };
    }

    if (type === 'step_finish' || type === 'result') {
      const tokens = asRecord(part?.tokens ?? obj.tokens ?? obj.usage);
      const usage = this.mergeUsage(
        extractUsage(tokens, part ?? obj, asString(obj.model) ?? asString(part?.model)),
      );
      const text = asString(obj.result) ?? asString(obj.text);
      if (text && !this.sawAnyTextInTurn) {
        this.recordText(events, text);
      }
      return { events, nativeSessionId: sid, usage, finalText: this.getFinalText() };
    }

    if (type === 'error') {
      const errRec = asRecord(obj.error);
      const errMsg =
        asString(errRec?.message) ?? asString(obj.message) ?? asString(obj.error) ?? 'Turn failed';
      events.push({ type: 'system_note', turnId: this.turnId, level: 'error', text: errMsg });
      return { events, nativeSessionId: sid, error: errMsg, finalText: this.getFinalText() };
    }

    return this.parseAnthropicOrAgyObject(obj);
  }
}

export function createStreamParser(
  engine: Exclude<AgentEngine, 'shell'>,
  turnId: string,
): NdjsonStreamParser {
  return new NdjsonStreamParser(engine, turnId);
}

export function parseNdjsonLine(
  engine: Exclude<AgentEngine, 'shell'>,
  line: string,
  turnId = 'turn_0',
  parser?: NdjsonStreamParser,
): ParsedStreamOutput {
  const target = parser ?? new NdjsonStreamParser(engine, turnId);
  return target.feedLine(line);
}
