import { API_KEY, CALLBACK_URL } from "./config";
import type { StepResult, DeviceInfo } from "./types";

/** Derive the internal API base from CALLBACK_URL (which ends with /api/internal/run-callback). */
function internalBase(): string {
  return CALLBACK_URL.replace(/\/run-callback$/, "");
}

/**
 * Send results back to the main app via HTTP callback.
 * Uses the server-configured CALLBACK_URL — never caller-provided URLs.
 * Retries up to 3 times with 1s delays.
 */
export async function sendCallback(payload: {
  runId: string;
  status: string;
  statusDetail?: string;
  results?: StepResult[];
  deviceInfo?: DeviceInfo;
  cost?: number;
}): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(CALLBACK_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": API_KEY,
        },
        body: JSON.stringify(payload),
      });
      if (res.ok) return;
      lastError = new Error(`HTTP ${res.status}`);
      console.error(`[callback] attempt ${attempt + 1} failed: ${res.status}`);
    } catch (err) {
      lastError = err;
      console.error(`[callback] attempt ${attempt + 1} error:`, err);
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 1000));
  }
  console.warn(`[callback] All 3 attempts failed for runId=${payload.runId}:`, lastError);
}

/** Send step refinement suggestions to the API. */
export async function sendSuggestionsCallback(
  payload: {
    runId: string;
    suggestedSteps: (string | { skillId: string })[];
    exploreFailed?: boolean;
    failureDetail?: string;
  },
): Promise<void> {
  const url = `${internalBase()}/suggestions-callback`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": API_KEY,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      console.error(`[suggestions-callback] HTTP ${res.status}`);
    }
  } catch (err) {
    console.error(`[suggestions-callback] error:`, err);
  }
}
