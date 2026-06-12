/**
 * Shadow-vs-prod agent comparison.
 *
 * Reconstructs (prod, shadow) pairs from the journey_runs table using a
 * heuristic join (no parent_run_id column exists today), computes correctness
 * and efficiency statistics for a given agent type (e.g. 'journey'), and
 * returns a shape consumable by the admin dashboard.
 *
 * The heuristic fingerprint is (app_id, journey_id, trigger_source). Within
 * the fingerprint, the closest shadow by created_at (within 120s) is picked
 * as the match. `ambiguousPairs` in the response flags when multiple shadows
 * matched a single prod — that's our early-warning that we need a real
 * parent_run_id.
 *
 * ── Inclusion criteria (kept tight on purpose) ────────────────────────────
 * To make the comparison as scientific as possible, we only include runs
 * that meet ALL of these:
 *
 *   1. Terminal status: passed | failed | error | timeout
 *      (`stopped` is excluded — manual cancellation isn't an agent outcome)
 *   2. journey_id IS NOT NULL  (excludes analyzer pre-runs)
 *   3. journeys.type = 'journey'  (excludes skills, which are building blocks
 *      called by explore runs, not standalone agent runs)
 *   4. trigger_source != explore
 *      — explore runs are non-deterministic (the agent picks its own actions)
 *   5. attempt = 1 — retries hit degraded environments left by the previous
 *      attempt, so they're not a clean comparison
 *   6. agent_versions JSON contains the requested agent key
 *
 * Pairs that pass these filters are then matched on the fingerprint above.
 * Ambiguous pairs (match_count > 1) are reported but EXCLUDED from the
 * correctness and efficiency stats.
 */

import { sql } from "drizzle-orm";
import {
  binomialCI,
  mcnemar,
  wilcoxonSignedRank,
  percentile,
} from "./paired-tests";

type Db = ReturnType<typeof import("../../db/client").createDb>;

export interface PairedMetric {
  n: number;
  prodMedian: number;
  shadowMedian: number;
  medianDelta: number;
  iqrDelta: [number, number];
  wilcoxon: { W: number; z: number; p: number } | null;
}

export interface ShadowComparisonResult {
  agent: string;
  sinceDays: number;
  prodVersion: string | null;
  shadowVersion: string | null;
  pairs: {
    total: number;
    ambiguous: number;
    orphanedShadows: number;
    unpairedProd: number;
  };
  correctness: {
    matrix: {
      bothPass: number;
      bothFail: number;
      prodPassShadowFail: number;
      prodFailShadowPass: number;
    };
    prodPassRate: { value: number; low: number; high: number };
    shadowPassRate: { value: number; low: number; high: number };
    mcnemar: { chi2: number; p: number; method: "exact" | "chi2" };
    regressionRisk: number;
    upgradeValue: number;
  };
  efficiency: {
    duration: PairedMetric;
    stepCount: PairedMetric;
    tokensTotal: PairedMetric;
  };
}

export interface DisagreementStep {
  step: string;
  status: "pass" | "fail";
  reason?: string;
}

export interface DisagreementSide {
  id: string;
  status: string;
  durationMs: number | null;
  steps: number;
  tokens: number;
  version: string | null;
  stepList: DisagreementStep[];
  failingStep: { index: number; step: string; reason: string | null } | null;
}

export interface DisagreementPair {
  createdAt: string;
  journeyId: string;
  journeyName: string | null;
  appId: string;
  appName: string | null;
  triggerSource: string | null;
  divergenceIndex: number | null;
  prod: DisagreementSide;
  shadow: DisagreementSide;
}

// ─── Types for raw SQL row shapes ──────────────────────────────────────────

type StepLogLike = {
  step?: string;
  status?: "pass" | "fail";
  reason?: string;
  tokens?: { input?: number; output?: number };
};

