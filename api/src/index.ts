import { Hono } from "hono";
import { Env } from "./env";
import { reconcileTimedOut } from "./lib/reaper";
import { createDb } from "./db/client";
import { tryDispatchNext } from "./lib/dispatch";
import { checkScheduledSuites } from "./lib/scheduled-suites";
import { internalRoutes, appRoutes } from "./handlers";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json({ ok: true }));

// ── Internal routes (web-runner API key auth) ──────────────────────────
for (const [path, router] of Object.entries(internalRoutes)) {
  app.route(path, router as any);
}

// ── System status ───────────────────────────────────────────────────────
app.get("/api/status", async (c) => {
  try {
    if (!c.env.WEB_RUNNER_URL) return c.json({ sessionManager: "down" });
    const res = await fetch(`${c.env.WEB_RUNNER_URL}/health`, {
      headers: { "X-API-Key": c.env.WEB_RUNNER_API_KEY },
      signal: AbortSignal.timeout(5000),
    });
    return c.json({ sessionManager: res.ok ? "up" : "down" });
  } catch {
    return c.json({ sessionManager: "down" });
  }
});

// ── App routes (no auth — self-hosted) ──────────────────────────────────
for (const [path, router] of Object.entries(appRoutes)) {
  app.route(path, router as any);
}

// ── Static assets + SPA fallback ───────────────────────────────────────
app.all("*", async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  if (res.status === 404) {
    const path = new URL(c.req.url).pathname;
    if (/^\/(suites|overview|graph|skills|settings|admin|journeys)$/.test(path)) {
      return c.env.ASSETS.fetch(new Request(new URL("/dashboard.html", c.req.url)));
    }
    const notFound = await c.env.ASSETS.fetch(new Request(new URL("/404.html", c.req.url)));
    return new Response(notFound.body, { status: 404, headers: notFound.headers });
  }
  return res;
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext) {
    const db = createDb(env.DATABASE_URL);

    try {
      const timedOut = await reconcileTimedOut(db, env);
      if (timedOut > 0) console.log(`[scheduled] reconciled ${timedOut} timed-out run(s)`);
    } catch (err) {
      console.error(`[scheduled] reconcile timed-out error:`, err);
    }

    // Always try to dispatch queued runs (not just after reaping)
    try {
      await tryDispatchNext(env);
    } catch (err) {
      console.error(`[scheduled] dispatch error:`, err);
    }

    // Scheduled Suites: check if any suites need to run
    try {
      const triggered = await checkScheduledSuites(db, env);
      if (triggered) console.log(`[scheduled] suite schedule triggered`);
    } catch (err) {
      console.error(`[scheduled] suite schedule error:`, err);
    }
  },
} satisfies ExportedHandler<Env>;
