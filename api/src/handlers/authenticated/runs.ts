import { Hono } from "hono";
import { eq, and, inArray } from "drizzle-orm";
import { Env } from "../../env";
import { createDb } from "../../db/client";
import { journeyRuns, journeys } from "../../db/schema";
import { badRequest, notFound } from "../../lib/errors";
import { RUN_STATUS, ACTIVE_STATUSES, LIVE_STATUSES, TRIGGER_SOURCE, type RunStatus } from "../../lib/constants";
import { verifyAppOwnership, verifyRunOwnership } from "../../lib/ownership";
import { isNonEmptyString } from "../../lib/validate";
import { createPresigner, presignRunLogs } from "../../lib/s3";
import { fetchForRun, killRunSession } from "../../lib/session-manager";
import { tryDispatchNext } from "../../lib/dispatch";
import { RunService } from "../../services/runs";

/** Fetch journey IDs and a name lookup map for the given app. */
async function getAppJourneys(db: ReturnType<typeof createDb>, appId: string) {
  const rows = await db
    .select({ id: journeys.id, name: journeys.name })
    .from(journeys)
    .where(eq(journeys.appId, appId));
  return {
    ids: rows.map((j) => j.id),
    nameMap: new Map(rows.map((j) => [j.id, j.name])),
    empty: rows.length === 0,
  };
}

const runsRouter = new Hono<{ Bindings: Env }>();

// GET /api/runs?appId=xxx
runsRouter.get("/", async (c) => {
  const appId = c.req.query("appId");
  if (!isNonEmptyString(appId)) return badRequest(c, "appId is required");

  const db = createDb(c.env.DATABASE_URL);

  const err = await verifyAppOwnership(db, appId, c);
  if (err) return err;

  const { ids: journeyIds, nameMap: journeyNameMap } = await getAppJourneys(db, appId);

  const runs = new RunService(db);
  const rows = await runs.listRuns(appId, journeyIds, { includeShadow: true });

  const enriched = rows.map((r) => ({
    ...r,
    journeyName: r.journeyId ? (journeyNameMap.get(r.journeyId) ?? null) : null,
  }));

  return c.json(enriched);
});

// GET /api/runs/active?appId=xxx — returns only pending/running runs with live status checks
runsRouter.get("/active", async (c) => {
  const appId = c.req.query("appId");
  if (!isNonEmptyString(appId)) return badRequest(c, "appId is required");

  const db = createDb(c.env.DATABASE_URL);

  const err = await verifyAppOwnership(db, appId, c);
  if (err) return err;

  const { ids: journeyIds, nameMap: journeyNameMap } = await getAppJourneys(db, appId);

  const runService = new RunService(db);
  const activeRuns = await runService.listActiveRuns(appId, journeyIds, { includeShadow: true });

  /** Mark a live run as terminated (error/timeout/failed) and return the updated row. */
  async function terminateRun(runId: string, status: string) {
    const [updated] = await db
      .update(journeyRuns)
      .set({ status, finishedAt: new Date() })
      .where(
        and(
          eq(journeyRuns.id, runId),
          inArray(journeyRuns.status, LIVE_STATUSES)
        )
      )
      .returning();
    return updated;
  }

  // For each active run with a sessionId, check the runner's session status.
  // Note: a 404 from the runner does NOT immediately mark the run as errored —
  // during deploys the load balancer can route to a new container which
  // doesn't have the session, but the draining container is still running it.
  // The reaper handles genuinely dead sessions on its own schedule.
  const results = await Promise.all(
    activeRuns.map(async (run) => {
      const enrich = (r: typeof run, sessionStatus: string | null) => ({
        ...r,
        journeyName: r.journeyId ? (journeyNameMap.get(r.journeyId) ?? null) : null,
        sessionStatus,
      });

      // Queued runs have no session yet — return as-is
      if (!run.sessionId) return enrich(run, null);

      try {
        const smRes = await fetchForRun(c.env, run, `/sessions/${run.sessionId}`);

        if (smRes.ok) {
          const session = (await smRes.json()) as { status: string };
          if (session.status === RUN_STATUS.ERROR) {
            return enrich(await terminateRun(run.id, RUN_STATUS.FAILED) ?? run, session.status);
          }
          if (session.status === RUN_STATUS.TIMEOUT) {
            return enrich(await terminateRun(run.id, RUN_STATUS.TIMEOUT) ?? run, session.status);
          }
          if (session.status === "ready" && run.status === RUN_STATUS.PENDING) {
            const [updated] = await db
              .update(journeyRuns)
              .set({ status: RUN_STATUS.RUNNING })
              .where(eq(journeyRuns.id, run.id))
              .returning();
            return enrich(updated ?? run, session.status);
          }
          return enrich(run, session.status);
        }
      } catch (err) {
        console.error(`[active-runs] runner unreachable for session ${run.sessionId}:`, err);
      }

      return enrich(run, null);
    })
  );

  return c.json(results);
});

