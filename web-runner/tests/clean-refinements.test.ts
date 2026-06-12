import { describe, it, afterEach, expect, vi } from "vitest";

// Mock the LLM chat function (must be before import)
vi.mock("../src/agent/llm/index.js", () => ({
  chat: vi.fn(),
}));
// Mock callbacks so collectAndSendRefinements doesn't make HTTP calls
vi.mock("../src/callback.js", () => ({
  sendCallback: vi.fn(),
  sendSuggestionsCallback: vi.fn(),
}));

import { chat } from "../src/agent/llm/index.js";
import { sendSuggestionsCallback } from "../src/callback.js";
import { cleanRefinements, collectAndSendRefinements } from "../src/orchestrator.js";
import type { WebSession, StepResult } from "../src/types.js";
import { SessionStatus } from "../src/types.js";

const mockChat = vi.mocked(chat);
const mockSendSuggestions = vi.mocked(sendSuggestionsCallback);

function mockChatResponse(json: unknown) {
  mockChat.mockResolvedValueOnce({
    content: [{ type: "text", text: JSON.stringify(json) }],
    stopReason: "end_turn",
    usage: { input: 0, output: 0 },
    providerName: "gemini",
  });
}

function makeSession(overrides: Partial<WebSession> = {}): WebSession {
  return {
    id: "test-session",
    status: SessionStatus.Testing,
    createdAt: Date.now(),
    url: "https://example.com",
    mode: "journey",
    runId: "run-1",
    logTag: "test",
    ...overrides,
  };
}

function makeResult(step: string, refinedSteps?: string[]): StepResult {
  return { step, status: "pass", screenshot: "", attempts: 1, refinedSteps };
}

// ── cleanRefinements unit tests ─────────────────────────────────────────────

describe("cleanRefinements", () => {
  afterEach(() => mockChat.mockReset());

  it("sends both original and refined steps in the prompt", async () => {
    mockChatResponse(["step 1", "step 2"]);

    await cleanRefinements(
      ["Open settings", "Save changes"],
      ["Click the gear icon to open Settings", "Click the Save button"],
      "test",
    );

    expect(mockChat).toHaveBeenCalledOnce();
    const callArgs = mockChat.mock.calls[0][0];
    const userMessage = callArgs.messages[0].content[0];
    const text = (userMessage as { type: "text"; text: string }).text;
    expect(text).toContain("Open settings");
    expect(text).toContain("Save changes");
    expect(text).toContain("Click the gear icon to open Settings");
    expect(text).toContain("Click the Save button");
  });

  it("prompt mentions CSS selectors and trivial rewording rules", async () => {
    mockChatResponse(["step"]);

    await cleanRefinements(["orig"], ["refined"], "test");

    const system = mockChat.mock.calls[0][0].system as string;
    expect(system).toMatch(/selector/i);
    expect(system).toMatch(/reword/i);
  });

  it("falls back to raw refinements on malformed LLM response", async () => {
    mockChat.mockResolvedValueOnce({
      content: [{ type: "text", text: "I cannot parse this" }],
      stopReason: "end_turn",
      usage: { input: 0, output: 0 },
      providerName: "gemini",
    });

    const refined = ["Click the Submit button"];
    const result = await cleanRefinements(["Click submit"], refined, "test");
    expect(result).toEqual(refined);
  });

  it("falls back to raw refinements on empty array", async () => {
    mockChatResponse([]);
    const refined = ["Click the Submit button"];
    const result = await cleanRefinements(["Click submit"], refined, "test");
    expect(result).toEqual(refined);
  });

  it("falls back to raw refinements on non-string array", async () => {
    mockChatResponse([1, 2, 3]);
    const refined = ["Click the Submit button"];
    const result = await cleanRefinements(["Click submit"], refined, "test");
    expect(result).toEqual(refined);
  });

  it("strips markdown fences from response", async () => {
    const cleaned = ["Click the Login button on the top right"];
    mockChat.mockResolvedValueOnce({
      content: [{ type: "text", text: "```json\n" + JSON.stringify(cleaned) + "\n```" }],
      stopReason: "end_turn",
      usage: { input: 0, output: 0 },
      providerName: "gemini",
    });

    const result = await cleanRefinements(["Click login"], ["Click the login btn"], "test");
    expect(result).toEqual(cleaned);
  });
});

// ── collectAndSendRefinements integration tests ─────────────────────────────

describe("collectAndSendRefinements", () => {
  afterEach(() => {
    mockChat.mockReset();
    mockSendSuggestions.mockReset();
  });

  it("skips LLM cleanup and callback when no refinements exist", async () => {
    const session = makeSession({
      journeySteps: ["Click login", "Enter email"],
      journeyStepLabels: ["Click login", "Enter email"],
      results: [makeResult("Click login"), makeResult("Enter email")],
    });

    await collectAndSendRefinements(session);

    expect(mockChat).not.toHaveBeenCalled();
    expect(mockSendSuggestions).not.toHaveBeenCalled();
  });

  it("calls LLM cleanup when refinements exist", async () => {
    const cleaned = [
      "Click the Login button in the top-right corner",
      "Enter email in the Email field",
    ];
    mockChatResponse(cleaned);

    const session = makeSession({
      journeySteps: ["Click login", "Enter email"],
      journeyStepLabels: ["Click login", "Enter email"],
      results: [
        makeResult("Click login", ["Click the Login button in the top-right corner"]),
        makeResult("Enter email"),
      ],
    });

    await collectAndSendRefinements(session);

    expect(mockChat).toHaveBeenCalledOnce();
    expect(mockSendSuggestions).toHaveBeenCalledWith({
      runId: "run-1",
      suggestedSteps: cleaned,
    });
  });

  it("skips callback when LLM cleans refinements back to originals", async () => {
    // LLM decides the refinements were trivial and returns the originals
    mockChatResponse(["Click login", "Enter email"]);

    const session = makeSession({
      journeySteps: ["Click login", "Enter email"],
      journeyStepLabels: ["Click login", "Enter email"],
      results: [
        makeResult("Click login", ["Click on the login button"]),
        makeResult("Enter email"),
      ],
    });

    await collectAndSendRefinements(session);

    expect(mockChat).toHaveBeenCalledOnce();
    expect(mockSendSuggestions).not.toHaveBeenCalled();
  });

  it("skips LLM cleanup for explore runs", async () => {
    const session = makeSession({
      explore: true,
      journeySteps: ["Explore the app"],
      journeyStepLabels: ["Explore the app"],
      results: [
        makeResult("Explore the app", ["Click Login", "Enter email", "Click Submit"]),
      ],
    });

    await collectAndSendRefinements(session);

    expect(mockChat).not.toHaveBeenCalled();
    expect(mockSendSuggestions).toHaveBeenCalledWith({
      runId: "run-1",
      suggestedSteps: ["Click Login", "Enter email", "Click Submit"],
      exploreFailed: false,
    });
  });
});
