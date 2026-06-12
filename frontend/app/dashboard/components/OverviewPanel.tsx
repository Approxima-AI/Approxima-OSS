"use client";

import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { api, ApiSuite } from "@/lib/api";

import { usePolling } from "@/lib/use-polling";
import { StatusBadge, SuggestionBadge } from "@/components/ui/status-badge";
import { Badge } from "@/components/ui/badge";
import { JourneyEditor } from "./JourneyEditor";
import { StatusStrip, DurationSparkline } from "./JourneyRunCharts";
import { InteractiveBrowser } from "./InteractiveBrowser";
import { RunPreview } from "./RunPreview";
import { useToast } from "@/components/ui/toast";
import { EmptyState } from "@/components/ui/empty-state";
import { PanelHeader } from "@/components/ui/panel-header";
import { DataTable, DataTableHeader, DataTableHead, DataTableBody, DataTableCell, RetriggerButton, AdminDeleteButton } from "@/components/ui/data-table";
import { Led, statusToLed, passRateToLed } from "@/components/ui/led";
import { TelemetryReadout, SectionLabel } from "@/components/ui/telemetry";
import { StatCard } from "@/components/ui/stat-card";
import { JourneyInfo, JourneyRunInfo, RunStatus } from "@/lib/types";
import { isActiveStatus } from "../../../../shared/run-status";
import {
  timeAgo,
  formatDuration,
  sumTokens,
  formatTokens,
  statusConfig,
  mapApiRun,
  mapApiJourney,
} from "@/lib/run-utils";
import {
  Route,
  Loader2,
  GitCommit,
  Plus,
  Play,
  Square,
  Trash2,
  Pencil,
  X,
  ChevronRight,
  ChevronDown,
  Check,
  Puzzle,
  Clock,
  RefreshCw,
  RotateCw,
  GitPullRequest,
  GitCommitHorizontal,
  Calendar,
  Settings2,
  FlaskConical,
} from "lucide-react";
import { AVAILABLE_VERSIONS } from "../../../../shared/agent-versions";

const triggerConfig: Record<string, { label: string; color: "blue" | "purple" | "amber" | "emerald" | "zinc" | "green" | "violet" | "cyan" }> = {
  dashboard: { label: "Manual", color: "zinc" },
  schedule: { label: "Schedule", color: "amber" },
  explore: { label: "Explore", color: "purple" },
};

/** Agent types relevant to each trigger source. */
const TRIGGER_AGENTS: Record<string, string[]> = {
  dashboard: ["journey"],
  schedule: ["journey"],
  explore: ["explore"],
};

/** Filter agent_versions to only the agents relevant for a run's trigger source. */
function relevantAgentVersions(run: { trigger_source?: string; agent_versions?: Record<string, string> }): string[] {
  if (!run.agent_versions) return [];
  const agents = run.trigger_source ? TRIGGER_AGENTS[run.trigger_source] : undefined;
  const entries = agents
    ? agents.filter((a) => a in run.agent_versions!).map((a) => `${a}:${run.agent_versions![a]}`)
    : Object.entries(run.agent_versions).map(([k, v]) => `${k}:${v}`);
  return entries;
}

function TriggerBadge({ source, shadow }: { source?: string | null; shadow?: boolean }) {
  if (!source) return <span className="text-xs text-muted-foreground/30">--</span>;
  const cfg = triggerConfig[source];
  const badge = cfg ? <Badge color={cfg.color}>{cfg.label}</Badge> : <Badge color="zinc">{source}</Badge>;
  if (!shadow) return badge;
  return <span className="flex items-center gap-1">{badge}<Badge color="cyan">Shadow</Badge></span>;
}

function useAsyncClick(onClick: (e: React.MouseEvent) => void | Promise<void>) {
  const [pending, setPending] = useState(false);
  const handleClick = useCallback(async (e: React.MouseEvent) => {
    if (pending) return;
    setPending(true);
    try { await onClick(e); } finally { setPending(false); }
  }, [onClick, pending]);
  return { pending, handleClick };
}

