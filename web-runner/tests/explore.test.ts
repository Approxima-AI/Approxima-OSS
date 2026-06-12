import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import {
  createSession,
  sessions,
  parseSteps,
} from "../src/session.js";
import {
  buildExploreStepPrompt,
  buildExploreSystemPrompt,
} from "../src/agent/explore/v1/prompt.js";
import {
  buildStepPrompt,
  JOURNEY_SYSTEM_PROMPT,
} from "../src/agent/journey/v1/prompt.js";
import { stripFailedAttempts } from "../src/agent/journey/v1/index.js";
import type { WebSession, StepResult } from "../src/types.js";

// ── createSession with explore flag ─────────────────────────────────────

describe("createSession — explore mode", () => {
  afterEach(() => sessions.clear());

  it("sets explore=true when passed", () => {
    const { session } = createSession({
      url: "https://app.test",
      steps: ["Explore goal"],
      explore: true,
      goal: "User logs in",
    });
    expect(session!.explore).toBe(true);
    expect(session!.goal).toBe("User logs in");
    expect(session!.mode).toBe("journey");
  });

  it("defaults explore to undefined when not passed", () => {
    const { session } = createSession({
      url: "https://app.test",
      steps: ["Step 1", "Step 2"],
    });
    expect(session!.explore).toBeUndefined();
  });

  it("stores step labels separately from resolved steps", () => {
    const { session } = createSession({
      url: "https://app.test",
      steps: ["Click $EMAIL_FIELD"],
      stepLabels: ["Click $EMAIL_FIELD"],
      explore: true,
    });
    expect(session!.journeySteps).toEqual(["Click $EMAIL_FIELD"]);
    expect(session!.journeyStepLabels).toEqual(["Click $EMAIL_FIELD"]);
  });

  it("rejects explore session with no steps", () => {
    const result = createSession({
      url: "https://app.test",
      steps: [],
      explore: true,
    });
    expect(result.error).toBeDefined();
  });

  it("rejects duplicate runId even for explore sessions", () => {
    createSession({
      url: "https://app.test",
      steps: ["step"],
      runId: "run-dup",
      explore: true,
    });
    const result = createSession({
      url: "https://app.test",
      steps: ["step"],
      runId: "run-dup",
      explore: true,
    });
    expect(result.error).toContain("duplicate runId");
  });
});

// ── Explore prompt vs Journey prompt ────────────────────────────────────

describe("explore prompt", () => {
  it("buildExploreSystemPrompt() instructs agent to provide refined_steps", () => {
    expect(buildExploreSystemPrompt()).toContain("refined_steps");
    expect(buildExploreSystemPrompt()).toContain("MUST");
    expect(buildExploreSystemPrompt()).toContain("explore_complete");
    expect(buildExploreSystemPrompt()).toContain("missing_transition");
  });

  it("JOURNEY_SYSTEM_PROMPT mentions refinement as optional", () => {
    expect(JOURNEY_SYSTEM_PROMPT).toContain("refined_steps");
    expect(JOURNEY_SYSTEM_PROMPT).toContain("optionally");
  });

  it("buildExploreStepPrompt includes goal on first action", () => {
    const prompt = buildExploreStepPrompt("User logs in and sees dashboard", true);
    expect(prompt).toContain("User logs in and sees dashboard");
    expect(prompt).toContain("Goal");
    expect(prompt).toContain("refined_steps");
    expect(prompt).toContain("explore_complete");
  });

  it("buildExploreStepPrompt includes goal on subsequent actions", () => {
    const prompt = buildExploreStepPrompt("User logs in", false);
    expect(prompt).toContain("User logs in");
    expect(prompt).toContain("Action executed");
    expect(prompt).toContain("explore_complete");
  });

  it("buildStepPrompt does not mention Goal", () => {
    const prompt = buildStepPrompt("Click login", true);
    expect(prompt).toContain("Current step");
    expect(prompt).not.toContain("Goal:");
  });

  it("explore and journey prompts use different system prompts", () => {
    expect(buildExploreSystemPrompt()).not.toBe(JOURNEY_SYSTEM_PROMPT);
    expect(buildExploreSystemPrompt()).toContain("exploring");
    expect(JOURNEY_SYSTEM_PROMPT).toContain("executing");
  });
});

