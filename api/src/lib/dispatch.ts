import { eq, asc, and, inArray } from "drizzle-orm";
import { createDb } from "../db/client";
import { journeyRuns, journeys, apps, appVariables } from "../db/schema";
import { RUN_STATUS, RUN_TIMEOUT_MS, TRIGGER_SOURCE } from "./constants";
import { runnerFetch } from "./session-manager";
import { decrypt } from "../lib/crypto";
import { PRODUCTION_VERSIONS, type AgentVersionOverrides } from "../../../shared/agent-versions";
import type { Env } from "../env";

type Db = ReturnType<typeof createDb>;
type Run = typeof journeyRuns.$inferSelect;
type Journey = { id: string; appId: string; steps: unknown[]; name: string };
type App = typeof apps.$inferSelect;

// ── Result types ────────────────────────────────────────────────────────

/** Result of attempting to dispatch a single run. */
const enum DispatchResult {
  /** Run was dispatched (or permanently failed). Move to next run. */
  Ok = "ok",
  /** Runner is at capacity (409). Stop trying this runner type. */
  Full = "full",
}

// ── Pure helpers ────────────────────────────────────────────────────────

/**
 * Regex to find $VARIABLE references in step text.
 * Matches $VARNAME (uppercase + digits + underscores, starting with uppercase letter).
 * Skips escaped $$ (replaced with literal $ after resolution).
 */
const VAR_PATTERN = /\$\$|\$([A-Z][A-Z0-9_]*)/g;

// ── DB helpers ──────────────────────────────────────────────────────────

/** Mark a run as permanently errored. */
async function failRun(db: Db, run: Run, statusDetail?: string): Promise<void> {
  await db
    .update(journeyRuns)
    .set({ status: RUN_STATUS.ERROR, finishedAt: new Date(), ...(statusDetail && { statusDetail }) })
    .where(eq(journeyRuns.id, run.id));
}

/**
 * Atomically claim a queued run by setting it to PENDING.
 * Returns true if this caller won the claim; false if another dispatch already took it.
 */
async function claimRun(db: Db, run: Run): Promise<boolean> {
  const [claimed] = await db
    .update(journeyRuns)
    .set({ status: RUN_STATUS.PENDING, startedAt: new Date() })
    .where(and(eq(journeyRuns.id, run.id), eq(journeyRuns.status, RUN_STATUS.QUEUED)))
    .returning({ id: journeyRuns.id });
  return !!claimed;
}

/** Revert a claimed run back to QUEUED (best-effort). */
async function requeueRun(db: Db, run: Run): Promise<void> {
  try {
    await db
      .update(journeyRuns)
      .set({ status: RUN_STATUS.QUEUED, startedAt: null })
      .where(eq(journeyRuns.id, run.id));
  } catch (err) {
    console.error(`[dispatch] Failed to requeue run ${run.id}:`, err);
  }
}

// ── Agent version resolution ───────────────────────────────────────────

/**
 * Compute the effective agent versions for a run.
 * Merges any per-run overrides onto PRODUCTION_VERSIONS.
 */
function resolveRunVersions(run: Run): AgentVersionOverrides {
  const overrides = (run.agentVersions ?? {}) as AgentVersionOverrides;
  return { ...PRODUCTION_VERSIONS, ...overrides };
}

// ── Exported utilities ──────────────────────────────────────────────────

/**
 * Expand skill references in a step list.
 * Steps can be plain strings or { skillId: string } objects referencing another journey.
 * Returns a flat string[] with skill references replaced by their steps.
 */
export async function expandSkills(db: Db, steps: unknown[]): Promise<string[]> {
  const skillIds = steps
    .filter((s): s is { skillId: string } =>
      typeof s === "object" && s !== null && "skillId" in s && typeof (s as any).skillId === "string"
    )
    .map((s) => s.skillId);

  if (skillIds.length === 0) {
    return steps.filter((s): s is string => typeof s === "string");
  }

  const skillRows = await db
    .select({ id: journeys.id, steps: journeys.steps })
    .from(journeys)
    .where(inArray(journeys.id, skillIds));

  const skillMap = new Map(skillRows.map((s) => [s.id, s.steps as string[]]));

  const result: string[] = [];
  for (const step of steps) {
    if (typeof step === "string") {
      result.push(step);
    } else if (typeof step === "object" && step !== null && "skillId" in step) {
      const expanded = skillMap.get((step as { skillId: string }).skillId);
      if (expanded) result.push(...expanded);
    }
  }
  return result;
}

