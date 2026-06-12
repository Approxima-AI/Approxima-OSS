import { RunStatus, StepLog, JourneyInfo, JourneyRunInfo, JourneyStep } from "@/lib/types";
import { ApiJourney, ApiRun } from "@/lib/api";

export const statusConfig: Record<
  RunStatus,
  { label: string; color: string; iconName: "check" | "x" | "loader" | "clock" | "square" | "alert-triangle" | "list-ordered" }
> = {
  queued: {
    label: "Queued",
    color: "text-purple-400 bg-purple-400/5",
    iconName: "list-ordered",
  },
  passed: {
    label: "Passed",
    color: "text-green-400 bg-green-400/5",
    iconName: "check",
  },
  failed: {
    label: "Failed",
    color: "text-red-400 bg-red-400/5",
    iconName: "x",
  },
  running: {
    label: "Running",
    color: "text-blue-400 bg-blue-400/5",
    iconName: "loader",
  },
  pending: {
    label: "Pending",
    color: "text-yellow-400 bg-yellow-400/5",
    iconName: "clock",
  },
  stopped: {
    label: "Stopped",
    color: "text-zinc-400 bg-zinc-400/5",
    iconName: "square",
  },
  error: {
    label: "Error",
    color: "text-orange-400 bg-orange-400/5",
    iconName: "alert-triangle",
  },
  timeout: {
    label: "Timed Out",
    color: "text-orange-400 bg-orange-400/5",
    iconName: "clock",
  },
};

export function formatDuration(run: {
  started_at?: string;
  finished_at?: string;
  status: string;
}): string | null {
  if (!run.started_at) return null;
  const start = new Date(run.started_at).getTime();
  const end = run.finished_at
    ? new Date(run.finished_at).getTime()
    : (run.status === "running" || run.status === "pending")
      ? Date.now()
      : null;
  if (!end) return null;
  const ms = end - start;
  if (ms < 0) return null;
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remainSecs = secs % 60;
  if (mins < 60) return `${mins}m ${remainSecs}s`;
  const hours = Math.floor(mins / 60);
  const remainMins = mins % 60;
  return `${hours}h ${remainMins}m`;
}

export function sumTokens(logs: StepLog[]): { input: number; output: number } {
  let input = 0;
  let output = 0;
  for (const log of logs) {
    if (log.tokens) {
      input += log.tokens.input;
      output += log.tokens.output;
    }
  }
  return { input, output };
}

export function formatTokens(total: number): string {
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M`;
  if (total >= 1_000) return `${(total / 1_000).toFixed(1)}k`;
  return String(total);
}

export function mapApiJourney(j: ApiJourney): JourneyInfo {
  return {
    id: j.id,
    app_id: j.appId,
    name: j.name,
    type: j.type ?? "journey",
    steps: j.steps as JourneyStep[],
    goal: j.goal ?? null,
    retry_count: j.retryCount,
    created_at: j.createdAt,
    updated_at: j.updatedAt,
  };
}

export function mapApiRun(r: ApiRun): JourneyRunInfo {
  return {
    id: r.id,
    journey_id: r.journeyId ?? null,
    journey_name: r.journeyName ?? null,
    status: r.status as RunStatus,
    logs: r.logs as JourneyRunInfo["logs"],
    session_id: r.sessionId ?? undefined,
    session_manager_url: r.sessionManagerUrl ?? undefined,
    session_status: r.sessionStatus ?? undefined,
    os_name: r.osName ?? undefined,
    os_version: r.osVersion ?? undefined,
    device_name: r.deviceName ?? undefined,
    started_at: r.startedAt ?? undefined,
    finished_at: r.finishedAt ?? undefined,
    status_detail: r.statusDetail ?? undefined,
    cost: r.cost ?? undefined,
    trigger_source: r.triggerSource ?? undefined,
    shadow: r.shadow,
    agent_versions: r.agentVersions ?? undefined,
    attempt: r.attempt,
    created_at: r.createdAt,
  };
}

export function timeAgo(dateStr: string | number) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
