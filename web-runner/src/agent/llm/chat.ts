import type { LLMProvider, ChatParams, LLMResponse } from "./types";
import { AnthropicProvider } from "./anthropic";
import { GeminiProvider } from "./gemini";
import { OpenAIProvider } from "./openai";
import { LLM_PROVIDER_ORDER, getProviderApiKey, getProviderModel } from "../../config";

export type ProviderName = "anthropic" | "gemini" | "openai";

function createProvider(name: ProviderName, apiKey: string): LLMProvider {
  switch (name) {
    case "anthropic":
      return new AnthropicProvider(apiKey);
    case "gemini":
      return new GeminiProvider(apiKey);
    case "openai":
      return new OpenAIProvider(apiKey);
    default:
      throw new Error(`Unknown LLM provider: ${name}`);
  }
}

// ── Circuit breaker ──────────────────────────────────────────────────────────

const FAILURE_THRESHOLD = 3;
const COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes before retrying a failed provider

interface ProviderState {
  consecutiveFailures: number;
  disabledUntil: number;
}

const providerStates = new Map<ProviderName, ProviderState>();

function getState(name: ProviderName): ProviderState {
  let state = providerStates.get(name);
  if (!state) {
    state = { consecutiveFailures: 0, disabledUntil: 0 };
    providerStates.set(name, state);
  }
  return state;
}

function recordSuccess(name: ProviderName): void {
  const state = getState(name);
  state.consecutiveFailures = 0;
}

function recordFailure(name: ProviderName): void {
  const state = getState(name);
  state.consecutiveFailures++;
  if (state.consecutiveFailures >= FAILURE_THRESHOLD) {
    state.disabledUntil = Date.now() + COOLDOWN_MS;
    console.log(`[llm] Provider ${name} disabled for ${COOLDOWN_MS / 1000}s after ${state.consecutiveFailures} consecutive failures`);
  }
}

function isAvailable(name: ProviderName): boolean {
  const state = getState(name);
  if (state.disabledUntil > Date.now()) return false;
  if (state.disabledUntil > 0 && state.disabledUntil <= Date.now()) {
    state.disabledUntil = 0;
    state.consecutiveFailures = 0;
  }
  return true;
}

function getAvailableProviders(): { name: ProviderName; apiKey: string }[] {
  const available: { name: ProviderName; apiKey: string }[] = [];
  for (const name of LLM_PROVIDER_ORDER) {
    const apiKey = getProviderApiKey(name);
    if (!apiKey) continue;
    if (isAvailable(name)) available.push({ name, apiKey });
  }
  if (available.length > 0) return available;

  // All disabled — return all configured providers as last resort
  const all: { name: ProviderName; apiKey: string }[] = [];
  for (const name of LLM_PROVIDER_ORDER) {
    const apiKey = getProviderApiKey(name);
    if (apiKey) all.push({ name, apiKey });
  }
  if (all.length === 0) throw new Error("No LLM provider API key configured");
  console.log(`[llm] All providers disabled, forcing fallback`);
  return all;
}

// ── Public API ───────────────────────────────────────────────────────────────

export type ChatOptions = Omit<ChatParams, "model">;

/**
 * Send an LLM chat request with automatic provider failover.
 * Tries available providers in order. On failure, records it against the
 * circuit breaker and tries the next provider.
 */
export async function chat(options: ChatOptions): Promise<LLMResponse & { providerName: ProviderName }> {
  const providers = getAvailableProviders();
  let lastError: unknown;

  for (const { name, apiKey } of providers) {
    const model = getProviderModel(name);
    const provider = createProvider(name, apiKey);

    try {
      const response = await provider.chat({ ...options, model });
      recordSuccess(name);
      return { ...response, providerName: name };
    } catch (err) {
      lastError = err;
      recordFailure(name);
      console.log(`[llm] ${name} failed, trying next provider: ${err instanceof Error ? err.message : err}`);
    }
  }

  throw lastError;
}
