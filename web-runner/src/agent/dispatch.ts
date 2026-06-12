import type { BrowserDriver } from "../types";
import type { TextBlock, ToolCallBlock, ToolResultBlock, ToolResultContentBlock } from "./llm/types";
import type { ToolDef, ToolExtra } from "./tools";

// ── Noisy error filtering ───────────────────────────────────────────────────

const NOISY_PATTERNS = [
  /favicon\.ico/i,
  /\/favicon\b/i,
  /\.hot-update\./,            // webpack HMR
  /\[HMR\]/,
  /\[vite\]/i,                 // vite dev noise
  /chrome-extension:\/\//,
  /moz-extension:\/\//,
  /googletagmanager\.com/,
  /google-analytics\.com/,
  /analytics/i,
  /sentry/i,
  /hotjar/i,
  /Download the React DevTools/,
];

function isNoisyError(error: string): boolean {
  return NOISY_PATTERNS.some((p) => p.test(error));
}

// ── Tool result helpers ─────────────────────────────────────────────────────

/**
 * Drain all buffered messages (console errors, network failures, page-lifecycle
 * warnings) from the driver, filter noise, and append them to a tool result so
 * the agent is informed.
 */
async function prependMessages(driver: BrowserDriver, result: ToolResultBlock): Promise<ToolResultBlock> {
  const raw = await driver.drainMessages().catch(() => [] as string[]);
  const messages = raw.filter((m) => !isNoisyError(m));
  if (messages.length === 0) return result;

  const summary = messages.length <= 20
    ? messages.join("\n")
    : messages.slice(0, 20).join("\n") + `\n... and ${messages.length - 20} more`;
  const prefix = `⚠ Browser messages since last action:\n${summary}`;

  if (!result.content) {
    return { ...result, content: prefix };
  }
  if (typeof result.content === "string") {
    return { ...result, content: result.content + "\n\n" + prefix };
  }
  if (Array.isArray(result.content)) {
    const firstText = result.content.findIndex((b) => b.type === "text");
    if (firstText >= 0) {
      const updated = [...result.content];
      const block = updated[firstText] as TextBlock;
      updated[firstText] = { ...block, text: block.text + "\n\n" + prefix };
      return { ...result, content: updated };
    }
    return { ...result, content: [...result.content, { type: "text", text: prefix } as ToolResultContentBlock] };
  }
  return { ...result, content: prefix };
}

/** Append text to any ToolResultBlock, regardless of content shape. */
function appendText(result: ToolResultBlock, text: string): ToolResultBlock {
  if (!result.content) {
    return { ...result, content: text };
  }
  if (typeof result.content === "string") {
    return { ...result, content: result.content + text };
  }
  if (Array.isArray(result.content)) {
    const lastText = [...result.content].reverse().findIndex((b) => b.type === "text");
    if (lastText >= 0) {
      const idx = result.content.length - 1 - lastText;
      const updated = [...result.content];
      const block = updated[idx] as TextBlock;
      updated[idx] = { ...block, text: block.text + text };
      return { ...result, content: updated };
    }
    return { ...result, content: [...result.content, { type: "text", text } as ToolResultContentBlock] };
  }
  return { ...result, content: text };
}

// ── Caption summary ─────────────────────────────────────────────────────────

function toolCaption(name: string, input: Record<string, unknown>): string | null {
  switch (name) {
    case "type": return `typing "${(input.text as string)?.substring(0, 40)}"`;
    case "navigate": return `navigating to ${input.url}`;
    case "scroll": return `scrolling ${input.direction}`;
    case "screenshot":
    case "click":
      return null; // too frequent / noisy for captions
    default: return name;
  }
}

// ── Shared tool dispatch loop ───────────────────────────────────────────────

/** Mutable state tracked across tool dispatch calls within an agent loop. */
export interface DispatchState {
  /** Name of the tool that last errored, or null if the last call succeeded. */
  lastErrorTool: string | null;
  /** How many times `lastErrorTool` has errored consecutively. */
  consecutiveToolErrors: number;
  /** Tools disabled after 3 consecutive errors — the agent is told to stop using them. */
  disabledTools: Set<string>;
  recentActions: string[];
}

