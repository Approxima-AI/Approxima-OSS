import { eq, and, or, desc, inArray } from "drizzle-orm";
import { journeyRuns } from "../db/schema";
import { RUN_STATUS, QUEUED_TIMEOUT_MS, ACTIVE_STATUSES, TRIGGER_SOURCE } from "../lib/constants";
import { AUTO_SHADOW_ENABLED, BETA_VERSIONS } from "../../../shared/agent-versions";
import type { Env } from "../env";

type Db = ReturnType<typeof import("../db/client").createDb>;

/** Parameters for queueing a new run. */
export interface QueueRunParams {
  appId: string;
  journeyId?: string | null;
  triggerSource?: string | null;
  shadow?: boolean;
  agentVersions?: Record<string, string> | null;
  attempt?: number;
}

/**
 * Wraps journey_runs table operations.
 *
 * Construct once per request with the request-scoped db instance.
 */
export class RunService {
  constructor(private db: Db, private _env?: Env) {}

  /** Queue a new run. */
  async queueRun(params: QueueRunParams) {
    const isShadow = params.shadow === true;
    const timeoutAt = new Date(Date.now() + QUEUED_TIMEOUT_MS);

    const [run] = await this.db
      .insert(journeyRuns)
      .values({
        journeyId: params.journeyId ?? null,
        appId: params.appId,
        status: RUN_STATUS.QUEUED,
        triggerSource: params.triggerSource ?? null,
        shadow: isShadow,
        agentVersions: params.agentVersions ?? null,
        attempt: params.attempt ?? 1,
        timeoutAt,
        logs: [],
      })
      .returning();

    // Auto-shadow: queue a shadow copy with beta versions (fire-and-forget).
    // Explore runs are excluded — they are non-deterministic, so they are
    // not useful for shadow-vs-prod comparison.
    const skipAutoShadow = params.triggerSource === TRIGGER_SOURCE.EXPLORE;
    if (!isShadow && AUTO_SHADOW_ENABLED && params.journeyId && !skipAutoShadow) {
      this.queueRun({
        appId: params.appId,
        journeyId: params.journeyId,
        triggerSource: params.triggerSource,
        shadow: true,
        agentVersions: { ...BETA_VERSIONS },
      }).catch((err) =>
        console.error(`[run-service] auto-shadow run error:`, err),
      );
    }

    return run;
  }

  // ---------------------------------------------------------------------------
  // Read helpers — shadow runs are excluded by default.
  // Pass `includeShadow: true` to include them.
  // ---------------------------------------------------------------------------

  /**
   * List runs for an app, filtered by ownership (journeyIds + appId).
   * Shadow runs excluded unless `includeShadow` is set.
   */
  async listRuns(
    appId: string,
    journeyIds: string[],
    opts?: { includeShadow?: boolean },
  ) {
    const conditions = [];
    if (journeyIds.length > 0) {
      conditions.push(inArray(journeyRuns.journeyId, journeyIds));
    }
    conditions.push(eq(journeyRuns.appId, appId));

    const ownershipFilter = or(...conditions)!;
    const where = opts?.includeShadow
      ? ownershipFilter
      : and(ownershipFilter, eq(journeyRuns.shadow, false));

    return this.db
      .select()
      .from(journeyRuns)
      .where(where)
      .orderBy(desc(journeyRuns.createdAt));
  }

  /**
   * List active (queued/pending/running) runs for an app.
   * Shadow runs excluded unless `includeShadow` is set.
   */
  async listActiveRuns(
    appId: string,
    journeyIds: string[],
    opts?: { includeShadow?: boolean },
  ) {
    const conditions = [];
    if (journeyIds.length > 0) {
      conditions.push(inArray(journeyRuns.journeyId, journeyIds));
    }
    conditions.push(eq(journeyRuns.appId, appId));

    const ownershipFilter = or(...conditions)!;
    const shadowFilter = opts?.includeShadow
      ? ownershipFilter
      : and(ownershipFilter, eq(journeyRuns.shadow, false));

    return this.db
      .select()
      .from(journeyRuns)
      .where(and(shadowFilter, inArray(journeyRuns.status, ACTIVE_STATUSES)))
      .orderBy(desc(journeyRuns.createdAt));
  }

  /**
   * Get a single run by ID.
   * Returns null for shadow runs unless `includeShadow` is set.
   */
  async getRunById(
    id: string,
    opts?: { includeShadow?: boolean },
  ) {
    const [run] = await this.db
      .select()
      .from(journeyRuns)
      .where(eq(journeyRuns.id, id))
      .limit(1);
    if (!run) return null;
    if (run.shadow && !opts?.includeShadow) return null;
    return run;
  }
}