// GET /api/runs/:id
runsRouter.get("/:id", async (c) => {
  const id = c.req.param("id");

  const db = createDb(c.env.DATABASE_URL);

  const runService = new RunService(db);
  const run = await runService.getRunById(id, { includeShadow: true });
  if (!run) return notFound(c, "Run not found");

  const err = await verifyRunOwnership(db, run, c);
  if (err) return err;

  // Belt-and-suspenders: if run is pending/running and has a sessionId, check runner.
  // A 404 is NOT treated as an error — see the note on /active above.
  if (LIVE_STATUSES.includes(run.status as RunStatus) && run.sessionId) {
    try {
      const smRes = await fetchForRun(c.env, run, `/sessions/${run.sessionId}`);
      if (smRes.ok) {
        const session = (await smRes.json()) as { status: string };
        if (session.status === "ready" && run.status === RUN_STATUS.PENDING) {
          await db
            .update(journeyRuns)
            .set({ status: RUN_STATUS.RUNNING })
            .where(eq(journeyRuns.id, run.id));
          // Fall through to the shared presign path below with the fresh status
          run.status = RUN_STATUS.RUNNING;
        }
      }
    } catch (err) {
      console.error(`[run] runner unreachable for session ${run.sessionId}:`, err);
    }
  }

  const presign = createPresigner(c.env);
  if (presign && Array.isArray(run.logs)) {
    await presignRunLogs(run.logs as unknown[], presign);
  }

  return c.json(run);
});

// POST /api/runs
runsRouter.post("/", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  if (!isNonEmptyString(body.journeyId)) return badRequest(c, "journeyId is required");
  const journeyId = body.journeyId;

  const db = createDb(c.env.DATABASE_URL);

  const isShadowRun = body.shadow === true;

  const [journey] = await db
    .select({ id: journeys.id, appId: journeys.appId, steps: journeys.steps, goal: journeys.goal })
    .from(journeys)
    .where(eq(journeys.id, journeyId))
    .limit(1);
  if (!journey) return notFound(c, "Journey not found");

  // Only treat as explore when the caller explicitly requests it
  const isExploreRun = body.explore === true;

  const triggerSource = isExploreRun
    ? TRIGGER_SOURCE.EXPLORE
    : TRIGGER_SOURCE.DASHBOARD;

  // Shadow runs can pass per-agent version overrides and run multiple copies
  const agentVersions = isShadowRun && body.agentVersions && typeof body.agentVersions === "object"
    ? body.agentVersions as Record<string, string>
    : null;
  const count = isShadowRun ? Math.min(Math.max(Number(body.count) || 1, 1), 10) : 1;

  // Insert run(s) as "queued" — tryDispatchNext will send them to the web runner
  const createdRuns = [];
  const runs = new RunService(db, c.env);
  for (let i = 0; i < count; i++) {
    const run = await runs.queueRun({
      appId: journey.appId!,
      journeyId,
      triggerSource,
      shadow: isShadowRun,
      agentVersions,
    });
    createdRuns.push(run);
  }

  // Try to dispatch immediately
  await tryDispatchNext(c.env);

  const currentRuns = await Promise.all(
    createdRuns.map(async (run) => {
      const [current] = await db
        .select()
        .from(journeyRuns)
        .where(eq(journeyRuns.id, run.id))
        .limit(1);
      return current ?? run;
    }),
  );

  // Return array for shadow runs (multiple), single object for regular runs (backwards compat)
  if (isShadowRun) {
    return c.json(currentRuns, 201);
  }
  return c.json(currentRuns[0], 201);
});

// DELETE /api/runs/:id
runsRouter.delete("/:id", async (c) => {
  const id = c.req.param("id");

  const db = createDb(c.env.DATABASE_URL);

  const [run] = await db
    .select()
    .from(journeyRuns)
    .where(eq(journeyRuns.id, id))
    .limit(1);
  if (!run) return notFound(c, "Run not found");

  const err = await verifyRunOwnership(db, run, c);
  if (err) return err;

  // If run is active, stop the session first
  if (LIVE_STATUSES.includes(run.status as RunStatus)) {
    await killRunSession(c.env, run, "delete-run");
  }

  await db.delete(journeyRuns).where(eq(journeyRuns.id, run.id));

  return c.json({ ok: true });
});

// POST /api/runs/:id/stop
runsRouter.post("/:id/stop", async (c) => {
  const id = c.req.param("id");

  const db = createDb(c.env.DATABASE_URL);

  const [run] = await db
    .select()
    .from(journeyRuns)
    .where(eq(journeyRuns.id, id))
    .limit(1);
  if (!run) return notFound(c, "Run not found");

  const err = await verifyRunOwnership(db, run, c);
  if (err) return err;

  // Only allow stopping queued, pending, or running runs
  if (!ACTIVE_STATUSES.includes(run.status as RunStatus)) {
    return badRequest(c, "Run is not queued, pending, or running");
  }

  // Queued runs never touched the runner — just delete them
  if (run.status === RUN_STATUS.QUEUED) {
    await db.delete(journeyRuns).where(eq(journeyRuns.id, run.id));
    return c.json({ ok: true, deleted: true });
  }

  // Kill the runner session (best-effort)
  await killRunSession(c.env, run, "stop-run");

  const [updated] = await db
    .update(journeyRuns)
    .set({ status: RUN_STATUS.STOPPED, finishedAt: new Date() })
    .where(eq(journeyRuns.id, run.id))
    .returning();

  return c.json(updated);
});

export default runsRouter;
