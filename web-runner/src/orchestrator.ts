import { LocalBrowser } from "./browser/local";
import { journeyVersions } from "./agent/journey/index";
import { exploreVersions } from "./agent/explore/index";
import { resolveAgent } from "../../shared/agent-versions";
import { sendCallback, sendSuggestionsCallback } from "./callback";
import { chat } from "./agent/llm/index";
import { sessions, listActiveSessions } from "./session";
import { RUN_TIMEOUT_MS } from "./config";
import { DEVICE_INFO } from "./constants";
import { SessionStatus, type WebSession, type StepResult, type BrowserDriver } from "./types";
import { computeRunCost, enforceCostLimit, CostLimitExceededError } from "./cost";

/**
 * Run the journey agent: execute steps sequentially, state carries forward.
 */
async function runJourney(driver: BrowserDriver, session: WebSession): Promise<void> {
  session.status = SessionStatus.Testing;
  const steps = session.journeySteps ?? [];
  const labels = session.journeyStepLabels ?? steps;
  const allResults: StepResult[] = [];

  for (let i = 0; i < steps.length; i++) {
    const instruction = steps[i];
    const label = labels[i] ?? instruction;

    if (session.runId) {
      await sendCallback({
        runId: session.runId,
        status: "running",
        statusDetail: `Step ${i + 1}/${steps.length}: ${label}`,
        results: allResults.length > 0 ? allResults : undefined,
        deviceInfo: DEVICE_INFO,
      });
    }

    console.log(`[${session.logTag}] step ${i + 1}/${steps.length}: ${label}`);

    const runExplore = resolveAgent("explore", exploreVersions, session.agentVersions);
    const runJourney = resolveAgent("journey", journeyVersions, session.agentVersions);
    const result = session.explore
      ? await runExplore(driver, session, instruction, i)
      : await runJourney(driver, session, instruction, i);
    // Use the unresolved label for the step name in results so we don't leak secrets
    result.step = label;
    allResults.push(result);

    const passed = allResults.filter((r) => r.status === "pass").length;
    console.log(`[${session.logTag}] step "${label}" ${result.status} — ${passed}/${allResults.length} passed so far`);

    // Persist partial results before cost check so they survive CostLimitExceededError
    session.results = allResults;

    // Enforce per-run cost cap after each step
    enforceCostLimit(allResults);

    // If the previous step failed but this one passed, the verifier was likely
    // wrong — flip the previous step to pass.
    const prev = allResults.length >= 2 ? allResults[allResults.length - 2] : undefined;
    if (prev?.status === "fail" && result.status === "pass") {
      console.log(`[${session.logTag}] step ${i} passed after step ${i - 1} failed — flipping previous to pass`);
      prev.status = "pass";
      prev.reason = `${prev.reason} (retroactively passed: next step succeeded)`;
    }

    // Two consecutive failures — bail and skip the rest
    if (result.status === "fail" && prev?.status === "fail") {
      for (let j = i + 1; j < steps.length; j++) {
        allResults.push({
          step: labels[j] ?? steps[j],
          status: "skip",
          screenshot: "",
          attempts: 0,
          reason: "Skipped: two consecutive steps failed",
        });
      }
      break;
    }

  }

  session.results = allResults;

  const passed = allResults.filter((r) => r.status === "pass").length;
  const exploreResult = session.explore ? allResults.find((r) => r.exploreOutcome) : undefined;
  const hasFails = exploreResult
    ? exploreResult.exploreOutcome !== "accomplished"
    : allResults.some((r) => r.status === "fail");
  session.status = hasFails ? SessionStatus.Failed : SessionStatus.Passed;

  const statusDetail = exploreResult
    ? exploreResult.exploreOutcome === "accomplished"
      ? `Explore accomplished goal${exploreResult.reason ? `: ${exploreResult.reason}` : ""}`
      : `Explore ${exploreResult.exploreOutcome}${exploreResult.reason ? `: ${exploreResult.reason}` : ""}`
    : `${passed}/${allResults.length} steps passed`;
  if (session.runId) {
    await sendCallback({
      runId: session.runId,
      status: session.status,
      statusDetail,
      results: session.results,
      deviceInfo: DEVICE_INFO,
      cost: computeRunCost(allResults),
    });
  }

  console.log(`[${session.logTag}] finished: ${session.status} (${passed}/${allResults.length} passed)`);
}

