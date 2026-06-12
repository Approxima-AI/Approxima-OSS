import type { ProviderName } from "./agent/llm/index";

function required(name: string): string {
  const val = process.env[name];
  if (!val) throw new Error(`Missing required env var: ${name}`);
  return val;
}

export const PORT = parseInt(process.env.PORT ?? "3002", 10);
export const API_KEY = required("API_KEY");
export const CALLBACK_URL = required("CALLBACK_URL");
export const S3_BUCKET = required("S3_BUCKET");
export const S3_REGION = process.env.S3_REGION ?? "us-east-2";

// ── LLM provider config ────────────────────────────────────────────────────

export interface ProviderConfig {
  apiKeyEnv: string;
  model: string;
}

export const PROVIDER_CONFIGS: Record<ProviderName, ProviderConfig> = {
  anthropic: { apiKeyEnv: "ANTHROPIC_API_KEY", model: "claude-haiku-4-5" },
  gemini: { apiKeyEnv: "GEMINI_API_KEY", model: "gemini-3-flash-preview" },
  openai: { apiKeyEnv: "OPENAI_API_KEY", model: "gpt-5.1" },
};

/** Preferred provider order. First is primary, rest are fallbacks. */
export const LLM_PROVIDER_ORDER: ProviderName[] = (() => {
  const primary = process.env.LLM_PROVIDER as ProviderName;
  const all: ProviderName[] = ["gemini", "anthropic", "openai"];
  if (!primary) return all;
  return [primary, ...all.filter((p) => p !== primary)];
})();

/** Resolve API key for a given provider. Returns undefined if not configured. */
export function getProviderApiKey(name: ProviderName): string | undefined {
  return process.env[PROVIDER_CONFIGS[name].apiKeyEnv];
}

/** Get the model name for a given provider. */
export function getProviderModel(name: ProviderName): string {
  return PROVIDER_CONFIGS[name].model;
}

export const RUN_TIMEOUT_MS = process.env.RUN_TIMEOUT_MS
  ? parseInt(process.env.RUN_TIMEOUT_MS, 10)
  : 90 * 60 * 1000; // 90 min default
export const MAX_CONCURRENT_SESSIONS = process.env.MAX_CONCURRENT_SESSIONS
  ? parseInt(process.env.MAX_CONCURRENT_SESSIONS, 10)
  : 20;
