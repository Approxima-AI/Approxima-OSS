import { Hono } from "hono";
import { eq, and, inArray, desc } from "drizzle-orm";
import { Env } from "../../env";
import { createDb } from "../../db/client";
import { journeyRuns, dailyCosts } from "../../db/schema";
import { RUN_STATUS } from "../../lib/constants";
import { runnerFetch, getWebRunner } from "../../lib/session-manager";
import {
  computeShadowComparison,
  listDisagreements,
} from "../../lib/stats/shadow-comparison";

const adminRouter = new Hono<{ Bindings: Env }>();

// GET /api/admin/sessions
adminRouter.get("/sessions", async (c) => {
  const runner = getWebRunner(c.env);
  try {
    const res = await runnerFetch(runner.baseUrl, runner.apiKey, "/sessions");
    if (!res.ok) return c.json([]);
    const sessions = (await res.json()) as Record<string, unknown>[];
    return c.json(sessions.map((s) => ({ ...s, runner: "web" })));
  } catch {
    return c.json([]);
  }
});

// DELETE /api/admin/sessions/:id
adminRouter.delete("/sessions/:id", async (c) => {
  const id = c.req.param("id");
  const runner = getWebRunner(c.env);

  const res = await runnerFetch(runner.baseUrl, runner.apiKey, `/sessions/${id}`, { method: "DELETE" });
  const body = await res.json();

  // Mark any runs using this session as stopped
  const db = createDb(c.env.DATABASE_URL);
  await db
    .update(journeyRuns)
    .set({ status: RUN_STATUS.STOPPED, finishedAt: new Date() })
    .where(
      and(
        eq(journeyRuns.sessionId, id),
        inArray(journeyRuns.status, [RUN_STATUS.PENDING, RUN_STATUS.RUNNING])
      )
    );

  return c.json(body, res.status as 200);
});

// GET /api/admin/health
adminRouter.get("/health", async (c) => {
  const runner = getWebRunner(c.env);
  try {
    const res = await runnerFetch(runner.baseUrl, runner.apiKey, "/health");
    const body = (await res.json()) as Record<string, unknown>;
    return c.json({ runners: [{ type: "web", label: runner.label, status: res.ok ? (body.status as string) ?? "ok" : "unreachable" }] });
  } catch {
    return c.json({ runners: [{ type: "web", label: runner.label, status: "unreachable" }] });
  }
});


// GET /api/admin/daily-costs — last 30 days of costs
adminRouter.get("/daily-costs", async (c) => {
  const db = createDb(c.env.DATABASE_URL);
  const rows = await db
    .select({
      date: dailyCosts.date,
      totalCost: dailyCosts.totalCost,
    })
    .from(dailyCosts)
    .orderBy(desc(dailyCosts.date))
    .limit(30);
  return c.json(rows.reverse());
});

// Supported agent keys for the shadow-comparison endpoints. Keep in sync with
// shared/agent-versions.ts:AgentType. Kept as a local literal list to avoid
// pulling the whole shared file into this handler.
const SHADOW_AGENTS = new Set(["journey", "explore"]);

function parseComparisonParams(c: { req: { query: (k: string) => string | undefined } }) {
  const agent = c.req.query("agent") ?? "journey";
  const sinceDaysRaw = Number(c.req.query("sinceDays") ?? 30);
  const sinceDays = Number.isFinite(sinceDaysRaw)
    ? Math.max(1, Math.min(180, Math.floor(sinceDaysRaw)))
    : 30;
  return { agent, sinceDays };
}

// GET /api/admin/shadow-comparison?agent=journey&sinceDays=30
adminRouter.get("/shadow-comparison", async (c) => {
  const { agent, sinceDays } = parseComparisonParams(c);
  if (!SHADOW_AGENTS.has(agent)) {
    return c.json({ error: `Unknown agent: ${agent}` }, 400);
  }
  const db = createDb(c.env.DATABASE_URL);
  const result = await computeShadowComparison(db, { agent, sinceDays });
  return c.json(result);
});

// GET /api/admin/shadow-comparison/disagreements?agent=journey&sinceDays=30&bucket=regression&limit=50
adminRouter.get("/shadow-comparison/disagreements", async (c) => {
  const { agent, sinceDays } = parseComparisonParams(c);
  if (!SHADOW_AGENTS.has(agent)) {
    return c.json({ error: `Unknown agent: ${agent}` }, 400);
  }
  const bucket = c.req.query("bucket");
  if (bucket !== "regression" && bucket !== "upgrade") {
    return c.json({ error: "bucket must be 'regression' or 'upgrade'" }, 400);
  }
  const limitRaw = Number(c.req.query("limit") ?? 50);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, Math.floor(limitRaw))) : 50;

  const db = createDb(c.env.DATABASE_URL);
  const result = await listDisagreements(db, { agent, sinceDays, bucket, limit });
  return c.json(result);
});

export default adminRouter;
