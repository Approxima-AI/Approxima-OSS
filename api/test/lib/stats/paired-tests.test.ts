import { describe, it, expect } from "vitest";
import {
  binomialCI,
  mcnemar,
  wilcoxonSignedRank,
  percentile,
  normalCdf,
  chiSqSurvivalDf1,
} from "../../../src/lib/stats/paired-tests";

describe("normalCdf", () => {
  it("gives ~0.5 at zero", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
  });
  it("gives ~0.8413 at z=1", () => {
    expect(normalCdf(1)).toBeCloseTo(0.8413, 3);
  });
  it("gives ~0.9772 at z=2", () => {
    expect(normalCdf(2)).toBeCloseTo(0.9772, 3);
  });
});

describe("chiSqSurvivalDf1", () => {
  it("is 1 at x=0", () => {
    expect(chiSqSurvivalDf1(0)).toBe(1);
  });
  // Chi-square df=1 critical values: 3.841 → 0.05, 6.635 → 0.01
  it("returns ~0.05 at critical 3.841", () => {
    expect(chiSqSurvivalDf1(3.841)).toBeCloseTo(0.05, 3);
  });
  it("returns ~0.01 at critical 6.635", () => {
    expect(chiSqSurvivalDf1(6.635)).toBeCloseTo(0.01, 3);
  });
});

describe("binomialCI (Wilson 95%)", () => {
  it("returns NaN-valued CI for trials=0", () => {
    const ci = binomialCI(0, 0);
    expect(Number.isNaN(ci.value)).toBe(true);
    expect(Number.isNaN(ci.low)).toBe(true);
  });

  it("bounds are clamped to [0, 1]", () => {
    const ci = binomialCI(10, 10); // 100% success
    expect(ci.value).toBe(1);
    expect(ci.low).toBeGreaterThan(0);
    expect(ci.low).toBeLessThan(1);
    expect(ci.high).toBeCloseTo(1, 10);
    expect(ci.high).toBeLessThanOrEqual(1);
  });

  it("0/10 success gives low=0", () => {
    const ci = binomialCI(0, 10);
    expect(ci.value).toBe(0);
    expect(ci.low).toBe(0);
    expect(ci.high).toBeGreaterThan(0);
    expect(ci.high).toBeLessThan(1);
  });

  it("50/100 gives center ~0.5 with reasonable width", () => {
    const ci = binomialCI(50, 100);
    expect(ci.value).toBe(0.5);
    // Wilson 95% CI for 50/100 is roughly [0.404, 0.596]
    expect(ci.low).toBeCloseTo(0.404, 2);
    expect(ci.high).toBeCloseTo(0.596, 2);
  });
});

describe("mcnemar", () => {
  it("returns p=1 on empty discordants", () => {
    const r = mcnemar(0, 0);
    expect(r.p).toBe(1);
    expect(r.method).toBe("exact");
  });

  it("uses exact method for small samples", () => {
    const r = mcnemar(3, 1);
    expect(r.method).toBe("exact");
    // b+c = 4, k = 1; exact two-sided binomial(4, 0.5):
    //   P(X <= 1) = (C(4,0) + C(4,1)) * 0.5^4 = 5/16 = 0.3125
    //   two-sided = 0.625
    expect(r.p).toBeCloseTo(0.625, 4);
  });

  it("exact: b=6, c=12, known textbook value ~0.238", () => {
    const r = mcnemar(6, 12);
    expect(r.method).toBe("exact");
    // b+c = 18, k = min = 6; two-sided exact ≈ 0.2379 (computed by hand above)
    expect(r.p).toBeCloseTo(0.238, 2);
  });

  it("uses chi-square method for n >= 25", () => {
    // b=30, c=10 → chi2 = (|30-10|-1)^2 / 40 = 361/40 = 9.025
    // p ≈ chiSqSf(9.025, df=1) ≈ 0.00266
    const r = mcnemar(30, 10);
    expect(r.method).toBe("chi2");
    expect(r.chi2).toBeCloseTo(9.025, 3);
    expect(r.p).toBeLessThan(0.005);
    expect(r.p).toBeGreaterThan(0.001);
  });

  it("does not report significance when discordant counts are equal (n >= 25)", () => {
    // |b-c| = 0 must clamp the Yates-corrected difference to 0, not -1.
    expect(mcnemar(15, 15)).toEqual({ chi2: 0, p: 1, method: "chi2" });
    expect(mcnemar(15, 14)).toEqual({ chi2: 0, p: 1, method: "chi2" });
  });

  it("is symmetric in b and c for chi2 branch", () => {
    const a = mcnemar(30, 10);
    const b = mcnemar(10, 30);
    expect(a.p).toBeCloseTo(b.p, 10);
  });
});

describe("wilcoxonSignedRank", () => {
  it("returns null when n < 20 after dropping zeros", () => {
    const r = wilcoxonSignedRank([1, 2, 3, -1]);
    expect(r).toBeNull();
  });

  it("returns null on all-zero input", () => {
    const r = wilcoxonSignedRank(Array(30).fill(0));
    expect(r).toBeNull();
  });

  it("handles n=20 unambiguous case (all positive, no ties)", () => {
    // deltas = 1..20, all positive, no |value| ties
    const deltas = Array.from({ length: 20 }, (_, i) => i + 1);
    const r = wilcoxonSignedRank(deltas)!;
    expect(r).not.toBeNull();
    expect(r.n).toBe(20);
    expect(r.W).toBe(210); // 1+2+...+20
    // z ≈ 3.92 → p very small (~8.9e-5)
    expect(r.z).toBeGreaterThan(3.8);
    expect(r.z).toBeLessThan(4.0);
    expect(r.p).toBeLessThan(0.001);
  });

  it("gives p near 1 on symmetric deltas around zero", () => {
    // Perfectly symmetric: W+ ≈ W-, so z ≈ 0, p ≈ 1
    const deltas: number[] = [];
    for (let i = 1; i <= 10; i++) {
      deltas.push(i);
      deltas.push(-i);
    }
    const r = wilcoxonSignedRank(deltas)!;
    expect(r).not.toBeNull();
    expect(Math.abs(r.z)).toBeLessThan(0.5);
    expect(r.p).toBeGreaterThan(0.6);
  });
});

describe("percentile", () => {
  it("returns NaN on empty array", () => {
    expect(Number.isNaN(percentile([], 0.5))).toBe(true);
  });

  it("returns the single element for n=1", () => {
    expect(percentile([7], 0.5)).toBe(7);
  });

  it("median of 1..5 is 3", () => {
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
  });

  it("median of 1..4 is 2.5 (linear interp)", () => {
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
  });

  it("25th and 75th of 1..9", () => {
    const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    // idx_25 = 0.25 * 8 = 2 → sorted[2] = 3
    // idx_75 = 0.75 * 8 = 6 → sorted[6] = 7
    expect(percentile(sorted, 0.25)).toBe(3);
    expect(percentile(sorted, 0.75)).toBe(7);
  });
});
