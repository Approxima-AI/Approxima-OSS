import { Hono } from "hono";
import { eq, and, inArray } from "drizzle-orm";
import { Env } from "../../env";
import { createDb } from "../../db/client";
import { suites, suiteJourneys, journeys } from "../../db/schema";
import { badRequest, notFound } from "../../lib/errors";
import { verifyAppOwnership } from "../../lib/ownership";
import { isNonEmptyString } from "../../lib/validate";
import { isValidCron } from "../../lib/scheduled-suites";

const suitesRouter = new Hono<{ Bindings: Env }>();

// GET /api/suites?appId=xxx
suitesRouter.get("/", async (c) => {
  const appId = c.req.query("appId");
  if (!isNonEmptyString(appId)) return badRequest(c, "appId is required");

  const db = createDb(c.env.DATABASE_URL);
  const err = await verifyAppOwnership(db, appId, c);
  if (err) return err;

  const rows = await db
    .select()
    .from(suites)
    .where(eq(suites.appId, appId));

  const memberships = rows.length > 0
    ? await db
        .select({ suiteId: suiteJourneys.suiteId, journeyId: suiteJourneys.journeyId })
        .from(suiteJourneys)
        .where(inArray(suiteJourneys.suiteId, rows.map((r) => r.id)))
    : [];

  const membershipMap = new Map<string, string[]>();
  for (const m of memberships) {
    const arr = membershipMap.get(m.suiteId) ?? [];
    arr.push(m.journeyId);
    membershipMap.set(m.suiteId, arr);
  }

  return c.json(
    rows.map((r) => ({ ...r, journeyIds: membershipMap.get(r.id) ?? [] }))
  );
});

// POST /api/suites
suitesRouter.post("/", async (c) => {
  const body = await c.req.json<{
    appId?: string;
    name?: string;
    schedule?: string | null;
  }>();

  if (!isNonEmptyString(body.appId)) return badRequest(c, "appId is required");
  if (!isNonEmptyString(body.name, 200)) return badRequest(c, "name is required");
  if (body.schedule != null && !isValidCron(body.schedule))
    return badRequest(c, "schedule must be a valid 5-field cron expression");

  const db = createDb(c.env.DATABASE_URL);
  const err = await verifyAppOwnership(db, body.appId, c);
  if (err) return err;

  const [row] = await db
    .insert(suites)
    .values({
      appId: body.appId,
      name: body.name,
      schedule: body.schedule ?? null,
    })
    .returning();

  return c.json({ ...row, journeyIds: [] }, 201);
});

// PUT /api/suites/:id
suitesRouter.put("/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json<{
    name?: string;
    schedule?: string | null;
  }>();

  if ("name" in body && !isNonEmptyString(body.name, 200))
    return badRequest(c, "name must be a non-empty string");
  if (body.schedule != null && !isValidCron(body.schedule))
    return badRequest(c, "schedule must be a valid 5-field cron expression");

  const db = createDb(c.env.DATABASE_URL);

  const [existing] = await db
    .select()
    .from(suites)
    .where(eq(suites.id, id))
    .limit(1);
  if (!existing) return notFound(c, "Suite not found");
  const err = await verifyAppOwnership(db, existing.appId, c);
  if (err) return err;

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (body.name !== undefined) updates.name = body.name;
  if ("schedule" in body) {
    updates.schedule = body.schedule ?? null;
  }

  const [updated] = await db
    .update(suites)
    .set(updates)
    .where(eq(suites.id, id))
    .returning();

  return c.json(updated);
});

// DELETE /api/suites/:id
suitesRouter.delete("/:id", async (c) => {
  const id = c.req.param("id");

  const db = createDb(c.env.DATABASE_URL);

  const [existing] = await db
    .select()
    .from(suites)
    .where(eq(suites.id, id))
    .limit(1);
  if (!existing) return notFound(c, "Suite not found");
  const err = await verifyAppOwnership(db, existing.appId, c);
  if (err) return err;

  await db.delete(suites).where(eq(suites.id, id));

  return c.json({ ok: true });
});

// POST /api/suites/:id/journeys/add
suitesRouter.post("/:id/journeys/add", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json<{ journeyIds?: string[] }>();

  if (!Array.isArray(body.journeyIds) || body.journeyIds.length === 0)
    return badRequest(c, "journeyIds must be a non-empty array");

  const db = createDb(c.env.DATABASE_URL);

  const [existing] = await db
    .select()
    .from(suites)
    .where(eq(suites.id, id))
    .limit(1);
  if (!existing) return notFound(c, "Suite not found");
  const err = await verifyAppOwnership(db, existing.appId, c);
  if (err) return err;

  // Validate all journeyIds belong to the same app
  const matchingJourneys = await db
    .select({ id: journeys.id })
    .from(journeys)
    .where(
      and(
        eq(journeys.appId, existing.appId),
        inArray(journeys.id, body.journeyIds)
      )
    );
  if (matchingJourneys.length !== body.journeyIds.length) {
    return badRequest(c, "Some journeyIds do not belong to this app");
  }

  await db
    .insert(suiteJourneys)
    .values(body.journeyIds.map((journeyId) => ({ suiteId: id, journeyId })))
    .onConflictDoNothing();

  return c.json({ ok: true });
});

// POST /api/suites/:id/journeys/remove
suitesRouter.post("/:id/journeys/remove", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json<{ journeyIds?: string[] }>();

  if (!Array.isArray(body.journeyIds) || body.journeyIds.length === 0)
    return badRequest(c, "journeyIds must be a non-empty array");

  const db = createDb(c.env.DATABASE_URL);

  const [existing] = await db
    .select()
    .from(suites)
    .where(eq(suites.id, id))
    .limit(1);
  if (!existing) return notFound(c, "Suite not found");
  const err = await verifyAppOwnership(db, existing.appId, c);
  if (err) return err;

  await db
    .delete(suiteJourneys)
    .where(
      and(
        eq(suiteJourneys.suiteId, id),
        inArray(suiteJourneys.journeyId, body.journeyIds)
      )
    );

  return c.json({ ok: true });
});

export default suitesRouter;
