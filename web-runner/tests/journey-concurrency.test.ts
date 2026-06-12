import { describe, it, expect, vi, beforeEach } from "vitest";
import type { LLMResponse } from "../src/agent/llm/types.js";
import type { WebSession, BrowserDriver } from "../src/types.js";
import { SessionStatus } from "../src/types.js";

// ── Mocks (hoisted by vitest) ──────────────────────────────────────────────

const mockChat = vi.fn();

vi.mock("../src/agent/llm/chat.js", () => ({
  chat: (...args: unknown[]) => mockChat(...args),
}));

vi.mock("../src/agent/s3.js", () => ({
  uploadScreenshot: vi.fn().mockResolvedValue("mock-key"),
}));

vi.mock("../src/captions.js", () => ({
  emitCaption: vi.fn(),
  onCaption: vi.fn().mockReturnValue(() => {}),
}));

// ── Helpers ────────────────────────────────────────────────────────────────

const FAKE_PNG = Buffer.from("fake-png");

function mockDriver(): BrowserDriver {
  return {
    takeScreenshot: vi.fn().mockResolvedValue(FAKE_PNG),
    drainMessages: vi.fn().mockResolvedValue([]),
    getPageHtml: vi.fn().mockResolvedValue("<html></html>"),
    getPageUrl: vi.fn().mockResolvedValue("http://localhost:3000"),
    querySelector: vi.fn().mockResolvedValue([]),
    navigate: vi.fn(),
    refresh: vi.fn(),
    click: vi.fn(),
    hover: vi.fn(),
    type: vi.fn(),
    select: vi.fn(),
    scroll: vi.fn(),
    setViewport: vi.fn(),
    takeRegionScreenshot: vi.fn().mockResolvedValue(FAKE_PNG),
  } as unknown as BrowserDriver;
}

function makeSession(id: string): WebSession {
  return {
    id,
    logTag: id.substring(0, 8),
    status: SessionStatus.Testing,
    createdAt: Date.now(),
    runId: `run-${id}`,
    url: "http://localhost:3000",
    mode: "journey",
  };
}

function response(content: unknown[], stopReason = "end_turn"): LLMResponse & { providerName: string } {
  return {
    content,
    stopReason,
    usage: { input: 100, output: 50 },
    providerName: "gemini",
  } as LLMResponse & { providerName: string };
}

// ── Test ────────────────────────────────────────────────────────────────────

describe("journey agent concurrency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("concurrent runs must not leak refinedSteps between sessions", async () => {
    const { runJourney: runAgentForStep } = await import("../src/agent/journey/v1/index.js");

    /**
     * Interleaving plan:
     *
     *   Run A calls chat (executeStep)  ──► waits on gate
     *   Run B calls chat (executeStep)  ──► resolves immediately with step_complete + refined_steps
     *     → extra.refinedSteps = ["refined-step-B"]
     *   Run B reads extra.refinedSteps  ──► ["refined-step-B"] ✓
     *   Gate opens after 20ms
     *   Run A's chat resolves           ──► step_complete without refined_steps
     *   Run A reads extra.refinedSteps  ──► undefined ✓
     *
     * Validates that per-session `extra` objects don't leak state between runs.
     */

    const executeStepResolvers: ((v: LLMResponse & { providerName: string }) => void)[] = [];

    mockChat.mockImplementation(async () => {
      // executeStep calls — controlled interleaving via deferred promises
      return new Promise<LLMResponse & { providerName: string }>((resolve) => {
        executeStepResolvers.push(resolve);
        if (executeStepResolvers.length === 2) {
          // Resolve Run B (second caller) immediately with step_complete + refined_steps
          executeStepResolvers[1](response(
            [{ type: "tool_call", id: "sc1", name: "step_complete", input: { verdict: "pass", reason: "done", refined_steps: ["refined-step-B"] } }],
            "tool_use",
          ));
          // Delay Run A (first caller) so B's step_complete processes first
          setTimeout(() => {
            executeStepResolvers[0](response(
              [{ type: "tool_call", id: "sc2", name: "step_complete", input: { verdict: "pass", reason: "done" } }],
              "tool_use",
            ));
          }, 20);
        }
      });
    });

    const driverA = mockDriver();
    const driverB = mockDriver();
    const sessionA = makeSession("session-A");
    const sessionB = makeSession("session-B");

    const [resultA, resultB] = await Promise.all([
      runAgentForStep(driverA, sessionA, "Click the login button", 0),
      runAgentForStep(driverB, sessionB, "Fill in the search bar", 0),
    ]);

    // Run B called step_complete with refined_steps — should have them
    expect(resultB.refinedSteps).toEqual(["refined-step-B"]);

    // Run A never called step_complete with refined_steps — should NOT have them.
    // This assertion FAILS with the current code because the module-level
    // `lastRefinedSteps` variable leaks Run B's data into Run A.
    expect(resultA.refinedSteps).toBeUndefined();
  });
});