function RunButton({ onClick, disabled, title, label = "RUN" }: {
  onClick: (e: React.MouseEvent) => void | Promise<void>;
  disabled?: boolean;
  title?: string;
  label?: string;
}) {
  const { pending, handleClick } = useAsyncClick(onClick);
  return (
    <button
      onClick={(e) => { e.stopPropagation(); handleClick(e); }}
      disabled={disabled || pending}
      className="cmd-btn disabled:opacity-20 border-cyan-500/20 text-cyan-400/80 hover:bg-cyan-500/10 hover:border-cyan-500/40 hover:text-cyan-300"
      title={title}
    >
      {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
      {label}
    </button>
  );
}

function StopButton({ onClick, disabled, title = "Stop" }: {
  onClick: (e: React.MouseEvent) => void | Promise<void>;
  disabled?: boolean;
  title?: string;
}) {
  const { pending, handleClick } = useAsyncClick(onClick);
  return (
    <button
      onClick={(e) => { e.stopPropagation(); handleClick(e); }}
      disabled={disabled || pending}
      className="rounded-md p-1 text-red-400/50 hover:bg-red-400/10 hover:text-red-300 transition disabled:opacity-50"
      title={title}
    >
      {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Square className="h-3 w-3" />}
    </button>
  );
}

function ShadowRunButton({ journeyId, onRunsCreated }: {
  journeyId: string;
  onRunsCreated: (runs: JourneyRunInfo[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(AVAILABLE_VERSIONS.journey[0]);
  const [count, setCount] = useState(1);
  const [pending, setPending] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const { toast } = useToast();
  const btnRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  // Position the popover using fixed coords from the button's bounding rect
  useEffect(() => {
    if (!open || !btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    const popoverHeight = 190; // approximate height of the dropdown
    const spaceBelow = window.innerHeight - rect.bottom;
    // Show above button if not enough space below
    const top = spaceBelow < popoverHeight ? rect.top - popoverHeight - 4 : rect.bottom + 4;
    setPos({ top, left: rect.right - 208 }); // 208 = w-52 = 13rem
  }, [open]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        btnRef.current && !btnRef.current.contains(target) &&
        popoverRef.current && !popoverRef.current.contains(target)
      ) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  async function handleStart() {
    setPending(true);
    try {
      const created = await api.createShadowRun({ journeyId, agentVersions: { journey: version }, count });
      onRunsCreated(created.map(mapApiRun));
      setOpen(false);
      toast(`${created.length} shadow run${created.length > 1 ? "s" : ""} started (${version})`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to start shadow run", "error");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button
        ref={btnRef}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
        className="cmd-btn disabled:opacity-20 border-violet-500/20 text-violet-400/80 hover:bg-violet-500/10 hover:border-violet-500/40 hover:text-violet-300"
        title="Shadow run"
      >
        <FlaskConical className="h-3 w-3" />
      </button>
      {open && pos && (
        <div
          ref={popoverRef}
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          className="z-[9999] w-52 rounded-md border border-white/10 bg-zinc-900 p-3 shadow-lg"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="space-y-2">
            <label className="block text-xs text-muted-foreground">Version</label>
            <select
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              className="w-full rounded border border-white/10 bg-zinc-800 px-2 py-1 text-xs text-zinc-200"
            >
              {AVAILABLE_VERSIONS.journey.map((v) => (
                <option key={v} value={v}>{v}</option>
              ))}
            </select>
            <label className="block text-xs text-muted-foreground">Number of Runs</label>
            <input
              type="number"
              min={1}
              max={10}
              value={count}
              onChange={(e) => setCount(Math.min(10, Math.max(1, Number(e.target.value) || 1)))}
              className="w-full rounded border border-white/10 bg-zinc-800 px-2 py-1 text-xs text-zinc-200"
            />
            <button
              onClick={handleStart}
              disabled={pending}
              className="cmd-btn w-full justify-center border-violet-500/20 text-violet-400/80 hover:bg-violet-500/10 hover:border-violet-500/40 hover:text-violet-300"
            >
              {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <FlaskConical className="h-3 w-3" />}
              Start Shadow Run
            </button>
          </div>
        </div>
      )}
    </>
  );
}

interface OverviewPanelProps {
  appId: string;
  appUrl?: string | null;
  mounted: boolean;
  deepLinkedRunId?: string | null;
  deepLinkedJourneyId?: string | null;
  deepLinkedSkillId?: string | null;
  onDeepLinkConsumed?: () => void;
  systemStatus?: "up" | "down" | "loading";
  subTab?: "suites" | "journeys" | "skills";
  onNavigateToJourney?: (journeyId: string) => void;
  onNavigateToSkill?: (skillId: string) => void;
}

export function OverviewPanel({ appId, appUrl, mounted, deepLinkedRunId, deepLinkedJourneyId, deepLinkedSkillId, onDeepLinkConsumed, systemStatus, subTab = "suites", onNavigateToJourney, onNavigateToSkill }: OverviewPanelProps) {
  const { toast } = useToast();
  const isAdmin = true; // self-hosted: cost/token details always visible
  const [journeys, setJourneys] = useState<JourneyInfo[]>([]);
  const [skills, setSkills] = useState<JourneyInfo[]>([]);
  const [runs, setRuns] = useState<JourneyRunInfo[]>([]);
  const [suites, setSuites] = useState<ApiSuite[]>([]);
  // True once the initial parallel load resolves; deeplink effects need this so they
  // can distinguish "list still loading" from "list loaded but item missing".
  const [listsLoaded, setListsLoaded] = useState(false);

  const [overviewSuiteFilter, setOverviewSuiteFilter] = useState<string>("all");
  const [overviewJourneyFilter, setOverviewJourneyFilter] = useState<string>("all");
  const [overviewStatusFilter, setOverviewStatusFilter] = useState<string>("all");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [panelWidth, setPanelWidth] = useState(520);
  const isResizing = useRef(false);

  const onResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isResizing.current = true;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    const onMouseMove = (ev: MouseEvent) => {
      if (!isResizing.current) return;
      const newWidth = Math.max(360, Math.min(window.innerWidth * 0.8, window.innerWidth - ev.clientX));
      setPanelWidth(newWidth);
    };
    const onMouseUp = () => {
      isResizing.current = false;
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
    };
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  }, []);
  const [selectedJourneyId, setSelectedJourneyId] = useState<string | null>(null);

  const [expandedSuiteId, setExpandedSuiteId] = useState<string | null>(null);
  const [suitesListOpen, setSuitesListOpen] = useState(false);

  // Suite management state
  const [creatingTag, setCreatingTag] = useState(false);
  const [newSuiteName, setNewSuiteName] = useState("");
  const [editingSuiteId, setEditingSuiteId] = useState<string | null>(null);
  const [editingSuiteName, setEditingSuiteName] = useState("");
  const [addJourneyDropdownSuiteId, setAddJourneyDropdownSuiteId] = useState<string | null>(null);
  const [settingsOpenSuiteId, setSettingsOpenSuiteId] = useState<string | null>(null);
  const [scheduleOpenSuiteId, setScheduleOpenSuiteId] = useState<string | null>(null);
  const [cronInputValue, setCronInputValue] = useState("");
  const [cronCustomMode, setCronCustomMode] = useState(false);
  const [pendingSchedMode, setPendingSchedMode] = useState<"off" | "daily" | "weekly" | "custom">("off");
  const [pendingSchedHour, setPendingSchedHour] = useState("0");
  const [pendingWeeklyDay, setPendingWeeklyDay] = useState("1");
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [isNewSkill, setIsNewSkill] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordedStep, setRecordedStep] = useState<{ text: string; seq: number } | null>(null);
  const recordSeq = useRef(0);

  const [suggestionCounts, setSuggestionCounts] = useState<Record<string, number>>({});

  // Build a map of skillId → expanded string steps for quick lookup
  const skillStepMap = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const s of skills) {
      m.set(s.id, s.steps.filter((st): st is string => typeof st === "string"));
    }
    return m;
  }, [skills]);

  /** Expand a journey's steps, replacing { skillId } refs with actual skill steps */
  const expandSteps = useCallback((steps: JourneyInfo["steps"]): string[] => {
    const result: string[] = [];
    for (const step of steps) {
      if (typeof step === "string") {
        result.push(step);
      } else if (typeof step === "object" && step !== null && "skillId" in step) {
        const expanded = skillStepMap.get((step as { skillId: string }).skillId);
        if (expanded) result.push(...expanded);
      }
    }
    return result;
  }, [skillStepMap]);

  // Close dropdowns on outside click
  useEffect(() => {
    if (!addJourneyDropdownSuiteId) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (addJourneyDropdownSuiteId && !target.closest("[data-add-journey]")) setAddJourneyDropdownSuiteId(null);
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [addJourneyDropdownSuiteId]);

  // Load journeys + runs + suites
  useEffect(() => {
    setOverviewSuiteFilter("all");
    setSelectedRunId(null);
    setSelectedJourneyId(null);
    setCreatingTag(false);
    setListsLoaded(false);
    Promise.all([api.getJourneys(appId), api.getSkills(appId), api.getRuns(appId), api.getSuites(appId), api.getSuggestionCounts(appId)])
      .then(([jData, skData, rData, sData, counts]) => {
        setJourneys(jData.map(mapApiJourney));
        setSkills(skData.map(mapApiJourney));
        setRuns(rData.map(mapApiRun));
        setSuites(sData);
        setSuggestionCounts(counts);
        // Auto-expand all suites on first load
        setExpandedSuiteId(sData.length > 0 ? sData[0].id : null);
      })
      .catch((err) => console.error("[overview] failed to load:", err))
      .finally(() => setListsLoaded(true));
  }, [appId]);

  // Poll active runs
  const hasActiveRuns = useMemo(
    () => runs.some((r) => r.status === "queued" || r.status === "pending" || r.status === "running"),
    [runs]
  );

  const pollActiveRuns = useCallback(async () => {
    try {
      const activeRuns = await api.getActiveRuns(appId);
      const activeIds = new Set(activeRuns.map((a) => a.id));

      const vanishedIds: string[] = [];
      setRuns((prev) => {
        for (const r of prev) {
          if ((r.status === "queued" || r.status === "pending" || r.status === "running") && !activeIds.has(r.id)) {
            vanishedIds.push(r.id);
          }
        }
        return prev.map((r) => {
          const updated = activeRuns.find((a) => a.id === r.id);
          return updated ? mapApiRun(updated) : r;
        });
      });

      for (const id of vanishedIds) {
        try {
          const fresh = await api.getRun(id);
          setRuns((p) => p.map((r) => (r.id === fresh.id ? mapApiRun(fresh) : r)));
        } catch (err) {
          console.error("[overview] failed to refresh vanished run:", err);
        }
      }
    } catch (err) {
      console.error("[overview] poll active runs failed:", err);
    }
  }, [appId]);

  usePolling(pollActiveRuns, 15_000, hasActiveRuns);

  // Deep-link consumers. We wait for `listsLoaded` (not list.length > 0) so an empty
  // list still counts as "loaded but missing" — which it should, since the resolver
  // already proved the resource exists at link-resolution time.
  useEffect(() => {
    if (!deepLinkedRunId || !listsLoaded) return;
    const found = runs.find((r) => r.id === deepLinkedRunId);
    if (found) {
      setSelectedRunId(deepLinkedRunId);
      setSelectedJourneyId(null);
    } else {
      toast("Run is no longer available in this app", "warning");
    }
    onDeepLinkConsumed?.();
    const url = new URL(window.location.href);
    url.searchParams.delete("runId");
    window.history.replaceState(null, "", url.pathname + (url.search || ""));
  }, [deepLinkedRunId, listsLoaded, runs]);

  useEffect(() => {
    if (!deepLinkedJourneyId || !listsLoaded) return;
    const found = journeys.find((j) => j.id === deepLinkedJourneyId);
    if (found) {
      setSelectedJourneyId(deepLinkedJourneyId);
      setSelectedRunId(null);
    } else {
      toast("Journey is no longer available in this app", "warning");
    }
    onDeepLinkConsumed?.();
    const url = new URL(window.location.href);
    url.searchParams.delete("journeyId");
    window.history.replaceState(null, "", url.pathname + (url.search || ""));
  }, [deepLinkedJourneyId, listsLoaded, journeys]);

  useEffect(() => {
    if (!deepLinkedSkillId || !listsLoaded) return;
    const found = skills.find((s) => s.id === deepLinkedSkillId);
    if (found) {
      setSelectedSkillId(deepLinkedSkillId);
      setSelectedJourneyId(null);
      setSelectedRunId(null);
      setIsNewSkill(false);
    } else {
      toast("Skill is no longer available in this app", "warning");
    }
    onDeepLinkConsumed?.();
    const url = new URL(window.location.href);
    url.searchParams.delete("skillId");
    window.history.replaceState(null, "", url.pathname + (url.search || ""));
  }, [deepLinkedSkillId, listsLoaded, skills]);

  function updateUrl(params: { journeyId?: string | null; runId?: string | null; skillId?: string | null }) {
    const base = `/${subTab}`;
    const key = subTab === "journeys" ? "journeyId" : subTab === "skills" ? "skillId" : "runId";
    const value = subTab === "journeys" ? params.journeyId : subTab === "skills" ? params.skillId : params.runId;
    const url = value ? `${base}?${key}=${value}` : base;
    window.history.replaceState(null, "", url);
  }

  function closePanel() {
    setSelectedRunId(null);
    setSelectedJourneyId(null);
    setSelectedSkillId(null);
    setIsNewSkill(false);
    setRecording(false);
    updateUrl({});
  }

  function selectJourney(id: string | null) {
    const next = id === selectedJourneyId ? null : id;
    setSelectedJourneyId(next);
    if (id) setSelectedRunId(null);
    updateUrl({ journeyId: next });
  }

  function selectRun(id: string | null) {
    const next = id === selectedRunId ? null : id;
    setSelectedRunId(next);
    if (id) setSelectedJourneyId(null);
    updateUrl({ runId: next });
  }

  function selectSkill(id: string | null) {
    const next = id === selectedSkillId ? null : id;
    setSelectedSkillId(next);
    setIsNewSkill(false);
    if (id) { setSelectedJourneyId(null); setSelectedRunId(null); }
    updateUrl({ skillId: next });
  }

  async function handleRunJourney(journeyId: string) {
    try {
      const created = await api.createRun({ journeyId });
      setRuns((prev) => [mapApiRun(created), ...prev]);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to start run", "error");
    }
  }

  async function handleStopRun(runId: string) {
    try {
      const result = await api.stopRun(runId);
      if ("deleted" in result) {
        setRuns((prev) => prev.filter((r) => r.id !== runId));
        if (selectedRunId === runId) { setSelectedRunId(null); updateUrl({}); }
      } else {
        const mapped = mapApiRun(result);
        setRuns((prev) => prev.map((r) => (r.id === mapped.id ? mapped : r)));
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to stop run", "error");
    }
  }

  async function handleDeleteRun(runId: string) {
    try {
      await api.deleteRun(runId);
      setRuns((prev) => prev.filter((r) => r.id !== runId));
      if (selectedRunId === runId) { setSelectedRunId(null); updateUrl({}); }
    } catch (err) {
      toast("Failed to delete run", "error");
    }
  }

  async function handleRetriggerRun(run: JourneyRunInfo) {
    if (!run.journey_id) return;
    try {
      const result = await api.createRun({
        journeyId: run.journey_id,
        ...(run.trigger_source === "explore" && { explore: true }),
      });
      setRuns((prev) => [mapApiRun(result), ...prev]);
      toast("Run retriggered", "success");
    } catch (err) {
      console.error("[overview] retrigger failed:", err);
      toast("Failed to retrigger run", "error");
    }
  }

  async function saveSuiteSettings(suiteId: string, retryCount: number) {
    const suite = suites.find((s) => s.id === suiteId);
    if (!suite) return;
    // Optimistic update for retry count on journeys
    setJourneys((prev) =>
      prev.map((j) => {
        if (!suite.journeyIds.includes(j.id)) return j;
        return { ...j, retry_count: retryCount };
      })
    );
    try {
      await Promise.all(
        suite.journeyIds.map((jId) =>
          api.updateJourney(jId, { retryCount })
        ),
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to save settings", "error");
    }
  }

  async function handleDeleteJourney(journeyId: string) {
    try {
      await api.deleteJourney(journeyId);
      setJourneys((prev) => prev.filter((j) => j.id !== journeyId));
      if (selectedJourneyId === journeyId) { setSelectedJourneyId(null); updateUrl({}); }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to delete journey", "error");
    }
  }

  const handleRunUpdate = useCallback((updated: JourneyRunInfo) => {
    setRuns((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  }, []);

  // Suite actions
  async function handleRunAllInSuite(suiteId: string) {
    const suite = suites.find((s) => s.id === suiteId);
    if (!suite) return;
    const suiteJourneyIds = new Set(suite.journeyIds);
    const toRun = journeys.filter((j) => suiteJourneyIds.has(j.id));
    if (toRun.length === 0) return;
    try {
      const results = await Promise.allSettled(
        toRun.map((j) => api.createRun({ journeyId: j.id }))
      );
      const newRuns: JourneyRunInfo[] = [];
      for (const r of results) {
        if (r.status === "fulfilled") newRuns.push(mapApiRun(r.value));
      }
      setRuns((prev) => [...newRuns, ...prev]);
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed > 0) toast(`${failed} of ${results.length} runs failed to start`, "error");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to run suite", "error");
    }
  }

  async function handleCreateSuite() {
    const name = newSuiteName.trim();
    if (!name) return;
    try {
      const suite = await api.createSuite({ appId, name });
      setSuites((prev) => [...prev, suite]);
      setExpandedSuiteId(suite.id);
      setNewSuiteName("");
      setCreatingTag(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to create suite", "error");
    }
  }

  async function handleRenameSuite(id: string) {
    const name = editingSuiteName.trim();
    if (!name) return;
    try {
      const updated = await api.updateSuite(id, { name });
      setSuites((prev) => prev.map((s) => (s.id === id ? { ...s, name: updated.name, updatedAt: updated.updatedAt } : s)));
      setEditingSuiteId(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to rename suite", "error");
    }
  }

  async function handleUpdateSchedule(suiteId: string, schedule: string | null) {
    const suite = suites.find((s) => s.id === suiteId);
    if (!suite) return;
    // Optimistic update
    setSuites((prev) => prev.map((s) => (s.id === suiteId ? { ...s, schedule } : s)));
    try {
      await api.updateSuite(suiteId, { schedule });
    } catch (err) {
      // Revert on error
      setSuites((prev) => prev.map((s) => (s.id === suiteId ? { ...s, schedule: suite.schedule } : s)));
      toast(err instanceof Error ? err.message : "Failed to update schedule", "error");
    }
  }

  async function handleDeleteSuite(id: string) {
    try {
      await api.deleteSuite(id);
      setSuites((prev) => prev.filter((s) => s.id !== id));
      setExpandedSuiteId((prev) => prev === id ? null : prev);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to delete suite", "error");
    }
  }

  async function handleAddJourneyToSuite(suiteId: string, journeyId: string) {
    const suite = suites.find((s) => s.id === suiteId);
    if (!suite) return;
    if (suite.journeyIds.includes(journeyId)) return;
    try {
      await api.addSuiteJourneys(suiteId, [journeyId]);
      setSuites((prev) => prev.map((s) => (s.id === suiteId ? { ...s, journeyIds: [...s.journeyIds, journeyId] } : s)));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to update suite", "error");
    }
    setAddJourneyDropdownSuiteId(null);
  }

  async function handleRemoveJourneyFromSuite(suiteId: string, journeyId: string) {
    const suite = suites.find((s) => s.id === suiteId);
    if (!suite) return;
    try {
      await api.removeSuiteJourneys(suiteId, [journeyId]);
      setSuites((prev) => prev.map((s) => (s.id === suiteId ? { ...s, journeyIds: s.journeyIds.filter((id) => id !== journeyId) } : s)));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to update suite", "error");
    }
  }

  function toggleSuiteExpanded(id: string) {
    setExpandedSuiteId((prev) => (prev === id ? null : id));
  }

  // Computed data
  const appRuns = useMemo(() => {
    return [...runs]
      .filter((r) => r.journey_id != null)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }, [runs]);

  const journeysUsingSkills = useMemo(() => {
    return new Set(
      journeys
        .filter((j) => j.steps.some((s) => typeof s === "object" && s !== null && "skillId" in s))
        .map((j) => j.id)
    );
  }, [journeys]);

  const filteredRuns = useMemo(() => {
    let result = isAdmin ? appRuns : appRuns.filter((r) => !r.shadow);
    // Tab-level filtering
    if (subTab === "suites" && overviewSuiteFilter !== "all") {
      const suite = suites.find((s) => s.id === overviewSuiteFilter);
      if (suite) {
        const ids = new Set(suite.journeyIds);
        result = result.filter((r) => r.journey_id && ids.has(r.journey_id));
      }
    } else if (subTab === "journeys" && overviewJourneyFilter !== "all") {
      result = result.filter((r) => r.journey_id === overviewJourneyFilter);
    } else if (subTab === "skills") {
      result = result.filter((r) => r.journey_id && journeysUsingSkills.has(r.journey_id));
    }
    if (overviewStatusFilter !== "all") {
      result = result.filter((r) => r.status === overviewStatusFilter);
    }
    return result;
  }, [appRuns, isAdmin, overviewSuiteFilter, overviewJourneyFilter, overviewStatusFilter, suites, subTab, journeysUsingSkills]);

  // Exclude shadow runs from stats so they don't affect pass rate / totals (even for admins)
  const statsRuns = useMemo(() => appRuns.filter((r) => !r.shadow), [appRuns]);

  /** Get the latest non-shadow run for a journey */
  function latestRun(journeyId: string): JourneyRunInfo | undefined {
    return statsRuns.find((r) => r.journey_id === journeyId);
  }

  /** Compute suite health (excluding shadow runs) */
  function suiteHealth(suite: ApiSuite) {
    const suiteRuns = statsRuns.filter((r) => suite.journeyIds.includes(r.journey_id ?? ""));
    const passed = suiteRuns.filter((r) => r.status === "passed").length;
    const failed = suiteRuns.filter((r) => r.status === "failed").length;
    const completed = passed + failed;
    const passRate = completed > 0 ? Math.round((passed / completed) * 100) : null;
    const active = suiteRuns.some((r) => r.status === "queued" || r.status === "pending" || r.status === "running");
    const latest = suiteRuns[0];
    return { passed, failed, completed, passRate, active, latest };
  }

  // Journeys not in any suite
  const unassignedJourneys = useMemo(() => {
    const assigned = new Set<string>();
    for (const s of suites) for (const id of s.journeyIds) assigned.add(id);
    return journeys.filter((j) => !assigned.has(j.id));
  }, [journeys, suites]);

  const selectedRun = useMemo(
    () => (selectedRunId ? filteredRuns.find((r) => r.id === selectedRunId) ?? null : null),
    [selectedRunId, filteredRuns]
  );

  const hasSidePanel = selectedRun || selectedJourneyId || selectedSkillId || isNewSkill;

  // Close slide-over on Escape
  useEffect(() => {
    if (!hasSidePanel) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePanel();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [hasSidePanel]);

  // Aggregate stats for the telemetry bar (excluding shadow runs)
  const globalStats = useMemo(() => {
    const totalSuites = suites.length;
    const totalJourneys = journeys.length;
    const passed = statsRuns.filter((r) => r.status === "passed").length;
    const failed = statsRuns.filter((r) => r.status === "failed").length;
    const completed = passed + failed;
    const passRate = completed > 0 ? Math.round((passed / completed) * 100) : null;
    const activeCount = statsRuns.filter((r) => r.status === "queued" || r.status === "pending" || r.status === "running").length;
    return { totalSuites, totalJourneys, totalRuns: statsRuns.length, passRate, activeCount };
  }, [suites, journeys, statsRuns]);

  return (
    <div className="flex flex-col h-full">
      <PanelHeader title={subTab === "journeys" ? "Journeys" : subTab === "skills" ? "Skills" : "Suites"} systemStatus={systemStatus}>
        <TelemetryReadout label="SUITES">{globalStats.totalSuites}</TelemetryReadout>
        <TelemetryReadout label="JOURNEYS">{globalStats.totalJourneys}</TelemetryReadout>
        <TelemetryReadout label="RUNS">{globalStats.totalRuns}</TelemetryReadout>
        {globalStats.passRate !== null && (
          <TelemetryReadout label="PASS" valueClassName={
            globalStats.passRate === 100 ? "text-emerald-400" :
            globalStats.passRate >= 50 ? "text-amber-400" : "text-red-400"
          }>{globalStats.passRate}%</TelemetryReadout>
        )}
        {globalStats.activeCount > 0 && (
          <div className="flex items-center gap-1.5">
            <Led color="blue" size="sm" />
            <span className="text-xs text-blue-400 tabular-nums font-mono-jetbrains">{globalStats.activeCount} ACTIVE</span>
          </div>
        )}
      </PanelHeader>

      <div className="flex flex-1 min-h-0">
        <div className="flex-1 overflow-y-auto scrollbar-dark">
          <div className="p-6 space-y-4">

            {/* ── Suites tab ── */}
            {subTab === "suites" && <>
              {/* Suite picker */}
              <div className="rounded-lg border border-border-faint overflow-hidden">
                {/* Selected suite bar / toggle */}
                <button
                  onClick={() => setSuitesListOpen((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-3 bg-bg-subtle transition"
                >
                  <div className="flex items-center gap-3">
                    {(() => {
                      const sel = suites.find((s) => s.id === expandedSuiteId);
                      if (sel) {
                        const h = suiteHealth(sel);
                        const led = passRateToLed(h.passRate, h.active);
                        const jCount = journeys.filter((j) => sel.journeyIds.includes(j.id)).length;
                        return (
                          <>
                            <Led color={led} />
                            <span className="text-sm font-medium text-foreground">{sel.name}</span>
                            <span className="text-xs text-muted-foreground">{jCount} {jCount === 1 ? "journey" : "journeys"}</span>
                            {h.passRate !== null && (
                              <span className={`text-xs font-mono tabular-nums ${
                                h.passRate === 100 ? "text-emerald-400" : h.passRate >= 50 ? "text-amber-400" : "text-red-400"
                              }`}>{h.passRate}%</span>
                            )}
                          </>
                        );
                      }
                      return <span className="text-sm text-muted-foreground">Select a suite</span>;
                    })()}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40 font-mono-jetbrains">{suites.length} {suites.length === 1 ? "suite" : "suites"}</span>
                    <ChevronDown className={`h-4 w-4 text-muted-foreground/40 transition-transform ${suitesListOpen ? "rotate-180" : ""}`} />
                  </div>
                </button>

                {/* Expanded suite list */}
                <div
                  className="grid transition-[grid-template-rows] duration-200 ease-out"
                  style={{ gridTemplateRows: suitesListOpen ? "1fr" : "0fr" }}
                >
                  <div className={`overflow-hidden ${suitesListOpen ? "border-t border-border-faint" : ""}`}>
                    {suites.map((suite) => {
                      const health = suiteHealth(suite);
                      const suiteJourneys = journeys.filter((j) => suite.journeyIds.includes(j.id));
                      const isRunning = health.active;
                      const isEditing = editingSuiteId === suite.id;
                      const ledColor = passRateToLed(health.passRate, health.active);
                      const isSelected = expandedSuiteId === suite.id;

                      return (
                        <div
                          key={suite.id}
                          onClick={() => { setExpandedSuiteId(expandedSuiteId === suite.id ? null : suite.id); }}
                          className={`group/suite flex items-center justify-between px-4 py-2.5 cursor-pointer transition border-b border-border-faint last:border-b-0 ${
                            isSelected ? "bg-bg-hover" : "bg-card-bg hover:bg-bg-subtle"
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <Led color={ledColor} />
                            {isEditing ? (
                              <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="text"
                                  value={editingSuiteName}
                                  onChange={(e) => setEditingSuiteName(e.target.value)}
                                  onKeyDown={(e) => { if (e.key === "Enter") handleRenameSuite(suite.id); if (e.key === "Escape") setEditingSuiteId(null); }}
                                  autoFocus
                                  className="bg-transparent text-sm font-medium text-foreground focus:outline-none border-b border-cyan-400/30 w-40"
                                />
                                <button onClick={() => handleRenameSuite(suite.id)} className="rounded p-1 text-emerald-400 hover:bg-emerald-400/10 transition"><Check className="h-3 w-3" /></button>
                                <button onClick={() => setEditingSuiteId(null)} className="rounded p-1 text-muted-foreground hover:text-foreground transition"><X className="h-3 w-3" /></button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <span className="text-sm text-foreground">{suite.name}</span>
                                <button
                                  onClick={(e) => { e.stopPropagation(); setEditingSuiteId(suite.id); setEditingSuiteName(suite.name); }}
                                  className="rounded p-0.5 text-muted-foreground/0 group-hover/suite:text-muted-foreground/20 hover:!text-foreground transition"
                                  title="Rename"
                                >
                                  <Pencil className="h-2.5 w-2.5" />
                                </button>
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-4">
                            <span className="text-xs text-muted-foreground">{suiteJourneys.length}</span>
                            {health.passRate !== null ? (
                              <span className={`text-xs font-mono tabular-nums w-10 text-right ${
                                health.passRate === 100 ? "text-emerald-400" : health.passRate >= 50 ? "text-amber-400" : "text-red-400"
                              }`}>{health.passRate}%</span>
                            ) : <span className="text-xs text-muted-foreground/30 w-10 text-right">--</span>}
                            {health.latest && mounted && (
                              <span className="text-xs text-muted-foreground w-16 text-right">{timeAgo(health.latest.created_at)}</span>
                            )}
                            <RunButton
                              onClick={(e) => { e.stopPropagation(); handleRunAllInSuite(suite.id); }}
                              disabled={isRunning || suiteJourneys.length === 0}
                              title={`Run all ${suiteJourneys.length} journeys`}
                            />
                          </div>
                        </div>
                      );
                    })}
                    {/* New suite row */}
                    <div
                      onClick={async () => {
                        const name = `Suite ${suites.length + 1}`;
                        try {
                          const suite = await api.createSuite({ appId, name });
                          setSuites((prev) => [...prev, suite]);
                          setExpandedSuiteId(suite.id);
                          setSuitesListOpen(false);
                          setEditingSuiteId(suite.id);
                          setEditingSuiteName(name);
                        } catch (err) {
                          toast(err instanceof Error ? err.message : "Failed to create suite", "error");
                        }
                      }}
                      className="px-4 py-2.5 cursor-pointer transition bg-card-bg hover:bg-bg-subtle"
                    >
                      <span className="flex items-center gap-1.5 text-sm text-muted-foreground/30">
                        <Plus className="h-3.5 w-3.5" />
                        New suite
                      </span>
                    </div>
                  </div>
                </div>
              </div>

            {/* Expanded suite detail — shown below table when a suite is expanded */}
            {suites.filter((s) => expandedSuiteId === s.id).map((suite) => {
              const suiteJourneys = journeys.filter((j) => suite.journeyIds.includes(j.id));
              const notInSuite = journeys.filter((j) => !suite.journeyIds.includes(j.id));
              return (
                <div key={`detail-${suite.id}`} className="rounded-lg border border-border-faint bg-card-bg p-4 mt-2">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-sm font-medium text-foreground/80">{suite.name}</span>
                    <div className="flex items-center gap-2">
                      {/* Schedule button + popover */}
                      <div className="relative">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            const opening = scheduleOpenSuiteId !== suite.id;
                            setScheduleOpenSuiteId(opening ? suite.id : null);
                            if (opening) {
                              // Initialize cron input from current schedule
                              const cron = suite.schedule ?? "";
                              const tzOffsetHours = -(new Date().getTimezoneOffset() / 60);
                              const utcToLocal = (utcHour: number, dayOfWeek: number) => {
                                let localHour = utcHour + tzOffsetHours;
                                let localDay = dayOfWeek;
                                if (localHour >= 24) { localHour -= 24; localDay = (localDay + 1) % 7; }
                                if (localHour < 0) { localHour += 24; localDay = (localDay + 6) % 7; }
                                return { hour: localHour, day: localDay };
                              };
                              // Initialize pending state from current schedule
                              if (cron) {
                                const parts = cron.split(" ");
                                const [minPart, hourPart, dayMonth, month, dowPart] = parts;
                                const isSimple = minPart === "0" && dayMonth === "*" && month === "*";
                                if (!isSimple) {
                                  setCronInputValue(cron);
                                  setCronCustomMode(true);
                                  setPendingSchedMode("custom");
                                } else if (dowPart && dowPart !== "*") {
                                  const utcH = parseInt(hourPart ?? "0", 10);
                                  const local = utcToLocal(utcH, parseInt(dowPart, 10));
                                  setCronInputValue("");
                                  setCronCustomMode(false);
                                  setPendingSchedMode("weekly");
                                  setPendingSchedHour(String(local.hour));
                                  setPendingWeeklyDay(String(local.day));
                                } else {
                                  const utcH = parseInt(hourPart ?? "0", 10);
                                  const local = utcToLocal(utcH, 0);
                                  setCronInputValue("");
                                  setCronCustomMode(false);
                                  setPendingSchedMode("daily");
                                  setPendingSchedHour(String(local.hour));
                                }
                              } else {
                                setCronInputValue("");
                                setCronCustomMode(false);
                                setPendingSchedMode("off");
                                setPendingSchedHour("0");
                                setPendingWeeklyDay("1");
                              }
                            }
                          }}
                          className={`cmd-btn ${
                            suite.schedule
                              ? "border-violet-500/30 text-violet-400/80 hover:bg-violet-500/10 hover:border-violet-500/40 hover:text-violet-300"
                              : "border-border-subtle text-muted-foreground/40 hover:bg-bg-subtle hover:text-muted-foreground/60 hover:border-border-subtle"
                          }`}
                          title={suite.schedule ? `Scheduled: ${suite.schedule}` : "Set schedule"}
                        >
                          <Calendar className="h-3 w-3" />
                          {(() => {
                            const s = suite.schedule;
                            if (!s) return "SCHEDULE";
                            const parts = s.split(" ");
                            if (parts.length !== 5) return "SCHEDULE";
                            const [minP, hourP, dayMonthP, monthP, dowP] = parts;
                            const tzOff = -(new Date().getTimezoneOffset() / 60);
                            const utcH = parseInt(hourP, 10);
                            let localH = utcH + tzOff;
                            if (localH >= 24) localH -= 24;
                            if (localH < 0) localH += 24;
                            const hStr = String(localH).padStart(2, "0") + ":00";
                            const isSimple = minP === "0" && dayMonthP === "*" && monthP === "*";
                            if (isSimple && dowP === "*") return `DAILY ${hStr}`;
                            if (isSimple && dowP !== "*") {
                              const dayNames = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
                              let localDay = parseInt(dowP, 10);
                              const raw = utcH + tzOff;
                              if (raw >= 24) localDay = (localDay + 1) % 7;
                              if (raw < 0) localDay = (localDay + 6) % 7;
                              return `${dayNames[localDay]} ${hStr}`;
                            }
                            return s.toUpperCase();
                          })()}
                        </button>
                        {scheduleOpenSuiteId === suite.id && (() => {
                          const cron = suite.schedule ?? "";
                          const tzOffsetHours = -(new Date().getTimezoneOffset() / 60);
                          const tzAbbr = Intl.DateTimeFormat("en", { timeZoneName: "short" }).formatToParts(new Date()).find(p => p.type === "timeZoneName")?.value ?? "local";

                          const utcToLocal = (utcHour: number, dayOfWeek: number) => {
                            let localHour = utcHour + tzOffsetHours;
                            let localDay = dayOfWeek;
                            if (localHour >= 24) { localHour -= 24; localDay = (localDay + 1) % 7; }
                            if (localHour < 0) { localHour += 24; localDay = (localDay + 6) % 7; }
                            return { hour: localHour, day: localDay };
                          };

                          const localToUtc = (localHour: number, dayOfWeek: number) => {
                            let utcHour = localHour - tzOffsetHours;
                            let utcDay = dayOfWeek;
                            if (utcHour >= 24) { utcHour -= 24; utcDay = (utcDay + 1) % 7; }
                            if (utcHour < 0) { utcHour += 24; utcDay = (utcDay + 6) % 7; }
                            return { hour: utcHour, day: utcDay };
                          };

                          const schedMode = pendingSchedMode;
                          const schedHour = pendingSchedHour;
                          const weeklyDay = pendingWeeklyDay;

                          const buildCron = (mode: string, hour: string, day: string) => {
                            if (mode === "off") return null;
                            const localHour = parseInt(hour, 10);
                            const localDay = parseInt(day, 10);
                            const utc = localToUtc(localHour, localDay);
                            if (mode === "weekly") return `0 ${utc.hour} * * ${utc.day}`;
                            return `0 ${utc.hour} * * *`;
                          };

                          const handleSaveSchedule = () => {
                            if (schedMode === "off") { handleUpdateSchedule(suite.id, null); }
                            else if (schedMode === "custom") {
                              const v = cronInputValue.trim();
                              if (v.split(" ").length === 5) handleUpdateSchedule(suite.id, v);
                            } else {
                              handleUpdateSchedule(suite.id, buildCron(schedMode, schedHour, weeklyDay));
                            }
                            setScheduleOpenSuiteId(null);
                          };

                          const inlineSelectClass = "filter-select border border-border-subtle px-2 pr-6 py-1 text-muted-foreground/50";

                          // Determine if pending state differs from saved
                          const pendingCron = schedMode === "off" ? null
                            : schedMode === "custom" ? (cronInputValue.trim().split(" ").length === 5 ? cronInputValue.trim() : null)
                            : buildCron(schedMode, schedHour, weeklyDay);
                          const hasChanges = pendingCron !== (cron || null);

                          return (
                            <div className="absolute right-0 top-full mt-1.5 z-50 w-80 rounded-lg border border-border-faint bg-card-bg p-3.5 space-y-2.5 shadow-xl" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center justify-between">
                                <span className="text-sm font-medium text-foreground/80">Schedule</span>
                                <div className="flex items-center gap-2.5">
                                  {hasChanges && (
                                    <button
                                      onClick={(e) => { e.stopPropagation(); handleSaveSchedule(); }}
                                      className="cmd-btn bg-violet-500/80 border-violet-500 text-white hover:bg-violet-500 hover:border-violet-400"
                                    >
                                      <Check className="h-3 w-3" />
                                      SAVE
                                    </button>
                                  )}
                                  <button onClick={() => setScheduleOpenSuiteId(null)} className="text-muted-foreground/40 hover:text-foreground/60"><X className="h-4 w-4" /></button>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 flex-nowrap">
                                <select
                                  value={schedMode}
                                  onChange={(e) => {
                                    e.stopPropagation();
                                    const mode = e.target.value as typeof pendingSchedMode;
                                    setPendingSchedMode(mode);
                                    if (mode === "custom") { setCronInputValue(cron || ""); setCronCustomMode(true); }
                                    else { setCronCustomMode(false); }
                                  }}
                                  onClick={(e) => e.stopPropagation()}
                                  className={inlineSelectClass}
                                >
                                  <option value="off">Off</option>
                                  <option value="daily">Daily</option>
                                  <option value="weekly">Weekly</option>
                                  <option value="custom">Cron</option>
                                </select>
                                {schedMode === "weekly" && (
                                  <>
                                    <span className="text-[11px] text-muted-foreground/25">on</span>
                                    <select
                                      value={weeklyDay}
                                      onChange={(e) => { e.stopPropagation(); setPendingWeeklyDay(e.target.value); }}
                                      onClick={(e) => e.stopPropagation()}
                                      className={inlineSelectClass}
                                    >
                                      <option value="1">Mon</option>
                                      <option value="2">Tue</option>
                                      <option value="3">Wed</option>
                                      <option value="4">Thu</option>
                                      <option value="5">Fri</option>
                                      <option value="6">Sat</option>
                                      <option value="0">Sun</option>
                                    </select>
                                  </>
                                )}
                                {(schedMode === "daily" || schedMode === "weekly") && (
                                  <>
                                    <span className="text-[11px] text-muted-foreground/25">at</span>
                                    <select
                                      value={schedHour}
                                      onChange={(e) => { e.stopPropagation(); setPendingSchedHour(e.target.value); }}
                                      onClick={(e) => e.stopPropagation()}
                                      className={inlineSelectClass}
                                    >
                                      {Array.from({ length: 24 }, (_, i) => (
                                        <option key={i} value={String(i)}>{String(i).padStart(2, "0")}:00</option>
                                      ))}
                                    </select>
                                    <span className="text-[11px] text-muted-foreground/25">{tzAbbr}</span>
                                  </>
                                )}
                                {schedMode === "custom" && (
                                  <input
                                    type="text"
                                    value={cronInputValue}
                                    onChange={(e) => setCronInputValue(e.target.value)}
                                    onClick={(e) => e.stopPropagation()}
                                    onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); handleSaveSchedule(); } }}
                                    placeholder="0 9 * * 1-5"
                                    className="flex-1 rounded border border-border-subtle bg-transparent px-2 py-1 text-xs text-foreground/70 placeholder:text-muted-foreground/20 font-mono focus:outline-none focus:border-violet-500/40"
                                  />
                                )}
                              </div>
                              {schedMode === "custom" && (
                                <p className="text-[10px] text-muted-foreground/25 leading-relaxed">5-field cron: min hour day month weekday (all values in UTC)</p>
                              )}
                              {(() => {
                                // Only show next trigger for custom cron (daily/weekly are self-explanatory)
                                if (schedMode !== "custom") return null;
                                const activeCron = cronInputValue.trim().split(" ").length === 5 ? cronInputValue.trim() : null;
                                if (!activeCron) return null;
                                const parts = activeCron.split(" ");
                                if (parts.length !== 5) return null;
                                const [minP, hourP, dayMonthP, monthP, dowP] = parts;

                                // Parse simple values (handles *, single numbers, and ranges like 1-5)
                                const matchesField = (field: string, value: number) => {
                                  if (field === "*") return true;
                                  return field.split(",").some(part => {
                                    if (part.includes("-")) {
                                      const [lo, hi] = part.split("-").map(Number);
                                      return value >= lo && value <= hi;
                                    }
                                    return Number(part) === value;
                                  });
                                };

                                const now = new Date();
                                const check = new Date(now);
                                check.setUTCSeconds(0, 0);
                                check.setUTCMinutes(check.getUTCMinutes() + 1); // start from next minute
                                for (let i = 0; i < 60 * 24 * 8; i++) { // scan up to 8 days
                                  if (
                                    matchesField(minP, check.getUTCMinutes()) &&
                                    matchesField(hourP, check.getUTCHours()) &&
                                    matchesField(dayMonthP, check.getUTCDate()) &&
                                    matchesField(monthP, check.getUTCMonth() + 1) &&
                                    matchesField(dowP, check.getUTCDay())
                                  ) {
                                    // Format in local time
                                    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
                                    const localDay = dayNames[check.getDay()];
                                    const localDate = check.toLocaleDateString("en", { month: "short", day: "numeric" });
                                    const localTime = check.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hour12: false });
                                    return (
                                      <p className="text-[10px] text-muted-foreground/30 leading-relaxed pt-0.5">
                                        Next: {localDay} {localDate} at {localTime}
                                      </p>
                                    );
                                  }
                                  check.setUTCMinutes(check.getUTCMinutes() + 1);
                                }
                                return null;
                              })()}
                            </div>
                          );
                        })()}
                      </div>
                      <RunButton
                        onClick={(e) => { e.stopPropagation(); handleRunAllInSuite(suite.id); }}
                        disabled={suiteHealth(suite).active || suiteJourneys.length === 0}
                        title={`Run all ${suiteJourneys.length} journeys`}
                      />
                    </div>
                  </div>

                  {/* Suite stats */}
                  {(() => {
                    const h = suiteHealth(suite);
                    const suiteRuns = statsRuns.filter((r) => suite.journeyIds.includes(r.journey_id ?? ""));
                    return (
                      <div className="grid grid-cols-3 gap-2 mb-4">
                        {/* TODO: Replace pass rate card with a pass-rate-over-time sparkline/chart */}
                        <StatCard label="Pass Rate" className="!p-3">
                          {h.passRate !== null ? (
                            <span className={h.passRate === 100 ? "text-emerald-400" : h.passRate >= 50 ? "text-amber-400" : "text-red-400"}>{h.passRate}%</span>
                          ) : <span className="text-muted-foreground">--</span>}
                        </StatCard>
                        <StatCard label="Total Runs" className="!p-3">
                          {suiteRuns.length}
                        </StatCard>
                        <StatCard label="Last Run" className="!p-3" valueClassName="text-foreground text-base">
                          {h.latest && mounted ? (
                            <span className="flex items-center gap-2">
                              {timeAgo(h.latest.created_at)}
                              <StatusBadge status={h.latest.status} />
                            </span>
                          ) : "--"}
                        </StatCard>
                      </div>
                    );
                  })()}

                  <div className="divide-y divide-border-faint">
                    {suiteJourneys.map((journey, idx) => {
                      const latest = latestRun(journey.id);
                      return (
                        <div key={journey.id} className="flex items-center gap-3 py-2 group/j">
                          <span className="text-[10px] font-mono-jetbrains text-muted-foreground/20 w-5 text-right tabular-nums">{String(idx + 1).padStart(2, "0")}</span>
                          <button
                            onClick={() => onNavigateToJourney?.(journey.id)}
                            className="text-[13px] text-foreground/70 flex-1 truncate text-left hover:text-foreground transition cursor-pointer"
                          >
                            {journey.name}
                            {suggestionCounts[journey.id] > 0 && (
                              <SuggestionBadge />
                            )}
                          </button>
                          {latest && <StatusBadge status={latest.status} />}
                          <button
                            onClick={() => handleRemoveJourneyFromSuite(suite.id, journey.id)}
                            className="rounded p-1 text-muted-foreground/0 group-hover/j:text-muted-foreground/30 hover:!text-red-400 transition"
                            title="Remove from suite"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })}
                    {/* Add journey + Configure footer */}
                    <div className="flex items-center gap-3 pt-3 mt-1 border-t border-border-subtle">
                      <div className="relative flex-1" data-add-journey>
                      <button
                        onClick={() => setAddJourneyDropdownSuiteId(addJourneyDropdownSuiteId === suite.id ? null : suite.id)}
                        className="flex items-center gap-3 text-muted-foreground/30 hover:text-muted-foreground/60 transition w-full"
                      >
                        <Plus className="h-3 w-3" />
                        <span className="text-[13px]">Add journey</span>
                      </button>
                      {addJourneyDropdownSuiteId === suite.id && (
                        <div className="absolute left-8 top-full mt-1 z-30 w-56 rounded-md border border-border-subtle bg-card py-1 shadow-xl max-h-60 overflow-y-auto scrollbar-dark">
                          {notInSuite.length === 0 ? (
                            <p className="px-3 py-2 text-[10px] text-muted-foreground/30 font-mono-jetbrains uppercase tracking-wider">ALL ASSIGNED</p>
                          ) : (
                            notInSuite.map((j) => (
                              <button
                                key={j.id}
                                onClick={() => handleAddJourneyToSuite(suite.id, j.id)}
                                className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-bg-subtle transition"
                              >
                                <Route className="h-3 w-3 shrink-0 opacity-30" />
                                <span className="truncate">{j.name}</span>
                              </button>
                            ))
                          )}
                          <div className="border-t border-border-subtle mt-1 pt-1">
                            <button
                              onClick={() => { setAddJourneyDropdownSuiteId(null); selectJourney("new"); }}
                              className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-cyan-400/50 hover:text-cyan-400 hover:bg-cyan-500/[0.06] transition"
                            >
                              <Plus className="h-3 w-3 shrink-0" />
                              Create new journey
                            </button>
                          </div>
                        </div>
                      )}
                      </div>
                      <button
                        onClick={() => setSettingsOpenSuiteId(settingsOpenSuiteId === suite.id ? null : suite.id)}
                        className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] transition ${
                          settingsOpenSuiteId === suite.id
                            ? "text-foreground/60 bg-bg-hover border border-border-subtle"
                            : "text-muted-foreground/25 bg-bg-subtle hover:text-foreground/50 hover:bg-bg-hover border border-transparent"
                        }`}
                      >
                        <Settings2 className="h-3 w-3" />
                        Configure
                      </button>
                    </div>
                  </div>

                  {/* Suite settings — mission control tiles */}
                  {settingsOpenSuiteId === suite.id && (() => {
                    const sj = journeys.filter((j) => suite.journeyIds.includes(j.id));
                    const retryVal = Math.max(...sj.map((j) => j.retry_count), 0);

                    return (
                      <div className="-mx-4 -mb-4 mt-3 border-t border-border-faint rounded-b-lg bg-black/20 p-4">
                        <div className="grid grid-cols-2 gap-2">
                          {/* Retries tile */}
                          <div className="rounded-lg bg-white/[0.03] p-3.5 space-y-2">
                            <div className="flex items-center gap-2">
                              <RefreshCw className="h-3.5 w-3.5 text-muted-foreground/30" />
                              <span className="text-xs font-medium text-foreground/70">Retries</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground/30 leading-relaxed">Re-run failed journeys before marking as failed</p>
                            <div className="flex items-center gap-1.5 pt-0.5">
                              <button
                                onClick={(e) => { e.stopPropagation(); if (retryVal > 0) saveSuiteSettings(suite.id, retryVal - 1); }}
                                disabled={retryVal <= 0}
                                className="stepper-btn"
                              >-</button>
                              <span className="text-sm text-foreground/70 tabular-nums font-medium w-6 text-center">{retryVal}</span>
                              <button
                                onClick={(e) => { e.stopPropagation(); if (retryVal < 10) saveSuiteSettings(suite.id, retryVal + 1); }}
                                disabled={retryVal >= 10}
                                className="stepper-btn"
                              >+</button>
                            </div>
                          </div>

                          {/* Delete suite tile */}
                          <div className="rounded-lg bg-white/[0.03] p-3.5 space-y-2">
                            <div className="flex items-center gap-2">
                              <Trash2 className="h-3.5 w-3.5 text-muted-foreground/30" />
                              <span className="text-xs font-medium text-foreground/70">Delete</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground/30 leading-relaxed">Permanently remove this suite and its configuration</p>
                            <div className="flex items-center gap-2 pt-0.5">
                              <button
                                onClick={(e) => { e.stopPropagation(); if (window.confirm(`Delete "${suite.name}"?`)) handleDeleteSuite(suite.id); }}
                                className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] text-red-400 border border-red-400/20 bg-red-400/[0.06] hover:bg-red-400/[0.12] hover:border-red-400/30 transition"
                              >
                                <Trash2 className="h-3 w-3" />
                                Delete suite
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              );
            })}
            </>}

            {/* ── Journeys tab ── */}
            {subTab === "journeys" && (
              <div>
                <DataTable>
                    <DataTableHeader>
                      <DataTableHead className="w-full">Journey</DataTableHead>
                      <DataTableHead align="right">Steps</DataTableHead>
                      <DataTableHead align="center" className="whitespace-nowrap">Pass Rate</DataTableHead>
                      <DataTableHead align="center" className="whitespace-nowrap">History</DataTableHead>
                      <DataTableHead align="center" className="whitespace-nowrap">Duration</DataTableHead>
                      <DataTableHead align="center" className="whitespace-nowrap">Last Run</DataTableHead>
                      <DataTableHead align="right" className="whitespace-nowrap">When</DataTableHead>
                      <DataTableHead className="w-16" />
                    </DataTableHeader>
                    <DataTableBody>
                      {journeys.map((journey) => {
                        const journeyRuns = statsRuns.filter((r) => r.journey_id === journey.id);
                        const latest = journeyRuns[0];
                        const passed = journeyRuns.filter((r) => r.status === "passed").length;
                        const failed = journeyRuns.filter((r) => r.status === "failed" || r.status === "error").length;
                        const completed = passed + failed;
                        const passRate = completed > 0 ? Math.round((passed / completed) * 100) : null;
                        const isSelected = selectedJourneyId === journey.id;
                        const dashboardRun = appRuns.find((r) => r.journey_id === journey.id && !r.shadow && (r.trigger_source === "dashboard" || r.trigger_source === "explore"));
                        const isActive = dashboardRun && isActiveStatus(dashboardRun.status);

                        return (
                          <tr
                            key={journey.id}
                            onClick={() => selectJourney(journey.id)}
                            className={`group/j transition cursor-pointer ${isSelected ? "bg-cyan-500/[0.06]" : "hover:bg-bg-subtle"}`}
                          >
                            <DataTableCell className="w-full">
                              <span className="text-foreground">{journey.name}</span>
                              {suggestionCounts[journey.id] > 0 && (
                                <SuggestionBadge />
                              )}
                            </DataTableCell>
                            <DataTableCell align="right" muted>{journey.steps.length}</DataTableCell>
                            <DataTableCell align="center">
                              {passRate !== null ? (
                                <span className={`text-xs font-mono tabular-nums ${
                                  passRate === 100 ? "text-emerald-400" : passRate >= 50 ? "text-amber-400" : "text-red-400"
                                }`}>{passRate}%</span>
                              ) : <span className="text-xs text-muted-foreground/30">--</span>}
                            </DataTableCell>
                            <DataTableCell align="center">
                              <StatusStrip runs={journeyRuns} />
                            </DataTableCell>
                            <DataTableCell align="center">
                              <DurationSparkline runs={journeyRuns} />
                            </DataTableCell>
                            <DataTableCell align="center">{latest ? <StatusBadge status={latest.status} /> : <span className="text-xs text-muted-foreground/30">--</span>}</DataTableCell>
                            <DataTableCell align="right" muted nowrap>{latest && mounted ? timeAgo(latest.created_at) : "--"}</DataTableCell>
                            <DataTableCell>
                              <div className="flex items-center justify-end gap-1">
                                {isActive ? (
                                  <StopButton onClick={() => handleStopRun(dashboardRun.id)} />
                                ) : (
                                  <RunButton onClick={() => handleRunJourney(journey.id)} title="Run" />
                                )}
                                {isAdmin && !isActive && (
                                  <ShadowRunButton
                                    journeyId={journey.id}
                                    onRunsCreated={(runs) => setRuns((prev) => [...runs, ...prev])}
                                  />
                                )}
                              </div>
                            </DataTableCell>
                          </tr>
                        );
                      })}
                      {/* New journey row */}
                      <tr onClick={() => selectJourney("new")} className="cursor-pointer transition hover:bg-bg-subtle">
                        <td colSpan={8} className="px-4 py-2.5">
                          <span className="flex items-center gap-1.5 text-sm text-muted-foreground/30">
                            <Plus className="h-3.5 w-3.5" />
                            New journey
                          </span>
                        </td>
                      </tr>
                    </DataTableBody>
                  </DataTable>
              </div>
            )}

            {/* ── Skills tab ── */}
            {subTab === "skills" && (
              <div>
                <DataTable>
                    <DataTableHeader>
                      <DataTableHead className="w-full">Skill</DataTableHead>
                      <DataTableHead align="right">Steps</DataTableHead>
                      <DataTableHead align="right" className="whitespace-nowrap">Used By</DataTableHead>
                      <DataTableHead className="w-16" />
                    </DataTableHeader>
                    <DataTableBody>
                      {skills.map((skill) => {
                        const steps = skill.steps.filter((s): s is string => typeof s === "string");
                        const isSelected = selectedSkillId === skill.id;
                        const usageCount = journeys.filter((j) =>
                          j.steps.some((s) => typeof s === "object" && s !== null && "skillId" in s && (s as { skillId: string }).skillId === skill.id)
                        ).length;

                        return (
                          <tr
                            key={skill.id}
                            onClick={() => selectSkill(selectedSkillId === skill.id ? null : skill.id)}
                            className={`group/s transition cursor-pointer ${isSelected ? "bg-amber-500/[0.06]" : "hover:bg-bg-subtle"}`}
                          >
                            <DataTableCell className="w-full"><span className="text-foreground">{skill.name}</span></DataTableCell>
                            <DataTableCell align="right" muted>{steps.length}</DataTableCell>
                            <DataTableCell align="right">
                              {usageCount > 0 ? (
                                <span className="text-xs text-muted-foreground">{usageCount} {usageCount === 1 ? "journey" : "journeys"}</span>
                              ) : <span className="text-xs text-muted-foreground/30">--</span>}
                            </DataTableCell>
                            <DataTableCell>
                              <button
                                onClick={(e) => { e.stopPropagation(); selectSkill(skill.id); }}
                                className="rounded p-1 text-muted-foreground/20 hover:text-foreground hover:bg-bg-hover transition"
                                title="Edit"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                            </DataTableCell>
                          </tr>
                        );
                      })}
                      {/* New skill row */}
                      <tr onClick={() => { setIsNewSkill(true); setSelectedSkillId(null); updateUrl({}); }} className="cursor-pointer transition hover:bg-bg-subtle">
                        <td colSpan={4} className="px-4 py-2.5">
                          <span className="flex items-center gap-1.5 text-sm text-muted-foreground/30">
                            <Plus className="h-3.5 w-3.5" />
                            New skill
                          </span>
                        </td>
                      </tr>
                    </DataTableBody>
                  </DataTable>
              </div>
            )}

            {/* ── Run Log ── */}
            <div className="pt-6">
              <div className="flex items-center gap-3 mb-3">
                <span className="text-sm font-medium text-muted-foreground/50">Run Log</span>
                {subTab === "suites" && (
                  <select
                    value={overviewSuiteFilter}
                    onChange={(e) => setOverviewSuiteFilter(e.target.value)}
                    className="filter-select text-[10px] uppercase tracking-wider font-mono-jetbrains text-muted-foreground/50"
                  >
                    <option value="all">All Suites</option>
                    {suites.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                )}
                {subTab === "journeys" && (
                  <select
                    value={overviewJourneyFilter}
                    onChange={(e) => setOverviewJourneyFilter(e.target.value)}
                    className="filter-select text-[10px] uppercase tracking-wider font-mono-jetbrains text-muted-foreground/50"
                  >
                    <option value="all">All Journeys</option>
                    {journeys.map((j) => (
                      <option key={j.id} value={j.id}>{j.name}</option>
                    ))}
                  </select>
                )}
                <select
                  value={overviewStatusFilter}
                  onChange={(e) => setOverviewStatusFilter(e.target.value)}
                  className="filter-select text-[10px] uppercase tracking-wider font-mono-jetbrains text-muted-foreground/50"
                >
                  <option value="all">All Statuses</option>
                  {(Object.keys(statusConfig) as RunStatus[]).map((status) => (
                    <option key={status} value={status}>{statusConfig[status].label}</option>
                  ))}
                </select>
              </div>
              {filteredRuns.length === 0 ? (
                <EmptyState
                  icon={<Play className="h-8 w-8" />}
                  message="No runs yet. Run a suite to see results here."
                />
              ) : (
                <DataTable>
                  <DataTableHeader>
                    <DataTableHead className="w-20">Trigger</DataTableHead>
                    {isAdmin && <DataTableHead className="w-16 whitespace-nowrap text-yellow-400">Version</DataTableHead>}
                    <DataTableHead className="w-full">Journey</DataTableHead>
                    <DataTableHead align="center" className="whitespace-nowrap">Status</DataTableHead>
                    {isAdmin && <DataTableHead align="right" className="whitespace-nowrap text-yellow-400">Tokens</DataTableHead>}
                    {isAdmin && <DataTableHead align="right" className="whitespace-nowrap text-yellow-400">Cost</DataTableHead>}
                    <DataTableHead align="right" className="whitespace-nowrap">Duration</DataTableHead>
                    <DataTableHead align="right" className="whitespace-nowrap">When</DataTableHead>
                    <DataTableHead className="w-10" />
                  </DataTableHeader>
                  <DataTableBody>
                    {filteredRuns.map((run) => {
                      const journey = journeys.find((j) => j.id === run.journey_id);
                      const isDraft = run.trigger_source === "explore" && !journey;
                      const displayName = journey?.name ?? run.journey_name ?? run.journey_id ?? "Unknown";
                      return (
                        <tr
                          key={run.id}
                          onClick={() => selectRun(run.id)}
                          className={`group transition cursor-pointer ${selectedRunId === run.id ? "bg-bg-subtle" : "hover:bg-bg-subtle"}`}
                        >
                          <DataTableCell className="w-20">
                            <TriggerBadge source={run.trigger_source} shadow={run.shadow} />
                          </DataTableCell>
                          {isAdmin && (
                            <DataTableCell className="w-16" muted>
                              {run.agent_versions ? (
                                <span className="font-mono text-xs text-yellow-400">{relevantAgentVersions(run).join(", ")}</span>
                              ) : (
                                <span className="text-xs text-muted-foreground/30">--</span>
                              )}
                            </DataTableCell>
                          )}
                          <DataTableCell className="w-full">
                            <span className="text-foreground">{isDraft ? <><span className="text-muted-foreground">draft: </span>{displayName}</> : displayName}</span>
                          </DataTableCell>
                          <DataTableCell align="center" nowrap><StatusBadge status={run.status} /></DataTableCell>
                          {isAdmin && (
                            <DataTableCell align="right" nowrap muted className="text-yellow-400">
                              {(() => {
                                const t = sumTokens(run.logs);
                                const total = t.input + t.output;
                                return total > 0 ? formatTokens(total) : "--";
                              })()}
                            </DataTableCell>
                          )}
                          {isAdmin && (
                            <DataTableCell align="right" nowrap muted className="text-yellow-400">
                              {run.cost ? `$${parseFloat(run.cost).toFixed(2)}` : "--"}
                            </DataTableCell>
                          )}
                          <DataTableCell align="right" nowrap muted>
                            {mounted ? (formatDuration(run) ?? "--") : "\u00A0"}
                          </DataTableCell>
                          <DataTableCell align="right" nowrap muted>
                            {mounted ? timeAgo(run.created_at) : "\u00A0"}
                          </DataTableCell>
                          <DataTableCell className="px-2">
                            <div className="flex items-center justify-end gap-0.5">
                              {isActiveStatus(run.status) ? (
                                <StopButton onClick={() => handleStopRun(run.id)} />
                              ) : (
                                <RetriggerButton onClick={() => handleRetriggerRun(run)} />
                              )}
                              {isAdmin && (
                                <AdminDeleteButton
                                  onClick={() => handleDeleteRun(run.id)}
                                />
                              )}
                            </div>
                          </DataTableCell>
                        </tr>
                      );
                    })}
                  </DataTableBody>
                </DataTable>
              )}
            </div>
          </div>
        </div>

      </div>

      {/* Slide-over panel */}
      {hasSidePanel && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/40 transition-opacity"
            onClick={closePanel}
          />

          {/* Browser panel — shown to the left of the editor when recording */}
          {recording && selectedJourneyId && (
            <div
              className="fixed top-0 z-50 h-screen border-l border-border-subtle bg-panel shadow-2xl shadow-black/50 animate-slide-in-right p-3"
              style={{ right: panelWidth, width: "calc(100vw - " + panelWidth + "px - 240px)" }}
            >
              <InteractiveBrowser
                initialUrl={appUrl ?? undefined}
                onStep={(step) => {
                  recordSeq.current++;
                  setRecordedStep({ text: step, seq: recordSeq.current });
                }}
              />
            </div>
          )}

          <div
            className="fixed right-0 top-0 z-50 h-screen border-l border-border-faint bg-panel shadow-2xl shadow-black/50 animate-slide-in-right"
            style={{ width: panelWidth }}
          >
            {/* Resize handle */}
            {/* Full-height invisible drag zone */}
            <div
              className="absolute left-0 top-0 h-full w-3 cursor-col-resize z-10"
              style={{ marginLeft: '-6px' }}
              onMouseDown={onResizeStart}
            />
            {/* Drag tab — border bulges out into a handle */}
            <div
              className="absolute top-1/2 -translate-y-1/2 z-10 cursor-col-resize group"
              style={{ left: '-13px' }}
              onMouseDown={onResizeStart}
            >
              <svg width="14" height="72" viewBox="0 0 14 72" fill="none" className="pointer-events-none">
                {/* Tab shape: right edge is flush (the border line), left edge curves out */}
                <path
                  d="M14 0 C14 0 14 1 14 3 L14 69 C14 71 14 72 14 72 C11 69 2 60 2 52 L2 20 C2 12 11 3 14 0 Z"
                  fill="#181512"
                  stroke="rgba(255,245,230,0.12)"
                  strokeWidth="1"
                />
                {/* Cover the right stroke so it's seamless with the panel border */}
                <rect x="13" y="0" width="2" height="72" fill="#181512" />
                {/* Grip dots */}
                <circle cx="8" cy="31" r="1.1" className="fill-white/20 group-hover:fill-white/35 transition-colors" />
                <circle cx="8" cy="36" r="1.1" className="fill-white/20 group-hover:fill-white/35 transition-colors" />
                <circle cx="8" cy="41" r="1.1" className="fill-white/20 group-hover:fill-white/35 transition-colors" />
              </svg>
            </div>
            {selectedRun ? (
              <RunPreview
                run={selectedRun}
                journeyName={journeys.find((j) => j.id === selectedRun.journey_id)?.name ?? null}
                journeySteps={(() => { const j = journeys.find((j) => j.id === selectedRun.journey_id); return j ? expandSteps(j.steps) : undefined; })()}
                appId={appId}
                onRunUpdate={handleRunUpdate}
                onClose={closePanel}
              />
            ) : (selectedSkillId || isNewSkill) ? (
              <JourneyEditor
                journey={skills.find((s) => s.id === selectedSkillId) ?? null}
                isNew={isNewSkill}
                appId={appId}
                journeys={skills}
                type="skill"
                onJourneysChange={(updated) => {
                  setSkills(updated);
                  if (isNewSkill && updated.length > skills.length) {
                    const newId = updated[updated.length - 1].id;
                    setSelectedSkillId(newId);
                    setIsNewSkill(false);
                    updateUrl({ skillId: newId });
                  }
                }}
                onJourneyCreated={(s) => { setSelectedSkillId(s.id); setIsNewSkill(false); updateUrl({ skillId: s.id }); }}
                onClose={closePanel}
              />
            ) : (
              <JourneyEditor
                journey={journeys.find((j) => j.id === selectedJourneyId) ?? null}
                isNew={selectedJourneyId === "new"}
                appId={appId}
                journeys={journeys}
                skills={skills}
                suites={suites}
                hasPendingSuggestion={!!(selectedJourneyId && selectedJourneyId !== "new" && suggestionCounts[selectedJourneyId] > 0)}
                onSuggestionResolved={() => {
                  setSuggestionCounts((prev) => {
                    const next = { ...prev };
                    if (selectedJourneyId && selectedJourneyId !== "new") delete next[selectedJourneyId];
                    return next;
                  });
                }}
                onJourneysChange={setJourneys}
                onJourneyCreated={(j) => { setSelectedJourneyId(j.id); updateUrl({ journeyId: j.id }); }}
                onRunCreated={(run) => { setRuns((prev) => [mapApiRun(run), ...prev]); }}
                onSuiteAddJourney={async (suiteId, journeyId) => {
                  await api.addSuiteJourneys(suiteId, [journeyId]);
                  setSuites((prev) => prev.map((s) => (s.id === suiteId ? { ...s, journeyIds: [...s.journeyIds, journeyId] } : s)));
                }}
                onNavigateToSkill={onNavigateToSkill}
                onClose={closePanel}
                recording={recording}
                onToggleRecording={() => setRecording((r) => !r)}
                recordedStep={recordedStep ?? undefined}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
