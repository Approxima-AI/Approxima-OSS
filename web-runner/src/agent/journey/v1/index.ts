import type { BrowserDriver, StepResult, TokenUsage, WebSession } from "../../../types";
import type { Message, TextBlock, ToolCallBlock, ToolSchema } from "../../llm/index";
import { chat } from "../../llm/index";
import { JOURNEY_SYSTEM_PROMPT, buildStepPrompt } from "./prompt";
import { BROWSER_TOOLS, buildToolMap, type ToolDef, type ToolExtra } from "../../tools";
import { dispatchTools, createDispatchState } from "../../dispatch";
import { uploadScreenshot } from "../../s3";
import { emitCaption } from "../../../captions";
import { makeRedactor } from "../../../redact";

function stripMarkdown(text: string): string {
  return text
    .replace(/\*{1,3}/g, "")
    .replace(/#{1,6}\s?/g, "")
    .replace(/`{1,3}/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}


const MAX_ATTEMPTS = 3;
const MAX_ACTIONS_PER_STEP = 15;

const stepCompleteTool: ToolDef = {
  schema: {
    name: "step_complete",
    description: "Call this when you believe the current step has been fully completed (or cannot be completed). You must provide a verdict indicating whether the step passed or failed, along with a reason. If the step instruction was vague and you had to figure out specifics, provide refined_steps — the sequence of specific steps that would replace this single step to make it unambiguous next time.",
    inputSchema: {
      type: "object" as const,
      properties: {
        verdict: {
          type: "string" as const,
          enum: ["pass", "fail"],
          description: "Whether the step was completed successfully. Examine the current page state critically before deciding.",
        },
        reason: {
          type: "string" as const,
          description: "Brief explanation of why the step passed or failed, based on what you observe on screen.",
        },
        refined_steps: {
          type: "array" as const,
          items: { type: "string" as const },
          description: "One or more specific step instructions that replace this vague step. Only provide when the original was vague and you had to discover what to do. Write as a human would describe the steps to another human — using only what's visible on screen.",
        },
      },
      required: ["verdict", "reason"],
    },
  },
  async handle(input, toolCall, _driver, extra) {
    const { verdict, reason, refined_steps: raw } = input as {
      verdict: "pass" | "fail";
      reason: string;
      refined_steps?: string | string[];
    };
    const refinement = typeof raw === "string" ? [raw] : raw;
    const steps = refinement?.length ? refinement : undefined;
    extra.refinedSteps = steps;
    extra.verdict = verdict;
    extra.verifyReason = reason;
    if (steps) {
      console.log(`[${extra.logTag}] step_complete verdict=${verdict} (refined into ${steps.length} steps): ${reason}`);
    } else {
      console.log(`[${extra.logTag}] step_complete verdict=${verdict}: ${reason}`);
    }
    return { isDone: true, result: { type: "tool_result" as const, toolCallId: toolCall.id, content: "Step marked complete." } };
  },
};

const JOURNEY_TOOLS: ToolDef[] = [...BROWSER_TOOLS, stepCompleteTool];
const toolMap = buildToolMap(JOURNEY_TOOLS);
const TOOL_SCHEMAS: ToolSchema[] = JOURNEY_TOOLS.map((tool) => tool.schema);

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

export function stripFailedAttempts(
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

interface StepContext {
  driver: BrowserDriver;
  messages: Message[];
  extra: ToolExtra;
  session: WebSession;
  stepTokens: TokenUsage;
}

interface ExecuteStepResult {
  beforeBuf: Buffer;
  verdict: "pass" | "fail";
  reason: string;
}

async function executeStep(ctx: StepContext, instruction: string): Promise<ExecuteStepResult> {
  const { driver, messages, extra } = ctx;
  const beforeBuf = await driver.takeScreenshot();

  let isFirstAction = true;
  let actionCount = 0;
  const dispatchState = createDispatchState();

  while (actionCount < MAX_ACTIONS_PER_STEP) {
    messages.push({
      role: "user",
      content: [
        ...(isFirstAction ? [{
          type: "image" as const,
          base64Data: beforeBuf.toString("base64"),
          mediaType: "image/png",
        }] : []),
        { type: "text" as const, text: buildStepPrompt(instruction, isFirstAction) },
      ],
    });

    const sentMessages = stripOldImages(messages);
    const response = await chat({
      maxTokens: 4096,
      system: JOURNEY_SYSTEM_PROMPT,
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
      console.log(`[${extra.logTag}] no tool calls, stop_reason=${response.stopReason}`);
      break;
    }

    const { toolResults, isDone } = await dispatchTools(toolBlocks, toolMap, driver, extra, dispatchState, {
      silentTools: ["step_complete"],
      stuckHint: "call step_complete with your pass/fail verdict if the step cannot be performed",
      emitCaption: (text) => emitCaption(ctx.session, { type: "tool", text }),
    });

    const NON_ACTION_TOOLS = new Set(["screenshot", "step_complete", "get_page_html", "get_page_url"]);
    for (const block of toolBlocks) {
      if (!NON_ACTION_TOOLS.has(block.name)) actionCount++;
    }

    messages.push({ role: "user", content: toolResults });
    isFirstAction = false;

    if (isDone) break;
    if (actionCount >= MAX_ACTIONS_PER_STEP) {
      console.log(`[${extra.logTag}] Hit max actions (${MAX_ACTIONS_PER_STEP}) for this step`);
      break;
    }
  }

  // Extract verdict from extra (set by stepCompleteTool handler)
  const verdict = (extra.verdict as "pass" | "fail") ?? "fail";
  const reason = (extra.verifyReason as string) ?? "Agent did not call step_complete with a verdict";

  return { beforeBuf, verdict, reason };
}

export async function runJourney(
  driver: BrowserDriver,
  session: WebSession,
  instruction: string,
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

  const stepCtx: StepContext = {
    driver, messages, extra, session,
    stepTokens: { input: 0, output: 0 },
  };

  let passed = false;
  let attempts = 0;
  let verifyReason: string | undefined;
  let screenshotKey = "";
  let refinedSteps: string[] | undefined;
  const stepStartIdx = messages.length;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    attempts = attempt;
    console.log(`[${extra.logTag}] Step ${stepIndex + 1} attempt ${attempt}/${MAX_ATTEMPTS}: "${extra.redact ? extra.redact(instruction) : instruction}"`);

    const attemptStartIdx = messages.length;
    extra.refinedSteps = undefined;
    extra.verdict = undefined;
    extra.verifyReason = undefined;

    const { verdict, reason } = await executeStep(stepCtx, instruction);
    if (extra.refinedSteps) refinedSteps = extra.refinedSteps as string[];

    try {
      const afterBuf = await driver.takeScreenshot();
      const key = `runs/${session.runId}/step-${stepIndex + 1}.png`;
      screenshotKey = await uploadScreenshot(key, afterBuf);
    } catch (err) {
      console.error(`[${extra.logTag}] Screenshot upload failed for step ${stepIndex + 1}:`, err);
    }

    if (verdict === "pass") {
      console.log(`[${extra.logTag}] Step ${stepIndex + 1} PASSED: ${reason}`);
      emitCaption(session, { type: "step", text: `PASS: ${instruction} — ${reason}` });
      passed = true;
      verifyReason = reason;

      if (attempt > 1) {
        const removed = stripFailedAttempts(messages, stepStartIdx, attemptStartIdx);
        console.log(`[${extra.logTag}] stripped ${removed} failed-attempt messages from history`);
      }

      break;
    }

    verifyReason = reason;
    if (attempt < MAX_ATTEMPTS) {
      console.log(`[${extra.logTag}] Step ${stepIndex + 1} self-verification failed: ${reason}, retrying...`);
      messages.push({
        role: "user",
        content: [{ type: "text", text: `Your verification found the step failed: ${reason}\nPlease retry this step with a different approach.` }],
      });
    }
  }

  if (!passed) {
    console.log(`[${extra.logTag}] Step ${stepIndex + 1} FAILED: ${verifyReason}`);
    emitCaption(session, { type: "step", text: `FAIL: ${instruction} — ${verifyReason}` });
  }

  return {
    step: instruction,
    status: passed ? "pass" : "fail",
    screenshot: screenshotKey,
    attempts,
    reason: verifyReason,
    tokens: stepCtx.stepTokens,
    ...(refinedSteps && { refinedSteps }),
  };
}
