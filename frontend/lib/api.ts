const BASE = process.env.NEXT_PUBLIC_API_URL ?? "";

async function request<T>(
  path: string,
  options?: RequestInit
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    const parts = [body.error ?? `Request failed: ${res.status}`, body.detail].filter(Boolean);
    const err = new Error(parts.join(" — ")) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return res.json() as Promise<T>;
}

/** True if `err` was thrown by `request()` and has the given HTTP status. */
export function isApiError(err: unknown, status?: number): boolean {
  if (!(err instanceof Error)) return false;
  const errStatus = (err as Error & { status?: unknown }).status;
  if (typeof errStatus !== "number") return false;
  if (status === undefined) return true;
  return errStatus === status;
}

// Types matching Drizzle camelCase output
export interface ApiApp {
  id: string;
  name: string;
  icon: string | null;
  url: string | null;
  createdAt: string;
}

export interface ApiJourney {
  id: string;
  appId: string;
  name: string;
  type: "journey" | "skill";
  steps: unknown[];
  goal: string | null;
  retryCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ApiRun {
  id: string;
  appId: string;
  journeyId: string | null;
  journeyName?: string | null;
  status: string;
  logs: unknown[];
  sessionId: string | null;
  sessionManagerUrl: string | null;
  sessionStatus: string | null;
  osName: string | null;
  osVersion: string | null;
  deviceName: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  statusDetail: string | null;
  cost: string | null;
  triggerSource: string | null;
  shadow: boolean;
  agentVersions: Record<string, string> | null;
  attempt: number;
  createdAt: string;
}

export interface AdminSession {
  id: string;
  status: string;
  createdAt: number;
  error?: string;
  runner: string;
  url?: string;
}

export interface AdminRunnerHealth {
  type: string;
  label: string;
  status: string;
}

export interface AdminDailyCost {
  date: string;
  totalCost: number;
}

// Shadow-vs-prod agent version comparison.
export interface PairedMetric {
  n: number;
  prodMedian: number | null;
  shadowMedian: number | null;
  medianDelta: number | null;
  iqrDelta: [number | null, number | null];
  wilcoxon: { W: number | null; z: number | null; p: number | null } | null;
}

export interface ShadowComparisonResponse {
  agent: string;
  sinceDays: number;
  prodVersion: string | null;
  shadowVersion: string | null;
  pairs: {
    total: number;
    ambiguous: number;
    orphanedShadows: number;
    unpairedProd: number;
  };
  correctness: {
    matrix: {
      bothPass: number;
      bothFail: number;
      prodPassShadowFail: number;
      prodFailShadowPass: number;
    };
    prodPassRate: { value: number | null; low: number | null; high: number | null };
    shadowPassRate: { value: number | null; low: number | null; high: number | null };
    mcnemar: { chi2: number | null; p: number | null; method: "exact" | "chi2" };
    regressionRisk: number;
    upgradeValue: number;
  };
  efficiency: {
    duration: PairedMetric;
    stepCount: PairedMetric;
    tokensTotal: PairedMetric;
  };
}

export interface ShadowDisagreementStep {
  step: string;
  status: "pass" | "fail";
  reason?: string;
}

export interface ShadowDisagreementRunSide {
  id: string;
  status: string;
  durationMs: number | null;
  steps: number;
  tokens: number;
  version: string | null;
  stepList: ShadowDisagreementStep[];
  failingStep: { index: number; step: string; reason: string | null } | null;
}

export interface ShadowDisagreementPair {
  createdAt: string;
  journeyId: string;
  journeyName: string | null;
  appId: string;
  appName: string | null;
  triggerSource: string | null;
  divergenceIndex: number | null;
  prod: ShadowDisagreementRunSide;
  shadow: ShadowDisagreementRunSide;
}

export interface ShadowDisagreementsResponse {
  bucket: "regression" | "upgrade";
  pairs: ShadowDisagreementPair[];
}

export interface ApiSuite {
  id: string;
  appId: string;
  name: string;
  schedule: string | null;
  lastScheduledAt: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  journeyIds: string[];
}

export interface ApiVariable {
  id: string;
  appId: string;
  name: string;
  value: string;
  isSecret: boolean;
  createdAt: string;
}

export const api = {
  // Apps
  getApps: () => request<ApiApp[]>("/api/apps"),
  createApp: (data: {
    name: string;
    icon?: string;
    url?: string;
  }) =>
    request<ApiApp>("/api/apps", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateApp: (id: string, data: {
    name?: string;
    icon?: string;
    url?: string | null;
  }) =>
    request<ApiApp>(`/api/apps/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteApp: (id: string) =>
    request<{ ok: boolean }>(`/api/apps/${id}`, { method: "DELETE" }),

  // Variables
  getVariables: (appId: string) =>
    request<ApiVariable[]>(`/api/apps/${appId}/variables`),
  createVariable: (appId: string, data: { name: string; value: string; isSecret?: boolean }) =>
    request<ApiVariable>(`/api/apps/${appId}/variables`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateVariable: (appId: string, varId: string, data: { value: string; name?: string }) =>
    request<ApiVariable>(`/api/apps/${appId}/variables/${varId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteVariable: (appId: string, varId: string) =>
    request<{ ok: boolean }>(`/api/apps/${appId}/variables/${varId}`, { method: "DELETE" }),

  // Journeys (test flows)
  getJourneys: (appId: string) =>
    request<ApiJourney[]>(`/api/journeys?appId=${appId}&type=journey`),
  getSkills: (appId: string) =>
    request<ApiJourney[]>(`/api/journeys?appId=${appId}&type=skill`),
  createJourney: (data: { appId: string; name: string; type?: "journey" | "skill"; steps?: unknown[]; retryCount?: number; goal?: string }) =>
    request<ApiJourney>("/api/journeys", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateJourney: (id: string, data: { name?: string; steps?: unknown[]; retryCount?: number; goal?: string }) =>
    request<ApiJourney>(`/api/journeys/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteJourney: (id: string) =>
    request<{ ok: boolean }>(`/api/journeys/${id}`, { method: "DELETE" }),

  // Suggestions
  getSuggestionCounts: (appId: string) =>
    request<Record<string, number>>(`/api/journeys/suggestion-counts?appId=${appId}`),
  getSuggestion: (journeyId: string) =>
    request<import("./types").JourneySuggestion | null>(`/api/journeys/${journeyId}/suggestions`),
  applySuggestion: (journeyId: string, suggestionId: string, steps: string[]) =>
    request<ApiJourney>(`/api/journeys/${journeyId}/suggestions/${suggestionId}/apply`, {
      method: "POST",
      body: JSON.stringify({ steps }),
    }),
  dismissSuggestion: (journeyId: string, suggestionId: string) =>
    request<{ ok: boolean }>(`/api/journeys/${journeyId}/suggestions/${suggestionId}/dismiss`, {
      method: "POST",
    }),

  // Suites
  getSuites: (appId: string) =>
    request<ApiSuite[]>(`/api/suites?appId=${appId}`),
  createSuite: (data: { appId: string; name: string }) =>
    request<ApiSuite>("/api/suites", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateSuite: (id: string, data: { name?: string; schedule?: string | null }) =>
    request<ApiSuite>(`/api/suites/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteSuite: (id: string) =>
    request<{ ok: boolean }>(`/api/suites/${id}`, { method: "DELETE" }),
  addSuiteJourneys: (id: string, journeyIds: string[]) =>
    request<{ ok: boolean }>(`/api/suites/${id}/journeys/add`, {
      method: "POST",
      body: JSON.stringify({ journeyIds }),
    }),
  removeSuiteJourneys: (id: string, journeyIds: string[]) =>
    request<{ ok: boolean }>(`/api/suites/${id}/journeys/remove`, {
      method: "POST",
      body: JSON.stringify({ journeyIds }),
    }),

  // Runs
  getRuns: (appId: string) => request<ApiRun[]>(`/api/runs?appId=${appId}`),
  getActiveRuns: (appId: string) => request<ApiRun[]>(`/api/runs/active?appId=${appId}`),
  getRun: (id: string) => request<ApiRun>(`/api/runs/${id}`),
  createRun: (data: { journeyId: string; explore?: boolean }) =>
    request<ApiRun>("/api/runs", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  createShadowRun: (data: { journeyId: string; agentVersions: Record<string, string>; count?: number }) =>
    request<ApiRun[]>("/api/runs", {
      method: "POST",
      body: JSON.stringify({ ...data, shadow: true }),
    }),
  stopRun: (id: string) =>
    request<ApiRun | { deleted: true }>(`/api/runs/${id}/stop`, { method: "POST" }),
  deleteRun: (id: string) =>
    request<{ ok: boolean }>(`/api/runs/${id}`, { method: "DELETE" }),

  // System status
  getSystemStatus: () => request<{ sessionManager: "up" | "down" }>("/api/status"),

  // Admin
  getAdminSessions: () => request<AdminSession[]>("/api/admin/sessions"),
  deleteAdminSession: (id: string) =>
    request<{ status: string }>(
      `/api/admin/sessions/${id}`,
      { method: "DELETE" },
    ),
  getAdminHealth: () => request<{ runners: AdminRunnerHealth[] }>("/api/admin/health"),
  getAdminDailyCosts: () => request<AdminDailyCost[]>("/api/admin/daily-costs"),
  getAdminShadowComparison: (opts?: { agent?: string; sinceDays?: number }) => {
    const params = new URLSearchParams();
    if (opts?.agent) params.set("agent", opts.agent);
    if (opts?.sinceDays) params.set("sinceDays", String(opts.sinceDays));
    const qs = params.toString();
    return request<ShadowComparisonResponse>(
      `/api/admin/shadow-comparison${qs ? `?${qs}` : ""}`,
    );
  },
  getAdminShadowDisagreements: (opts: {
    agent?: string;
    sinceDays?: number;
    bucket: "regression" | "upgrade";
    limit?: number;
  }) => {
    const params = new URLSearchParams();
    if (opts.agent) params.set("agent", opts.agent);
    if (opts.sinceDays) params.set("sinceDays", String(opts.sinceDays));
    params.set("bucket", opts.bucket);
    if (opts.limit) params.set("limit", String(opts.limit));
    return request<ShadowDisagreementsResponse>(
      `/api/admin/shadow-comparison/disagreements?${params.toString()}`,
    );
  },

  // Deeplinks
  resolveDeepLink: (kind: "run" | "journey" | "skill", id: string) =>
    request<{ appId: string; kind: string; id: string }>(
      `/api/deeplinks/resolve?kind=${kind}&id=${encodeURIComponent(id)}`,
    ),
};