type PairRow = {
  prod_id: string;
  shadow_id: string | null;
  prod_status: string;
  shadow_status: string | null;
  prod_started_at: string | null;
  prod_finished_at: string | null;
  shadow_started_at: string | null;
  shadow_finished_at: string | null;
  prod_steps: number;
  shadow_steps: number | null;
  prod_agent_versions: Record<string, string> | null;
  shadow_agent_versions: Record<string, string> | null;
  journey_id: string;
  journey_name: string | null;
  app_id: string;
  app_name: string | null;
  trigger_source: string | null;
  created_at: string;
  prod_logs: StepLogLike[];
  shadow_logs: StepLogLike[] | null;
  match_count: number | null;
};

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Run the pairing CTE against the DB for the given agent and window. Returns
 * every terminal prod row (with optional shadow match) plus diagnostic counts.
 *
 * The caller aggregates these rows into the comparison response; this keeps
 * the SQL side fast (we don't ship unpaired shadow rows at all — they're
 * counted via a separate COUNT query).
 */
async function fetchPairs(
  db: Db,
  opts: { agent: string; sinceDays: number },
): Promise<{ rows: PairRow[]; totalProd: number; totalShadow: number }> {
  const since = new Date(Date.now() - opts.sinceDays * 24 * 60 * 60 * 1000);
  const agent = opts.agent;

  // Main pairing query: LEFT JOIN LATERAL picks the closest shadow per prod,
  // and a subquery returns match_count so we can flag ambiguous joins.
  // Inclusion criteria are documented in the file header.
  const result = await db.execute<PairRow>(sql`
    WITH terminal_runs AS (
      SELECT
        r.id,
        r.journey_id,
        r.app_id,
        r.trigger_source,
        r.shadow,
        r.status,
        r.started_at,
        r.finished_at,
        r.agent_versions,
        r.created_at,
        jsonb_array_length(r.logs) AS step_count,
        r.logs
      FROM journey_runs r
      INNER JOIN journeys j_filter ON j_filter.id = r.journey_id
      WHERE r.created_at >= ${since}
        AND r.status IN ('passed', 'failed', 'error', 'timeout')
        AND r.journey_id IS NOT NULL
        AND r.attempt = 1
        AND r.agent_versions IS NOT NULL
        AND r.agent_versions ? ${agent}
        -- Skills are building blocks for explore runs, not standalone runs.
        AND j_filter.type = 'journey'
        -- Explore runs are non-deterministic by design and never auto-shadowed.
        AND r.trigger_source <> 'explore'
    ),
    prod AS (SELECT * FROM terminal_runs WHERE shadow = false),
    shad AS (SELECT * FROM terminal_runs WHERE shadow = true)
    SELECT
      p.id AS prod_id,
      s.id AS shadow_id,
      p.status AS prod_status,
      s.status AS shadow_status,
      p.started_at AS prod_started_at,
      p.finished_at AS prod_finished_at,
      s.started_at AS shadow_started_at,
      s.finished_at AS shadow_finished_at,
      p.step_count AS prod_steps,
      s.step_count AS shadow_steps,
      p.agent_versions AS prod_agent_versions,
      s.agent_versions AS shadow_agent_versions,
      p.journey_id AS journey_id,
      j.name AS journey_name,
      p.app_id AS app_id,
      a.name AS app_name,
      p.trigger_source AS trigger_source,
      p.created_at AS created_at,
      p.logs AS prod_logs,
      s.logs AS shadow_logs,
      s.match_count AS match_count
    FROM prod p
    LEFT JOIN journeys j ON j.id = p.journey_id
    LEFT JOIN apps a ON a.id = p.app_id
    LEFT JOIN LATERAL (
      SELECT
        s.*,
        (
          SELECT count(*)
          FROM shad s2
          WHERE s2.app_id = p.app_id
            AND s2.journey_id = p.journey_id
            AND coalesce(s2.trigger_source, '-') = coalesce(p.trigger_source, '-')
            AND abs(extract(epoch from (s2.created_at - p.created_at))) < 120
        ) AS match_count
      FROM shad s
      WHERE s.app_id = p.app_id
        AND s.journey_id = p.journey_id
        AND coalesce(s.trigger_source, '-') = coalesce(p.trigger_source, '-')
        AND abs(extract(epoch from (s.created_at - p.created_at))) < 120
      ORDER BY abs(extract(epoch from (s.created_at - p.created_at)))
      LIMIT 1
    ) s ON true
    ORDER BY p.created_at DESC
  `);

  // Separate counts for orphan calculation. A shadow is "orphaned" if no prod
  // picked it as a best match (so we can't derive orphans from the main query).
  // MUST mirror the inclusion criteria above so totals match the pairing pool.
  const counts = await db.execute<{ kind: string; c: number }>(sql`
    SELECT
      CASE WHEN r.shadow THEN 'shadow' ELSE 'prod' END AS kind,
      count(*)::int AS c
    FROM journey_runs r
    INNER JOIN journeys j_filter ON j_filter.id = r.journey_id
    WHERE r.created_at >= ${since}
      AND r.status IN ('passed', 'failed', 'error', 'timeout')
      AND r.journey_id IS NOT NULL
      AND r.attempt = 1
      AND r.agent_versions IS NOT NULL
      AND r.agent_versions ? ${agent}
      AND j_filter.type = 'journey'
      AND r.trigger_source <> 'explore'
    GROUP BY r.shadow
  `);

  let totalProd = 0;
  let totalShadow = 0;
  for (const row of counts.rows) {
    if (row.kind === "prod") totalProd = row.c;
    else if (row.kind === "shadow") totalShadow = row.c;
  }

  return { rows: result.rows, totalProd, totalShadow };
}

