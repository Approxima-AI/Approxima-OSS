/**
 * Run reaper — reconciles DB state with reality.
 *
 * Detects runs past their timeoutAt deadline and marks them as timed out.
 */

import { and, inArray, lte, isNotNull } from "drizzle-orm";
import { journeyRuns } from "../db/schema";
import { createDb } from "../db/client";
import { RUN_STATUS, ACTIVE_STATUSES } from "./constants";
import type { Env } from "../env";

type Db = ReturnType<typeof createDb>;

/**
 * Detect runs that have exceeded their timeoutAt deadline.
 * This catches runs that are stuck even when the runner session is still
 * technically alive.
 */
export async function reconcileTimedOut(db: Db, _env: Env): Promise<number> {
  const now = new Date();

  // Single guarded UPDATE: the status check in the WHERE clause ensures we
  // never clobber a terminal status written by a callback that landed after
  // we would have selected the run.
  const timedOut = await db
    .update(journeyRuns)
    .set({
      status: RUN_STATUS.TIMEOUT,
      finishedAt: now,
      timeoutAt: null,
      statusDetail: "Run exceeded maximum duration",
    })
    .where(
      and(
        inArray(journeyRuns.status, ACTIVE_STATUSES),
        isNotNull(journeyRuns.timeoutAt),
        lte(journeyRuns.timeoutAt, now),
      ),
    )
    .returning({ id: journeyRuns.id });

  for (const run of timedOut) {
    console.log(`[reaper] run ${run.id} timed out, marked as timeout`);
  }

  return timedOut.length;
}
