import { describe, it, expect } from "vitest";
import { computeAnnotations, stepSimilarity } from "./step-annotations";

describe("stepSimilarity", () => {
  it("returns 1 for identical strings", () => {
    expect(stepSimilarity("click the button", "click the button")).toBe(1);
  });

  it("returns 0 for completely different strings", () => {
    expect(stepSimilarity("click the button", "open settings page")).toBe(0);
  });

  it("returns partial score for overlapping words", () => {
    const sim = stepSimilarity(
      "Click Journeys in the left sidebar under Test Suites",
      "Click Test Suites in the left sidebar under WORKSPACE",
    );
    expect(sim).toBeGreaterThan(0.3);
    expect(sim).toBeLessThan(1);
  });
});

describe("computeAnnotations", () => {
  it("shows no annotations when steps are identical", () => {
    const steps = ["step one", "step two", "step three"];
    const { annotations, insertions } = computeAnnotations(steps, [...steps]);
    expect(annotations.size).toBe(0);
    expect(insertions.size).toBe(0);
  });

  it("does not produce a duplicate insertion for identical steps (screenshot bug)", () => {
    // This is the exact bug from the screenshot:
    // Original steps 1 and 2 share many words with each other.
    // The suggested steps are essentially the same list but with refinements.
    // The old code would mis-align and show step 1's text as an insertion.
    const original = [
      "Click 'Journeys' in the left sidebar under Test Suites",
      "Click 'Test Suites' in the left sidebar under WORKSPACE",
      "Click '+ New journey' at the bottom of the journey list",
    ];

    const suggested = [
      "Click 'Test Suites' in the left sidebar under WORKSPACE to navigate to the Suites page",
      "Navigate to the Journeys page by clicking 'Journeys' in the left sidebar under Test Suites",
      "Click the '+ New journey' row at the bottom of the journey list table using the CSS selector 'td[colspan=\"6\"] span'",
    ];

    const { annotations, insertions } = computeAnnotations(original, suggested);

    // Each original step should be matched (as a replace) — not inserted as a duplicate
    expect(annotations.size).toBe(3);
    for (const [, ann] of annotations) {
      expect(ann.type).toBe("replace");
    }
    // No insertions — the suggestions are 1:1 replacements
    expect(insertions.size).toBe(0);
  });

  it("correctly aligns steps when suggestions refine similar-looking originals", () => {
    const original = [
      "Click 'Journeys' in the left sidebar under Test Suites",
      "Click 'Test Suites' in the left sidebar under WORKSPACE",
    ];

    const suggested = [
      "Click 'Test Suites' in the left sidebar under WORKSPACE to navigate to the Suites page",
      "Navigate to the Journeys page by clicking 'Journeys' in the left sidebar under Test Suites",
    ];

    const { annotations, insertions } = computeAnnotations(original, suggested);

    // Both should be replacements, not one insertion + one removal
    expect(annotations.size).toBe(2);
    expect(annotations.get(0)?.type).toBe("replace");
    expect(annotations.get(1)?.type).toBe("replace");
    expect(insertions.size).toBe(0);
  });

  it("detects a genuine insertion", () => {
    const original = ["step A", "step C"];
    const suggested = ["step A", "step B (new)", "step C"];
    const { annotations, insertions } = computeAnnotations(original, suggested);

    expect(annotations.size).toBe(0); // A and C matched exactly
    expect(insertions.get(0)).toEqual(["step B (new)"]); // inserted after step 0
  });

  it("detects a removal", () => {
    const original = [
      "Click the login button on the homepage",
      "Enter credentials into the authentication form",
      "Verify the dashboard loads correctly",
    ];
    const suggested = [
      "Click the login button on the homepage",
      "Verify the dashboard loads correctly",
    ];
    const { annotations } = computeAnnotations(original, suggested);

    expect(annotations.get(1)).toEqual({ type: "remove" });
  });

  it("handles a replacement", () => {
    const original = ["click the old button"];
    const suggested = ["click the new shiny button with extra detail"];
    const { annotations } = computeAnnotations(original, suggested);

    expect(annotations.get(0)?.type).toBe("replace");
    expect((annotations.get(0) as { type: "replace"; newText: string }).newText).toBe(suggested[0]);
  });

  it("does not insert a duplicate when one step expands into two (screenshot bug)", () => {
    // Exact scenario from the bug screenshot:
    // - orig[0] was NOT refined → suggested keeps it verbatim
    // - orig[1] was refined into 2 steps
    // - orig[2] was refined into 1 step
    // The orchestrator builds: [orig[0], ...refined[1], refined[2], ...]
    // So suggested has one MORE entry than original.
    const original = [
      "Click 'Journeys' in the left sidebar under Test Suites",
      "Click 'Test Suites' in the left sidebar under WORKSPACE",
      "Click '+ New journey' at the bottom of the journey list",
    ];

    const suggested = [
      // orig[0] kept verbatim (no refinement)
      "Click 'Journeys' in the left sidebar under Test Suites",
      // orig[1] expanded into 2 refined steps
      "Click 'Test Suites' in the left sidebar under WORKSPACE to navigate to the Suites page",
      "Navigate to the Journeys page by clicking 'Journeys' in the left sidebar under Test Suites",
      // orig[2] refined into 1 step
      "Click the '+ New journey' row at the bottom of the journey list table using the CSS selector 'td[colspan=\"6\"] span'",
    ];

    const { annotations, insertions } = computeAnnotations(original, suggested);

    // orig[0] should match sug[0] exactly → no annotation
    expect(annotations.has(0)).toBe(false);

    // orig[1] should match sug[1] as a replacement
    expect(annotations.get(1)?.type).toBe("replace");

    // sug[2] is a genuine insertion (the second refined step from orig[1])
    expect(insertions.get(1)).toEqual([
      "Navigate to the Journeys page by clicking 'Journeys' in the left sidebar under Test Suites",
    ]);

    // orig[2] should match sug[3] as a replacement
    expect(annotations.get(2)?.type).toBe("replace");

    // CRITICAL: no insertion before step 0 — the bug was showing orig[0]'s
    // identical text as a new insertion at the top
    expect(insertions.has(-1)).toBe(false);
  });
});
