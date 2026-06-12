import { useEffect, useRef } from "react";

/**
 * Polls `fn` at the given `intervalMs` while `enabled` is true.
 * Calls `fn` once immediately when enabled transitions to true.
 * Skips ticks when the tab is hidden to avoid background API calls.
 * Cleans up the interval on unmount or when deps change.
 */
export function usePolling(
  fn: () => void | Promise<void>,
  intervalMs: number,
  enabled = true,
) {
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!enabled) return;
    fnRef.current();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") {
        fnRef.current();
      }
    }, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, enabled]);
}