export function createDispatchState(): DispatchState {
  return { lastErrorTool: null, consecutiveToolErrors: 0, disabledTools: new Set(), recentActions: [] };
}

export interface DispatchResult {
  toolResults: ToolResultBlock[];
  isDone: boolean;
}

/**
 * Process a batch of tool-use blocks: look up each tool, execute it, drain
 * browser messages, detect repetition, and handle errors. Shared by the
 * journey and explore agent loops.
 *
 * @param silentTools  Tool names that should NOT emit captions (verdict/done tools).
 * @param stuckHint    Extra text appended to the repetition warning (e.g. "mark the check as failed").
 */
export async function dispatchTools(
  toolBlocks: ToolCallBlock[],
  toolMap: Map<string, ToolDef>,
  driver: BrowserDriver,
  extra: ToolExtra,
  state: DispatchState,
  opts: {
    silentTools?: string[];
    stuckHint: string;
    emitCaption?: (text: string) => void;
  },
): Promise<DispatchResult> {
  const toolResults: ToolResultBlock[] = [];
  let isDone = false;

  for (const block of toolBlocks) {
    // Disabled tool — tell the agent to use something else
    if (state.disabledTools.has(block.name)) {
      toolResults.push({
        type: "tool_result",
        toolCallId: block.id,
        name: block.name,
        content: `Tool "${block.name}" has been disabled after repeated failures. Use a different approach.`,
        isError: true,
      });
      continue;
    }

    const tool = toolMap.get(block.name);
    if (!tool) {
      toolResults.push({ type: "tool_result", toolCallId: block.id, name: block.name, content: `Unknown tool: ${block.name}` });
      continue;
    }

    try {
      // Emit caption
      const silent = opts.silentTools ?? [];
      if (opts.emitCaption && !silent.includes(block.name)) {
        const caption = toolCaption(block.name, block.input);
        if (caption) opts.emitCaption(caption);
      }

      const { result: rawResult, isDone: done } = await tool.handle(block.input, block, driver, extra);
      let result = await prependMessages(driver, { ...rawResult, name: block.name });
      state.lastErrorTool = null;
      state.consecutiveToolErrors = 0;
      if (done) isDone = true;

      // Detect repetitive actions
      const actionKey = `${block.name}:${JSON.stringify(block.input)}`;
      state.recentActions.push(actionKey);
      if (state.recentActions.length > 6) state.recentActions.shift();
      const repeats = state.recentActions.filter((a) => a === actionKey).length;
      if (repeats >= 3) {
        result = appendText(result, `\n\n⚠️ You have repeated this exact action ${repeats} times recently. It is not working. Try a completely different approach — use get_page_html to inspect the page structure, try a different selector, or ${opts.stuckHint}.`);
      }

      toolResults.push(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);

      if (state.lastErrorTool === block.name) {
        state.consecutiveToolErrors++;
      } else {
        state.lastErrorTool = block.name;
        state.consecutiveToolErrors = 1;
      }

      console.error(`[${extra.logTag}] Tool ${block.name} error (${state.consecutiveToolErrors}/3):`, msg);

      if (state.consecutiveToolErrors >= 3) {
        state.disabledTools.add(block.name);
        console.error(`[${extra.logTag}] Disabling tool "${block.name}" after 3 consecutive failures`);
        toolResults.push({
          type: "tool_result",
          toolCallId: block.id,
          name: block.name,
          content: `Tool "${block.name}" has failed 3 times consecutively and has been disabled. Last error: ${msg}. Use a different approach.`,
          isError: true,
        });
      } else {
        toolResults.push({ type: "tool_result", toolCallId: block.id, name: block.name, content: `Error: ${msg}`, isError: true });
      }
    }
  }

  return { toolResults, isDone };
}
