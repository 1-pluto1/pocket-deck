import type { ModelPriceRate } from '@pocket-deck/shared';

export interface ModelRates {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

const IGNORE_MODELS = new Set<string>(['', '<synthetic>']);

const PROVIDER_PREFIXES = [
  'anthropic/',
  'openai/',
  'google/',
  'gemini/',
  'xai/',
  'deepseek/',
  'deepseek-ai/',
];

const SUFFIX_REGEXES: RegExp[] = [
  /:(free|extended)$/i,
  /-(tiered-high|xhigh|high|medium|low|minimal|thinking|fast|fp4)$/i,
  /-\d{8}$/,
];

export const MODEL_ALIASES: Record<string, string> = {
  MODEL_PLACEHOLDER_M427: 'gemini-4-preview',
  'gemini-pro-orchestrator-argon': 'gemini-4-argon',
  'gemini-pro-orchestrator-carbon': 'gemini-4-carbon',
  'gemini-pro-orchestrator-neon': 'gemini-4-neon',
  'gemini-pro-orchestrator': 'gemini-4-orchestrator',
  'gemini-flash-worker-agy': 'gemini-3.8-flash',
  'codex-auto-review': 'gpt-codex-review',
  'deepseek-v4.1-flash-free': 'deepseek-v4.1-flash',
  'deepseek-ai/deepseek-v4-flash-0731': 'deepseek-v4-flash',
  'deepseek-v4-flash-0731': 'deepseek-v4-flash',
  'gemini-4-carbon:free': 'gemini-4-carbon',
};

const AGY_ORCHESTRATOR_RE = /^Orchestrator(?:\s*\(([^)]+)\))?$/i;
const AGY_PAREN_SUFFIX_RE = /\s*\([^)]*\)\s*$/;

/**
 * Convert an Antigravity UI `Model Selection` display label to a model slug.
 */
export function normalizeAgyDisplayModel(label: string): string {
  const s = (label || '').trim();
  if (!s || s.toLowerCase() === 'none') return '';
  const mOrch = AGY_ORCHESTRATOR_RE.exec(s);
  if (mOrch) {
    const variant = (mOrch[1] || '').trim().toLowerCase();
    return variant ? `gemini-pro-orchestrator-${variant}` : 'gemini-pro-orchestrator';
  }
  const base = s.replace(AGY_PAREN_SUFFIX_RE, '').trim();
  let slug = base.toLowerCase().replace(/\s+/g, '-');
  if (slug.startsWith('claude-')) {
    slug = slug.replace(/\./g, '-');
  }
  return slug;
}

/**
 * Normalize a raw model identifier into a canonical model name.
 * Returns `null` for ignored/synthetic placeholders.
 */
