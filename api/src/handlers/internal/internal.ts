import { Hono } from "hono";
import { eq, and, inArray, sql } from "drizzle-orm";
import { Env } from "../../env";
import { createDb } from "../../db/client";
import { journeyRuns, journeys, journeySuggestions, appVariables, dailyCosts } from "../../db/schema";
import {
  RUN_STATUS,
  CALLBACK_STATUSES,
  TERMINAL_STATUSES,
  TRIGGER_SOURCE,
} from "../../lib/constants";
import { decrypt } from "../../lib/crypto";
import { tryDispatchNext } from "../../lib/dispatch";
import { RunService } from "../../services/runs";

type Db = ReturnType<typeof createDb>;

/**
 * Build a redact function for an app's secrets.
 * Returns null if no secrets need redacting.
 */
async function buildRedactorForApp(
  db: Db,
  appId: string,
  encryptionKey?: string,
): Promise<((str: string) => string) | null> {
  try {
    const secrets = await db
      .select({ value: appVariables.value })
      .from(appVariables)
      .where(and(eq(appVariables.appId, appId), eq(appVariables.isSecret, true)));

    if (secrets.length === 0) return null;

    const secretValues: string[] = [];
    for (const s of secrets) {
      if (encryptionKey) {
        try {
          secretValues.push(await decrypt(s.value, encryptionKey));
        } catch { /* skip */ }
      }
    }
    if (secretValues.length === 0) return null;

    // Sort longest first to avoid partial replacements
    secretValues.sort((a, b) => b.length - a.length);

    return (str: string) => {
      let result = str;
      for (const secret of secretValues) {
        if (secret.length >= 2) result = result.replaceAll(secret, "•••");
      }
      return result;
    };
  } catch (err) {
    console.error("[redact] failed to build redactor:", err);
    return null;
  }
}

/**
 * Build a redact function for a given run's app secrets.
 * Returns null if no secrets need redacting.
 */
async function buildRedactor(
  db: Db,
  runId: string,
  encryptionKey?: string,
): Promise<((str: string) => string) | null> {
  try {
    const [run] = await db
      .select({ appId: journeyRuns.appId, journeyId: journeyRuns.journeyId })
      .from(journeyRuns)
      .where(eq(journeyRuns.id, runId))
      .limit(1);
    if (!run) return null;

    let appId = run.appId;
    if (!appId && run.journeyId) {
      const [j] = await db
        .select({ appId: journeys.appId })
        .from(journeys)
        .where(eq(journeys.id, run.journeyId))
        .limit(1);
      appId = j?.appId ?? null;
    }
    if (!appId) return null;

    return buildRedactorForApp(db, appId, encryptionKey);
  } catch (err) {
    console.error("[redact] failed to build redactor:", err);
    return null;
  }
}

/** Redact secret values from run log entries. */
function redactLogs(results: unknown[], redact: (s: string) => string): unknown[] {
  return results.map((entry) => {
    if (typeof entry !== "object" || entry === null) return entry;
    const e = entry as Record<string, unknown>;
    const r = { ...e };
    if (typeof r.step === "string") r.step = redact(r.step);
    if (typeof r.reason === "string") r.reason = redact(r.reason);
    return r;
  });
}

const internalRouter = new Hono<{ Bindings: Env }>();

// Constant-time string comparison: compare SHA-256 digests so the timing of
// the comparison doesn't depend on how many leading characters match.
async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ua = new Uint8Array(da);
  const ub = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