/**
 * Provision a local browser driver.
 * Returns the driver and a teardown function.
 */
async function provisionDriver(session: WebSession): Promise<{ driver: BrowserDriver; teardown: () => Promise<void> }> {
  console.log(`[${session.logTag}] launching local browser for ${session.url}`);

  if (session.runId) {
    await sendCallback({
      runId: session.runId,
      status: "running",
      statusDetail: "Launching browser...",
      deviceInfo: DEVICE_INFO,
    });
  }

  const localBrowser = await LocalBrowser.create(session.url, {
    headless: true,
  });

  try {
    session.screencastHost = await localBrowser.startScreencast();
    console.log(`[${session.logTag}] screencast available at ${session.screencastHost}`);
  } catch (err) {
    await localBrowser.terminate().catch(() => {});
    throw err;
  }

  session._cleanup = () => localBrowser.terminate();
  console.log(`[${session.logTag}] ready (local browser)`);
  return { driver: localBrowser, teardown: () => localBrowser.terminate() };
}

/**
 * Given a flat list of steps and available skills, use an LLM to identify
 * contiguous subsequences that match a skill and replace them with { skillId } refs.
 */
export async function collapseSkillSequences(
  steps: string[],
  skills: { id: string; name: string; steps: string[] }[],
): Promise<(string | { skillId: string })[]> {
  if (skills.length === 0 || steps.length === 0) return steps;

  const skillList = skills.map((s, i) => `${i + 1}. "${s.name}": ${s.steps.map((st) => `"${st}"`).join(", ")}`).join("\n");
  const stepList = steps.map((s, i) => `${i + 1}. ${s}`).join("\n");

  const response = await chat({
    maxTokens: 1024,
    system: `You identify which steps in a sequence correspond to a pre-defined skill. A skill matches when a contiguous run of steps performs the same actions as the skill's steps, even if worded differently or combined. Respond with ONLY a JSON array of objects, one per skill match found: [{"skillIndex": <1-based skill number>, "startStep": <1-based first step>, "endStep": <1-based last step>}]. If no skills match, respond with [].`,
    tools: [],
    messages: [{
      role: "user",
      content: [{
        type: "text",
        text: `Skills:\n${skillList}\n\nSteps:\n${stepList}`,
      }],
    }],
  });

  const answer = response.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();

  // Parse matches from LLM response
  let matches: { skillIndex: number; startStep: number; endStep: number }[];
  try {
    // Strip markdown fences if present
    const cleaned = answer.replace(/```(?:json)?\s*/g, "").replace(/```\s*/g, "").trim();
    matches = JSON.parse(cleaned);
    if (!Array.isArray(matches)) return steps;
  } catch {
    return steps;
  }

  // Validate and sort matches by startStep
  const valid = matches
    .filter((m) => m.skillIndex >= 1 && m.skillIndex <= skills.length
      && m.startStep >= 1 && m.endStep >= m.startStep && m.endStep <= steps.length)
    .sort((a, b) => a.startStep - b.startStep);

  // Build result, skipping overlapping matches
  const result: (string | { skillId: string })[] = [];
  let i = 0;

  for (const match of valid) {
    const start = match.startStep - 1; // convert to 0-based
    const end = match.endStep; // exclusive end (endStep is 1-based inclusive → 0-based exclusive)

    if (start < i) continue; // overlaps with previous match, skip

    // Add any unmatched steps before this match
    for (; i < start; i++) {
      result.push(steps[i]);
    }

    result.push({ skillId: skills[match.skillIndex - 1].id });
    i = end;
  }

  // Add remaining steps after last match
  for (; i < steps.length; i++) {
    result.push(steps[i]);
  }

  return result;
}

/**
 * Use an LLM to clean up agent-suggested refinements.
 * Receives the original journey steps and the flattened refined steps side by side,
 * then constructs the best final journey — removing steps with code/selectors and
 * dropping trivial rewordings.
 */
