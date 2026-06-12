import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock providers before any imports
vi.mock("../src/agent/llm/anthropic.js", () => ({
  AnthropicProvider: vi.fn(),
}));
vi.mock("../src/agent/llm/gemini.js", () => ({
  GeminiProvider: vi.fn(),
}));

// Env must be set before config module loads
process.env.LLM_PROVIDER = "gemini";
process.env.GEMINI_API_KEY = "fake-gemini";
process.env.ANTHROPIC_API_KEY = "fake-anthropic";

import { AnthropicProvider } from "../src/agent/llm/anthropic.js";
import { GeminiProvider } from "../src/agent/llm/gemini.js";

// Re-import chat module fresh for each test to reset circuit breaker state
let chat: typeof import("../src/agent/llm/chat.js")["chat"];

function okResponse() {
  return {
    content: [{ type: "text" as const, text: "ok" }],
    stopReason: "STOP",
    usage: { input: 100, output: 50 },
  };
}

function setup(gemini: (...args: any[]) => any, anthropic: (...args: any[]) => any) {
  (GeminiProvider as any).mockImplementation(() => ({ chat: gemini }));
  (AnthropicProvider as any).mockImplementation(() => ({ chat: anthropic }));
}

const baseParams = {
  maxTokens: 1024,
  system: "test",
  tools: [] as any[],
  messages: [] as any[],
};

describe("chat with failover", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.mock("../src/agent/llm/anthropic.js", () => ({
      AnthropicProvider: vi.fn(),
    }));
    vi.mock("../src/agent/llm/gemini.js", () => ({
      GeminiProvider: vi.fn(),
    }));
    const mod = await import("../src/agent/llm/chat.js");
    chat = mod.chat;
  });

  it("routes to the preferred provider when it's healthy", async () => {
    const gemini = vi.fn().mockResolvedValue(okResponse());
    const anthropic = vi.fn().mockResolvedValue(okResponse());
    setup(gemini, anthropic);

    const result = await chat(baseParams);

    expect(result.providerName).toBe("gemini");
    expect(anthropic).not.toHaveBeenCalled();
  });

  it("falls back immediately when the preferred provider errors", async () => {
    const gemini = vi.fn().mockRejectedValue(new Error("503"));
    const anthropic = vi.fn().mockResolvedValue(okResponse());
    setup(gemini, anthropic);

    const result = await chat(baseParams);

    expect(result.providerName).toBe("anthropic");
    // Both were attempted
    expect(gemini).toHaveBeenCalledTimes(1);
    expect(anthropic).toHaveBeenCalledTimes(1);
  });

  it("propagates the error when every provider fails", async () => {
    const gemini = vi.fn().mockRejectedValue(new Error("gemini 503"));
    const anthropic = vi.fn().mockRejectedValue(new Error("anthropic 500"));
    setup(gemini, anthropic);

    await expect(chat(baseParams)).rejects.toThrow();
    // Both were attempted before giving up
    expect(gemini).toHaveBeenCalled();
    expect(anthropic).toHaveBeenCalled();
  });

  it("stops trying a provider after repeated consecutive failures", async () => {
    const gemini = vi.fn().mockRejectedValue(new Error("down"));
    const anthropic = vi.fn().mockResolvedValue(okResponse());
    setup(gemini, anthropic);

    // Burn through enough failures to trip the breaker
    for (let i = 0; i < 5; i++) {
      await chat(baseParams);
    }

    // Now the dead provider should be skipped entirely
    gemini.mockClear();
    anthropic.mockClear();
    await chat(baseParams);

    expect(gemini).not.toHaveBeenCalled();
    expect(anthropic).toHaveBeenCalledTimes(1);
  });

  it("a single success resets the failure streak", async () => {
    let callNum = 0;
    const gemini = vi.fn().mockImplementation(() => {
      callNum++;
      if (callNum <= 2) throw new Error("flaky");
      return okResponse();
    });
    const anthropic = vi.fn().mockResolvedValue(okResponse());
    setup(gemini, anthropic);

    // 2 failures → fallback
    await chat(baseParams);
    await chat(baseParams);

    // 3rd call succeeds → resets counter
    const ok = await chat(baseParams);
    expect(ok.providerName).toBe("gemini");

    // Now fail 2 more times — should NOT trip the breaker since counter reset
    callNum = 0; // reset to make it fail again
    await chat(baseParams);
    await chat(baseParams);

    // Gemini should still be attempted (not disabled) because the earlier
    // success reset the counter and we only have 2 new failures
    gemini.mockClear();
    gemini.mockResolvedValue(okResponse());
    const result = await chat(baseParams);
    expect(result.providerName).toBe("gemini");
    expect(gemini).toHaveBeenCalled();
  });

  it("retries a disabled provider after the cooldown expires", async () => {
    const gemini = vi.fn().mockRejectedValue(new Error("down"));
    const anthropic = vi.fn().mockResolvedValue(okResponse());
    setup(gemini, anthropic);

    // Trip the breaker
    for (let i = 0; i < 5; i++) {
      await chat(baseParams);
    }

    // Confirm gemini is skipped
    gemini.mockClear();
    await chat(baseParams);
    expect(gemini).not.toHaveBeenCalled();

    // Fast-forward past the cooldown by manipulating Date.now
    const realNow = Date.now;
    Date.now = () => realNow() + 6 * 60 * 1000; // 6 minutes later

    try {
      // Gemini should be retried now that cooldown expired
      gemini.mockClear();
      gemini.mockResolvedValue(okResponse());
      const result = await chat(baseParams);
      expect(result.providerName).toBe("gemini");
      expect(gemini).toHaveBeenCalled();
    } finally {
      Date.now = realNow;
    }
  });

  it("still works when all providers are disabled — forces the primary", async () => {
    const gemini = vi.fn().mockRejectedValue(new Error("down"));
    const anthropic = vi.fn().mockRejectedValue(new Error("also down"));
    setup(gemini, anthropic);

    // Trip breakers on both
    for (let i = 0; i < 5; i++) {
      try { await chat(baseParams); } catch {}
    }

    // Now both are disabled, but the wrapper should still try (force fallback)
    gemini.mockResolvedValue(okResponse());
    const result = await chat(baseParams);
    // Should have tried at least one provider rather than immediately erroring
    expect(result.providerName).toBeDefined();
  });

  it("passes the correct model name to the provider", async () => {
    const gemini = vi.fn().mockRejectedValue(new Error("skip"));
    const anthropic = vi.fn().mockResolvedValue(okResponse());
    setup(gemini, anthropic);

    await chat(baseParams);
    const call = anthropic.mock.calls[0][0];

    expect(typeof call.model).toBe("string");
    expect(call.model.length).toBeGreaterThan(0);
  });

  it("forwards system, tools, and messages to the provider", async () => {
    const gemini = vi.fn().mockResolvedValue(okResponse());
    setup(gemini, vi.fn());

    const params = {
      ...baseParams,
      system: "You are a QA tester",
      tools: [{ name: "click", description: "click", inputSchema: {} }],
      messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "hello" }] }],
    };
    await chat(params);

    const call = gemini.mock.calls[0][0];
    expect(call.system).toBe("You are a QA tester");
    expect(call.tools).toEqual(params.tools);
    expect(call.messages).toEqual(params.messages);
  });
});