// API key auth middleware — accepts the web runner's API key
internalRouter.use("*", async (c, next) => {
  const provided = c.req.header("X-API-Key");
  if (!provided || !(await safeEqual(provided, c.env.WEB_RUNNER_API_KEY))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return next();
});

// POST /api/internal/run-callback
internalRouter.post("/run-callback", async (c) => {
  const body = await c.req.json<{
    runId: string;
    status: string;
    statusDetail?: string;
    results?: unknown[];
    deviceInfo?: { osName: string; osVersion: string; deviceName: string };
    cost?: number;
  }>();

  if (!body.runId || !body.status) {
    return c.json({ error: "runId and status are required" }, 400);
  }

  // Only allow specific statuses via this endpoint
  if (!CALLBACK_STATUSES.includes(body.status as typeof CALLBACK_STATUSES[number])) {
    return c.json({ error: `invalid callback status: ${body.status}` }, 400);
  }

  const db = createDb(c.env.DATABASE_URL);

  const isTerminal = TERMINAL_STATUSES.includes(body.status as typeof TERMINAL_STATUSES[number]);
  const setFields: Record<string, unknown> =
    body.status === RUN_STATUS.RUNNING
      ? { status: body.status }
      : { status: body.status, finishedAt: new Date(), timeoutAt: null };

  // Redact secrets from logs and statusDetail
  const needsRedaction = body.results || body.statusDetail;
  const redact = needsRedaction ? await buildRedactor(db, body.runId, c.env.ENCRYPTION_KEY) : null;

  if (body.results) {
    setFields.logs = redact ? redactLogs(body.results, redact) : body.results;
  }

  if (body.deviceInfo) {
    setFields.osName = body.deviceInfo.osName;
    setFields.osVersion = body.deviceInfo.osVersion;
    setFields.deviceName = body.deviceInfo.deviceName;
  }

  // Store statusDetail when present — redact secrets from progress text
  if (body.statusDetail) {
    setFields.statusDetail = redact ? redact(body.statusDetail) : body.statusDetail;
  }

  if (body.cost != null) {
    setFields.cost = String(body.cost);
  }

  // Allow passed/failed callbacks to override reaper-set errors.
  // During rolling deploys of the web runner, the reaper can hit the new
  // instance (404) and mark the run as "error" before the draining instance
  // finishes. The runner's real result (passed/failed) is authoritative and
  // should win.
  const allowedFrom = body.status === RUN_STATUS.PASSED || body.status === RUN_STATUS.FAILED
    ? [RUN_STATUS.PENDING, RUN_STATUS.RUNNING, RUN_STATUS.ERROR]
    : [RUN_STATUS.PENDING, RUN_STATUS.RUNNING];

  const result = await db
    .update(journeyRuns)
    .set(setFields)
    .where(
      and(
        eq(journeyRuns.id, body.runId),
        inArray(journeyRuns.status, allowedFrom)
      )
    )
    .returning({ id: journeyRuns.id });

  if (result.length === 0) {
    return c.json({ ok: false, message: "run not found or already terminal" });
  }

  // Accumulate into daily_costs (UTC date) — only after the status-gated
  // update succeeds, so duplicate or late callbacks can't double-count.
  if (body.cost != null) {
    const todayUtc = new Date().toISOString().slice(0, 10);
    await db
      .insert(dailyCosts)
      .values({ date: todayUtc, totalCost: body.cost })
      .onConflictDoUpdate({
        target: dailyCosts.date,
        set: {
          totalCost: sql`${dailyCosts.totalCost} + ${body.cost}`,
          updatedAt: new Date(),
        },
      });
  }

  if (body.status === RUN_STATUS.ERROR || body.status === RUN_STATUS.TIMEOUT) {
    console.error(`[run-callback] run ${body.runId} ${body.status}: ${body.statusDetail ?? "(no detail)"}`);
  }

  // If a run errored, check if we should re-queue it
  if (body.status === RUN_STATUS.ERROR) {
    try {
      const [failedRun] = await db
        .select({
          journeyId: journeyRuns.journeyId,
          appId: journeyRuns.appId,
          attempt: journeyRuns.attempt,
          triggerSource: journeyRuns.triggerSource,
          shadow: journeyRuns.shadow,
        })
        .from(journeyRuns)
        .where(eq(journeyRuns.id, body.runId))
        .limit(1);

      if (failedRun && !failedRun.shadow) {
        let retryCount = 2;
        if (failedRun.journeyId) {
          const [journey] = await db
            .select({ retryCount: journeys.retryCount })
            .from(journeys)
            .where(eq(journeys.id, failedRun.journeyId))
            .limit(1);
          retryCount = journey?.retryCount ?? 2;
        }

        if (failedRun.attempt < retryCount) {
          const runs = new RunService(db, c.env);
          await runs.queueRun({
            appId: failedRun.appId!,
            journeyId: failedRun.journeyId,
            attempt: failedRun.attempt + 1,
            triggerSource: failedRun.triggerSource,
          });
          console.log(
            `[callback] Re-queued run (attempt ${failedRun.attempt + 1}/${retryCount})`
          );
        }
      }
    } catch (err) {
      console.error("[callback] retry check error:", err);
    }
  }

  // If a session just finished, dispatch the next queued run.
  // Must use waitUntil so the worker stays alive after the response is sent.
  if (isTerminal) {
    c.executionCtx.waitUntil(
      tryDispatchNext(c.env).catch((err) =>
        console.error("[callback] tryDispatchNext error:", err)
      )
    );
  }

  return c.json({ ok: true });
});

// POST /api/internal/suggestions-callback
// Receives step refinement suggestions from the web-runner after a journey run.
internalRouter.post("/suggestions-callback", async (c) => {
  const body = await c.req.json<{
    runId: string;
    suggestedSteps: (string | { skillId: string })[];
    exploreFailed?: boolean;
    failureDetail?: string;
  }>();

  if (!body.runId || !Array.isArray(body.suggestedSteps) || body.suggestedSteps.length === 0) {
    return c.json({ error: "runId and suggestedSteps are required" }, 400);
  }

  const db = createDb(c.env.DATABASE_URL);

  const [run] = await db
    .select({ journeyId: journeyRuns.journeyId, triggerSource: journeyRuns.triggerSource, shadow: journeyRuns.shadow })
    .from(journeyRuns)
    .where(eq(journeyRuns.id, body.runId))
    .limit(1);

  const journeyId = run?.journeyId;
  if (!journeyId) {
    return c.json({ error: "run not found or has no journey" }, 404);
  }

  // Shadow runs should never produce user-visible suggestions
  if (run.shadow) {
    return c.json({ ok: true, skipped: "shadow run" });
  }

  const isExploreRun = run.triggerSource === TRIGGER_SOURCE.EXPLORE;

  // Load the journey for auto-apply (explore runs update steps directly)
  const [journey] = await db
    .select()
    .from(journeys)
    .where(eq(journeys.id, journeyId))
    .limit(1);

  // Agent-refined steps are generated from the resolved (plaintext) instructions, so a secret
  // value can leak into a suggestion. Scrub it before anything is persisted or auto-applied.
  const redact = journey ? await buildRedactorForApp(db, journey.appId, c.env.ENCRYPTION_KEY) : null;
  const suggestedSteps: (string | { skillId: string })[] = redact
    ? body.suggestedSteps.map((s) => (typeof s === "string" ? redact(s) : s))
    : body.suggestedSteps;

  if (isExploreRun) {
    // Auto-apply: update journey steps directly with discovered steps (may include { skillId } refs)
    await db
      .update(journeys)
      .set({ steps: suggestedSteps, updatedAt: new Date() })
      .where(eq(journeys.id, journeyId));

    // Record as already-applied suggestion for audit trail (flat strings only)
    const flatSteps = suggestedSteps.filter((s): s is string => typeof s === "string");
    await db.insert(journeySuggestions).values({
      journeyId,
      runId: body.runId,
      suggestedSteps: flatSteps,
      status: "applied",
      resolvedAt: new Date(),
    });

    console.log(`[goal-explore] auto-applied ${suggestedSteps.length} discovered steps for journey ${journeyId}`);

    if (body.exploreFailed) {
      // Explore agent failed — do NOT dispatch a validation run
      console.log(`[goal-explore] explore failed for journey ${journeyId}: ${body.failureDetail ?? "unknown reason"}`);
      return c.json({ ok: true, autoApplied: true, exploreFailed: true });
    }

    if (journey.draft) {
      console.log(`[goal-explore] journey ${journeyId} is still draft; skipping validation run`);
      return c.json({ ok: true, autoApplied: true, draft: true });
    }

    // Auto-trigger a validation run with the discovered steps
    c.executionCtx.waitUntil(
      (async () => {
        try {
          const runService = new RunService(db, c.env);
          const run = await runService.queueRun({
            appId: journey.appId,
            journeyId,
            triggerSource: "dashboard",
          });
          console.log(`[goal-explore] triggered validation run ${run.id} for journey ${journeyId}`);
          await tryDispatchNext(c.env);
        } catch (err) {
          console.error(`[goal-explore] failed to trigger validation run:`, err);
        }
      })()
    );

    return c.json({ ok: true, autoApplied: true });
  }

  // Auto-dismiss any older pending suggestions for this journey
  await db
    .update(journeySuggestions)
    .set({ status: "dismissed", resolvedAt: new Date() })
    .where(
      and(
        eq(journeySuggestions.journeyId, journeyId),
        eq(journeySuggestions.status, "pending"),
      )
    );

  // Insert new suggestion (flat strings only for the audit record)
  const flatSuggested = suggestedSteps.filter((s): s is string => typeof s === "string");
  await db.insert(journeySuggestions).values({
    journeyId,
    runId: body.runId,
    suggestedSteps: flatSuggested,
  });

  return c.json({ ok: true });
});

// POST /api/internal/try-dispatch
// Lightweight trigger for the web runner to poke the queue after cleanup.
internalRouter.post("/try-dispatch", async (c) => {
  // waitUntil keeps the worker alive after the response — without it the
  // pending dispatch I/O is cancelled as soon as we return.
  c.executionCtx.waitUntil(
    tryDispatchNext(c.env).catch((err) =>
      console.error("[try-dispatch] error:", err)
    )
  );
  return c.json({ ok: true });
});

export default internalRouter;
