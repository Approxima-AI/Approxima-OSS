import { Hono } from "hono";
import { eq, and, sql } from "drizzle-orm";
import { Env } from "../../env";
import { createDb } from "../../db/client";
import { journeys, journeySuggestions } from "../../db/schema";
import { badRequest, notFound } from "../../lib/errors";
import { verifyAppOwnership } from "../../lib/ownership";
import { isNonEmptyString } from "../../lib/validate";
import { JOURNEY_TYPE } from "../../lib/constants";

const journeysRouter = new Hono<{ Bindings: Env }>();

// GET /api/journeys?appId=xxx&type=journey|skill
journeysRouter.get("/", async (c) => {
  const appId = c.req.query("appId");
  if (!isNonEmptyString(appId)) return badRequest(c, "appId is required");

  const db = createDb(c.env.DATABASE_URL);
  const err = await verifyAppOwnership(db, appId, c);
  if (err) return err;

  const type = c.req.query("type");
  const includeDrafts = c.req.query("includeDrafts") === "true";
  const conditions = [eq(journeys.appId, appId)];
  if (type === JOURNEY_TYPE.JOURNEY || type === JOURNEY_TYPE.SKILL) {
    conditions.push(eq(journeys.type, type));
  }
  if (!includeDrafts) {
    conditions.push(eq(journeys.draft, false));
  }

  const rows = await db
    .select()
    .from(journeys)
    .where(and(...conditions));

  return c.json(rows);
});

// GET /api/journeys/suggestion-counts?appId=xxx — must be before /:id routes
journeysRouter.get("/suggestion-counts", async (c) => {
  const appId = c.req.query("appId");
  if (!isNonEmptyString(appId)) return badRequest(c, "appId is required");

  const db = createDb(c.env.DATABASE_URL);
  const err = await verifyAppOwnership(db, appId, c);
  if (err) return err;

  const rows = await db
    .select({
      journeyId: journeySuggestions.journeyId,
      count: sql<number>`count(*)::int`,
    })
    .from(journeySuggestions)
    .innerJoin(journeys, eq(journeySuggestions.journeyId, journeys.id))
    .where(
      and(
        eq(journeys.appId, appId),
        eq(journeySuggestions.status, "pending"),
      )
    )
    .groupBy(journeySuggestions.journeyId);

  const counts: Record<string, number> = {};
  for (const row of rows) {
    counts[row.journeyId] = row.count;
  }

  return c.json(counts);
});

// POST /api/journeys
journeysRouter.post("/", async (c) => {
  const body = await c.req.json<{
    appId?: string;
    name?: string;
    type?: string;
    steps?: unknown[];
    retryCount?: number;
    goal?: string;
    draft?: boolean;
  }>();

  if (!isNonEmptyString(body.appId)) return badRequest(c, "appId is required");
  const appId = body.appId;
  if (!isNonEmptyString(body.name, 200)) return badRequest(c, "name is required");
  const name = body.name;

  const db = createDb(c.env.DATABASE_URL);
  const err = await verifyAppOwnership(db, appId, c);
  if (err) return err;

  const type = body.type === JOURNEY_TYPE.SKILL ? JOURNEY_TYPE.SKILL : JOURNEY_TYPE.JOURNEY;

  const [row] = await db
    .insert(journeys)
    .values({
      appId,
      name,
      type,
      steps: body.steps ?? [],
      retryCount: body.retryCount ?? 2,
      goal: body.goal ?? null,
      draft: body.draft === true,
    })
    .returning();

  return c.json(row, 201);
});

// PUT /api/journeys/:id
journeysRouter.put("/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json<{
    name?: string;
    steps?: unknown[];
    retryCount?: number;
    goal?: string;
    draft?: boolean;
  }>();

  const db = createDb(c.env.DATABASE_URL);

  const [existing] = await db
    .select()
    .from(journeys)
    .where(eq(journeys.id, id))
    .limit(1);
  if (!existing) return notFound(c, "Journey not found");
  const err = await verifyAppOwnership(db, existing.appId, c);
  if (err) return err;

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (body.name !== undefined) updates.name = body.name;
  if (body.steps !== undefined) updates.steps = body.steps;
  if (body.goal !== undefined) updates.goal = body.goal;

  if (body.retryCount !== undefined) updates.retryCount = body.retryCount;
  if (body.draft !== undefined) updates.draft = body.draft;

  const [updated] = await db
    .update(journeys)
    .set(updates)
    .where(eq(journeys.id, id))
    .returning();

  return c.json(updated);
});