/** Sum input+output tokens across a run's step logs. */
function sumTokens(logs: StepLogLike[] | null | undefined): number {
  if (!Array.isArray(logs)) return 0;
  let total = 0;
  for (const log of logs) {
    if (log?.tokens) {
      total += (log.tokens.input ?? 0) + (log.tokens.output ?? 0);
    }
  }
  return total;
}

/**
 * Extract a compact step list (drop screenshots and tokens) for the
 * disagreement drill-down. Truncate long step text to keep the payload small.
 */
function extractStepList(logs: StepLogLike[] | null | undefined): DisagreementStep[] {
  if (!Array.isArray(logs)) return [];
  return logs.map((log) => {
    const step = typeof log?.step === "string" ? log.step : "";
    const status = log?.status === "fail" ? ("fail" as const) : ("pass" as const);
    const out: DisagreementStep = {
      step: step.length > 240 ? step.slice(0, 240) + "…" : step,
      status,
    };
    if (typeof log?.reason === "string" && log.reason.length > 0) {
      out.reason = log.reason.length > 600 ? log.reason.slice(0, 600) + "…" : log.reason;
    }
    return out;
  });
}

/**
 * Find the first failing step in a step list. Returns null if nothing failed
 * (e.g. the run errored before producing any failing log entry).
 */
function findFailingStep(
  steps: DisagreementStep[],
): { index: number; step: string; reason: string | null } | null {
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].status === "fail") {
      return { index: i, step: steps[i].step, reason: steps[i].reason ?? null };
    }
  }
  return null;
}

/**
 * First index where two step lists diverge in `step` text. Returns null if
 * one list is a strict prefix of the other (no in-list disagreement).
 */
function divergenceIndex(
  prod: DisagreementStep[],
  shadow: DisagreementStep[],
): number | null {
  const min = Math.min(prod.length, shadow.length);
  for (let i = 0; i < min; i++) {
    if (prod[i].step !== shadow[i].step) return i;
  }
  return null;
}

/** Duration in milliseconds, or null if either endpoint is missing. */
function durationMs(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  const ms = e - s;
  return ms >= 0 ? ms : null;
}

/** Is a run status a "pass" in the correctness sense? */
function isPass(status: string | null | undefined): boolean {
  return status === "passed";
}

/** Compute a PairedMetric from per-pair (prod, shadow) numeric samples. */
function computeMetric(samples: Array<{ prod: number; shadow: number }>): PairedMetric {
  const n = samples.length;
  if (n === 0) {
    return {
      n: 0,
      prodMedian: NaN,
      shadowMedian: NaN,
      medianDelta: NaN,
      iqrDelta: [NaN, NaN],
      wilcoxon: null,
    };
  }
  const prods = samples.map((s) => s.prod).sort((a, b) => a - b);
  const shadows = samples.map((s) => s.shadow).sort((a, b) => a - b);
  const deltas = samples.map((s) => s.shadow - s.prod);
  const sortedDeltas = [...deltas].sort((a, b) => a - b);
  return {
    n,
    prodMedian: percentile(prods, 0.5),
    shadowMedian: percentile(shadows, 0.5),
    medianDelta: percentile(sortedDeltas, 0.5),
    iqrDelta: [percentile(sortedDeltas, 0.25), percentile(sortedDeltas, 0.75)],
    wilcoxon: wilcoxonSignedRank(deltas),
  };
}

