import { eq } from "drizzle-orm";
import { createDb } from "../db/client";
import { apps, journeys } from "../db/schema";
import { notFound } from "./errors";

type Ctx = Parameters<typeof notFound>[0];

/** Verify the given app exists. Returns error response or null. */
export async function verifyAppOwnership(
  db: ReturnType<typeof createDb>,
  appId: string,
  c: Ctx,
) {
  const [app] = await db
    .select({ id: apps.id })
    .from(apps)
    .where(eq(apps.id, appId))
    .limit(1);
  if (!app) return notFound(c, "App not found");
  return null;
}

/** Verify the run resolves to an existing app (run → journey → app). */
export async function verifyRunOwnership(
  db: ReturnType<typeof createDb>,
  run: { journeyId: string | null; appId: string | null },
  c: Ctx,
) {
  let targetAppId: string | null = run.appId;

  if (!targetAppId && run.journeyId) {
    const [journey] = await db
      .select({ appId: journeys.appId })
      .from(journeys)
      .where(eq(journeys.id, run.journeyId))
      .limit(1);
    if (!journey) return notFound(c);
    targetAppId = journey.appId;
  }

  if (!targetAppId) return notFound(c);

  const [app] = await db
    .select({ id: apps.id })
    .from(apps)
    .where(eq(apps.id, targetAppId))
    .limit(1);
  if (!app) return notFound(c);
  return null;
}