// DELETE /api/journeys/:id
journeysRouter.delete("/:id", async (c) => {
  const id = c.req.param("id");

  const db = createDb(c.env.DATABASE_URL);

  const [existing] = await db
    .select()
    .from(journeys)
    .where(eq(journeys.id, id))
    .limit(1);
  if (!existing) return notFound(c, "Journey not found");
  const err2 = await verifyAppOwnership(db, existing.appId, c);
  if (err2) return err2;

  await db.delete(journeys).where(eq(journeys.id, id));

  return c.json({ ok: true });
});

// GET /api/journeys/:id/suggestions — returns pending suggestion for a journey
journeysRouter.get("/:id/suggestions", async (c) => {
  const journeyId = c.req.param("id");

  const db = createDb(c.env.DATABASE_URL);

  const [journey] = await db
    .select()
    .from(journeys)
    .where(eq(journeys.id, journeyId))
    .limit(1);
  if (!journey) return notFound(c, "Journey not found");
  const err = await verifyAppOwnership(db, journey.appId, c);
  if (err) return err;

  const [suggestion] = await db
    .select()
    .from(journeySuggestions)
    .where(
      and(
        eq(journeySuggestions.journeyId, journeyId),
        eq(journeySuggestions.status, "pending"),
      )
    )
    .orderBy(sql`${journeySuggestions.createdAt} DESC`)
    .limit(1);

  return c.json(suggestion ?? null);
});

// POST /api/journeys/:journeyId/suggestions/:id/apply
journeysRouter.post("/:journeyId/suggestions/:id/apply", async (c) => {
  const journeyId = c.req.param("journeyId");
  const suggestionId = c.req.param("id");
  const body = await c.req.json<{ steps: string[] }>();

  if (!Array.isArray(body.steps)) return badRequest(c, "steps array is required");

  const db = createDb(c.env.DATABASE_URL);

  const [journey] = await db
    .select()
    .from(journeys)
    .where(eq(journeys.id, journeyId))
    .limit(1);
  if (!journey) return notFound(c, "Journey not found");
  const err = await verifyAppOwnership(db, journey.appId, c);
  if (err) return err;

  const [suggestion] = await db
    .select()
    .from(journeySuggestions)
    .where(
      and(
        eq(journeySuggestions.id, suggestionId),
        eq(journeySuggestions.journeyId, journeyId),
      )
    )
    .limit(1);
  if (!suggestion) return notFound(c, "Suggestion not found");

  const [updated] = await db
    .update(journeys)
    .set({ steps: body.steps, updatedAt: new Date() })
    .where(eq(journeys.id, journeyId))
    .returning();

  await db
    .update(journeySuggestions)
    .set({ status: "applied", resolvedAt: new Date() })
    .where(eq(journeySuggestions.id, suggestionId));

  return c.json(updated);
});

// POST /api/journeys/:journeyId/suggestions/:id/dismiss
journeysRouter.post("/:journeyId/suggestions/:id/dismiss", async (c) => {
  const journeyId = c.req.param("journeyId");
  const suggestionId = c.req.param("id");

  const db = createDb(c.env.DATABASE_URL);

  const [journey] = await db
    .select()
    .from(journeys)
    .where(eq(journeys.id, journeyId))
    .limit(1);
  if (!journey) return notFound(c, "Journey not found");
  const err = await verifyAppOwnership(db, journey.appId, c);
  if (err) return err;

  await db
    .update(journeySuggestions)
    .set({ status: "dismissed", resolvedAt: new Date() })
    .where(
      and(
        eq(journeySuggestions.id, suggestionId),
        eq(journeySuggestions.journeyId, journeyId),
      )
    );

  return c.json({ ok: true });
});

export default journeysRouter;
