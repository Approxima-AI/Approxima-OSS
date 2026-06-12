import type { StepResult, TokenUsage } from "./types";
import { LLM_PROVIDER_ORDER } from "./config";
import type { ProviderName } from "./agent/llm/index";

// ── Per-provider pricing (per million tokens) ───────────────────────────────
// Keep in sync with the default models in config.ts PROVIDER_CONFIGS.

interface ProviderRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const PROVIDER_RATES: Record<ProviderName, ProviderRates> = {
  // Claude Haiku 4.5
  anthropic: { input: 1, output: 5, cacheRead: 0.10, cacheWrite: 1.25 },
  // Gemini 3 Flash. Implicit caching: 90% discount on cached input tokens;
  // no creation surcharge.
  gemini: { input: 0.50, output: 3, cacheRead: 0.05, cacheWrite: 0.50 },
  // GPT-5.1 list pricing (update when the default model changes).
  // OpenAI caches automatically; cached input is billed at a 90% discount.
  openai: { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 },
};

/** Maximum cost allowed per run, in USD. */
export const MAX_RUN_COST_USD = 50;

export class CostLimitExceededError extends Error {
  public readonly costUsd: number;

  constructor(costUsd: number) {
    super(
      `Run exceeded the $${MAX_RUN_COST_USD} cost limit (spent $${costUsd.toFixed(2)}). ` +
      `Stopping to prevent excessive charges.`,
    );
    this.name = "CostLimitExceededError";
    this.costUsd = costUsd;
  }
}

/** Throw if accumulated cost exceeds the per-run cap. */
export function enforceCostLimit(results: StepResult[], provider: ProviderName = LLM_PROVIDER_ORDER[0]): void {
  const cost = computeRunCost(results, provider);
  if (cost > MAX_RUN_COST_USD) {
    throw new CostLimitExceededError(cost);
  }
}

/** Compute cost for a raw TokenUsage bucket, in USD. */
export function computeTokensCostUsd(tokens: TokenUsage, provider: ProviderName = LLM_PROVIDER_ORDER[0]): number {
  return computeTokenCost(tokens, PROVIDER_RATES[provider]);
}

/**
 * Compute cost for a single TokenUsage bucket at the given per-Mtok rates.
 *
 * The Anthropic API returns `input_tokens` as only the uncached portion —
 * `cache_read_input_tokens` and `cache_creation_input_tokens` are separate,
 * non-overlapping fields. Total input = input + cache_read + cache_creation.
 * For Gemini and OpenAI, `cache_read` represents the cached token count and
 * the input count already excludes cached tokens.
 */
function computeTokenCost(tokens: TokenUsage, rates: ProviderRates): number {
  const cacheRead = tokens.cache_read ?? 0;
  const cacheCreation = tokens.cache_creation ?? 0;
  return (
    tokens.input * rates.input +
    tokens.output * rates.output +
    cacheRead * rates.cacheRead +
    cacheCreation * rates.cacheWrite
  ) / 1_000_000;
}

/** Sum cost across all step results, in USD. Applies provider-specific pricing. */
export function computeRunCost(results: StepResult[], provider: ProviderName = LLM_PROVIDER_ORDER[0]): number {
  const rates = PROVIDER_RATES[provider];
  let cost = 0;

  for (const r of results) {
    if (r.tokens) cost += computeTokenCost(r.tokens, rates);
  }

  return Math.round(cost * 100) / 100; // round to cents
}
