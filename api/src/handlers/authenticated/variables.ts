import { Hono } from "hono";
import { eq, and } from "drizzle-orm";
import { Env } from "../../env";
import { createDb } from "../../db/client";
import { apps, appVariables } from "../../db/schema";
import { badRequest, notFound } from "../../lib/errors";
import { encrypt, decrypt } from "../../lib/crypto";

const NAME_RE = /^[A-Z][A-Z0-9_]*$/;

const variablesRouter = new Hono<{ Bindings: Env }>();

async function verifyAppExists(
  c: { env: { DATABASE_URL: string } },
  appId: string,
) {
  const db = createDb(c.env.DATABASE_URL);
  const [app] = await db
    .select()
    .from(apps)
    .where(eq(apps.id, appId))
    .limit(1);
  return app ?? null;
}

// GET /api/apps/:appId/variables
variablesRouter.get("/", async (c) => {
  const appId = c.req.param("appId") as string;
  const app = await verifyAppExists(c, appId);
  if (!app) return notFound(c, "App not found");

  const db = createDb(c.env.DATABASE_URL);
  const rows = await db
    .select()
    .from(appVariables)
    .where(eq(appVariables.appId, appId));

  const encryptionKey = c.env.ENCRYPTION_KEY;
  const result = await Promise.all(
    rows.map(async (row) => {
      if (row.isSecret && encryptionKey) {
        try {
          const plain = await decrypt(row.value, encryptionKey);
          return { ...row, value: plain };
        } catch {
          return { ...row, value: "" };
        }
      }
      return row;
    }),
  );

  return c.json(result);
});

// POST /api/apps/:appId/variables
variablesRouter.post("/", async (c) => {
  const appId = c.req.param("appId") as string;
  const app = await verifyAppExists(c, appId);
  if (!app) return notFound(c, "App not found");

  const body = await c.req.json<{
    name?: string;
    value?: string;
    isSecret?: boolean;
  }>();

  if (!body.name || typeof body.name !== "string") return badRequest(c, "name is required");
  if (!NAME_RE.test(body.name)) return badRequest(c, "name must match ^[A-Z][A-Z0-9_]*$");
  if (body.value === undefined || typeof body.value !== "string") return badRequest(c, "value is required");

  const isSecret = body.isSecret === true;
  let value = body.value;

  if (isSecret) {
    const encryptionKey = c.env.ENCRYPTION_KEY;
    if (!encryptionKey) return badRequest(c, "Encryption is not configured");
    value = await encrypt(value, encryptionKey);
  }

  const db = createDb(c.env.DATABASE_URL);

  const [existing] = await db
    .select()
    .from(appVariables)
    .where(and(eq(appVariables.appId, appId), eq(appVariables.name, body.name)))
    .limit(1);
  if (existing) return badRequest(c, `Variable "${body.name}" already exists`);

  const [row] = await db
    .insert(appVariables)
    .values({ appId, name: body.name, value, isSecret })
    .returning();

  // Return the plaintext value so the UI can display it
  if (row.isSecret) {
    row.value = body.value;
  }

  return c.json(row, 201);
});

// PUT /api/apps/:appId/variables/:varId
variablesRouter.put("/:varId", async (c) => {
  const appId = c.req.param("appId") as string;
  const varId = c.req.param("varId");
  const app = await verifyAppExists(c, appId);
  if (!app) return notFound(c, "App not found");

  const db = createDb(c.env.DATABASE_URL);
  const [existing] = await db
    .select()
    .from(appVariables)
    .where(and(eq(appVariables.id, varId), eq(appVariables.appId, appId)))
    .limit(1);
  if (!existing) return notFound(c, "Variable not found");

  const body = await c.req.json<{ value?: string; name?: string }>();
  if (body.value === undefined || typeof body.value !== "string") return badRequest(c, "value is required");

  let value = body.value;
  if (existing.isSecret) {
    const encryptionKey = c.env.ENCRYPTION_KEY;
    if (!encryptionKey) return badRequest(c, "Encryption is not configured");
    value = await encrypt(value, encryptionKey);
  }

  const updates: Record<string, string> = { value };
  if (body.name !== undefined && typeof body.name === "string" && body.name.trim()) {
    const name = body.name.trim();
    if (!NAME_RE.test(name)) return badRequest(c, "name must match ^[A-Z][A-Z0-9_]*$");
    if (name !== existing.name) {
      const [dupe] = await db
        .select()
        .from(appVariables)
        .where(and(eq(appVariables.appId, appId), eq(appVariables.name, name)))
        .limit(1);
      if (dupe) return badRequest(c, `Variable "${name}" already exists`);
    }
    updates.name = name;
  }

  const [updated] = await db
    .update(appVariables)
    .set(updates)
    .where(eq(appVariables.id, varId))
    .returning();

  if (updated.isSecret) {
    updated.value = body.value;
  }

  return c.json(updated);
});

// DELETE /api/apps/:appId/variables/:varId
variablesRouter.delete("/:varId", async (c) => {
  const appId = c.req.param("appId") as string;
  const varId = c.req.param("varId");
  const app = await verifyAppExists(c, appId);
  if (!app) return notFound(c, "App not found");

  const db = createDb(c.env.DATABASE_URL);
  const [existing] = await db
    .select()
    .from(appVariables)
    .where(and(eq(appVariables.id, varId), eq(appVariables.appId, appId)))
    .limit(1);
  if (!existing) return notFound(c, "Variable not found");

  await db.delete(appVariables).where(eq(appVariables.id, varId));

  return c.json({ ok: true });
});

export default variablesRouter;
