import { describe, it, expect, vi } from "vitest";
import type { BrowserDriver } from "../src/types.js";
import type { ToolDef, ToolExtra } from "../src/agent/tools.js";
import type { ToolCallBlock } from "../src/agent/llm/types.js";
import { dispatchTools, createDispatchState } from "../src/agent/dispatch.js";

// ── Helpers ─────────────────────────────────────────────────────────────────

function mockDriver(messages: string[] = []): BrowserDriver {
  const queue = [...messages];
  return {
    drainMessages: vi.fn(async () => queue.splice(0)),
    // Unused in dispatch tests — stub everything else
    takeScreenshot: vi.fn(),
    getPageHtml: vi.fn(),
    getPageUrl: vi.fn(),
    querySelector: vi.fn(),
    navigate: vi.fn(),
    click: vi.fn(),
    hover: vi.fn(),
    type: vi.fn(),
    select: vi.fn(),
    scroll: vi.fn(),
    setViewport: vi.fn(),
    takeRegionScreenshot: vi.fn(),
  } as unknown as BrowserDriver;
}

function makeExtra(): ToolExtra {
  return { logTag: "test", lastScreenshotBuf: null };
}

function makeBlock(name: string, input: Record<string, unknown> = {}, id = "t1"): ToolCallBlock {
  return { type: "tool_call", id, name, input };
}

/** A tool that returns a string result */
function stringTool(content = "ok", done = false): ToolDef {
  return {
    schema: { name: "test_tool", description: "", inputSchema: { type: "object", properties: {} } },
    handle: async (_input, toolCall) => ({
      isDone: done,
      result: { type: "tool_result", toolCallId: toolCall.id, content },
    }),
  };
}

/** A tool that returns array content (like screenshot — text + image) */
function arrayTool(): ToolDef {
  return {
    schema: { name: "screenshot", description: "", inputSchema: { type: "object", properties: {} } },
    handle: async (_input, toolCall) => ({
      isDone: false,
      result: {
        type: "tool_result",
        toolCallId: toolCall.id,
        content: [
          { type: "text", text: "Screenshot captured (16KB)" },
          { type: "image", base64Data: "abc", mediaType: "image/png" },
        ],
      },
    }),
  };
}

/** A tool that throws */
function throwingTool(msg = "boom"): ToolDef {
  return {
    schema: { name: "bad_tool", description: "", inputSchema: { type: "object", properties: {} } },
    handle: async () => { throw new Error(msg); },
  };
}

const defaultOpts = { stuckHint: "give up" };

// ── Tests ───────────────────────────────────────────────────────────────────

