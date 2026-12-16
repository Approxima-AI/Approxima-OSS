/**
 * Dependency-free paired statistical tests for shadow-vs-prod run comparison.
 *
 * All functions return plain numbers; NaN means "not computable" (e.g. empty input
 * or sample too small) — callers must guard before serializing to JSON.
 */

// ─── Low-level math helpers ────────────────────────────────────────────────

/**
 * Complementary error function — Abramowitz & Stegun 7.1.26 approximation.
 * Accurate to ~1.5e-7, which is more than enough for our p-values.
 */
export function erfc(x: number): number {
  const sign = x >= 0 ? 1 : -1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.5 * ax);
  const tau =
    t *
    Math.exp(
      -ax * ax -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return sign === 1 ? tau : 2 - tau;
}

/** Standard normal CDF. */
export function normalCdf(x: number): number {
  return 0.5 * erfc(-x / Math.SQRT2);
}

/**
 * Two-sided p-value from a standard normal z-score.
 * p = 2 * (1 - Phi(|z|)) = erfc(|z| / sqrt(2))
 */
export function twoSidedNormalP(z: number): number {
  if (!Number.isFinite(z)) return NaN;
  return Math.min(1, erfc(Math.abs(z) / Math.SQRT2));
}

/**
 * Chi-square survival function for df=1. Equivalent to 2 * (1 - Phi(sqrt(x))).
 */
export function chiSqSurvivalDf1(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 1;
  return erfc(Math.sqrt(x / 2));
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * 95% Wilson score interval for a binomial proportion.
 *
 * Wilson is used instead of Clopper-Pearson because it doesn't require a beta
 * quantile and gives reasonable bounds even at 0/n or n/n. The 2-sigma
 * approximation is fine for dashboard display.
 */
export function binomialCI(successes: number, trials: number): { value: number; low: number; high: number } {
  if (trials <= 0) return { value: NaN, low: NaN, high: NaN };
  const p = successes / trials;
  const z = 1.959963984540054; // 97.5th percentile of standard normal
  const z2 = z * z;
  const denom = 1 + z2 / trials;
  const center = (p + z2 / (2 * trials)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / denom;
  return {
    value: p,
    low: Math.max(0, center - half),
    high: Math.min(1, center + half),
  };
}

/**
 * McNemar's test on the 2x2 paired agreement off-diagonals.
 *
 * `b` = count of (prod-pass, shadow-fail)
 * `c` = count of (prod-fail, shadow-pass)
 *
 * For small discordant totals (b + c < 25) we use the exact two-sided
 * binomial; otherwise chi-square with continuity correction.
 */
export function mcnemar(b: number, c: number): { chi2: number; p: number; method: "exact" | "chi2" } {
  const n = b + c;
  if (n === 0) return { chi2: 0, p: 1, method: "exact" };

  if (n < 25) {
    // Exact two-sided binomial on min(b, c) with p = 0.5.
    const k = Math.min(b, c);
    // P(X <= k | n, 0.5) using the symmetric binomial CDF
    let cum = 0;
    for (let i = 0; i <= k; i++) cum += binomialPmf(n, i, 0.5);
    const p = Math.min(1, 2 * cum); // two-sided
    return { chi2: NaN, p, method: "exact" };
  }

  const diff = Math.max(0, Math.abs(b - c) - 1); // Yates' continuity correction, clamped at 0
  const chi2 = (diff * diff) / n;
  return { chi2, p: chiSqSurvivalDf1(chi2), method: "chi2" };
}

/**
 * Wilcoxon signed-rank test on paired deltas (e.g. shadow - prod duration).
 *
 * Uses the normal approximation with tie correction. For n < 20 after
 * dropping zero deltas, returns null (sample too small for the approximation).
 */
export function wilcoxonSignedRank(
  deltas: number[],
): { W: number; z: number; p: number; n: number } | null {
  // Drop zero deltas (standard Wilcoxon convention).
  const nonZero = deltas.filter((d) => d !== 0 && Number.isFinite(d));
  const n = nonZero.length;
  if (n < 20) return null;

  // Build [|delta|, sign] pairs, sort by absolute value.
  const entries = nonZero.map((d) => ({ abs: Math.abs(d), sign: Math.sign(d) }));
  entries.sort((a, b) => a.abs - b.abs);

  // Assign ranks, averaging ties. Track tie-group sizes for variance correction.
  const ranks = new Array<number>(n);
  const tieGroups: number[] = [];
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && entries[j + 1].abs === entries[i].abs) j++;
    // Ranks run from (i+1) to (j+1); average them.
    const avg = ((i + 1) + (j + 1)) / 2;
    for (let k = i; k <= j; k++) ranks[k] = avg;
    if (j > i) tieGroups.push(j - i + 1);
    i = j + 1;
  }

  // W+ = sum of ranks for positive deltas.
  let wPlus = 0;
  for (let k = 0; k < n; k++) {
    if (entries[k].sign > 0) wPlus += ranks[k];
  }

  const mean = (n * (n + 1)) / 4;
  let variance = (n * (n + 1) * (2 * n + 1)) / 24;
  for (const t of tieGroups) variance -= (t * t * t - t) / 48;

  if (variance <= 0) return { W: wPlus, z: NaN, p: NaN, n };

  // Continuity correction: nudge the numerator toward the mean by 0.5.
  const diff = wPlus - mean;
  const corrected = diff > 0 ? diff - 0.5 : diff < 0 ? diff + 0.5 : 0;
  const z = corrected / Math.sqrt(variance);
  return { W: wPlus, z, p: twoSidedNormalP(z), n };
}

/**
 * Percentile of a sorted numeric array using linear interpolation between
 * closest ranks. Callers MUST pass a pre-sorted array.
 */
export function percentile(sorted: number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  if (n === 1) return sorted[0];
  const idx = p * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

// ─── Internal helpers ───────────────────────────────────────────────────────

/** Binomial PMF via stable log-space calculation. */
function binomialPmf(n: number, k: number, p: number): number {
  if (k < 0 || k > n) return 0;
  // log(C(n,k)) + k*log(p) + (n-k)*log(1-p)
  const logC = logChoose(n, k);
  const logP = k === 0 ? 0 : k * Math.log(p);
  const logQ = k === n ? 0 : (n - k) * Math.log(1 - p);
  return Math.exp(logC + logP + logQ);
}

/** log(C(n,k)) via log-gamma, numerically stable for the n we care about. */
function logChoose(n: number, k: number): number {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/**
 * Lanczos approximation for log(Γ(x)), accurate to ~1e-10 for x > 0.
 * Standard coefficients (g=7, n=9).
 */
function logGamma(x: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (x < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < c.length; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