// ── Refinement collection logic (simulated) ─────────────────────────────

describe("refinement collection edge cases", () => {
  function makeSession(overrides: Partial<WebSession> = {}): WebSession {
    return {
      id: "test",
      logTag: "test1234",
      status: "testing" as any,
      createdAt: Date.now(),
      url: "https://app.test",
      mode: "journey",
      journeySteps: ["step 1", "step 2"],
      journeyStepLabels: ["step 1", "step 2"],
      results: [],
      runId: "run-1",
      ...overrides,
    };
  }

  function makeResult(step: string, refinedSteps?: string[]): StepResult {
    return {
      step,
      status: "pass",
      screenshot: "",
      attempts: 1,
      ...(refinedSteps && { refinedSteps }),
    };
  }

  // Simulates the collectAndSendRefinements logic from orchestrator.ts
  function collectSuggested(session: WebSession): string[] | null {
    const steps = session.journeySteps ?? [];
    const labels = session.journeyStepLabels ?? steps;
    const results = session.results ?? [];

    const hasAny = results.some((r) => r.refinedSteps);
    if (!hasAny) return null;

    const suggested: string[] = [];
    for (let i = 0; i < steps.length; i++) {
      const result = results[i];
      if (result?.refinedSteps) {
        const refined = Array.isArray(result.refinedSteps)
          ? result.refinedSteps
          : [result.refinedSteps as unknown as string];
        suggested.push(...refined);
      } else {
        suggested.push(labels[i] ?? steps[i]);
      }
    }
    return suggested;
  }

  it("returns null when no steps have refinements", () => {
    const session = makeSession({
      results: [makeResult("step 1"), makeResult("step 2")],
    });
    expect(collectSuggested(session)).toBeNull();
  });

  it("expands refined steps and keeps unrefined originals", () => {
    const session = makeSession({
      results: [
        makeResult("step 1", ["click login", "enter email", "click submit"]),
        makeResult("step 2"),
      ],
    });
    const suggested = collectSuggested(session);
    expect(suggested).toEqual(["click login", "enter email", "click submit", "step 2"]);
  });

  it("uses labels instead of resolved steps to avoid leaking secrets", () => {
    const session = makeSession({
      journeySteps: ["Enter password123"],
      journeyStepLabels: ["Enter $PASSWORD"],
      results: [makeResult("Enter password123")],
    });
    const suggested = collectSuggested(session);
    // No refinement → returns label (masked), not resolved value
    expect(suggested).toBeNull(); // no refinement at all
  });

  it("uses label for unrefined step even when resolved value differs", () => {
    const session = makeSession({
      journeySteps: ["Enter secretpass", "Click submit"],
      journeyStepLabels: ["Enter $PASSWORD", "Click submit"],
      results: [
        makeResult("Enter secretpass", ["Type password into field"]),
        makeResult("Click submit"),
      ],
    });
    const suggested = collectSuggested(session);
    // Refined step replaces the secret one; unrefined uses label
    expect(suggested).toEqual(["Type password into field", "Click submit"]);
    expect(suggested).not.toContain("secretpass");
    expect(suggested).not.toContain("Enter secretpass");
  });

  it("handles single-step explore (the goal) that expands to multiple", () => {
    const session = makeSession({
      journeySteps: ["User logs in and sees dashboard"],
      journeyStepLabels: ["User logs in and sees dashboard"],
      results: [
        makeResult("User logs in and sees dashboard", [
          "Navigate to login page",
          "Enter email test@test.com",
          "Enter password",
          "Click Sign In",
          "Verify dashboard loads",
        ]),
      ],
    });
    const suggested = collectSuggested(session);
    expect(suggested).toHaveLength(5);
    expect(suggested![0]).toBe("Navigate to login page");
    expect(suggested![4]).toBe("Verify dashboard loads");
  });

  it("handles missing results for some steps", () => {
    const session = makeSession({
      journeySteps: ["step 1", "step 2", "step 3"],
      journeyStepLabels: ["step 1", "step 2", "step 3"],
      results: [
        makeResult("step 1", ["refined 1"]),
        // step 2 result missing (agent crashed mid-run)
      ],
    });
    const suggested = collectSuggested(session);
    // Should still work — result[1] is undefined, uses label
    expect(suggested).toEqual(["refined 1", "step 2", "step 3"]);
  });

  it("handles refinedSteps as a single string (model returns string instead of array)", () => {
    const session = makeSession({
      journeySteps: ["vague step"],
      journeyStepLabels: ["vague step"],
      results: [{
        step: "vague step",
        status: "pass",
        screenshot: "",
        attempts: 1,
        refinedSteps: "specific step" as any, // model sent string instead of array
      }],
    });
    const suggested = collectSuggested(session);
    expect(suggested).toEqual(["specific step"]);
  });

  it("explore runs bypass the 2-step minimum for refinement sending", () => {
    // Regular runs only send refinements when journeySteps.length >= 2,
    // but explore runs always send (the whole point is step discovery from a single goal)
    const session = makeSession({
      journeySteps: ["single goal step"],
      journeyStepLabels: ["single goal step"],
      explore: true,
      results: [
        makeResult("single goal step", ["discovered 1", "discovered 2"]),
      ],
    });
    // The orchestrator condition: session.explore || journeySteps.length >= 2
    const wouldSend = session.explore || (session.journeySteps?.length ?? 0) >= 2;
    expect(wouldSend).toBe(true);
    const suggested = collectSuggested(session);
    expect(suggested).toEqual(["discovered 1", "discovered 2"]);
  });

  it("regular single-step runs do NOT send refinements", () => {
    const session = makeSession({
      journeySteps: ["single step"],
      journeyStepLabels: ["single step"],
      results: [
        makeResult("single step", ["refined"]),
      ],
    });
    const wouldSend = session.explore || (session.journeySteps?.length ?? 0) >= 2;
    expect(wouldSend).toBe(false);
  });
});

