export {
  JOURNEY_TYPE, type JourneyType,
  TRIGGER_SOURCE, type TriggerSource,
} from "./types";

export { RUN_STATUS, type RunStatus, ACTIVE_STATUSES, TERMINAL_STATUSES, LIVE_STATUSES, CALLBACK_STATUSES, isActiveStatus, isTerminalStatus } from "../../../shared/run-status";

/** How long before a dispatched run is considered dead (safety net, not normal timeout). */
export const RUN_TIMEOUT_MS = 60 * 60 * 1000; // 60 min

/** Safety-net timeout set at run creation to catch runs that never get dispatched.
 *  Dispatch resets timeoutAt with the run timeout value, so this only fires for
 *  perpetually-queued runs. */
export const QUEUED_TIMEOUT_MS = RUN_TIMEOUT_MS;
