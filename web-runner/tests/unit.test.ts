import { describe, it, afterEach, expect } from "vitest";
import { truncate } from "../src/utils.js";
import { clampRegion } from "../src/browser/region.js";
import { computeRunCost, enforceCostLimit, CostLimitExceededError, MAX_RUN_COST_USD } from "../src/cost.js";
import {
  sanitizeSession,
  parseSteps,
  createSession,
  stopSession,
  listActiveSessions,
  sessions,
} from "../src/session.js";
import { buildStepPrompt } from "../src/agent/journey/v1/prompt.js";
import { stripFailedAttempts } from "../src/agent/journey/v1/index.js";
import { makeRedactor } from "../src/redact.js";
import { SessionStatus, type WebSession, type StepResult } from "../src/types.js";

// --- stripFailedAttempts ---

describe("stripFailedAttempts", () => {
  function msg(role: "user" | "assistant", text: string) {
    return { role, content: [{ type: "text" as const, text }] };
  }

  it("removes messages between stepStartIdx and attemptStartIdx", () => {
    const messages = [
      msg("user", "prior step"),           // 0 — prior step
      msg("assistant", "prior response"),   // 1 — prior step
      msg("user", "attempt 1 action 1"),    // 2 — failed attempt (stepStart=2)
      msg("assistant", "attempt 1 result"), // 3 — failed attempt
      msg("user", "retry hint"),            // 4 — failed attempt
      msg("user", "attempt 2 action 1"),    // 5 — success (attemptStart=5)
      msg("assistant", "attempt 2 result"), // 6 — success
    ];

    const removed = stripFailedAttempts(messages, 2, 5);

    expect(removed).toBe(3);
    expect(messages.length).toBe(4);
    expect(messages[0]).toEqual(msg("user", "prior step"));
    expect(messages[1]).toEqual(msg("assistant", "prior response"));
    expect(messages[2]).toEqual(msg("user", "attempt 2 action 1"));
    expect(messages[3]).toEqual(msg("assistant", "attempt 2 result"));
  });

  it("preserves all messages when stepStartIdx equals attemptStartIdx", () => {
    const messages = [
      msg("user", "prior"),
      msg("user", "success action"),
      msg("assistant", "success result"),
    ];
    const original = [...messages];

    const removed = stripFailedAttempts(messages, 1, 1);

    expect(removed).toBe(0);
    expect(messages).toEqual(original);
  });

  it("handles multiple failed attempts before success", () => {
    const messages = [
      msg("user", "attempt 1 a1"),     // 0 — failed attempt 1 (stepStart=0)
      msg("assistant", "attempt 1 r"), // 1
      msg("user", "retry 1"),          // 2
      msg("user", "attempt 2 a1"),     // 3 — failed attempt 2
      msg("assistant", "attempt 2 r"), // 4
      msg("user", "retry 2"),          // 5
      msg("user", "attempt 3 a1"),     // 6 — success (attemptStart=6)
      msg("assistant", "attempt 3 r"), // 7
    ];

    const removed = stripFailedAttempts(messages, 0, 6);

    expect(removed).toBe(6);
    expect(messages.length).toBe(2);
    expect(messages[0]).toEqual(msg("user", "attempt 3 a1"));
    expect(messages[1]).toEqual(msg("assistant", "attempt 3 r"));
  });

  it("works when prior steps have many messages", () => {
    const messages = [
      msg("user", "step 1 action"),
      msg("assistant", "step 1 done"),
      msg("user", "step 2 action"),
      msg("assistant", "step 2 done"),
      msg("user", "step 3 failed"),       // 4 — stepStart=4
      msg("assistant", "step 3 fail r"),   // 5
      msg("user", "retry"),                // 6
      msg("user", "step 3 success"),       // 7 — attemptStart=7
      msg("assistant", "step 3 success r"),// 8
    ];

    stripFailedAttempts(messages, 4, 7);

    expect(messages.length).toBe(6);
    // Prior steps untouched
    expect(messages[3]).toEqual(msg("assistant", "step 2 done"));
    // Only success attempt remains
    expect(messages[4]).toEqual(msg("user", "step 3 success"));
    expect(messages[5]).toEqual(msg("assistant", "step 3 success r"));
  });
});

