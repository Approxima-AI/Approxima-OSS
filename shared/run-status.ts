/** All valid run statuses (must match the DB check constraint in schema.ts). */
export const RUN_STATUS = {
  QUEUED: "queued",
  PENDING: "pending",
  RUNNING: "running",
  PASSED: "passed",
  FAILED: "failed",
  STOPPED: "stopped",
  ERROR: "error",
  TIMEOUT: "timeout",
} as const;

export type RunStatus = (typeof RUN_STATUS)[keyof typeof RUN_STATUS];

/** Statuses that indicate a run is still in progress. */
export const ACTIVE_STATUSES: RunStatus[] = [
  RUN_STATUS.QUEUED,
  RUN_STATUS.PENDING,
  RUN_STATUS.RUNNING,
];

/** Terminal statuses — the run is done and won't change again. */
export const TERMINAL_STATUSES: RunStatus[] = [
  RUN_STATUS.PASSED,
  RUN_STATUS.FAILED,
  RUN_STATUS.STOPPED,
  RUN_STATUS.ERROR,
  RUN_STATUS.TIMEOUT,
];

/** Statuses that indicate a run has a live session (not yet dispatched = no session). */
export const LIVE_STATUSES: RunStatus[] = [
  RUN_STATUS.PENDING,
  RUN_STATUS.RUNNING,
];

/** Statuses the callback endpoint accepts from the web runner. */
export const CALLBACK_STATUSES: RunStatus[] = [
  RUN_STATUS.RUNNING,
  RUN_STATUS.PASSED,
  RUN_STATUS.FAILED,
  RUN_STATUS.ERROR,
  RUN_STATUS.TIMEOUT,
];

export function isActiveStatus(s: string): s is RunStatus {
  return (ACTIVE_STATUSES as string[]).includes(s);
}

export function isTerminalStatus(s: string): s is RunStatus {
  return (TERMINAL_STATUSES as string[]).includes(s);
}
