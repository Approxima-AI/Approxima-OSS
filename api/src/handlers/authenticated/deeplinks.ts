import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { Env } from "../../env";
import { createDb } from "../../db/client";
import { apps, journeys, journeyRuns } from "../../db/schema";
import { badRequest, notFound } from "../../lib/errors";
import { isNonEmptyString } from "../../lib/validate";

const deeplinksRouter = new Hono<{ Bindings: Env }>();

const VALID_KINDS = ["run", "journey", "skill"] as const;
type Kind = (typeof VALID_KINDS)[number];

// GET /api/deeplinks/resolve?kind=run|journey|skill&id=X
//
// Resolves a deeplinked resource id to its owning { appId }. The dashboard
// uses this on page load to select the right app before showing the entity.
//
// 404 = resource doesn't exist (or has no owning app).
deeplinksRouter.get("/resolve", async (c) => {
  const kind = c.req.query("kind");
  const id = c.req.query("id");

  if (!isNonEmptyString(kind) || !isNonEmptyString(id)) {
    return badRequest(c, "kind and id are required");
  }
  if (!VALID_KINDS.includes(kind as Kind)) {
    return badRequest(c, `kind must be one of: ${VALID_KINDS.join(", ")}`);
  }

  const db = createDb(c.env.DATABASE_URL);

  // Resolve resource id → owning appId.
  let appId: string | null = null;

  if (kind === "run") {
    const [run] = await db
      .select({
        appId: journeyRuns.appId,
        journeyId: journeyRuns.journeyId,
      })
      .from(journeyRuns)
      .where(eq(journeyRuns.id, id))
      .limit(1);
    if (!run) return notFound(c, "Run not found");

    if (run.appId) {
      appId = run.appId;
    } else if (run.journeyId) {
      const [journey] = await db
        .select({ appId: journeys.appId })
        .from(journeys)
        .where(eq(journeys.id, run.journeyId))
        .limit(1);
      appId = journey?.appId ?? null;
    }
    if (!appId) return notFound(c, "Run has no associated app");
  } else if (kind === "journey" || kind === "skill") {
    const [journey] = await db
      .select({ appId: journeys.appId })
      .from(journeys)
      .where(eq(journeys.id, id))
      .limit(1);
    if (!journey) {
      return notFound(c, kind === "skill" ? "Skill not found" : "Journey not found");
    }
    appId = journey.appId;
  }

  if (!appId) return notFound(c);

  // Confirm the app still exists.
  const [app] = await db
    .select({ id: apps.id })
    .from(apps)
    .where(eq(apps.id, appId))
    .limit(1);
  if (!app) return notFound(c);

  return c.json({ appId, kind, id });
});

export default deeplinksRouter;
