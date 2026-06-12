import { TERMINAL_STATUSES } from "./constants";
import { SessionStatus, type WebSession } from "./types";
import type { AgentVersionOverrides } from "../../shared/agent-versions";

export const sessions = new Map<string, WebSession>();

/** Strip sensitive/internal fields before returning session data in API responses */
export function sanitizeSession(session: WebSession) {
  const { screencastHost, secretValues, ...safe } = session;
  return safe;
}

/** Parse incoming steps into a journey (sequential `string[]` user journey). */
export function parseSteps(steps: unknown[] | undefined): { journeySteps: string[] } | undefined {
  if (!Array.isArray(steps) || steps.length === 0) return undefined;
  if (typeof steps[0] !== "string") return undefined;
  return { journeySteps: steps as string[] };
}

/** List sessions that are still running (not in a terminal state) */
export function listActiveSessions(): WebSession[] {
  return [...sessions.values()].filter((s) => !TERMINAL_STATUSES.has(s.status));
}

export interface CreateSessionInput {
  runId?: string;
  steps?: unknown[];
  goal?: string;
  url?: string;
  explore?: boolean;
  skills?: { id: string; name: string; steps: string[] }[];
  stepLabels?: string[];
  secretValues?: string[];
  agentVersions?: AgentVersionOverrides;
}

/** Validate input, create a WebSession, store it, and return it. */
export function createSession(input: CreateSessionInput): { session: WebSession; error?: undefined } | { error: string; session?: undefined } {
  // Reject duplicate runIds — a second dispatch for the same run should not create a new session
  if (input.runId) {
    for (const existing of sessions.values()) {
      if (existing.runId === input.runId) {
        return { error: `duplicate runId: session ${existing.id} is already handling run ${input.runId}` };
      }
    }
  }

  const url = input.url;
  if (!url) {
    return { error: "url is required" };
  }

  const parsed = parseSteps(input.steps);
  if (!parsed) {
    return { error: "steps are required and must be a non-empty array of strings" };
  }

  const id = crypto.randomUUID();
  const tag = (input.runId ?? id).slice(0, 8);
  const session: WebSession = {
    id,
    logTag: tag,
    status: SessionStatus.Launching,
    createdAt: Date.now(),
    runId: input.runId,
    url,
    mode: "journey",
    journeySteps: parsed.journeySteps,
    journeyStepLabels: input.stepLabels,
    secretValues: input.secretValues,
    goal: input.goal,
    explore: input.explore,
    skills: input.skills,
    agentVersions: input.agentVersions,
  };

  sessions.set(id, session);

  console.log(`[${tag}] Created session ${id}`);
  console.log(`[${tag}]   agent:    ${input.explore ? "explore" : "journey"}`);
  console.log(`[${tag}]   url:      ${url}`);
  console.log(`[${tag}]   steps:    ${parsed.journeySteps.length} sequential steps`);

  return { session };
}

/** Stop a session and close its local browser. */
export function stopSession(session: WebSession): void {
  session.status = SessionStatus.Stopped;
  console.log(`[${session.logTag}] Stopped ${session.id}`);

  if (session._cleanup) {
    session._cleanup().catch((err) =>
      console.error(`[${session.logTag}] Cleanup failed:`, err),
    );
  }
}