describe("dispatchTools", () => {
  it("returns error result for unknown tools", async () => {
    const { toolResults } = await dispatchTools(
      [makeBlock("nonexistent")],
      new Map(),
      mockDriver(),
      makeExtra(),
      createDispatchState(),
      defaultOpts,
    );
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0].content).toBe("Unknown tool: nonexistent");
  });

  it("executes a tool and returns its result", async () => {
    const map = new Map([["test_tool", stringTool("hello")]]);
    const { toolResults, isDone } = await dispatchTools(
      [makeBlock("test_tool")],
      map,
      mockDriver(),
      makeExtra(),
      createDispatchState(),
      defaultOpts,
    );
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0].content).toBe("hello");
    expect(isDone).toBe(false);
  });

  it("propagates isDone when tool signals completion", async () => {
    const map = new Map([["test_tool", stringTool("done", true)]]);
    const { isDone } = await dispatchTools(
      [makeBlock("test_tool")],
      map,
      mockDriver(),
      makeExtra(),
      createDispatchState(),
      defaultOpts,
    );
    expect(isDone).toBe(true);
  });

  it("appends browser messages to non-observation tools", async () => {
    const map = new Map([["test_tool", stringTool("clicked")]]);
    const driver = mockDriver(["[console.error] ReferenceError: x is not defined"]);
    const { toolResults } = await dispatchTools(
      [makeBlock("test_tool")],
      map,
      driver,
      makeExtra(),
      createDispatchState(),
      defaultOpts,
    );
    const content = toolResults[0].content as string;
    expect(content).toContain("clicked");
    expect(content).toContain("ReferenceError");
    expect(driver.drainMessages).toHaveBeenCalled();
  });

  it("appends browser messages to array tool results without clobbering images", async () => {
    const map = new Map([["screenshot", arrayTool()]]);
    const driver = mockDriver(["[console.error] TypeError: undefined"]);
    const { toolResults } = await dispatchTools(
      [makeBlock("screenshot")],
      map,
      driver,
      makeExtra(),
      createDispatchState(),
      defaultOpts,
    );
    const content = toolResults[0].content;
    expect(Array.isArray(content)).toBe(true);
    const blocks = content as Array<{ type: string; text?: string }>;
    // Image block is preserved
    expect(blocks.some((b) => b.type === "image")).toBe(true);
    // Error message is appended to the text block
    const textBlock = blocks.find((b) => b.type === "text");
    expect(textBlock?.text).toContain("Screenshot captured");
    expect(textBlock?.text).toContain("TypeError");
  });

  it("filters noisy errors from browser messages on observation tools", async () => {
    const map = new Map([["screenshot", arrayTool()]]);
    const driver = mockDriver(["[network] GET /favicon.ico → 404", "[console.error] real error"]);
    const { toolResults } = await dispatchTools(
      [makeBlock("screenshot")],
      map,
      driver,
      makeExtra(),
      createDispatchState(),
      defaultOpts,
    );
    const content = toolResults[0].content as Array<{ type: string; text?: string }>;
    const textBlock = content.find((b) => b.type === "text");
    expect(textBlock?.text).toContain("real error");
    expect(textBlock?.text).not.toContain("favicon");
  });

  it("warns after 3 repeated identical actions", async () => {
    const map = new Map([["test_tool", stringTool("ok")]]);
    const state = createDispatchState();
    const block = makeBlock("test_tool", { target: "Submit" });

    // First two repeats: no warning
    for (let i = 0; i < 2; i++) {
      const { toolResults } = await dispatchTools([block], map, mockDriver(), makeExtra(), state, defaultOpts);
      expect((toolResults[0].content as string)).not.toContain("repeated");
    }
    // Third repeat: warning appears
    const { toolResults } = await dispatchTools([block], map, mockDriver(), makeExtra(), state, defaultOpts);
    expect((toolResults[0].content as string)).toContain("repeated this exact action 3 times");
    expect((toolResults[0].content as string)).toContain("give up");
  });

  it("repetition warning preserves array content (screenshot result)", async () => {
    const map = new Map([["screenshot", arrayTool()]]);
    const state = createDispatchState();
    const block = makeBlock("screenshot");

    for (let i = 0; i < 3; i++) {
      await dispatchTools([block], map, mockDriver(), makeExtra(), state, defaultOpts);
    }
    const { toolResults } = await dispatchTools([block], map, mockDriver(), makeExtra(), state, defaultOpts);
    const content = toolResults[0].content;
    expect(Array.isArray(content)).toBe(true);
    const blocks = content as Array<{ type: string; text?: string }>;
    expect(blocks.some((b) => b.type === "image")).toBe(true);
    expect(blocks.some((b) => b.type === "text" && b.text!.includes("repeated"))).toBe(true);
  });

  it("catches tool errors and returns isError result", async () => {
    const map = new Map([["bad_tool", throwingTool("click timeout")]]);
    const { toolResults } = await dispatchTools(
      [makeBlock("bad_tool")],
      map,
      mockDriver(),
      makeExtra(),
      createDispatchState(),
      defaultOpts,
    );
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0].isError).toBe(true);
    expect(toolResults[0].content).toContain("click timeout");
  });

  it("disables a tool after 3 consecutive errors of the same tool", async () => {
    const map = new Map([["bad_tool", throwingTool()], ["good_tool", stringTool("ok")]]);
    const state = createDispatchState();
    const block = makeBlock("bad_tool");

    // 3 consecutive errors of the same tool → disabled, not thrown
    for (let i = 0; i < 3; i++) {
      await dispatchTools([block], map, mockDriver(), makeExtra(), state, defaultOpts);
    }
    expect(state.disabledTools.has("bad_tool")).toBe(true);

    // Subsequent calls to the disabled tool get a rejection without executing
    const { toolResults } = await dispatchTools([block], map, mockDriver(), makeExtra(), state, defaultOpts);
    expect(toolResults[0].isError).toBe(true);
    expect((toolResults[0].content as string)).toContain("disabled");

    // Other tools still work fine
    const { toolResults: goodResults } = await dispatchTools(
      [makeBlock("good_tool")], map, mockDriver(), makeExtra(), state, defaultOpts,
    );
    expect(goodResults[0].content).toBe("ok");
  });

  it("does not count errors from different tools as consecutive", async () => {
    const map = new Map([["bad_a", throwingTool("a")], ["bad_b", throwingTool("b")]]);
    const state = createDispatchState();

    // Alternate between two different failing tools — neither should get disabled
    await dispatchTools([makeBlock("bad_a")], map, mockDriver(), makeExtra(), state, defaultOpts);
    await dispatchTools([makeBlock("bad_b")], map, mockDriver(), makeExtra(), state, defaultOpts);
    await dispatchTools([makeBlock("bad_a")], map, mockDriver(), makeExtra(), state, defaultOpts);
    await dispatchTools([makeBlock("bad_b")], map, mockDriver(), makeExtra(), state, defaultOpts);

    expect(state.disabledTools.size).toBe(0);
  });

  it("resets consecutive error count on success", async () => {
    const map = new Map([["bad_tool", throwingTool()], ["good_tool", stringTool("ok")]]);
    const state = createDispatchState();

    // Two errors
    await dispatchTools([makeBlock("bad_tool")], map, mockDriver(), makeExtra(), state, defaultOpts);
    await dispatchTools([makeBlock("bad_tool")], map, mockDriver(), makeExtra(), state, defaultOpts);
    expect(state.consecutiveToolErrors).toBe(2);

    // One success resets
    await dispatchTools([makeBlock("good_tool")], map, mockDriver(), makeExtra(), state, defaultOpts);
    expect(state.consecutiveToolErrors).toBe(0);

    // Two more errors — still fine, not disabled
    await dispatchTools([makeBlock("bad_tool")], map, mockDriver(), makeExtra(), state, defaultOpts);
    await dispatchTools([makeBlock("bad_tool")], map, mockDriver(), makeExtra(), state, defaultOpts);
    expect(state.consecutiveToolErrors).toBe(2);
    expect(state.disabledTools.size).toBe(0);
  });

  it("emits captions for non-silent tools", async () => {
    const map = new Map([
      ["navigate", { schema: { name: "navigate", description: "", inputSchema: { type: "object" as const, properties: {} } }, handle: async (_i: any, tc: any) => ({ isDone: false, result: { type: "tool_result" as const, toolCallId: tc.id, content: "ok" } }) }],
      ["mark_check", { schema: { name: "mark_check", description: "", inputSchema: { type: "object" as const, properties: {} } }, handle: async (_i: any, tc: any) => ({ isDone: false, result: { type: "tool_result" as const, toolCallId: tc.id, content: "ok" } }) }],
    ]);
    const captions: string[] = [];
    await dispatchTools(
      [makeBlock("navigate", { url: "https://example.com" }, "t1"), makeBlock("mark_check", {}, "t2")],
      map,
      mockDriver(),
      makeExtra(),
      createDispatchState(),
      { stuckHint: "x", silentTools: ["mark_check"], emitCaption: (t) => captions.push(t) },
    );
    expect(captions).toEqual(["navigating to https://example.com"]);
  });

  it("handles multiple tool blocks in one batch", async () => {
    const tool1 = stringTool("first");
    const tool2 = stringTool("second");
    const map = new Map([["t1", { ...tool1, schema: { ...tool1.schema, name: "t1" } }], ["t2", { ...tool2, schema: { ...tool2.schema, name: "t2" } }]]);
    const { toolResults } = await dispatchTools(
      [makeBlock("t1", {}, "id1"), makeBlock("t2", {}, "id2")],
      map,
      mockDriver(),
      makeExtra(),
      createDispatchState(),
      defaultOpts,
    );
    expect(toolResults).toHaveLength(2);
    expect(toolResults[0].content).toBe("first");
    expect(toolResults[1].content).toBe("second");
  });
});