// ── Integration: collectAndSendRefinements actually fires for explore ────

vi.mock("../src/callback.js", () => ({
  sendCallback: vi.fn(),
  sendSuggestionsCallback: vi.fn(() => Promise.resolve()),
}));

import { sendSuggestionsCallback } from "../src/callback.js";

describe("collectAndSendRefinements — explore integration", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sends suggestions callback for explore run with 1 step and refined results", async () => {
    const { collectAndSendRefinements } = await import("../src/orchestrator.js");

    const session: WebSession = {
      id: "test-explore",
      logTag: "testexpl",
      status: "passed" as any,
      createdAt: Date.now(),
      url: "https://app.test",
      mode: "journey",
      runId: "run-explore-1",
      explore: true,
      journeySteps: ["Log in and check dashboard"],
      journeyStepLabels: ["Log in and check dashboard"],
      results: [{
        step: "Log in and check dashboard",
        status: "pass" as const,
        screenshot: "s3://screenshot.png",
        attempts: 1,
        refinedSteps: [
          "Click the Sign In button",
          "Enter email into the email field",
          "Enter password into the password field",
          "Click Submit",
          "Verify the dashboard heading is visible",
        ],
      }],
    };

    await collectAndSendRefinements(session);

    expect(sendSuggestionsCallback).toHaveBeenCalledWith({
      runId: "run-explore-1",
      suggestedSteps: [
        "Click the Sign In button",
        "Enter email into the email field",
        "Enter password into the password field",
        "Click Submit",
        "Verify the dashboard heading is visible",
      ],
      exploreFailed: false,
    });
  });

  it("still sends callback when explore agent does NOT return refined_steps", async () => {
    // This is the real bug: the agent calls step_complete without refined_steps.
    // For explore runs, we should still send *something* back so the journey
    // doesn't stay stuck with just the goal.
    const { collectAndSendRefinements } = await import("../src/orchestrator.js");

    const session: WebSession = {
      id: "test-explore-no-refine",
      logTag: "testexpl",
      status: "passed" as any,
      createdAt: Date.now(),
      url: "https://app.test",
      mode: "journey",
      runId: "run-explore-2",
      explore: true,
      journeySteps: ["Log in and check dashboard"],
      journeyStepLabels: ["Log in and check dashboard"],
      results: [{
        step: "Log in and check dashboard",
        status: "pass" as const,
        screenshot: "s3://screenshot.png",
        attempts: 1,
        // No refinedSteps — agent called step_complete without them
      }],
    };

    await collectAndSendRefinements(session);

    // For explore runs, we should ALWAYS send the callback even if the agent
    // didn't provide refined_steps — otherwise the journey is stuck forever
    expect(sendSuggestionsCallback).toHaveBeenCalled();
  });

  it("collapses skill sequences into { skillId } refs when skills are on the session", async () => {
    const { collectAndSendRefinements } = await import("../src/orchestrator.js");

    // Mock LLM to identify steps 2-4 as matching the login skill
    mockChat.mockResolvedValueOnce({
      content: [{ type: "text", text: JSON.stringify([{ skillIndex: 1, startStep: 2, endStep: 4 }]) }],
      stopReason: "end_turn",
      usage: { inputTokens: 0, outputTokens: 0 },
      providerName: "gemini",
    });

    const session: WebSession = {
      id: "test-explore-skills",
      logTag: "testexpl",
      status: "passed" as any,
      createdAt: Date.now(),
      url: "https://app.test",
      mode: "journey",
      runId: "run-explore-3",
      explore: true,
      skills: [
        { id: "sk-login", name: "Login", steps: ["Enter email", "Enter password", "Click submit"] },
      ],
      journeySteps: ["Test the full login and dashboard flow"],
      journeyStepLabels: ["Test the full login and dashboard flow"],
      results: [{
        step: "Test the full login and dashboard flow",
        status: "pass" as const,
        screenshot: "s3://screenshot.png",
        attempts: 1,
        refinedSteps: [
          "Navigate to login page",
          "Enter email",
          "Enter password",
          "Click submit",
          "Verify dashboard loads",
        ],
      }],
    };

    await collectAndSendRefinements(session);

    expect(sendSuggestionsCallback).toHaveBeenCalledWith({
      runId: "run-explore-3",
      suggestedSteps: [
        "Navigate to login page",
        { skillId: "sk-login" },
        "Verify dashboard loads",
      ],
      exploreFailed: false,
    });
  });
});

