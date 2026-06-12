/**
 * Centralized browser storage for user preferences.
 *
 * All keys are namespaced under "approxima:".
 */

const PREFIX = "approxima:";

function get(key: string): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(PREFIX + key);
}

function set(key: string, value: string) {
  if (typeof window === "undefined") return;
  localStorage.setItem(PREFIX + key, value);
}

/* ── Last selected app ──────────────────────────────────────── */

export function getLastAppId(): string | null {
  return get("lastAppId");
}

export function setLastAppId(appId: string) {
  set("lastAppId", appId);
}
