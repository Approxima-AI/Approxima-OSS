/**
 * Scheduled Suites — run all journeys in a suite on a cron schedule.
 *
 * Called from the scheduled handler (every 5 min). Walks all 5-minute slots
 * between each suite's `lastScheduledAt` and now, checking if the cron
 * matches any of them. This makes scheduling resilient to CF worker jitter
 * or brief outages — missed windows are caught up on the next invocation.
 *
 * Dedup: uses `lastScheduledAt` on the suite row to avoid re-triggering.
 */

import { and, eq, isNotNull, or, lt, isNull } from "drizzle-orm";
import { suites, suiteJourneys } from "../db/schema";
import { TRIGGER_SOURCE } from "./constants";
import { tryDispatchNext } from "./dispatch";
import { RunService } from "../services/runs";
import type { createDb } from "../db/client";
import type { Env } from "../env";

type Db = ReturnType<typeof createDb>;

/**
 * Check if a cron expression matches a given time.
 * Supports standard 5-field cron: minute hour day-of-month month day-of-week
 */
export function cronMatchesTime(cron: string, date: Date): boolean {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;

  const minute = date.getUTCMinutes();
  const hour = date.getUTCHours();
  const dayOfMonth = date.getUTCDate();
  const month = date.getUTCMonth() + 1;
  const dayOfWeek = date.getUTCDay();

  return (
    fieldMatches(parts[0], minute, 0, 59) &&
    fieldMatches(parts[1], hour, 0, 23) &&
    fieldMatches(parts[2], dayOfMonth, 1, 31) &&
    fieldMatches(parts[3], month, 1, 12) &&
    fieldMatches(parts[4], dayOfWeek, 0, 6)
  );
}

function fieldMatches(field: string, value: number, min: number, max: number): boolean {
  for (const part of field.split(",")) {
    if (partMatches(part.trim(), value, min, max)) return true;
  }
  return false;
}

function partMatches(part: string, value: number, min: number, max: number): boolean {
  if (part === "*") return true;
  if (part.startsWith("*/")) {
    const step = parseInt(part.slice(2), 10);
    return !isNaN(step) && step > 0 && value % step === 0;
  }
  if (part.includes("-")) {
    const [rangePart, stepStr] = part.split("/");
    const [startStr, endStr] = rangePart.split("-");
    const start = parseInt(startStr, 10);
    const end = parseInt(endStr, 10);
    // Reject out-of-range or inverted ranges so a malformed cron can never match.
    if (isNaN(start) || isNaN(end) || start < min || end > max || start > end) return false;
    if (value < start || value > end) return false;
    if (stepStr) {
      const step = parseInt(stepStr, 10);
      return !isNaN(step) && step > 0 && (value - start) % step === 0;
    }
    return true;
  }
  const exact = parseInt(part, 10);
  return !isNaN(exact) && exact >= min && exact <= max && exact === value;
}

/**
 * Validate a 5-field cron expression: correct field count and every field
 * syntactically well-formed and within its numeric range. This catches
 * expressions like "99 88 * * *" that would otherwise be stored and then
 * silently never fire.
 */
export function isValidCron(cron: unknown): boolean {
  if (typeof cron !== "string") return false;
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const bounds: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  return parts.every((field, i) => fieldValid(field, bounds[i][0], bounds[i][1]));
}

function fieldValid(field: string, min: number, max: number): boolean {
  if (field.length === 0) return false;
  return field.split(",").every((part) => partValid(part.trim(), min, max));
}

function partValid(part: string, min: number, max: number): boolean {
  if (part === "*") return true;
  if (part.startsWith("*/")) {
    const step = Number(part.slice(2));
    return Number.isInteger(step) && step > 0;
  }
  if (part.includes("-")) {
    const [rangePart, stepStr] = part.split("/");
    const [startStr, endStr] = rangePart.split("-");
    const start = Number(startStr);
    const end = Number(endStr);
    if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
    if (start < min || end > max || start > end) return false;
    if (stepStr !== undefined) {
      const step = Number(stepStr);
      if (!Number.isInteger(step) || step <= 0) return false;
    }
    return true;
  }
  const exact = Number(part);
  return Number.isInteger(exact) && exact >= min && exact <= max;
}

/** Max look-back window: 24 hours (288 five-minute slots). */
const MAX_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const FIVE_MIN_MS = 5 * 60 * 1000;

/**
 * Check if a cron matched at any 5-minute slot between `after` and `upTo` (inclusive).
 * Returns the matching slot time, or null.
 */
export function cronMatchedBetween(cron: string, after: Date, upTo: Date): Date | null {
  const earliest = Math.max(after.getTime(), upTo.getTime() - MAX_LOOKBACK_MS);
  // Walk forward in 5-minute steps from the slot strictly AFTER `after` up to `upTo`
  let t = (Math.floor(earliest / FIVE_MIN_MS) + 1) * FIVE_MIN_MS;
  const end = upTo.getTime();
  while (t <= end) {
    const slot = new Date(t);
    if (cronMatchesTime(cron, slot)) return slot;
    t += FIVE_MIN_MS;
  }
  return null;
}

/**
 * Check and trigger scheduled suite runs.
 * Returns true if runs were created.
 */
export async function checkScheduledSuites(db: Db, env: Env): Promise<boolean> {
  // Snap to current 5-minute boundary
  const now = new Date();
  now.setUTCSeconds(0, 0);
  now.setUTCMinutes(Math.floor(now.getUTCMinutes() / 5) * 5);

  // Fetch suites that haven't been triggered in this window yet
  const scheduledSuites = await db
    .select({
      id: suites.id,
      appId: suites.appId,
      name: suites.name,
      schedule: suites.schedule,
      lastScheduledAt: suites.lastScheduledAt,
    })
    .from(suites)
    .where(
      and(
        isNotNull(suites.schedule),
        or(isNull(suites.lastScheduledAt), lt(suites.lastScheduledAt, now))
      )
    );

  if (scheduledSuites.length === 0) return false;

  let triggered = false;

  for (const suite of scheduledSuites) {
    if (!suite.schedule) continue;

    // Walk all missed 5-minute slots since lastScheduledAt (up to 24h)
    const after = suite.lastScheduledAt ?? new Date(now.getTime() - MAX_LOOKBACK_MS);
    const matchedAt = cronMatchedBetween(suite.schedule, after, now);
    if (!matchedAt) continue;

    const members = await db
      .select({ journeyId: suiteJourneys.journeyId })
      .from(suiteJourneys)
      .where(eq(suiteJourneys.suiteId, suite.id));

    if (members.length === 0) {
      console.log(`[scheduled-suites] Suite "${suite.name}" has no journeys, skipping`);
      continue;
    }

    console.log(`[scheduled-suites] Triggering ${members.length} run(s) for suite "${suite.name}" (matched slot ${matchedAt.toISOString()})`);

    const runs = new RunService(db, env);
    for (const member of members) {
      await runs.queueRun({
        appId: suite.appId!,
        journeyId: member.journeyId,
        triggerSource: TRIGGER_SOURCE.SCHEDULE,
      });
    }

    // Mark suite as triggered up to now (not just the matched slot)
    await db
      .update(suites)
      .set({ lastScheduledAt: now })
      .where(eq(suites.id, suite.id));

    triggered = true;
  }

  if (triggered) await tryDispatchNext(env);

  return triggered;
}
