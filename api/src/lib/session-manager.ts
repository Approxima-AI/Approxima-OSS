import { Env } from "../env";

export interface RunnerConfig {
  label: string;
  baseUrl: string;
  apiKey: string;
}

/** Returns the configured web runner. */
export function getWebRunner(
  env: Pick<Env, "WEB_RUNNER_URL" | "WEB_RUNNER_API_KEY">,
): RunnerConfig {
  return {
    label: "Web Runner",
    baseUrl: env.WEB_RUNNER_URL,
    apiKey: env.WEB_RUNNER_API_KEY,
  };
}

/** Generic runner fetch — works with any runner. */
export function runnerFetch(
  baseUrl: string,
  apiKey: string,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("X-API-Key", apiKey);
  return fetch(`${baseUrl}${path}`, { ...init, headers });
}

/** Fetch from the web runner for a given run. */
export function fetchForRun(
  env: Pick<Env, "WEB_RUNNER_URL" | "WEB_RUNNER_API_KEY">,
  _run: { sessionManagerUrl: string | null },
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return runnerFetch(env.WEB_RUNNER_URL, env.WEB_RUNNER_API_KEY, path, init);
}

/** Kill a runner session for a run (best-effort, no-op if no sessionId). */
export async function killRunSession(
  env: Pick<Env, "WEB_RUNNER_URL" | "WEB_RUNNER_API_KEY">,
  run: { sessionId: string | null; sessionManagerUrl: string | null },
  label: string,
): Promise<void> {
  if (!run.sessionId) return;
  try {
    await fetchForRun(env, run, `/sessions/${run.sessionId}`, { method: "DELETE" });
  } catch (err) {
    console.warn(`[${label}] failed to stop session ${run.sessionId}:`, err);
  }
}