/** Pick the mode (most common value) from a list of strings. */
function mode(values: Array<string | null>): string | null {
  const counts = new Map<string, number>();
  for (const v of values) {
    if (v == null) continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [k, c] of counts) {
    if (c > bestCount) {
      best = k;
      bestCount = c;
    }
  }
  return best;
}

/**
 * Replace non-finite numbers (NaN, ±Infinity) with null so the result is
 * JSON-safe without losing the structural shape callers expect.
 */
function jsonSafeMetric(m: PairedMetric): PairedMetric {
  const safe = (n: number) => (Number.isFinite(n) ? n : (null as unknown as number));
  return {
    n: m.n,
    prodMedian: safe(m.prodMedian),
    shadowMedian: safe(m.shadowMedian),
    medianDelta: safe(m.medianDelta),
    iqrDelta: [safe(m.iqrDelta[0]), safe(m.iqrDelta[1])],
    wilcoxon: m.wilcoxon
      ? { W: safe(m.wilcoxon.W), z: safe(m.wilcoxon.z), p: safe(m.wilcoxon.p) }
      : null,
  };
}

/**
 * Compute the full scoreboard for an agent over the given window.
 */
export async function computeShadowComparison(
  db: Db,
  opts: { agent: string; sinceDays: number },
): Promise<ShadowComparisonResult> {
  const { rows, totalProd, totalShadow } = await fetchPairs(db, opts);

  // Partition rows: matched pairs vs unpaired prod rows.
  const allPaired = rows.filter((r) => r.shadow_id !== null);
  const unpairedProd = rows.length - allPaired.length;

  // Ambiguous = pairs where >1 shadow matched the fingerprint. We exclude
  // these from the stats: when the heuristic join is uncertain we'd rather
  // throw the row away than poison the comparison with a wrong match.
  const ambiguous = allPaired.reduce((acc, r) => acc + ((r.match_count ?? 1) > 1 ? 1 : 0), 0);
  const paired = allPaired.filter((r) => (r.match_count ?? 1) <= 1);

  // Orphaned shadows = shadows that never appeared as a best match.
  // Computed against allPaired so excluded ambiguous shadows still count
  // as "used" — they had a match, just not a clean one.
  const usedShadowIds = new Set(allPaired.map((r) => r.shadow_id as string));
  const orphanedShadows = Math.max(0, totalShadow - usedShadowIds.size);

  // Correctness matrix.
  let bothPass = 0;
  let bothFail = 0;
  let prodPassShadowFail = 0;
  let prodFailShadowPass = 0;
  for (const r of paired) {
    const p = isPass(r.prod_status);
    const s = isPass(r.shadow_status);
    if (p && s) bothPass++;
    else if (!p && !s) bothFail++;
    else if (p && !s) prodPassShadowFail++;
    else prodFailShadowPass++;
  }

  const total = paired.length;
  const prodPassRate = binomialCI(bothPass + prodPassShadowFail, total);
  const shadowPassRate = binomialCI(bothPass + prodFailShadowPass, total);
  const mc = mcnemar(prodPassShadowFail, prodFailShadowPass);

  // Efficiency metrics (each metric uses only pairs with valid samples).
  // Tokens is the real cost-of-work signal.
  const durationSamples: Array<{ prod: number; shadow: number }> = [];
  const stepSamples: Array<{ prod: number; shadow: number }> = [];
  const tokenSamples: Array<{ prod: number; shadow: number }> = [];

  for (const r of paired) {
    const prodDur = durationMs(r.prod_started_at, r.prod_finished_at);
    const shadDur = durationMs(r.shadow_started_at, r.shadow_finished_at);
    if (prodDur !== null && shadDur !== null) {
      durationSamples.push({ prod: prodDur, shadow: shadDur });
    }
    if (r.shadow_steps !== null) {
      stepSamples.push({ prod: r.prod_steps, shadow: r.shadow_steps });
    }
    const prodTokens = sumTokens(r.prod_logs);
    const shadTokens = sumTokens(r.shadow_logs);
    // Only include token samples when BOTH sides reported them. If one
    // agent version doesn't emit token usage and the other does, the delta
    // is instrumentation drift, not efficiency — drop the pair.
    if (prodTokens > 0 && shadTokens > 0) {
      tokenSamples.push({ prod: prodTokens, shadow: shadTokens });
    }
  }

  // Version labels (most common on each side). Use the requested agent key.
  const prodVersion = mode(paired.map((r) => r.prod_agent_versions?.[opts.agent] ?? null));
  const shadowVersion = mode(
    paired.map((r) => r.shadow_agent_versions?.[opts.agent] ?? null),
  );

  const safeRate = (r: { value: number; low: number; high: number }) => ({
    value: Number.isFinite(r.value) ? r.value : (null as unknown as number),
    low: Number.isFinite(r.low) ? r.low : (null as unknown as number),
    high: Number.isFinite(r.high) ? r.high : (null as unknown as number),
  });

  return {
    agent: opts.agent,
    sinceDays: opts.sinceDays,
    prodVersion,
    shadowVersion,
    pairs: {
      total,
      ambiguous,
      orphanedShadows,
      unpairedProd,
    },
    correctness: {
      matrix: { bothPass, bothFail, prodPassShadowFail, prodFailShadowPass },
      prodPassRate: safeRate(prodPassRate),
      shadowPassRate: safeRate(shadowPassRate),
      mcnemar: {
        chi2: Number.isFinite(mc.chi2) ? mc.chi2 : (null as unknown as number),
        p: Number.isFinite(mc.p) ? mc.p : (null as unknown as number),
        method: mc.method,
      },
      regressionRisk: prodPassShadowFail,
      upgradeValue: prodFailShadowPass,
    },
    efficiency: {
      duration: jsonSafeMetric(computeMetric(durationSamples)),
      stepCount: jsonSafeMetric(computeMetric(stepSamples)),
      tokensTotal: jsonSafeMetric(computeMetric(tokenSamples)),
    },
  };
}