/**
 * Resolve $VARIABLE references in journey steps using app variables.
 * Returns the resolved steps array, or throws an error string if a referenced variable is missing.
 */
export async function resolveVariables(
  db: Db,
  appId: string,
  steps: unknown[],
  encryptionKey?: string,
): Promise<{ resolved: string[]; hasVariables: boolean; secretValues: string[] }> {
  const varNames = new Set<string>();
  for (const step of steps) {
    if (typeof step !== "string") continue;
    let match: RegExpExecArray | null;
    VAR_PATTERN.lastIndex = 0;
    while ((match = VAR_PATTERN.exec(step)) !== null) {
      if (match[1]) varNames.add(match[1]);
    }
  }

  if (varNames.size === 0) return { resolved: steps as string[], hasVariables: false, secretValues: [] };

  const rows = await db
    .select()
    .from(appVariables)
    .where(eq(appVariables.appId, appId));

  const varMap = new Map<string, string>();
  // Decrypted values of secrets actually referenced by these steps — handed to the
  // runner so it can scrub them from captions and console logs.
  const secretValues: string[] = [];
  for (const row of rows) {
    if (row.isSecret) {
      if (!encryptionKey) {
        throw `Cannot resolve secret variable $${row.name}: encryption is not configured`;
      }
      const decrypted = await decrypt(row.value, encryptionKey);
      varMap.set(row.name, decrypted);
      if (varNames.has(row.name)) secretValues.push(decrypted);
    } else {
      varMap.set(row.name, row.value);
    }
  }

  const missing = [...varNames].filter((name) => !varMap.has(name));
  if (missing.length > 0) {
    console.warn(`[resolveVariables] Undefined variable(s): ${missing.map((n) => "$" + n).join(", ")} — leaving as literal text`);
  }

  const resolved = (steps as string[]).map((step) =>
    step.replace(VAR_PATTERN, (fullMatch, varName: string | undefined) => {
      if (!varName) return "$"; // $$ → literal $
      return varMap.get(varName) ?? fullMatch;
    }),
  );

  return { resolved, hasVariables: true, secretValues };
}

// ── Web dispatch ────────────────────────────────────────────────────────

async function dispatchWebRun(env: Env, db: Db, run: Run, journey: Journey, app: App, stepLabels?: string[], secretValues?: string[]): Promise<DispatchResult> {
  if (!env.WEB_RUNNER_URL || !env.WEB_RUNNER_API_KEY) {
    console.error("[dispatch:web] WEB_RUNNER_URL or WEB_RUNNER_API_KEY not configured");
    await failRun(db, run, "Web runner is not configured — set WEB_RUNNER_URL and WEB_RUNNER_API_KEY on the API");
    return DispatchResult.Ok;
  }

  try {
    console.log(`[dispatch:web] Run ${run.id} app=${app.id}`);

    if (!app.url) {
      console.error(`[dispatch:web] Run ${run.id} has no app.url configured`);
      await failRun(db, run, "No URL configured for this app — set one in app settings");
      return DispatchResult.Ok;
    }
    const targetUrl = app.url;

    // For explore runs, load skills so the agent can decide which to use
    let skills: { id: string; name: string; steps: string[] }[] | undefined;
    if (run.triggerSource === TRIGGER_SOURCE.EXPLORE && run.journeyId) {
      try {
        const skillRows = await db
          .select({ id: journeys.id, name: journeys.name, steps: journeys.steps })
          .from(journeys)
          .where(and(eq(journeys.appId, app.id), eq(journeys.type, "skill")));
        if (skillRows.length > 0) {
          skills = [];
          for (const s of skillRows) {
            const rawSteps = (s.steps as string[]).filter((st): st is string => typeof st === "string");
            const { resolved } = await resolveVariables(db, app.id, rawSteps, env.ENCRYPTION_KEY);
            skills.push({ id: s.id, name: s.name, steps: resolved });
          }
        }
      } catch (err) {
        console.error(`[dispatch:web] Run ${run.id} failed to load skills:`, err);
      }
    }

    // Atomically claim to prevent duplicate dispatch
    if (!await claimRun(db, run)) {
      console.log(`[dispatch:web] Run ${run.id} already claimed by another dispatch`);
      return DispatchResult.Ok;
    }

    const res = await runnerFetch(env.WEB_RUNNER_URL, env.WEB_RUNNER_API_KEY, "/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        runId: run.id,
        steps: journey.steps,
        ...(stepLabels && { stepLabels }),
        ...(secretValues && secretValues.length > 0 && { secretValues }),
        goal: journey.name,
        url: targetUrl,
        mode: "journey",
        // Explore runs skip verification — they're for step discovery only
        ...(run.triggerSource === TRIGGER_SOURCE.EXPLORE && { explore: true }),
        agentVersions: resolveRunVersions(run),
        ...(skills && { skills }),
      }),
    });

    if (res.status === 409) {
      console.log(`[dispatch:web] Web runner at capacity, run ${run.id} re-queued`);
      await requeueRun(db, run);
      return DispatchResult.Full;
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`[dispatch:web] Error ${res.status}: ${body}`);
      await failRun(db, run, `Web runner rejected the run (HTTP ${res.status})${res.status === 401 ? " — check that WEB_RUNNER_API_KEY matches the runner's API_KEY" : ""}`);
      return DispatchResult.Ok;
    }

    const data = (await res.json()) as { session_id: string };
    const effectiveVersions = resolveRunVersions(run);
    await db
      .update(journeyRuns)
      .set({
        sessionId: data.session_id,
        sessionManagerUrl: env.WEB_RUNNER_URL,
        timeoutAt: new Date(Date.now() + RUN_TIMEOUT_MS),
        agentVersions: effectiveVersions,
      })
      .where(eq(journeyRuns.id, run.id));

    console.log(`[dispatch:web] Run ${run.id} dispatched, session ${data.session_id}`);
    return DispatchResult.Ok;
  } catch (err) {
    console.error("[dispatch:web] Failed to reach web-runner:", err);
    await requeueRun(db, run);
    return DispatchResult.Full;
  }
}