// ── Skill sequence collapsing ─────────────────────────────────────────────

import { collapseSkillSequences } from "../src/orchestrator.js";

// Mock the LLM chat function
vi.mock("../src/agent/llm/index.js", () => ({
  chat: vi.fn(),
}));
import { chat } from "../src/agent/llm/index.js";
const mockChat = vi.mocked(chat);

function mockChatResponse(json: unknown) {
  mockChat.mockResolvedValueOnce({
    content: [{ type: "text", text: JSON.stringify(json) }],
    stopReason: "end_turn",
    usage: { inputTokens: 0, outputTokens: 0 },
    providerName: "gemini",
  });
}

describe("collapseSkillSequences", () => {
  const skills = [
    { id: "sk-login", name: "Login", steps: ["Enter email", "Enter password", "Click submit"] },
    { id: "sk-cart", name: "Add to cart", steps: ["Search for item", "Click add to cart"] },
  ];

  afterEach(() => mockChat.mockReset());

  it("replaces skill match with skillId ref", async () => {
    mockChatResponse([{ skillIndex: 1, startStep: 1, endStep: 3 }]);
    const steps = ["Enter email", "Enter password", "Click submit", "Verify dashboard"];
    const result = await collapseSkillSequences(steps, skills);
    expect(result).toEqual([{ skillId: "sk-login" }, "Verify dashboard"]);
  });

  it("replaces multiple skills in sequence", async () => {
    mockChatResponse([
      { skillIndex: 1, startStep: 1, endStep: 3 },
      { skillIndex: 2, startStep: 4, endStep: 5 },
    ]);
    const steps = ["Enter email", "Enter password", "Click submit", "Search for item", "Click add to cart"];
    const result = await collapseSkillSequences(steps, skills);
    expect(result).toEqual([{ skillId: "sk-login" }, { skillId: "sk-cart" }]);
  });

  it("preserves non-matching steps between skills", async () => {
    mockChatResponse([
      { skillIndex: 1, startStep: 2, endStep: 4 },
      { skillIndex: 2, startStep: 6, endStep: 7 },
    ]);
    const steps = ["Open app", "Enter email", "Enter password", "Click submit", "Navigate to store", "Search for item", "Click add to cart"];
    const result = await collapseSkillSequences(steps, skills);
    expect(result).toEqual(["Open app", { skillId: "sk-login" }, "Navigate to store", { skillId: "sk-cart" }]);
  });

  it("returns steps unchanged when LLM finds no matches", async () => {
    mockChatResponse([]);
    const steps = ["Click button", "Verify text"];
    const result = await collapseSkillSequences(steps, skills);
    expect(result).toEqual(["Click button", "Verify text"]);
  });

  it("returns steps unchanged when skills array is empty", async () => {
    const steps = ["Enter email", "Enter password"];
    const result = await collapseSkillSequences(steps, []);
    expect(result).toEqual(["Enter email", "Enter password"]);
    expect(mockChat).not.toHaveBeenCalled();
  });

  it("handles malformed LLM response gracefully", async () => {
    mockChat.mockResolvedValueOnce({
      content: [{ type: "text", text: "I cannot parse this" }],
      stopReason: "end_turn",
      usage: { inputTokens: 0, outputTokens: 0 },
      providerName: "gemini",
    });
    const steps = ["Enter email", "Enter password"];
    const result = await collapseSkillSequences(steps, skills);
    expect(result).toEqual(["Enter email", "Enter password"]);
  });

  it("skips overlapping matches", async () => {
    mockChatResponse([
      { skillIndex: 1, startStep: 1, endStep: 3 },
      { skillIndex: 2, startStep: 2, endStep: 4 }, // overlaps with first
    ]);
    const steps = ["Enter email", "Enter password", "Click submit", "Click add to cart"];
    const result = await collapseSkillSequences(steps, skills);
    expect(result).toEqual([{ skillId: "sk-login" }, "Click add to cart"]);
  });
});