/**
 * List disagreement pairs for drill-down in the admin UI.
 *
 * `bucket = 'regression'` returns pairs where prod passed but shadow didn't.
 * `bucket = 'upgrade'` returns pairs where shadow passed but prod didn't.
 */
export async function listDisagreements(
  db: Db,
  opts: { agent: string; sinceDays: number; bucket: "regression" | "upgrade"; limit: number },
): Promise<{ bucket: string; pairs: DisagreementPair[] }> {
  const { rows } = await fetchPairs(db, { agent: opts.agent, sinceDays: opts.sinceDays });

  // Mirror the stats: matched pairs only, and drop ambiguous matches.
  const paired = rows.filter((r) => r.shadow_id !== null && (r.match_count ?? 1) <= 1);
  const filtered = paired.filter((r) => {
    const p = isPass(r.prod_status);
    const s = isPass(r.shadow_status);
    return opts.bucket === "regression" ? p && !s : !p && s;
  });

  filtered.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  const limited = filtered.slice(0, opts.limit);

  const pairs: DisagreementPair[] = limited.map((r) => {
    const prodSteps = extractStepList(r.prod_logs);
    const shadowSteps = extractStepList(r.shadow_logs);
    return {
      createdAt: r.created_at,
      journeyId: r.journey_id,
      journeyName: r.journey_name,
      appId: r.app_id,
      appName: r.app_name,
      triggerSource: r.trigger_source,
      divergenceIndex: divergenceIndex(prodSteps, shadowSteps),
      prod: {
        id: r.prod_id,
        status: r.prod_status,
        durationMs: durationMs(r.prod_started_at, r.prod_finished_at),
        steps: r.prod_steps,
        tokens: sumTokens(r.prod_logs),
        version: r.prod_agent_versions?.[opts.agent] ?? null,
        stepList: prodSteps,
        failingStep: findFailingStep(prodSteps),
      },
      shadow: {
        id: r.shadow_id as string,
        status: r.shadow_status as string,
        durationMs: durationMs(r.shadow_started_at, r.shadow_finished_at),
        steps: r.shadow_steps as number,
        tokens: sumTokens(r.shadow_logs),
        version: r.shadow_agent_versions?.[opts.agent] ?? null,
        stepList: shadowSteps,
        failingStep: findFailingStep(shadowSteps),
      },
    };
  });

  return { bucket: opts.bucket, pairs };
}
