// ── Step-level annotations computed from diff ─────────────────────────────

import type { JourneyStep, JourneyInfo } from "@/lib/types";

export type StepAnnotation =
  | { type: "replace"; newText: string }
  | { type: "remove" };

/** Word-level similarity between two steps (Jaccard on lowercased words). */
export function stepSimilarity(a: string, b: string): number {
  const wordsA = new Set(a.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter(Boolean));
  const wordsB = new Set(b.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter(Boolean));
  if (wordsA.size === 0 && wordsB.size === 0) return 1;
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  let intersection = 0;
  for (const w of wordsA) if (wordsB.has(w)) intersection++;
  return intersection / (wordsA.size + wordsB.size - intersection);
}

export const SIMILARITY_THRESHOLD = 0.3;

/** Compute per-step annotations and insertion points from original vs suggested steps. */
export function computeAnnotations(
  original: string[],
  suggested: string[],
): { annotations: Map<number, StepAnnotation>; insertions: Map<number, string[]> } {
  const m = original.length;
  const n = suggested.length;

  // LCS with fuzzy matching: use continuous similarity so better matches are preferred
  const matchScore = (i: number, j: number): number => {
    if (original[i] === suggested[j]) return 2; // exact match preferred
    const sim = stepSimilarity(original[i], suggested[j]);
    return sim >= SIMILARITY_THRESHOLD ? sim : 0; // use actual similarity, not flat 1
  };

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const score = matchScore(i - 1, j - 1);
      dp[i][j] = Math.max(
        dp[i - 1][j],
        dp[i][j - 1],
        score > 0 ? dp[i - 1][j - 1] + score : 0,
      );
    }
  }

  // Backtrack
  type RawEntry =
    | { type: "matched"; origIdx: number; sugText: string }
    | { type: "removed"; origIdx: number }
    | { type: "added"; text: string };

  const temp: RawEntry[] = [];
  let i = m, j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && matchScore(i - 1, j - 1) > 0 && dp[i][j] === dp[i - 1][j - 1] + matchScore(i - 1, j - 1)) {
      temp.push({ type: "matched", origIdx: i - 1, sugText: suggested[j - 1] });
      i--; j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      temp.push({ type: "added", text: suggested[j - 1] });
      j--;
    } else {
      temp.push({ type: "removed", origIdx: i - 1 });
      i--;
    }
  }
  temp.reverse();

  const annotations = new Map<number, StepAnnotation>();
  const insertions = new Map<number, string[]>(); // key = afterStepIndex, -1 = before first

  let lastOrigIdx = -1;
  for (const entry of temp) {
    if (entry.type === "matched") {
      if (original[entry.origIdx] !== entry.sugText) {
        // Fuzzy match — show as replace
        annotations.set(entry.origIdx, { type: "replace", newText: entry.sugText });
      }
      lastOrigIdx = entry.origIdx;
    } else if (entry.type === "removed") {
      annotations.set(entry.origIdx, { type: "remove" });
      lastOrigIdx = entry.origIdx;
    } else if (entry.type === "added") {
      const insertAt = lastOrigIdx; // -1 means before first step
      const existing = insertions.get(insertAt) ?? [];
      existing.push(entry.text);
      insertions.set(insertAt, existing);
    }
  }

  return { annotations, insertions };
}

/**
 * Skill-aware annotation computation.
 * Expands skill references in the original steps, runs the diff against suggested steps,
 * then maps annotations back to original indices — suppressing any that fall within
 * skill-expanded regions (since skills should be edited separately).
 */
export function computeAnnotationsWithSkills(
  originalSteps: JourneyStep[],
  suggestedSteps: string[],
  skills: JourneyInfo[],
): { annotations: Map<number, StepAnnotation>; insertions: Map<number, string[]> } {
  const skillMap = new Map(skills.map((s) => [s.id, s.steps.filter((st): st is string => typeof st === "string")]));

  // Expand original steps and build a mapping from expanded index → original index + whether it's from a skill
  const expanded: string[] = [];
  const indexMap: { origIdx: number; isSkill: boolean }[] = [];

  for (let i = 0; i < originalSteps.length; i++) {
    const step = originalSteps[i];
    if (typeof step === "string") {
      expanded.push(step);
      indexMap.push({ origIdx: i, isSkill: false });
    } else if (typeof step === "object" && step !== null && "skillId" in step) {
      const skillSteps = skillMap.get((step as { skillId: string }).skillId) ?? [];
      for (const ss of skillSteps) {
        expanded.push(ss);
        indexMap.push({ origIdx: i, isSkill: true });
      }
    }
  }

  // Run diff on the fully expanded steps
  const { annotations: rawAnnotations, insertions: rawInsertions } = computeAnnotations(expanded, suggestedSteps);

  // Map back to original indices, suppressing skill regions
  const annotations = new Map<number, StepAnnotation>();
  const insertions = new Map<number, string[]>();

  for (const [expandedIdx, ann] of rawAnnotations) {
    const mapping = indexMap[expandedIdx];
    if (!mapping || mapping.isSkill) continue; // suppress skill annotations
    annotations.set(mapping.origIdx, ann);
  }

  for (const [afterExpandedIdx, texts] of rawInsertions) {
    if (afterExpandedIdx === -1) {
      // Insertion before all steps — check if first original step is a skill
      const firstMapping = indexMap[0];
      if (firstMapping?.isSkill) continue; // suppress
      const existing = insertions.get(-1) ?? [];
      existing.push(...texts);
      insertions.set(-1, existing);
      continue;
    }
    const mapping = indexMap[afterExpandedIdx];
    if (!mapping) continue;
    // Suppress insertions adjacent to skill regions
    if (mapping.isSkill) {
      continue;
    }
    const existing = insertions.get(mapping.origIdx) ?? [];
    existing.push(...texts);
    insertions.set(mapping.origIdx, existing);
  }

  return { annotations, insertions };
}