export async function cleanRefinements(
  originalSteps: string[],
  refinedSteps: string[],
  logTag: string,
): Promise<string[]> {
  const originalList = originalSteps.map((s, i) => `${i + 1}. ${s}`).join("\n");
  const refinedList = refinedSteps.map((s, i) => `${i + 1}. ${s}`).join("\n");

  const response = await chat({
    maxTokens: 2048,
    system: `You are a QA editor that reviews test journey steps. You will receive an original journey and an agent-refined version side by side. Your job is to construct the best final journey by picking, merging, or rewriting steps from either list.

Rules for the final journey:
- Every step must be plain English describing a user-visible action. Remove any step that contains CSS selectors, XPaths, DOM attributes, data-testid references, HTML tags, or code.
- Do not keep a refined step if it just rewords the original without adding meaningful specificity. A refinement is only valuable if it clarifies something that was genuinely ambiguous or adds important detail (e.g. which specific menu item to click, what value to enter).
- Each step should be a single action at human granularity: one click, one field fill, one navigation, or one assertion.
- Preserve the logical order of the journey.

Respond with ONLY a JSON array of strings — the final journey steps.`,
    tools: [],
    messages: [{
      role: "user",
      content: [{
        type: "text",
        text: `Original journey:\n${originalList}\n\nAgent-refined journey:\n${refinedList}`,
      }],
    }],
  });

  const answer = response.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();

  try {
    const cleaned = answer.replace(/```(?:json)?\s*/g, "").replace(/```\s*/g, "").trim();
    const result = JSON.parse(cleaned);
    if (!Array.isArray(result) || result.length === 0 || !result.every((s: unknown) => typeof s === "string")) {
      console.log(`[${logTag}] refinement cleanup returned invalid result, using raw refinements`);
      return refinedSteps;
    }
    return result;
  } catch {
    console.log(`[${logTag}] refinement cleanup parse error, using raw refinements`);
    return refinedSteps;
  }
}

/**
 * Collect agent-suggested step refinements and send them to the API.
 * Only sends a suggestion if at least one step was refined by the agent.
 * A single vague step can expand into multiple specific steps (1:many).
 */
export async function collectAndSendRefinements(session: WebSession): Promise<void> {
  const steps = session.journeySteps ?? [];
  const labels = session.journeyStepLabels ?? steps;
  const results = session.results ?? [];

  const hasAnyRefinement = results.some((r) => r.refinedSteps);
  if (!hasAnyRefinement && !session.explore) {
    console.log(`[${session.logTag}] no step refinements from agent`);
    return;
  }

  // Flatten: for each step, use refinedSteps (which may be multiple) or the original label.
  // Use labels (unresolved) so we don't leak variable values (passwords etc.) into suggestions.
  const flatSteps: string[] = [];
  for (let i = 0; i < steps.length; i++) {
    const result = results[i];
    if (result?.refinedSteps) {
      // Guard: if the model returns a string instead of an array, wrap it
      const refined = Array.isArray(result.refinedSteps)
        ? result.refinedSteps
        : [result.refinedSteps as unknown as string];
      flatSteps.push(...refined);
    } else {
      flatSteps.push(labels[i] ?? steps[i]);
    }
  }

  // Clean up refinements with LLM (skip for explore runs — refinements are the primary output)
  let cleanedSteps = flatSteps;
  if (!session.explore) {
    const arraysEqual = labels.length === flatSteps.length && labels.every((l, i) => l === flatSteps[i]);
    if (!arraysEqual) {
      console.log(`[${session.logTag}] cleaning refinements with LLM...`);
      cleanedSteps = await cleanRefinements(labels, flatSteps, session.logTag);
      // If cleanup produced the same list as the originals, no meaningful refinement — skip
      const matchesOriginal = labels.length === cleanedSteps.length && labels.every((l, i) => l === cleanedSteps[i]);
      if (matchesOriginal) {
        console.log(`[${session.logTag}] refinements cleaned away entirely, skipping suggestion`);
        return;
      }
    }
  }

  // For explore runs with skills, collapse step sequences that match a skill into { skillId } refs
  const suggestedSteps = session.explore && session.skills?.length
    ? await collapseSkillSequences(flatSteps, session.skills)
    : cleanedSteps;

  const refined = results.filter((r) => r.refinedSteps).length;
  console.log(`[${session.logTag}] ${refined}/${steps.length} steps refined by agent → ${suggestedSteps.length} total`);

  // Detect explore failure from the normalized explore outcome on step results.
  const exploreFailed = session.explore
    ? results.some((r) => r.exploreOutcome !== undefined && r.exploreOutcome !== "accomplished")
    : undefined;
  const failureDetail = exploreFailed
    ? (() => {
        const failed = results.find((r) => r.exploreOutcome !== undefined && r.exploreOutcome !== "accomplished");
        if (!failed) return undefined;
        const gap = failed.missingTransition
          ? `${failed.missingTransition.fromStep} -> ${failed.missingTransition.toGoal}: ${failed.missingTransition.whyItFailed}`
          : undefined;
        return [failed.reason, gap].filter(Boolean).join(" | ");
      })()
    : undefined;

  if (exploreFailed) {
    console.log(`[${session.logTag}] explore agent failed to accomplish goal: ${failureDetail}`);
  }

  await sendSuggestionsCallback({
    runId: session.runId!,
    suggestedSteps,
    ...(exploreFailed !== undefined && { exploreFailed }),
    ...(failureDetail && { failureDetail }),
  });
}