export function normalizeModelName(rawModel: string): string | null {
  let s = (rawModel || '').trim();
  if (IGNORE_MODELS.has(s)) return null;

  if (Object.prototype.hasOwnProperty.call(MODEL_ALIASES, s)) {
    s = MODEL_ALIASES[s]!.trim();
    if (IGNORE_MODELS.has(s)) return null;
  }

  const lower = s.toLowerCase();
  for (const pref of PROVIDER_PREFIXES) {
    if (lower.startsWith(pref)) {
      s = s.slice(pref.length);
      break;
    }
  }

  let changed = true;
  while (changed && s) {
    changed = false;
    for (const rx of SUFFIX_REGEXES) {
      const next = s.replace(rx, '');
      if (next !== s) {
        s = next;
        changed = true;
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(MODEL_ALIASES, s)) {
    s = MODEL_ALIASES[s]!.trim();
  }
  if (IGNORE_MODELS.has(s)) return null;

  return s || null;
}

// Per-token USD pricing table (1e-6 = $1 / 1M tokens)
const MODEL_PRICING: Record<string, ModelRates> = {
  // Anthropic Claude
  'claude-opus-5-5': { input: 4e-6, cacheRead: 2e-7, cacheWrite: 5e-6, output: 2e-5 },
  'claude-sonnet-5-5': { input: 2e-6, cacheRead: 1e-7, cacheWrite: 2.5e-6, output: 1e-5 },
  'claude-fable-5-2': { input: 8e-6, cacheRead: 2e-7, cacheWrite: 1e-5, output: 4e-5 },
  'claude-opus-4-6': { input: 5e-6, cacheRead: 5e-7, cacheWrite: 6.25e-6, output: 2.5e-5 },
  'claude-sonnet-4-6': { input: 3e-6, cacheRead: 3e-7, cacheWrite: 3.75e-6, output: 1.5e-5 },
  'claude-opus-4-5': { input: 5e-6, cacheRead: 5e-7, cacheWrite: 6.25e-6, output: 2.5e-5 },
  'claude-sonnet-4-5': { input: 3e-6, cacheRead: 3e-7, cacheWrite: 3.75e-6, output: 1.5e-5 },
  'claude-haiku-4-5': { input: 1e-6, cacheRead: 1e-7, cacheWrite: 1.25e-6, output: 5e-6 },
  'claude-opus-4-1': { input: 1.5e-5, cacheRead: 1.5e-6, cacheWrite: 1.875e-5, output: 7.5e-5 },
  'claude-sonnet-4-0': { input: 3e-6, cacheRead: 3e-7, cacheWrite: 3.75e-6, output: 1.5e-5 },
  'claude-3-7-sonnet': { input: 3e-6, cacheRead: 3e-7, cacheWrite: 3.75e-6, output: 1.5e-5 },
  'claude-3-5-sonnet': { input: 3e-6, cacheRead: 3e-7, cacheWrite: 3.75e-6, output: 1.5e-5 },
  'claude-3-5-haiku': { input: 8e-7, cacheRead: 8e-8, cacheWrite: 1e-6, output: 4e-6 },

  // OpenAI GPT / Codex
  'gpt-6.1-sol': { input: 2e-6, cacheRead: 1e-7, cacheWrite: 2.5e-6, output: 1e-5 },
  'gpt-6.1-terra': { input: 1e-6, cacheRead: 5e-8, cacheWrite: 1.25e-6, output: 5e-6 },
  'gpt-6-sol': { input: 2e-6, cacheRead: 2e-7, cacheWrite: 2.5e-6, output: 1e-5 },
  'gpt-6-luna': { input: 1e-7, cacheRead: 1e-8, cacheWrite: 1.25e-7, output: 5e-7 },
  'gpt-6-astra': { input: 1e-5, cacheRead: 1e-6, cacheWrite: 1.25e-5, output: 5e-5 },
  'gpt-5.6-sol': { input: 4e-6, cacheRead: 4e-7, cacheWrite: 5e-6, output: 2e-5 },
  'gpt-5.6-terra': { input: 2e-6, cacheRead: 2e-7, cacheWrite: 2.5e-6, output: 1.2e-5 },
  'gpt-5.6-luna': { input: 2e-7, cacheRead: 2e-8, cacheWrite: 2.5e-7, output: 1.2e-6 },
  'gpt-oss-120b': { input: 1.5e-7, cacheRead: 7.5e-8, cacheWrite: 0, output: 6e-7 },
  'gpt-codex-review': { input: 1e-6, cacheRead: 5e-8, cacheWrite: 1.25e-6, output: 5e-6 },
  'gpt-5-codex': { input: 1.25e-6, cacheRead: 1.25e-7, cacheWrite: 0, output: 1e-5 },
  'gpt-5.1-codex': { input: 1.25e-6, cacheRead: 1.25e-7, cacheWrite: 0, output: 1e-5 },
  'gpt-5.1-codex-max': { input: 1.25e-6, cacheRead: 1.25e-7, cacheWrite: 0, output: 1e-5 },
  'gpt-5.1-codex-mini': { input: 2.5e-7, cacheRead: 2.5e-8, cacheWrite: 0, output: 2e-6 },
  'gpt-5.2': { input: 1.75e-6, cacheRead: 1.75e-7, cacheWrite: 0, output: 1.4e-5 },
  'gpt-5.2-codex': { input: 1.75e-6, cacheRead: 1.75e-7, cacheWrite: 0, output: 1.4e-5 },
  'gpt-5.3-codex': { input: 1.75e-6, cacheRead: 1.75e-7, cacheWrite: 0, output: 1.4e-5 },
  'gpt-5.4': { input: 2.5e-6, cacheRead: 2.5e-7, cacheWrite: 0, output: 1.5e-5 },
  'gpt-5.5': { input: 5e-6, cacheRead: 5e-7, cacheWrite: 0, output: 3e-5 },
  'gpt-4.1': { input: 2e-6, cacheRead: 5e-7, cacheWrite: 0, output: 8e-6 },
  'gpt-4o': { input: 2.5e-6, cacheRead: 1.25e-6, cacheWrite: 0, output: 1e-5 },
  o3: { input: 2e-6, cacheRead: 5e-7, cacheWrite: 0, output: 8e-6 },
  'o4-mini': { input: 1.1e-6, cacheRead: 2.75e-7, cacheWrite: 0, output: 4.4e-6 },

  // Google Gemini
  'gemini-4-hydrogen': { input: 1.5e-6, cacheRead: 7.5e-8, cacheWrite: 0, output: 7.5e-6 },
  'gemini-4-carbon': { input: 2e-6, cacheRead: 1e-7, cacheWrite: 0, output: 1e-5 },
  'gemini-4-argon': { input: 2e-6, cacheRead: 1e-7, cacheWrite: 0, output: 1e-5 },
  'gemini-4-neon': { input: 2e-6, cacheRead: 1e-7, cacheWrite: 0, output: 1e-5 },
  'gemini-4-orchestrator': { input: 2e-6, cacheRead: 1e-7, cacheWrite: 0, output: 1e-5 },
  'gemini-4-preview': { input: 2e-6, cacheRead: 1e-7, cacheWrite: 0, output: 1e-5 },
  'gemini-3.8-flash': { input: 7.5e-7, cacheRead: 7.5e-8, cacheWrite: 0, output: 3.75e-6 },
  'gemini-2.5-pro': { input: 1.25e-6, cacheRead: 3.125e-7, cacheWrite: 0, output: 1e-5 },
  'gemini-2.5-flash': { input: 3e-7, cacheRead: 7.5e-8, cacheWrite: 0, output: 2.5e-6 },

  // DeepSeek / xAI / Moonshot
  'deepseek-flash': { input: 3e-7, cacheRead: 6e-9, cacheWrite: 0, output: 1.2e-6 },
  'deepseek-v4.1-flash': { input: 1e-8, cacheRead: 0, cacheWrite: 9e-8, output: 1.2e-6 },
  'deepseek-v4-pro': { input: 1.32e-6, cacheRead: 4.4e-8, cacheWrite: 0, output: 3.96e-6 },
  'deepseek-v4-flash': { input: 3e-7, cacheRead: 6e-9, cacheWrite: 0, output: 1.2e-6 },
  'deepseek-chat': { input: 2.7e-7, cacheRead: 7e-8, cacheWrite: 0, output: 1.1e-6 },
  'deepseek-reasoner': { input: 5.5e-7, cacheRead: 1.4e-7, cacheWrite: 0, output: 2.19e-6 },
  'grok-4.7': { input: 2e-6, cacheRead: 5e-7, cacheWrite: 0, output: 6e-6 },
  'grok-4.5': { input: 2e-6, cacheRead: 3e-7, cacheWrite: 0, output: 6e-6 },
  'kimi-k2.6': { input: 9.5e-7, cacheRead: 1.6e-7, cacheWrite: 0, output: 4e-6 },
};

const FAMILY_FALLBACKS: { prefix: string; rates: ModelRates }[] = [
  { prefix: 'claude-opus', rates: { input: 4e-6, cacheRead: 2e-7, cacheWrite: 5e-6, output: 2e-5 } },
  { prefix: 'claude-sonnet', rates: { input: 2e-6, cacheRead: 1e-7, cacheWrite: 2.5e-6, output: 1e-5 } },
  { prefix: 'claude-haiku', rates: { input: 1e-6, cacheRead: 1e-7, cacheWrite: 1.25e-6, output: 5e-6 } },
  { prefix: 'claude-fable', rates: { input: 8e-6, cacheRead: 2e-7, cacheWrite: 1e-5, output: 4e-5 } },
  { prefix: 'claude-', rates: { input: 2e-6, cacheRead: 1e-7, cacheWrite: 2.5e-6, output: 1e-5 } },
  { prefix: 'gemini-4', rates: { input: 2e-6, cacheRead: 1e-7, cacheWrite: 0, output: 1e-5 } },
  { prefix: 'gemini-3', rates: { input: 7.5e-7, cacheRead: 7.5e-8, cacheWrite: 0, output: 3.75e-6 } },
  { prefix: 'gemini-2.5-pro', rates: { input: 1.25e-6, cacheRead: 3.125e-7, cacheWrite: 0, output: 1e-5 } },
  { prefix: 'gemini-', rates: { input: 7.5e-7, cacheRead: 7.5e-8, cacheWrite: 0, output: 3.75e-6 } },
  { prefix: 'gpt-6.1', rates: { input: 2e-6, cacheRead: 1e-7, cacheWrite: 2.5e-6, output: 1e-5 } },
  { prefix: 'gpt-6', rates: { input: 2e-6, cacheRead: 2e-7, cacheWrite: 2.5e-6, output: 1e-5 } },
  { prefix: 'gpt-5', rates: { input: 2e-6, cacheRead: 2e-7, cacheWrite: 2.5e-6, output: 1e-5 } },
  { prefix: 'gpt-4', rates: { input: 2e-6, cacheRead: 5e-7, cacheWrite: 0, output: 8e-6 } },
  { prefix: 'deepseek', rates: { input: 3e-7, cacheRead: 6e-9, cacheWrite: 0, output: 1.2e-6 } },
  { prefix: 'grok-', rates: { input: 2e-6, cacheRead: 5e-7, cacheWrite: 0, output: 6e-6 } },
  { prefix: 'kimi-', rates: { input: 9.5e-7, cacheRead: 1.6e-7, cacheWrite: 0, output: 4e-6 } },
];

export function resolveModelRatesDetailed(
  model: string,
): { rates: ModelRates; estimated: boolean } | null {
  const raw = (model || '').trim();
  const norm = normalizeModelName(raw) ?? raw;
  if (!norm) return null;

  if (Object.prototype.hasOwnProperty.call(MODEL_PRICING, norm)) {
    return { rates: MODEL_PRICING[norm]!, estimated: false };
  }
  if (raw && Object.prototype.hasOwnProperty.call(MODEL_PRICING, raw)) {
    return { rates: MODEL_PRICING[raw]!, estimated: false };
  }

  const lower = norm.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(MODEL_PRICING, lower)) {
    return { rates: MODEL_PRICING[lower]!, estimated: false };
  }

  for (const fallback of FAMILY_FALLBACKS) {
    if (lower.startsWith(fallback.prefix)) {
      return { rates: fallback.rates, estimated: true };
    }
  }
  return null;
}

export function resolveModelRates(model: string): ModelRates | null {
  return resolveModelRatesDetailed(model)?.rates ?? null;
}

function toPer1M(perToken: number): number {
  return Math.round(perToken * 1_000_000 * 10_000) / 10_000;
}

export function getModelPriceRates(models: Iterable<string>): ModelPriceRate[] {
  const seen = new Set<string>();
  const out: ModelPriceRate[] = [];
  for (const raw of models) {
    const clean = (raw || '').trim();
    if (!clean || clean === 'unknown') continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const resolved = resolveModelRatesDetailed(clean);
    if (!resolved) continue;
    out.push({
      model: clean,
      inputPer1M: toPer1M(resolved.rates.input),
      cacheReadPer1M: toPer1M(resolved.rates.cacheRead),
      cacheWritePer1M: toPer1M(resolved.rates.cacheWrite),
      outputPer1M: toPer1M(resolved.rates.output),
      ...(resolved.estimated ? { estimated: true } : {}),
    });
  }
  return out.sort((a, b) => a.model.localeCompare(b.model));
}

export function estimateCostUsd(
  model: string,
  inp: number,
  cr: number,
  cw: number,
  out: number,
): number {
  const rates = resolveModelRates(model);
  if (!rates) return 0;
  const nInp = Number.isFinite(inp) && inp > 0 ? inp : 0;
  const nCr = Number.isFinite(cr) && cr > 0 ? cr : 0;
  const nCw = Number.isFinite(cw) && cw > 0 ? cw : 0;
  const nOut = Number.isFinite(out) && out > 0 ? out : 0;
  return (
    nInp * rates.input +
    nCr * rates.cacheRead +
    nCw * rates.cacheWrite +
    nOut * rates.output
  );
}

export function estimateCacheSavingsUsd(model: string, cr: number): number {
  const rates = resolveModelRates(model);
  if (!rates || !Number.isFinite(cr) || cr <= 0) return 0;
  const savedPerToken = Math.max(0, rates.input - rates.cacheRead);
  return cr * savedPerToken;
}