// ── Data loading ────────────────────────────────────────────────────────

/**
 * Load journey and app for a queued run.
 * Returns null if the data is missing (run will be failed).
 */
async function loadRunData(
  db: Db, run: Run,
): Promise<{ journey: Journey; app: App } | null> {
  if (!run.journeyId) return null;

  const [j] = await db
    .select({ id: journeys.id, appId: journeys.appId, steps: journeys.steps, name: journeys.name })
    .from(journeys)
    .where(eq(journeys.id, run.journeyId))
    .limit(1);
  if (!j) return null;

  const expandedSteps = await expandSkills(db, j.steps);

  const [a] = await db.select().from(apps).where(eq(apps.id, j.appId)).limit(1);
  if (!a) return null;

  return { journey: { ...j, steps: expandedSteps }, app: a };
}

// ── Main dispatch loop ──────────────────────────────────────────────────

/**
 * Dispatch all queued runs to the web runner.
 * Iterates the full queue in one pass.
 */
export async function tryDispatchNext(env: Env): Promise<void> {
  const db = createDb(env.DATABASE_URL);

  const queuedRuns = await db
    .select()
    .from(journeyRuns)
    .where(eq(journeyRuns.status, RUN_STATUS.QUEUED))
    .orderBy(asc(journeyRuns.createdAt));

  if (queuedRuns.length === 0) return;

  let webRunnerFull = false;

  for (const run of queuedRuns) {
    const data = await loadRunData(db, run);
    if (!data) {
      await failRun(db, run, "Journey or app no longer exists for this run");
      continue;
    }

    let { journey } = data;
    const { app } = data;

    // Resolve $VARIABLE references — keep originals for display (no secret leaks)
    const originalStepLabels = journey.steps as string[];
    let secretValues: string[] = [];
    try {
      // Resolve variables in both steps and goal/name
      const stepsAndGoal = [...(journey.steps as string[]), journey.name];
      const resolution = await resolveVariables(db, app.id, stepsAndGoal, env.ENCRYPTION_KEY);
      secretValues = resolution.secretValues;
      if (resolution.hasVariables) {
        const resolved = resolution.resolved;
        const resolvedGoal = resolved.pop()!;
        journey = { ...journey, steps: resolved, name: resolvedGoal };
      }
    } catch (err) {
      const detail = typeof err === "string" ? err : "Failed to resolve variables";
      console.error(`[dispatch] Run ${run.id} variable resolution failed: ${detail}`);
      await failRun(db, run, detail);
      continue;
    }

    if (webRunnerFull) continue;
    const result = await dispatchWebRun(env, db, run, journey, app, originalStepLabels, secretValues);
    if (result === DispatchResult.Full) webRunnerFull = true;
  }
}
