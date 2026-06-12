import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { Env } from "../../env";
import { createDb } from "../../db/client";
import { apps } from "../../db/schema";
import { badRequest, notFound } from "../../lib/errors";
import { isValidUpdateAppBody, UPDATE_APP_SIMPLE_FIELDS } from "../../lib/validate";
import variablesRouter from "./variables";

const appsRouter = new Hono<{ Bindings: Env }>();

// GET /api/apps
appsRouter.get("/", async (c) => {
  const db = createDb(c.env.DATABASE_URL);
  const rows = await db.select().from(apps);
  return c.json(rows);
});

// POST /api/apps
appsRouter.post("/", async (c) => {
  const body = await c.req.json<{
    name?: string;
    icon?: string;
    url?: string;
  }>();

  const name = body.name;
  if (!name) return badRequest(c, "name is required");

  const db = createDb(c.env.DATABASE_URL);

  const [row] = await db
    .insert(apps)
    .values({
      name,
      icon: body.icon,
      url: body.url,
    })
    .returning();

  return c.json(row, 201);
});

// PUT /api/apps/:id
appsRouter.put("/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json();

  const db = createDb(c.env.DATABASE_URL);
  const [existing] = await db
    .select()
    .from(apps)
    .where(eq(apps.id, id))
    .limit(1);

  if (!existing) return notFound(c, "App not found");

  if (!isValidUpdateAppBody(body)) return badRequest(c, isValidUpdateAppBody.error!);

  const updates: Record<string, unknown> = Object.fromEntries(
    UPDATE_APP_SIMPLE_FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]),
  );

  const [updated] = await db
    .update(apps)
    .set(updates)
    .where(eq(apps.id, id))
    .returning();

  return c.json(updated);
});

// DELETE /api/apps/:id
appsRouter.delete("/:id", async (c) => {
  const id = c.req.param("id");

  const db = createDb(c.env.DATABASE_URL);
  const [existing] = await db
    .select()
    .from(apps)
    .where(eq(apps.id, id))
    .limit(1);

  if (!existing) return notFound(c, "App not found");

  await db.delete(apps).where(eq(apps.id, id));

  return c.json({ ok: true });
});

// Mount variables sub-router under /api/apps/:appId/variables
appsRouter.route("/:appId/variables", variablesRouter);

export default appsRouter;