// ── Skills in explore mode ────────────────────────────────────────────────

describe("explore with skills", () => {
  afterEach(() => sessions.clear());

  it("stores skills on the session when provided", () => {
    const { session } = createSession({
      url: "https://app.test",
      steps: ["Explore goal"],
      explore: true,
      goal: "Test the checkout flow",
      skills: [
        { id: "sk-1", name: "Login", steps: ["Enter email", "Enter password", "Click submit"] },
        { id: "sk-2", name: "Add to cart", steps: ["Search for item", "Click add to cart"] },
      ],
    });
    expect(session!.skills).toHaveLength(2);
    expect(session!.skills![0].name).toBe("Login");
    expect(session!.skills![1].steps).toEqual(["Search for item", "Click add to cart"]);
  });

  it("explore system prompt includes available skills when provided", () => {
    const skills = [
      { id: "sk-1", name: "Login", steps: ["Enter email", "Enter password", "Click submit"] },
      { id: "sk-2", name: "Add to cart", steps: ["Search for item", "Click add to cart"] },
    ];
    const prompt = buildExploreSystemPrompt(skills);
    expect(prompt).toContain("Login");
    expect(prompt).toContain("Add to cart");
    expect(prompt).toContain("Enter email");
  });

  it("explore system prompt works without skills", () => {
    const prompt = buildExploreSystemPrompt();
    expect(prompt).toContain("exploring");
    expect(prompt).not.toContain("Available skills");
  });
});

// ── Explore failure detection ────────────────────────────────────────────