// --- clampRegion ---

describe("clampRegion", () => {
  const vpW = 1280;
  const vpH = 720;

  it("centers the crop on the given point", () => {
    const r = clampRegion(640, 360, vpW, vpH);
    expect(r.x).toBe(440);
    expect(r.y).toBe(160);
    expect(r.width).toBe(400);
    expect(r.height).toBe(400);
  });

  it("clamps to top-left when point is near origin", () => {
    const r = clampRegion(10, 10, vpW, vpH);
    expect(r.x).toBe(0);
    expect(r.y).toBe(0);
  });

  it("clamps to bottom-right when point is near viewport edge", () => {
    const r = clampRegion(1270, 710, vpW, vpH);
    expect(r.x).toBe(vpW - 400);
    expect(r.y).toBe(vpH - 400);
  });

  it("handles viewport smaller than crop size", () => {
    const r = clampRegion(150, 150, 300, 300);
    expect(r.x).toBe(0);
    expect(r.y).toBe(0);
    expect(r.width).toBe(300);
    expect(r.height).toBe(300);
  });
});

// --- truncate ---

describe("truncate", () => {
  it("returns short output unchanged", () => {
    expect(truncate("hello\nworld")).toBe("hello\nworld");
  });

  it("truncates output exceeding MAX_OUTPUT_LINES (200)", () => {
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i}`);
    const result = truncate(lines.join("\n"));
    expect(result).toContain("line 0");
    expect(result).toContain("line 299");
    expect(result).toContain("100 lines truncated");
    expect(result).not.toContain("line 100\n"); // middle lines removed
  });

  it("truncates output exceeding MAX_OUTPUT_BYTES (50000)", () => {
    const long = "x".repeat(60_000);
    const result = truncate(long);
    expect(result.length).toBe(50_000 + "\n... (truncated at 50000 bytes)".length);
    expect(result).toMatch(/\(truncated at 50000 bytes\)$/);
  });

  it("prefers line truncation over byte truncation", () => {
    // 250 lines of 300 chars each → exceeds both limits, line check comes first
    const lines = Array.from({ length: 250 }, () => "a".repeat(300));
    const result = truncate(lines.join("\n"));
    expect(result).toContain("lines truncated");
  });
});

// --- sanitizeSession ---

describe("sanitizeSession", () => {
  const base: WebSession = {
    id: "test-id",
    status: SessionStatus.Ready,
    createdAt: 1000,
    url: "https://example.com",
    mode: "journey",
  };

  it("strips screencastHost", () => {
    const withScreencast: WebSession = { ...base, screencastHost: "abc123-3334.screencast.example" };
    const result = sanitizeSession(withScreencast);
    expect("screencastHost" in result).toBe(false);
  });

  it("strips secretValues so they never leak via the session API", () => {
    const withSecrets: WebSession = { ...base, secretValues: ["hunter2"] };
    const result = sanitizeSession(withSecrets);
    expect("secretValues" in result).toBe(false);
  });

  it("preserves all other fields", () => {
    const result = sanitizeSession(base);
    expect(result.id).toBe("test-id");
    expect(result.status).toBe("ready");
    expect(result.url).toBe("https://example.com");
    expect(result.createdAt).toBe(1000);
  });
});

// --- makeRedactor ---

describe("makeRedactor", () => {
  it("returns the identity function when there are no secrets", () => {
    const redact = makeRedactor(undefined);
    expect(redact("type hunter2 into password")).toBe("type hunter2 into password");
    expect(makeRedactor([])("anything")).toBe("anything");
  });

  it("replaces secret values with bullets", () => {
    const redact = makeRedactor(["hunter2"]);
    expect(redact('typing "hunter2"')).toBe('typing "•••"');
    expect(redact("Log in with hunter2 now")).toBe("Log in with ••• now");
  });

  it("replaces every occurrence", () => {
    const redact = makeRedactor(["s3cret"]);
    expect(redact("s3cret and s3cret")).toBe("••• and •••");
  });

  it("redacts longest-first so overlapping secrets fully scrub", () => {
    const redact = makeRedactor(["pass", "password123"]);
    expect(redact("password123")).toBe("•••");
  });

  it("skips secrets shorter than 2 chars to avoid mangling unrelated text", () => {
    const redact = makeRedactor(["a"]);
    expect(redact("a banana")).toBe("a banana");
  });
});

// --- parseSteps ---

describe("parseSteps", () => {
  it("returns undefined for undefined input", () => {
    expect(parseSteps(undefined)).toBeUndefined();
  });

  it("returns undefined for empty array", () => {
    expect(parseSteps([])).toBeUndefined();
  });

  it("parses string[] into journey steps", () => {
    const result = parseSteps(["step 1", "step 2"]);
    expect(result).toEqual({ journeySteps: ["step 1", "step 2"] });
  });

  it("returns undefined for non-string entries", () => {
    expect(parseSteps([42, 43])).toBeUndefined();
    expect(parseSteps([{ screen: "Home", checks: ["x"] }])).toBeUndefined();
  });
});

// --- buildStepPrompt ---

describe("buildStepPrompt", () => {
  it("includes instruction and screenshot hint on first action", () => {
    const msg = buildStepPrompt("Click the login button", true);
    expect(msg).toContain("Click the login button");
    expect(msg).toContain("screenshot");
  });

  it("includes instruction and continuation hint on subsequent actions", () => {
    const msg = buildStepPrompt("Click the login button", false);
    expect(msg).toContain("Click the login button");
    expect(msg).toContain("Action executed");
    expect(msg).toContain("step_complete");
  });
});


// --- createSession ---

describe("createSession", () => {
  afterEach(() => sessions.clear());

  it("returns error when no url and no build info", () => {
    const result = createSession({ steps: ["click Sign In"] });
    expect("error" in result).toBe(true);
    expect(result.error).toContain("url is required");
  });

  it("returns error when steps are missing", () => {
    const result = createSession({ url: "https://example.com" });
    expect("error" in result).toBe(true);
    expect(result.error).toContain("steps are required");
  });

  it("returns error when steps are empty", () => {
    const result = createSession({ url: "https://example.com", steps: [] });
    expect("error" in result).toBe(true);
  });

  it("returns error for unrecognized step format", () => {
    const result = createSession({ url: "https://example.com", steps: [42] });
    expect("error" in result).toBe(true);
  });

  it("creates a session with valid input", () => {
    const result = createSession({
      url: "https://example.com",
      steps: ["click Sign In", "verify dashboard loads"],
      goal: "test goal",
    });
    expect("error" in result).toBe(false);
    expect(result.session!.status).toBe("launching");
    expect(result.session!.url).toBe("https://example.com");
    expect(result.session!.goal).toBe("test goal");
    expect(result.session!.journeySteps).toEqual(["click Sign In", "verify dashboard loads"]);
  });

  it("stores session in the sessions map", () => {
    const result = createSession({
      url: "https://example.com",
      steps: ["click Sign In"],
    });
    expect("error" in result).toBe(false);
    expect(sessions.get(result.session!.id)).toBe(result.session);
  });

  it("parses string[] steps as a journey", () => {
    const result = createSession({
      url: "https://example.com",
      steps: ["step 1", "step 2"],
    });
    expect("error" in result).toBe(false);
    expect(result.session!.mode).toBe("journey");
    expect(result.session!.journeySteps).toEqual(["step 1", "step 2"]);
  });

  it("creates journey session with goal and url", () => {
    const result = createSession({
      url: "https://myapp.com",
      steps: ["click Sign In", "enter email", "click Submit"],
      goal: "Test login flow",
    });
    expect("error" in result).toBe(false);
    const s = result.session!;
    expect(s.mode).toBe("journey");
    expect(s.goal).toBe("Test login flow");
    expect(s.url).toBe("https://myapp.com");
    expect(s.journeySteps).toEqual(["click Sign In", "enter email", "click Submit"]);
  });

  it("preserves all optional fields", () => {
    const result = createSession({
      url: "https://example.com",
      steps: ["click Sign In"],
      runId: "run-1",
      goal: "my goal",
    });
    expect("error" in result).toBe(false);
    const s = result.session!;
    expect(s.runId).toBe("run-1");
    expect(s.goal).toBe("my goal");
  });
});

// --- stopSession ---

describe("stopSession", () => {
  it("sets status to stopped", () => {
    const session: WebSession = {
      id: "s1",
      status: SessionStatus.Testing,
      createdAt: Date.now(),
      url: "https://example.com",
      mode: "journey",
    };
    stopSession(session);
    expect(session.status).toBe(SessionStatus.Stopped);
  });

  it("does not throw when cleanup callback is missing", () => {
    const session: WebSession = {
      id: "s2",
      status: SessionStatus.Testing,
      createdAt: Date.now(),
      url: "https://example.com",
      mode: "journey",
    };
    expect(() => stopSession(session)).not.toThrow();
  });
});

// --- listActiveSessions ---

describe("listActiveSessions", () => {
  afterEach(() => sessions.clear());

  it("returns empty list when no sessions exist", () => {
    expect(listActiveSessions()).toEqual([]);
  });

  it("returns only non-terminal sessions", () => {
    const active: WebSession = { id: "a1", status: SessionStatus.Testing, createdAt: 1, url: "http://x", mode: "journey" };
    const launching: WebSession = { id: "a2", status: SessionStatus.Launching, createdAt: 2, url: "http://x", mode: "journey" };
    const passed: WebSession = { id: "t1", status: SessionStatus.Passed, createdAt: 3, url: "http://x", mode: "journey" };
    const failed: WebSession = { id: "t2", status: SessionStatus.Failed, createdAt: 4, url: "http://x", mode: "journey" };
    const errored: WebSession = { id: "t3", status: SessionStatus.Error, createdAt: 5, url: "http://x", mode: "journey" };
    const stopped: WebSession = { id: "t4", status: SessionStatus.Stopped, createdAt: 6, url: "http://x", mode: "journey" };
    const timedOut: WebSession = { id: "t5", status: SessionStatus.Timeout, createdAt: 7, url: "http://x", mode: "journey" };

    for (const s of [active, launching, passed, failed, errored, stopped, timedOut]) {
      sessions.set(s.id, s);
    }

    const result = listActiveSessions();
    const ids = result.map((s) => s.id).sort();
    expect(ids).toEqual(["a1", "a2"]);
  });
});

// --- cost cap ---

function makeResultWithTokens(cost: number): StepResult {
  // Reverse-engineer output tokens to hit a target cost using Haiku output pricing ($5/Mtok)
  const outputTokens = Math.round((cost * 1_000_000) / 5);
  return {
    step: "test",
    status: "pass",
    screenshot: "",
    attempts: 1,
    tokens: { input: 0, output: outputTokens },
  };
}

describe("computeRunCost", () => {
  it("returns 0 for empty results", () => {
    expect(computeRunCost([])).toBe(0);
  });

  it("computes Haiku cost from tokens", () => {
    const result: StepResult = {
      step: "test",
      status: "pass",
      screenshot: "",
      attempts: 1,
      tokens: { input: 1_000_000, output: 1_000_000 },
    };
    // $1 input + $5 output = $6
    expect(computeRunCost([result], "anthropic")).toBe(6);
  });

  it("sums cost across multiple results", () => {
    const result: StepResult = {
      step: "test",
      status: "pass",
      screenshot: "",
      attempts: 1,
      tokens: { input: 1_000_000, output: 1_000_000 },
    };
    // Two steps at $1 input + $5 output each = $12
    expect(computeRunCost([result, { ...result }], "anthropic")).toBe(12);
  });
});

describe("enforceCostLimit", () => {
  it("does not throw when cost is under limit", () => {
    expect(() => enforceCostLimit([makeResultWithTokens(10)], "anthropic")).not.toThrow();
  });

  it("does not throw when cost is exactly at limit", () => {
    expect(() => enforceCostLimit([makeResultWithTokens(MAX_RUN_COST_USD)], "anthropic")).not.toThrow();
  });

  it("throws CostLimitExceededError when cost exceeds limit", () => {
    const results = [makeResultWithTokens(30), makeResultWithTokens(25)];
    expect(() => enforceCostLimit(results, "anthropic")).toThrow(CostLimitExceededError);
  });

  it("includes the actual cost in the error", () => {
    const results = [makeResultWithTokens(51)];
    try {
      enforceCostLimit(results, "anthropic");
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(CostLimitExceededError);
      expect((err as CostLimitExceededError).message).toContain("$51.00");
    }
  });
});

