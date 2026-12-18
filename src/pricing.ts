import fs from 'node:fs';
import path from 'node:path';

export interface ModelRate {
  /** Input (uncached / fresh) price in USD per 1M tokens */
  input: number;
  /** Cache read price in USD per 1M tokens */
  cacheRead: number;
  /** Output price in USD per 1M tokens */
  output: number;
}

export interface PricingConfig {
  currency: 'CNY' | 'USD';
  usdToCny: number;
  /** Exact model ID overrides (highest priority) */
  models: Record<string, ModelRate>;
  /** Fallback rate if nothing matches */
  defaultRate: ModelRate;
}

interface PatternRule {
  pattern: RegExp;
  label: string;
  rate: ModelRate;
}

/**
 * Built-in reference API pricing rules (USD per 1M tokens).
 * Users can override any model directly in the UI; saved to ${PLUGIN_DATA}/pricing.json.
 */
export const BUILTIN_PATTERN_RULES: PatternRule[] = [
  { pattern: /flash[-_ ]?lite/i, label: 'Flash Lite 预设', rate: { input: 0.10, cacheRead: 0.025, output: 0.40 } },
  { pattern: /flash/i, label: 'Flash 预设', rate: { input: 0.30, cacheRead: 0.075, output: 2.50 } },
  { pattern: /gemini/i, label: 'Gemini Pro 预设', rate: { input: 1.25, cacheRead: 0.125, output: 10.00 } },
  { pattern: /opus/i, label: 'Claude Opus 预设', rate: { input: 5.00, cacheRead: 0.50, output: 25.00 } },
  { pattern: /sonnet/i, label: 'Claude Sonnet 预设', rate: { input: 3.00, cacheRead: 0.30, output: 15.00 } },
  { pattern: /haiku/i, label: 'Claude Haiku 预设', rate: { input: 0.80, cacheRead: 0.08, output: 4.00 } },
  { pattern: /deepseek/i, label: 'DeepSeek 预设', rate: { input: 0.27, cacheRead: 0.07, output: 1.10 } },
  { pattern: /gpt-4o-mini|o[134]-mini/i, label: 'OpenAI Mini 预设', rate: { input: 0.15, cacheRead: 0.075, output: 0.60 } },
  { pattern: /gpt-|o1|o3|o4/i, label: 'OpenAI 预设', rate: { input: 2.50, cacheRead: 1.25, output: 10.00 } },
];

export const DEFAULT_PRICING_CONFIG: PricingConfig = {
  currency: 'CNY',
  usdToCny: 7.25,
  models: {},
  defaultRate: { input: 1.25, cacheRead: 0.125, output: 10.00 },
};

function sanitizeRate(raw: unknown, fallback: ModelRate): ModelRate {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : fb;
  };
  return {
    input: num(obj.input, fallback.input),
    cacheRead: num(obj.cacheRead, fallback.cacheRead),
    output: num(obj.output, fallback.output),
  };
}

export function loadPricingConfig(dataDir: string): PricingConfig {
  const filePath = path.join(dataDir, 'pricing.json');
  try {
    if (!fs.existsSync(filePath)) {
      return structuredClone(DEFAULT_PRICING_CONFIG);
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    const currency = raw.currency === 'USD' ? 'USD' : 'CNY';
    const usdToCnyRaw = Number(raw.usdToCny);
    const usdToCny = Number.isFinite(usdToCnyRaw) && usdToCnyRaw > 0 ? usdToCnyRaw : DEFAULT_PRICING_CONFIG.usdToCny;
    const defaultRate = sanitizeRate(raw.defaultRate, DEFAULT_PRICING_CONFIG.defaultRate);
    const models: Record<string, ModelRate> = {};
    if (raw.models && typeof raw.models === 'object') {
      for (const [k, v] of Object.entries(raw.models as Record<string, unknown>)) {
        const key = k.trim();
        if (!key || Object.hasOwn(Object.prototype, key)) continue;
        models[key] = sanitizeRate(v, defaultRate);
      }
    }
    return { currency, usdToCny, models, defaultRate };
  } catch {
    return structuredClone(DEFAULT_PRICING_CONFIG);
  }
}

export function savePricingConfig(dataDir: string, input: Partial<PricingConfig>): PricingConfig {
  const current = loadPricingConfig(dataDir);
  const next: PricingConfig = {
    currency: input.currency === 'USD' ? 'USD' : input.currency === 'CNY' ? 'CNY' : current.currency,
    usdToCny:
      typeof input.usdToCny === 'number' && Number.isFinite(input.usdToCny) && input.usdToCny > 0
        ? input.usdToCny
        : current.usdToCny,
    defaultRate: input.defaultRate ? sanitizeRate(input.defaultRate, current.defaultRate) : current.defaultRate,
    models: {},
  };

  const sourceModels = input.models ?? current.models;
  for (const [k, v] of Object.entries(sourceModels)) {
    const key = k.trim();
    if (!key || Object.hasOwn(Object.prototype, key)) continue;
    next.models[key] = sanitizeRate(v, next.defaultRate);
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, 'pricing.json');
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
  return next;
}

export function resetPricingConfig(dataDir: string): PricingConfig {
  return savePricingConfig(dataDir, structuredClone(DEFAULT_PRICING_CONFIG));
}

export interface ResolvedModelRate {
  rate: ModelRate;
  source: 'custom' | 'preset' | 'default';
  label: string;
}

export function resolveModelRate(modelId: string, config: PricingConfig): ResolvedModelRate {
  const exact = Object.hasOwn(config.models, modelId) ? config.models[modelId] : undefined;
  if (exact) {
    return { rate: exact, source: 'custom', label: '已自定义' };
  }
  // Also allow case-insensitive custom match
  const lower = modelId.toLowerCase();
  for (const [k, v] of Object.entries(config.models)) {
    if (k.toLowerCase() === lower) {
      return { rate: v, source: 'custom', label: '已自定义' };
    }
  }
  for (const rule of BUILTIN_PATTERN_RULES) {
    if (rule.pattern.test(modelId)) {
      return { rate: rule.rate, source: 'preset', label: rule.label };
    }
  }
  return { rate: config.defaultRate, source: 'default', label: '默认单价' };
}

export function computeCostUsd(
  inputTokens: number,
  cacheReadTokens: number,
  outputTokens: number,
  rate: ModelRate
): number {
  return (
    (inputTokens * rate.input +
      cacheReadTokens * rate.cacheRead +
      outputTokens * rate.output) /
    1_000_000
  );
}