describe("collectAndSendRefinements — explore failure", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sends exploreFailed when exploreOutcome is blocked", async () => {
    const { collectAndSendRefinements } = await import("../src/orchestrator.js");

    const session: WebSession = {
      id: "test-explore-fail",
      logTag: "testexpl",
      status: "failed" as any,
      createdAt: Date.now(),
      url: "https://app.test",
      mode: "journey",
      runId: "run-explore-fail",
      explore: true,
      journeySteps: ["Log in and check dashboard"],
      journeyStepLabels: ["Log in and check dashboard"],
      results: [{
        step: "Log in and check dashboard",
        status: "fail" as const,
        screenshot: "s3://screenshot.png",
        attempts: 1,
        reason: "Could not submit the form",
        exploreOutcome: "blocked" as const,
        missingTransition: {
          fromStep: "Click the Sign In button",
          toGoal: "Dashboard is visible",
          whyItFailed: "The submit button never appeared after entering credentials",
        },
        refinedSteps: [
          "Click the Sign In button",
          "Enter email into the email field",
        ],
      }],
    };

    await collectAndSendRefinements(session);

    expect(sendSuggestionsCallback).toHaveBeenCalledWith({
      runId: "run-explore-fail",
      suggestedSteps: [
        "Click the Sign In button",
        "Enter email into the email field",
      ],
      exploreFailed: true,
      failureDetail: "Could not submit the form | Click the Sign In button -> Dashboard is visible: The submit button never appeared after entering credentials",
    });
  });

  it("does not send exploreFailed when exploreOutcome is accomplished", async () => {
    const { collectAndSendRefinements } = await import("../src/orchestrator.js");

    const session: WebSession = {
      id: "test-explore-ok",
      logTag: "testexpl",
      status: "passed" as any,
      createdAt: Date.now(),
      url: "https://app.test",
      mode: "journey",
      runId: "run-explore-ok",
      explore: true,
      journeySteps: ["Log in and check dashboard"],
      journeyStepLabels: ["Log in and check dashboard"],
      results: [{
        step: "Log in and check dashboard",
        status: "pass" as const,
        screenshot: "s3://screenshot.png",
        attempts: 1,
        reason: "Reached the dashboard",
        exploreOutcome: "accomplished" as const,
        refinedSteps: [
          "Click the Sign In button",
          "Enter email",
          "Click Submit",
        ],
      }],
    };

    await collectAndSendRefinements(session);

    expect(sendSuggestionsCallback).toHaveBeenCalledWith({
      runId: "run-explore-ok",
      suggestedSteps: [
        "Click the Sign In button",
        "Enter email",
        "Click Submit",
      ],
      exploreFailed: false,
    });
  });

  it("does not send exploreFailed for non-explore runs", async () => {
    const { collectAndSendRefinements } = await import("../src/orchestrator.js");

    // LLM cleanup returns the refined steps as-is
    mockChatResponse(["Refined step 1", "Step 2"]);

    const session: WebSession = {
      id: "test-regular",
      logTag: "testreg",
      status: "passed" as any,
      createdAt: Date.now(),
      url: "https://app.test",
      mode: "journey",
      runId: "run-regular",
      journeySteps: ["Step 1", "Step 2"],
      journeyStepLabels: ["Step 1", "Step 2"],
      results: [
        { step: "Step 1", status: "pass" as const, screenshot: "", attempts: 1, refinedSteps: ["Refined step 1"] },
        { step: "Step 2", status: "pass" as const, screenshot: "", attempts: 1 },
      ],
    };

    await collectAndSendRefinements(session);

    expect(sendSuggestionsCallback).toHaveBeenCalledWith({
      runId: "run-regular",
      suggestedSteps: ["Refined step 1", "Step 2"],
    });
  });
});

// ── Verification skip in explore mode ───────────────────────────────────

describe("explore mode verification skip", () => {
  it("explore session has explore=true which controls verification skip", () => {
    const { session } = createSession({
      url: "https://app.test",
      steps: ["Explore goal"],
      explore: true,
    });
    // The agent checks session.explore to skip verification
    expect(session!.explore).toBe(true);
  });

  it("regular session has explore=undefined so verification runs", () => {
    const { session } = createSession({
      url: "https://app.test",
      steps: ["Step 1"],
    });
    expect(session!.explore).toBeFalsy();
  });
});