class RunTimeoutError extends Error {
  constructor() {
    super(`Run exceeded maximum duration of ${RUN_TIMEOUT_MS / 60_000} minutes`);
    this.name = "RunTimeoutError";
  }
}

export async function launchInBackground(session: WebSession): Promise<void> {
  let teardown: (() => Promise<void>) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RunTimeoutError()), RUN_TIMEOUT_MS);
    });

    await Promise.race([timeout, (async () => {
      const { driver, teardown: td } = await provisionDriver(session);
      teardown = td;

      session.status = SessionStatus.Ready;

      await runJourney(driver, session);

      // Fire step refinement as non-blocking after results are sent.
      const shouldSendRefinements = session.runId && session.results && session.journeySteps;
      if (shouldSendRefinements) {
        collectAndSendRefinements(session).catch((err) =>
          console.error(`[${session.logTag}] step refinement failed:`, err)
        );
      }
    })()]);
  } catch (err) {
    const isTimeout = err instanceof RunTimeoutError;
    const isCostLimit = err instanceof CostLimitExceededError;
    console.error(`[${session.logTag}] ${isTimeout ? "timeout" : isCostLimit ? "cost limit exceeded" : "error"}:`, err);
    session.status = isTimeout ? SessionStatus.Timeout : SessionStatus.Error;
    session.error = err instanceof Error ? err.message : String(err);

    if (session.runId) {
      await sendCallback({
        runId: session.runId,
        status: isTimeout ? "timeout" : isCostLimit ? "failed" : "error",
        statusDetail: session.error,
        results: session.results,
        deviceInfo: DEVICE_INFO,
        cost: isCostLimit
          ? (err as CostLimitExceededError).costUsd
          : session.results ? computeRunCost(session.results) : undefined,
      }).catch((cbErr) => {
        console.error(`[${session.logTag}] CRITICAL: error callback failed to send — run ${session.runId} will be stuck until reaper catches it:`, cbErr);
      });
    }
  } finally {
    if (timer) clearTimeout(timer);

    if (teardown) {
      await teardown();
    }

    sessions.delete(session.id);
  }
}

/** How long to wait for active sessions to finish before force-killing.
 *  Set this just under your host's graceful-shutdown window. */
const DRAIN_TIMEOUT_MS = Number(process.env.DRAIN_TIMEOUT_MS ?? 19 * 60 * 1000);
const DRAIN_POLL_MS = 5_000;

/**
 * Wait for active sessions to finish, then exit.
 * Sessions that don't finish within the drain timeout get error callbacks.
 * Called on SIGTERM/SIGINT.
 */
export async function drainActiveSessions(reason: string): Promise<void> {
  const initial = listActiveSessions();
  if (initial.length === 0) return;

  console.log(`[drain] ${initial.length} active session(s), waiting up to ${DRAIN_TIMEOUT_MS / 1000}s...`);

  const deadline = Date.now() + DRAIN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const active = listActiveSessions();
    if (active.length === 0) break;
    await new Promise((r) => setTimeout(r, DRAIN_POLL_MS));
  }

  // Timeout — error the remaining sessions
  const remaining = listActiveSessions();
  const finished = initial.length - remaining.length;

  if (remaining.length === 0) {
    console.log(`[drain] Done: ${finished}/${initial.length} sessions finished`);
    return;
  }

  console.log(`[drain] Done: ${finished}/${initial.length} finished, ${remaining.length} errored (timeout)`);
  await Promise.allSettled(
    remaining.map(async (session) => {
      session.status = SessionStatus.Error;
      session.error = `Drain timeout (${reason})`;

      if (session.runId) {
        await sendCallback({
          runId: session.runId,
          status: "error",
          statusDetail: `Drain timeout (${reason})`,
          results: session.results,
          deviceInfo: DEVICE_INFO,
        });
      }
    }),
  );
}
