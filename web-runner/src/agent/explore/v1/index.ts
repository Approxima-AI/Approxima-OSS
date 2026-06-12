import type { BrowserDriver, ExploreCompletion, StepResult, TokenUsage, WebSession } from "../../../types";
import type { Message, TextBlock, ToolCallBlock, ToolSchema } from "../../llm/index";
import { chat } from "../../llm/index";
import { buildExploreSystemPrompt, buildExploreStepPrompt } from "./prompt";
import { BROWSER_TOOLS, buildToolMap, type ToolDef, type ToolExtra } from "../../tools";
import { dispatchTools, createDispatchState } from "../../dispatch";
import { uploadScreenshot } from "../../s3";
import { emitCaption } from "../../../captions";
import { makeRedactor } from "../../../redact";
import { exploreCompleteTool } from "./tools";

function stripMarkdown(text: string): string {
  return text
    .replace(/\*{1,3}/g, "")
    .replace(/#{1,6}\s?/g, "")
    .replace(/`{1,3}/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripOldImages(messages: Message[], keepCount = 2): Message[] {
  const userImageIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role !== "user") continue;
    if (msg.content.some((block) => block.type === "image")) {
      userImageIndices.push(i);
    }
  }

  const keepSet = new Set(userImageIndices.slice(-keepCount));

  return messages.map((msg, idx) => {
    if (msg.role !== "user" || keepSet.has(idx)) return msg;

    const filtered = msg.content.map((block) => {
      if (block.type === "image") {
        return { type: "text" as const, text: "[previous screenshot omitted]" };
      }
      if (block.type === "tool_result" && Array.isArray(block.content)) {
        const filteredContent = block.content.map((b) =>
          b.type === "image" ? { type: "text" as const, text: "[previous screenshot omitted]" } : b,
        );
        return { ...block, content: filteredContent };
      }
      return block;
    });

    return { ...msg, content: filtered };
  });
}

function stripFailedAttempts(
  messages: Message[],
  stepStartIdx: number,
  attemptStartIdx: number,
): number {
  const successMessages = messages.slice(attemptStartIdx);
  const removed = attemptStartIdx - stepStartIdx;
  messages.length = stepStartIdx;
  messages.push(...successMessages);
  return removed;
}

const MAX_ATTEMPTS = 3;
const MAX_ACTIONS_EXPLORE = 90;

const EXPLORE_TOOLS: ToolDef[] = [...BROWSER_TOOLS, exploreCompleteTool];
const toolMap = buildToolMap(EXPLORE_TOOLS);
const TOOL_SCHEMAS: ToolSchema[] = EXPLORE_TOOLS.map((tool) => tool.schema);

interface ExploreContext {
  driver: BrowserDriver;
  messages: Message[];
  extra: ToolExtra;
  session: WebSession;
  stepTokens: TokenUsage;
}

async function executeExploreStep(ctx: ExploreContext, goal: string): Promise<void> {
  const { driver, messages, extra } = ctx;
  const firstBuf = await driver.takeScreenshot();
  let isFirstAction = true;
  let actionCount = 0;
  const dispatchState = createDispatchState();

  while (actionCount < MAX_ACTIONS_EXPLORE) {
    messages.push({
      role: "user",
      content: [
        ...(isFirstAction ? [{
          type: "image" as const,
          base64Data: firstBuf.toString("base64"),
          mediaType: "image/png",
        }] : []),
        { type: "text" as const, text: buildExploreStepPrompt(goal, isFirstAction) },
      ],
    });

    const sentMessages = stripOldImages(messages);
    const response = await chat({
      maxTokens: 4096,
      system: buildExploreSystemPrompt(ctx.session.skills),
      tools: TOOL_SCHEMAS,
      messages: sentMessages,
      cache: { systemPrompt: true, lastTool: true },
    });

    ctx.stepTokens.input += response.usage.input;
    ctx.stepTokens.output += response.usage.output;
    ctx.stepTokens.cache_read = (ctx.stepTokens.cache_read ?? 0) + (response.usage.cache_read ?? 0);
    ctx.stepTokens.cache_creation = (ctx.stepTokens.cache_creation ?? 0) + (response.usage.cache_creation ?? 0);
    messages.push({ role: "assistant", content: response.content, ...(response.metadata && { metadata: response.metadata }) });

    const toolBlocks = response.content.filter((b): b is ToolCallBlock => b.type === "tool_call");

    if (response.thinking) {
      emitCaption(ctx.session, { type: "thinking", text: stripMarkdown(response.thinking).substring(0, 500) });
    } else if (toolBlocks.length === 0) {
      const textContent = response.content
        .filter((b): b is TextBlock => b.type === "text")
        .map((b) => b.text)
        .join(" ");
      if (textContent) {
        emitCaption(ctx.session, { type: "thinking", text: stripMarkdown(textContent).substring(0, 500) });
      }
    }

    if (toolBlocks.length === 0) {
      console.log(`[${extra.logTag}] no tool calls (explore mode), nudging with screenshot`);
      const nudgeBuf = await driver.takeScreenshot();
      messages.push({
        role: "user",
        content: [
          { type: "image" as const, base64Data: nudgeBuf.toString("base64"), mediaType: "image/png" },
          { type: "text" as const, text: `You stopped without using a tool. You must keep exploring until you can call explore_complete. Here is the current screen. Either take the next meaningful action or, if you have reached the best frontier you can justify, call explore_complete for goal: "${goal}"` },
        ],
      });
      actionCount++;
      continue;
    }

    const { toolResults, isDone } = await dispatchTools(toolBlocks, toolMap, driver, extra, dispatchState, {
      silentTools: ["explore_complete"],
      stuckHint: "call explore_complete once you've reached the best frontier you can justify",
      emitCaption: (text) => emitCaption(ctx.session, { type: "tool", text }),
    });

    const NON_ACTION_TOOLS = new Set(["screenshot", "explore_complete", "get_page_html", "get_page_url"]);
    for (const block of toolBlocks) {
      if (!NON_ACTION_TOOLS.has(block.name)) actionCount++;
    }

    messages.push({ role: "user", content: toolResults });
    isFirstAction = false;

    if (isDone) break;
    if (actionCount >= MAX_ACTIONS_EXPLORE) {
      console.log(`[${extra.logTag}] Hit max actions (${MAX_ACTIONS_EXPLORE}) for explore goal`);
      break;
    }
  }

  if (!extra.exploreCompletion) {
    console.log(`[${extra.logTag}] explore agent ended without explore_complete, requesting terminal summary`);
    const summaryBuf = await driver.takeScreenshot();
    messages.push({
      role: "user",
      content: [
        { type: "image" as const, base64Data: summaryBuf.toString("base64"), mediaType: "image/png" },
        { type: "text" as const, text: `You have finished exploring but did not provide a terminal result. You MUST now call explore_complete. Include refined_steps listing the best concrete path you found, choose outcome as accomplished, blocked, or plateaued, and explain why you either reached the goal or could not make the final jump.` },
      ],
    });

    const sentMessages = stripOldImages(messages);
    const response = await chat({
      maxTokens: 4096,
      system: buildExploreSystemPrompt(ctx.session.skills),
      tools: [exploreCompleteTool.schema],
      toolChoice: { type: "specific" as const, name: "explore_complete" },
      messages: sentMessages,
      cache: { systemPrompt: true, lastTool: true },
    });

    ctx.stepTokens.input += response.usage.input;
    ctx.stepTokens.output += response.usage.output;
    ctx.stepTokens.cache_read = (ctx.stepTokens.cache_read ?? 0) + (response.usage.cache_read ?? 0);
    ctx.stepTokens.cache_creation = (ctx.stepTokens.cache_creation ?? 0) + (response.usage.cache_creation ?? 0);
    messages.push({ role: "assistant", content: response.content, ...(response.metadata && { metadata: response.metadata }) });

    const toolBlocks = response.content.filter((b): b is ToolCallBlock => b.type === "tool_call");
    if (toolBlocks.length > 0) {
      const summaryDispatchState = createDispatchState();
      const summaryToolMap = buildToolMap([exploreCompleteTool]);
      const { toolResults } = await dispatchTools(toolBlocks, summaryToolMap, driver, extra, summaryDispatchState, {
        silentTools: ["explore_complete"],
        stuckHint: "call explore_complete",
      });
      messages.push({ role: "user", content: toolResults });
    }
  }
}

export async function runExplore(
  driver: BrowserDriver,
  session: WebSession,
  goal: string,
  stepIndex: number,
): Promise<StepResult> {
  if (!session._journeyMessages) {
    session._journeyMessages = [];
  }
  const messages = session._journeyMessages as Message[];
  const extra: ToolExtra = {
    runId: session.runId,
    logTag: session.logTag,
    lastScreenshotBuf: null,
    redact: makeRedactor(session.secretValues),
  };
  const ctx: ExploreContext = {
    driver,
    messages,
    extra,
    session,
    stepTokens: { input: 0, output: 0 },
  };

  let attempts = 0;
  let reason = "Explore agent did not produce a terminal result";
  let screenshotKey = "";
  let refinedSteps: string[] | undefined;
  let completion: ExploreCompletion | undefined;
  let passed = false;
  const stepStartIdx = messages.length;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    attempts = attempt;
    console.log(`[${extra.logTag}] Explore attempt ${attempt}/${MAX_ATTEMPTS}: "${goal}"`);
    const attemptStartIdx = messages.length;
    extra.refinedSteps = undefined;
    extra.exploreCompletion = undefined;
    await executeExploreStep(ctx, goal);

    if (extra.exploreCompletion) {
      completion = extra.exploreCompletion as ExploreCompletion;
      refinedSteps = completion.refinedSteps;
      reason = completion.reason;
      passed = completion.outcome === "accomplished";
    } else {
      completion = undefined;
      reason = "Explore agent did not produce a terminal result";
      passed = false;
    }

    try {
      const afterBuf = await driver.takeScreenshot();
      const key = `runs/${session.runId}/step-${stepIndex + 1}.png`;
      screenshotKey = await uploadScreenshot(key, afterBuf);
    } catch (err) {
      console.error(`[${extra.logTag}] Screenshot upload failed for step ${stepIndex + 1}:`, err);
    }

    if (passed) {
      console.log(`[${extra.logTag}] Explore PASSED: ${reason}`);
      emitCaption(session, { type: "step", text: `PASS: ${goal} — ${reason}` });
      if (attempt > 1) {
        const removed = stripFailedAttempts(messages, stepStartIdx, attemptStartIdx);
        console.log(`[${extra.logTag}] stripped ${removed} failed-attempt messages from history`);
      }
      break;
    }

    if (attempt < MAX_ATTEMPTS) {
      console.log(`[${extra.logTag}] Explore attempt failed: ${reason}, retrying...`);
      messages.push({
        role: "user",
        content: [{ type: "text", text: `Your previous exploration ended as: ${reason}\nTry a different approach if a credible one remains. If not, call explore_complete again with the best justified frontier.` }],
      });
    }
  }

  if (!passed) {
    console.log(`[${extra.logTag}] Explore FAILED: ${reason}`);
    emitCaption(session, { type: "step", text: `FAIL: ${goal} — ${reason}` });
  }

  return {
    step: goal,
    status: passed ? "pass" : "fail",
    screenshot: screenshotKey,
    attempts,
    reason,
    tokens: ctx.stepTokens,
    ...(refinedSteps && { refinedSteps }),
    ...(completion && {
      exploreOutcome: completion.outcome,
      ...(completion.missingTransition && { missingTransition: completion.missingTransition }),
    }),
  };
}
