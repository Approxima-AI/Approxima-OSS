export type JourneyStep = string | { skillId: string };

export interface JourneyInfo {
  id: string;
  app_id: string;
  name: string;
  type: "journey" | "skill";
  steps: JourneyStep[];
  goal?: string | null;

  retry_count: number;
  created_at: string;
  updated_at: string;
}

import type { RunStatus } from "../../shared/run-status";
export type { RunStatus };

export interface StepLog {
  step: string;
  status: "pass" | "fail";
  attempts: number;
  reason?: string;
  screenshot?: string;
  tokens?: { input: number; output: number; cache_read?: number; cache_creation?: number };
}

export interface JourneyRunInfo {
  id: string;
  journey_id: string | null;
  journey_name?: string | null;
  status: RunStatus;
  logs: StepLog[];
  session_id?: string;
  session_manager_url?: string;
  session_status?: string;
  os_name?: string;
  os_version?: string;
  device_name?: string;
  started_at?: string;
  finished_at?: string;
  status_detail?: string;
  cost?: string;
  trigger_source?: string;
  shadow?: boolean;
  agent_versions?: Record<string, string>;
  attempt?: number;
  created_at: string;
}

export interface JourneySuggestion {
  id: string;
  journeyId: string;
  runId: string | null;
  suggestedSteps: string[];
  status: "pending" | "applied" | "dismissed";
  createdAt: string;
  resolvedAt: string | null;
}
