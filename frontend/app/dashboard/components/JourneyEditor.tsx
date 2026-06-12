"use client";

import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { JourneyInfo, JourneyStep, JourneySuggestion, StepLog } from "@/lib/types";
import { api, ApiVariable, ApiSuite, ApiRun } from "@/lib/api";
import { mapApiJourney } from "@/lib/run-utils";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VariableStepInput } from "./VariableStepInput";
import {
  Plus,
  Trash2,
  Loader2,
  GripVertical,
  X,
  Puzzle,
  Route,
  Check,
  Sparkles,
  Activity,
  Monitor,
  ListOrdered,
} from "lucide-react";
interface JourneyEditorProps {
  journey: JourneyInfo | null;
  isNew: boolean;
  appId: string;
  journeys: JourneyInfo[];
  skills?: JourneyInfo[];
  type?: "journey" | "skill";
  suites?: ApiSuite[];
  hasPendingSuggestion?: boolean;
  onSuggestionResolved?: () => void;
  onJourneysChange: (journeys: JourneyInfo[]) => void;
  onJourneyCreated?: (j: JourneyInfo) => void;
  onSuiteAddJourney?: (suiteId: string, journeyId: string) => Promise<void>;
  onNavigateToSkill?: (skillId: string) => void;
  onRunCreated?: (run: ApiRun) => void;
  onClose?: () => void;
  initialSteps?: JourneyStep[];
  recording?: boolean;
  onToggleRecording?: () => void;
  /** Append a step from the recording browser. Increment to trigger the effect. */
  recordedStep?: { text: string; seq: number };
}

import { StepAnnotation, computeAnnotationsWithSkills } from "./step-annotations";

const EMPTY_STEP: JourneyStep = "";

function isSkillRef(step: JourneyStep): step is { skillId: string } {
  return typeof step === "object" && step !== null && "skillId" in step;
}

function stepKey(step: JourneyStep): string {
  return isSkillRef(step) ? `skill:${step.skillId}` : step;
}

function isStepEmpty(step: JourneyStep): boolean {
  if (isSkillRef(step)) return false;
  return step.trim() === "";
}

export function JourneyEditor({
  journey,
  isNew,
  appId,
  journeys,
  skills = [],
  type = "journey",
  suites = [],
  hasPendingSuggestion,
  onSuggestionResolved,
  onJourneysChange,
  onJourneyCreated,
  onSuiteAddJourney,
  onNavigateToSkill,
  onRunCreated,
  onClose,
  initialSteps,
  recording,
  onToggleRecording,
  recordedStep,
}: JourneyEditorProps) {
  const isSkillMode = type === "skill";
  const label = isSkillMode ? "Skill" : "Journey";

  const [editName, setEditName] = useState("");
  const [editSteps, setEditSteps] = useState<JourneyStep[]>([EMPTY_STEP]);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [variables, setVariables] = useState<ApiVariable[]>([]);
  const [showSkillDropdown, setShowSkillDropdown] = useState(false);
  const [addingSuiteId, setAddingSuiteId] = useState<string | null>(null);

  // Goal-based exploration
  const [createMode, setCreateMode] = useState<"explore" | "manual">("explore");
  const [editGoal, setEditGoal] = useState("");
  const [exploring, setExploring] = useState(false);
  const [exploringJourneyId, setExploringJourneyId] = useState<string | null>(null);
  const [exploringRunId, setExploringRunId] = useState<string | null>(null);

  // Suggestion annotations — overlay on the step editor
  const [suggestion, setSuggestion] = useState<JourneySuggestion | null>(null);
  const [stepAnnotations, setStepAnnotations] = useState<Map<number, StepAnnotation>>(new Map());
  const [insertAnnotations, setInsertAnnotations] = useState<Map<number, string[]>>(new Map());
  const [applyingSuggestion, setApplyingSuggestion] = useState(false);

  const { toast } = useToast();

  const [focusStepIndex, setFocusStepIndex] = useState<number | null>(null);
  const stepRefs = useRef<Map<number, HTMLTextAreaElement>>(new Map());

  // Append step from recording browser
  const lastRecordedSeq = useRef(-1);
  useEffect(() => {
    if (recordedStep && recordedStep.seq !== lastRecordedSeq.current) {
      lastRecordedSeq.current = recordedStep.seq;
      setEditSteps((prev) => [...prev.filter((s) => !isStepEmpty(s)), recordedStep.text, EMPTY_STEP]);
    }
  }, [recordedStep]);

  useEffect(() => {
    if (focusStepIndex !== null) {
      const input = stepRefs.current.get(focusStepIndex);
      if (input) input.focus();
      setFocusStepIndex(null);
    }
  }, [focusStepIndex]);

  // TODO: cache completion curve on the journey row to avoid re-fetching runs every time
  // Stores % of runs that reach each point along the journey (0.0–1.0 normalized positions)
  const COMPLETION_BUCKETS = 20;
  const [completionCurve, setCompletionCurve] = useState<number[]>([]);
  const [runStats, setRunStats] = useState<{ total: number; passed: number } | null>(null);

  useEffect(() => {
    if (!journey?.id) { setCompletionCurve([]); setRunStats(null); return; }
    const jId = journey.id;
    api.getRuns(appId).then((runs) => {
      const completed = runs
        .filter((r) => r.journeyId === jId && (r.status === "passed" || r.status === "failed"))
        .slice(0, 20);
      if (completed.length === 0) { setCompletionCurve([]); setRunStats(null); return; }
      const passed = completed.filter((r) => r.status === "passed").length;
      setRunStats({ total: completed.length, passed });
      // Normalize each run to 0–1 completion, then for each bucket compute
      // what % of runs reached at least that far
      const completions = completed.map((r) => {
        const logs = r.logs as StepLog[];
        const totalSteps = logs.length > 0 ? Math.max(logs.length, 1) : 1;
        const passedSteps = logs.filter((l) => l.status === "pass").length;
        return r.status === "passed" ? 1 : passedSteps / totalSteps;
      });
      const curve = Array.from({ length: COMPLETION_BUCKETS }, (_, i) => {
        const threshold = i / (COMPLETION_BUCKETS - 1);
        return completions.filter((c) => c >= threshold).length / completed.length;
      });
      setCompletionCurve(curve);
    }).catch(() => {});
  }, [appId, journey?.id]);

  useEffect(() => {
    api.getVariables(appId).then(setVariables).catch(() => {});
  }, [appId]);

  // Poll for explored steps when exploration is active
  useEffect(() => {
    if (!exploring || !exploringJourneyId || !exploringRunId) return;
    const interval = setInterval(async () => {
      try {
        const [allJourneys, run] = await Promise.all([
          api.getJourneys(appId),
          api.getRun(exploringRunId),
        ]);
        const found = allJourneys.find((j) => j.id === exploringJourneyId);
        if (found && (found.steps as unknown[]).length > 1) {
          // Steps discovered — update the editor
          const mapped = mapApiJourney(found);
          onJourneysChange(journeys.map((j) => j.id === mapped.id ? mapped : j));
          setEditSteps(mapped.steps.length > 0 ? [...mapped.steps] : [EMPTY_STEP]);
          setEditName(mapped.name);
          setExploring(false);
          setExploringJourneyId(null);
          setExploringRunId(null);
          toast("Steps discovered from exploration", "success");
          return;
        }

        if (["failed", "error", "timeout", "stopped"].includes(run.status)) {
          setExploring(false);
          setExploringJourneyId(null);
          setExploringRunId(null);
          toast(run.statusDetail ?? "Exploration ended without discovering additional steps", "error");
        }
      } catch {}
    }, 3000);
    return () => clearInterval(interval);
  }, [exploring, exploringJourneyId, exploringRunId, appId, journeys, onJourneysChange, toast]);

  // Load suggestion and compute annotations
  useEffect(() => {
    if (hasPendingSuggestion && journey?.id) {
      api.getSuggestion(journey.id).then((s) => {
        setSuggestion(s);
        if (s) {
          const { annotations, insertions } = computeAnnotationsWithSkills(journey.steps, s.suggestedSteps, skills);
          setStepAnnotations(annotations);
          setInsertAnnotations(insertions);
        }
      }).catch(() => {});
    } else {
      setSuggestion(null);
      setStepAnnotations(new Map());
      setInsertAnnotations(new Map());
    }
  }, [hasPendingSuggestion, journey?.id]);

  const hasSuggestions = suggestion !== null && (stepAnnotations.size > 0 || insertAnnotations.size > 0);

  // Render-phase state sync
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const stepsKey = initialSteps ? initialSteps.map(stepKey).join("|") : "";
  const currentId = isNew ? `new:${stepsKey}` : (journey?.id ?? null);
  if (currentId !== loadedId) {
    setLoadedId(currentId);
    setConfirmDelete(false);
    if (isNew) {
      setEditName("");
      setEditGoal("");
      setEditSteps(initialSteps && initialSteps.length > 0 ? [...initialSteps] : [EMPTY_STEP]);
    } else if (journey) {
      setEditName(journey.name);
      setEditGoal(journey.goal ?? "");
      setEditSteps(
        journey.steps.length > 0 ? [...journey.steps] : [EMPTY_STEP]
      );
    }
  }

  useEffect(() => {
    if (!showSkillDropdown) return;
    const handler = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-skill-dropdown]")) {
        setShowSkillDropdown(false);
      }
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [showSkillDropdown]);

  const hasChanges = useMemo(() => {
    if (isNew) {
      if (!editName.trim()) return false;
      // In manual mode, require at least one step
      if (createMode === "manual") return editSteps.some((s) => !isStepEmpty(s));
      return true;
    }
    if (!journey) return false;
    if (editName.trim() !== journey.name) return true;
    if (editGoal.trim() !== (journey.goal ?? "")) return true;
    const cleanSteps = editSteps.filter((s) => !isStepEmpty(s));
    if (cleanSteps.length !== journey.steps.length) return true;
    return cleanSteps.some((s, i) => stepKey(s) !== stepKey(journey.steps[i]));
  }, [isNew, journey, editName, editGoal, editSteps, createMode]);

  function handleStepChange(index: number, value: string) {
    setEditSteps((prev) =>
      prev.map((s, i) => (i === index ? value : s))
    );
  }

  function addStep() {
    setEditSteps((prev) => {
      const newIndex = prev.length;
      setFocusStepIndex(newIndex);
      return [...prev, EMPTY_STEP];
    });
  }

  function handleStepKeyDown(index: number, e: React.KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      const step = editSteps[index];
      if (typeof step === "string" && step.trim()) {
        addStep();
      }
    }
  }

  function insertSkill(skillId: string) {
    setEditSteps((prev) => [...prev, { skillId }]);
    setShowSkillDropdown(false);
  }

  function removeStep(index: number) {
    setEditSteps((prev) => prev.filter((_, i) => i !== index));
  }

  const dragFrom = useRef(-1);
  const [dropTarget, setDropTarget] = useState(-1);

  function reorderSteps(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex) return;
    setEditSteps((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }

  async function handleSave() {
    if (!editName.trim()) return;
    setSaving(true);
    try {
      const steps = editSteps.filter((s) => !isStepEmpty(s));
      if (isNew) {
        const created = await api.createJourney({
          appId,
          name: editName.trim(),
          steps,
          ...(isSkillMode && { type: "skill" }),
        });
        const mapped = mapApiJourney(created);
        onJourneysChange([...journeys, mapped]);
        onJourneyCreated?.(mapped);
        toast(`${label} created`, "success");
        onClose?.();
      } else if (journey) {
        const updated = await api.updateJourney(journey.id, {
          name: editName.trim(),
          steps,
          goal: editGoal.trim() || undefined,
        });
        const mapped = mapApiJourney(updated);
        onJourneysChange(
          journeys.map((j) => (j.id === mapped.id ? mapped : j))
        );
        toast(`${label} saved`, "success");
        onClose?.();
      }
    } catch (err) {
      console.error(`[${type}] save failed:`, err);
      toast(err instanceof Error ? err.message : `Failed to save ${type}`, "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleExplore() {
    if (!editGoal.trim()) return;
    setSaving(true);
    try {
      const goalText = editGoal.trim();
      const created = await api.createJourney({
        appId,
        name: editName.trim(),
        steps: [goalText],
        goal: goalText,
      });
      const mapped = mapApiJourney(created);
      onJourneysChange([...journeys, mapped]);
      onJourneyCreated?.(mapped);

      // Trigger an explore run immediately
      const run = await api.createRun({ journeyId: created.id, explore: true });
      onRunCreated?.(run);

      setExploring(true);
      setExploringJourneyId(created.id);
      setExploringRunId(run.id);
      setEditSteps([goalText]);
      toast("Exploring your app to discover steps...", "success");
    } catch (err) {
      console.error("[explore] failed:", err);
      toast(err instanceof Error ? err.message : "Failed to start exploration", "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!journey) return;
    setDeleting(true);
    try {
      await api.deleteJourney(journey.id);
      onJourneysChange(journeys.filter((j) => j.id !== journey.id));
      onClose?.();
    } catch (err) {
      console.error(`[${type}] delete failed:`, err);
      toast(err instanceof Error ? err.message : `Failed to delete ${type}`, "error");
    } finally {
      setDeleting(false);
    }
  }

  // ── Suggestion actions ────────────────────────────────────────────────

  /** Shift annotation keys when a step is inserted or removed */
  function shiftAnnotations(fromIdx: number, delta: number) {
    setStepAnnotations((prev) => {
      const next = new Map<number, StepAnnotation>();
      for (const [k, v] of prev) {
        next.set(k >= fromIdx ? k + delta : k, v);
      }
      return next;
    });
    setInsertAnnotations((prev) => {
      const next = new Map<number, string[]>();
      for (const [k, v] of prev) {
        next.set(k >= fromIdx ? k + delta : k, v);
      }
      return next;
    });
  }

  function acceptReplace(stepIdx: number, newText: string) {
    setEditSteps((prev) => prev.map((s, i) => (i === stepIdx ? newText : s)));
    setStepAnnotations((prev) => { const next = new Map(prev); next.delete(stepIdx); return next; });
    checkAllResolved();
  }

  function acceptRemove(stepIdx: number) {
    setEditSteps((prev) => prev.filter((_, i) => i !== stepIdx));
    setStepAnnotations((prev) => { const next = new Map(prev); next.delete(stepIdx); return next; });
    shiftAnnotations(stepIdx + 1, -1);
    checkAllResolved();
  }

  function acceptInsert(afterIdx: number) {
    const texts = insertAnnotations.get(afterIdx);
    if (!texts) return;
    const insertPos = afterIdx + 1; // -1 + 1 = 0 for "before first"
    setEditSteps((prev) => {
      const next = [...prev];
      next.splice(insertPos, 0, ...texts);
      return next;
    });
    setInsertAnnotations((prev) => { const next = new Map(prev); next.delete(afterIdx); return next; });
    shiftAnnotations(insertPos, texts.length);
    checkAllResolved();
  }

  function rejectAnnotation(stepIdx: number) {
    setStepAnnotations((prev) => { const next = new Map(prev); next.delete(stepIdx); return next; });
    checkAllResolved();
  }

  function rejectInsert(afterIdx: number) {
    setInsertAnnotations((prev) => { const next = new Map(prev); next.delete(afterIdx); return next; });
    checkAllResolved();
  }

  /** When all annotations are resolved, dismiss the suggestion on the server */
  const checkAllResolved = useCallback(() => {
    // Use setTimeout so state updates have flushed
    setTimeout(() => {
      // We read from DOM-level state via the setter pattern
      setStepAnnotations((sa) => {
        setInsertAnnotations((ia) => {
          if (sa.size === 0 && ia.size === 0 && suggestion) {
            // All resolved — dismiss on server
            api.dismissSuggestion(journey!.id, suggestion.id).catch(() => {});
            setSuggestion(null);
            onSuggestionResolved?.();
          }
          return ia;
        });
        return sa;
      });
    }, 0);
  }, [suggestion, journey, onSuggestionResolved]);

  async function handleAcceptAll() {
    if (!suggestion || !journey) return;
    setApplyingSuggestion(true);
    try {
      // Apply all pending annotations to editSteps
      let steps = [...editSteps] as string[];

      // Apply replacements
      for (const [idx, ann] of stepAnnotations) {
        if (ann.type === "replace") steps[idx] = ann.newText;
      }

      // Apply removals (reverse order to preserve indices)
      const removeIdxs = [...stepAnnotations.entries()]
        .filter(([, a]) => a.type === "remove")
        .map(([idx]) => idx)
        .sort((a, b) => b - a);
      for (const idx of removeIdxs) {
        steps.splice(idx, 1);
      }

      // Apply insertions (reverse order to preserve indices)
      const insertEntries = [...insertAnnotations.entries()].sort((a, b) => b[0] - a[0]);
      for (const [afterIdx, texts] of insertEntries) {
        steps.splice(afterIdx + 1, 0, ...texts);
      }

      const updated = await api.applySuggestion(journey.id, suggestion.id, steps);
      const mapped = mapApiJourney(updated);
      onJourneysChange(journeys.map((j) => (j.id === mapped.id ? mapped : j)));
      setEditSteps(steps.length > 0 ? steps : [EMPTY_STEP]);
      setLoadedId(null);
      setSuggestion(null);
      setStepAnnotations(new Map());
      setInsertAnnotations(new Map());
      onSuggestionResolved?.();
      toast("Steps updated", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to apply suggestions", "error");
    } finally {
      setApplyingSuggestion(false);
    }
  }

  async function handleDismissSuggestion() {
    if (!suggestion || !journey) return;
    try {
      await api.dismissSuggestion(journey.id, suggestion.id);
      setSuggestion(null);
      setStepAnnotations(new Map());
      setInsertAnnotations(new Map());
      onSuggestionResolved?.();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to dismiss suggestion", "error");
    }
  }

  // ── Render helpers for suggestion annotations ─────────────────────────

  function renderInsertionGhosts(afterIdx: number) {
    const texts = insertAnnotations.get(afterIdx);
    if (!texts) return null;
    return texts.map((text, ti) => (
      <div key={`insert-${afterIdx}-${ti}`} className="my-1.5">
        <div className="flex items-center gap-2">
          <div className="text-muted-foreground/10">
            <GripVertical className="h-4 w-4" />
          </div>
          <span className="text-sm font-bold text-emerald-400 w-4 text-center shrink-0">+</span>
          <div className="flex-1 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm text-foreground leading-snug">
            {text}
          </div>
          <div className="flex items-center gap-0.5">
            <button
              onClick={() => acceptInsert(afterIdx)}
              className="rounded p-1 text-muted-foreground/40 hover:text-emerald-400 hover:bg-emerald-400/10 transition"
              title="Accept"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => rejectInsert(afterIdx)}
              className="rounded p-1 text-muted-foreground/40 hover:text-red-400 hover:bg-red-400/10 transition"
              title="Reject"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    ));
  }

  function renderStepAnnotation(stepIdx: number) {
    const ann = stepAnnotations.get(stepIdx);
    if (!ann) return null;

    if (ann.type === "replace") {
      return (
        <div className="mt-0.5 ml-8">
          <div className="flex items-center gap-2 rounded-md bg-amber-500/10 border border-amber-500/20 px-3 py-1.5">
            <span className="text-sm text-amber-400/60 shrink-0 leading-none">≈</span>
            <span className="text-sm text-amber-200/80 flex-1 leading-snug">{ann.newText}</span>
            <button
              onClick={() => acceptReplace(stepIdx, ann.newText)}
              className="shrink-0 rounded p-0.5 text-amber-400/40 hover:text-emerald-400 transition"
              title="Accept"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => rejectAnnotation(stepIdx)}
              className="shrink-0 rounded p-0.5 text-amber-400/40 hover:text-red-400 transition"
              title="Reject"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="w-[28px] shrink-0" />
        </div>
      );
    }

    // remove
    return (
      <div className="mt-0.5 ml-8">
        <div className="flex items-center gap-2 rounded-md bg-red-500/10 border border-red-500/20 px-3 py-1">
          <span className="text-xs text-red-400/70 italic">Suggested removal</span>
          <div className="flex-1" />
          <button
            onClick={() => acceptRemove(stepIdx)}
            className="shrink-0 rounded p-0.5 text-red-400/40 hover:text-emerald-400 transition"
            title="Accept removal"
          >
            <Check className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => rejectAnnotation(stepIdx)}
            className="shrink-0 rounded p-0.5 text-red-400/40 hover:text-red-400 transition"
            title="Keep step"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      {onClose && (
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {isSkillMode && <Puzzle className="h-3.5 w-3.5 text-amber-400 shrink-0" />}
            <h3 className="text-sm font-semibold text-foreground truncate">
              {isNew ? `New ${label}` : `Edit ${label}`}
            </h3>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:text-foreground hover:bg-bg-hover transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Scrollable form content */}
      <div className={`flex-1 overflow-y-auto scrollbar-dark space-y-6 ${onClose ? "p-4" : "p-8"}`}>
        {/* Suggestion banner */}
        {hasSuggestions && (
            <div className="rounded-md border border-border-subtle bg-bg-subtle px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Sparkles className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                  <p className="text-[13px] text-foreground/80 leading-snug">
                    Approxima found optimizations to your steps
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={handleAcceptAll}
                    disabled={applyingSuggestion}
                    className="rounded px-2.5 py-1 text-xs font-medium text-foreground bg-bg-hover hover:bg-bg-focus transition disabled:opacity-50"
                  >
                    {applyingSuggestion ? <Loader2 className="h-3 w-3 animate-spin" /> : "Accept all"}
                  </button>
                  <button
                    onClick={handleDismissSuggestion}
                    className="rounded px-2.5 py-1 text-xs text-muted-foreground/50 hover:text-muted-foreground transition"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
        )}

        {/* Name */}
        <div>
          <label className="mb-1.5 block text-sm font-medium text-foreground">
            {label} name
          </label>
          <Input
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            placeholder={isSkillMode ? "e.g. Login as admin" : "e.g. User login flow"}
          />
        </div>

        {/* Goal — editable for existing journeys */}
        {!isNew && journey && (
          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              Goal
            </label>
            <VariableStepInput
              value={editGoal}
              onChange={setEditGoal}
              variables={variables}
              placeholder="Describe what this journey should test"
            />
            {editGoal.trim() && editGoal.trim() !== (journey.goal ?? "") && (
              <Button
                onClick={async () => {
                  setSaving(true);
                  try {
                    const goalText = editGoal.trim();
                    const updated = await api.updateJourney(journey.id, {
                      name: editName.trim(),
                      goal: goalText,
                      steps: [goalText],
                    });
                    const mapped = mapApiJourney(updated);
                    onJourneysChange(journeys.map((j) => j.id === mapped.id ? mapped : j));

                    const run = await api.createRun({ journeyId: journey.id, explore: true });
                    onRunCreated?.(run);

                    setExploring(true);
                    setExploringJourneyId(journey.id);
                    setExploringRunId(run.id);
                    setEditSteps([goalText]);
                    toast("Re-exploring with updated goal...", "success");
                  } catch (err) {
                    toast(err instanceof Error ? err.message : "Failed to re-explore", "error");
                  } finally {
                    setSaving(false);
                  }
                }}
                disabled={saving}
                size="sm"
                className="mt-2 w-full bg-violet-500/25 text-violet-300 hover:bg-violet-500/25 disabled:opacity-40"
              >
                {saving ? <Loader2 className="animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Re-explore & Rebuild Steps?
              </Button>
            )}
          </div>
        )}

        {/* Mode picker — only for new journeys, hidden during exploration */}
        {isNew && !isSkillMode && !exploring && (
          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              How do you want to create steps?
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCreateMode("explore")}
                className={`rounded-md border px-3 py-2.5 text-left transition ${
                  createMode === "explore"
                    ? "border-violet-500/40 bg-violet-500/10"
                    : "border-border-subtle bg-transparent hover:bg-bg-hover"
                }`}
              >
                <div className="flex items-center gap-2 mb-0.5">
                  <Sparkles className={`h-3.5 w-3.5 ${createMode === "explore" ? "text-violet-400" : "text-muted-foreground"}`} />
                  <span className={`text-sm font-medium ${createMode === "explore" ? "text-foreground" : "text-muted-foreground"}`}>Explore</span>
                </div>
                <p className="text-[11px] text-muted-foreground/60 leading-snug">Describe a goal, we build the steps</p>
              </button>
              <button
                type="button"
                onClick={() => setCreateMode("manual")}
                className={`rounded-md border px-3 py-2.5 text-left transition ${
                  createMode === "manual"
                    ? "border-violet-500/40 bg-violet-500/10"
                    : "border-border-subtle bg-transparent hover:bg-bg-hover"
                }`}
              >
                <div className="flex items-center gap-2 mb-0.5">
                  <ListOrdered className={`h-3.5 w-3.5 ${createMode === "manual" ? "text-violet-400" : "text-muted-foreground"}`} />
                  <span className={`text-sm font-medium ${createMode === "manual" ? "text-foreground" : "text-muted-foreground"}`}>Manual</span>
                </div>
                <p className="text-[11px] text-muted-foreground/60 leading-snug">Define each step yourself</p>
              </button>
            </div>
          </div>
        )}

        {/* Explore mode — goal textarea */}
        {isNew && !isSkillMode && createMode === "explore" && !exploring && (
          <div className="space-y-2.5">
            <VariableStepInput
              value={editGoal}
              onChange={setEditGoal}
              variables={variables}
              placeholder="e.g. Log in as $EMAIL and test the checkout flow make sure the checkout succeeds"
            />
            <Button
              onClick={handleExplore}
              disabled={saving || !editGoal.trim() || !editName.trim()}
              size="sm"
              className="w-full bg-violet-600 text-white hover:bg-violet-500 disabled:opacity-40"
            >
              {saving ? <Loader2 className="animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              Explore & Build Steps
            </Button>
          </div>
        )}

        {/* Exploration in progress */}
        {exploring && (
          <div className="rounded-md border border-violet-500/20 bg-violet-500/5 px-4 py-4 flex items-center gap-3">
            <Loader2 className="h-4 w-4 text-violet-400 animate-spin shrink-0" />
            <div>
              <p className="text-sm text-foreground/80">Exploring your app...</p>
              <p className="text-xs text-muted-foreground mt-0.5">The agent is navigating your app and building steps</p>
            </div>
          </div>
        )}

        {/* Steps — shown in manual mode for new, or always for existing */}
        {(createMode === "manual" || !isNew || isSkillMode) && !exploring && (
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label className="block text-sm font-medium text-foreground">
              Steps
            </label>
            {!isSkillMode && onToggleRecording && (
              <button
                type="button"
                onClick={onToggleRecording}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium border transition ${
                  recording
                    ? "border-red-500/30 bg-red-500/10 text-red-400"
                    : "border-border-subtle text-muted-foreground hover:bg-bg-hover hover:text-foreground"
                }`}
              >
                <Monitor className="h-3 w-3" />
                {recording ? "Stop recording" : "Record"}
              </button>
            )}
          </div>

          {!hasSuggestions && (
            <p className="mb-2 text-xs text-muted-foreground">
              Type <code className="rounded bg-bg-hover px-1 py-0.5 text-violet-400">$</code> to use variables and secrets in a step
            </p>
          )}

          {/* Insertions before first step */}
          {renderInsertionGhosts(-1)}

          <div className="flex gap-2">
          <div className="flex-1 min-w-0 space-y-1.5">
            {editSteps.map((step, i) => (
              <div key={i}>
                {/* Drop indicator above this step */}
                {dropTarget === i && dragFrom.current !== -1 && dragFrom.current !== i && dragFrom.current !== i - 1 && (
                  <div className="flex items-center gap-2 py-0.5">
                    <div className="h-0.5 w-full rounded-full bg-violet-500" />
                  </div>
                )}
                {/* The step input row */}
                <div
                  className={`flex items-center gap-2 rounded-md transition-opacity ${
                    dragFrom.current === i ? "opacity-50" : ""
                  }`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dropTarget !== i) setDropTarget(i);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                  }}
                >
                  {/* Only the grip is draggable. Making the whole row draggable
                      breaks click-to-position-caret inside the step textarea. */}
                  <div
                    className="cursor-grab active:cursor-grabbing text-muted-foreground/30 hover:text-muted-foreground/60 transition"
                    draggable
                    onDragStart={(e) => {
                      dragFrom.current = i;
                      e.dataTransfer.effectAllowed = "move";
                      // Drag the whole row, not just the grip handle.
                      const row = e.currentTarget.parentElement;
                      if (row) {
                        const rect = row.getBoundingClientRect();
                        e.dataTransfer.setDragImage(
                          row,
                          e.clientX - rect.left,
                          e.clientY - rect.top,
                        );
                      }
                      setDropTarget(-1);
                    }}
                    onDragEnd={() => {
                      const from = dragFrom.current;
                      if (from >= 0 && dropTarget >= 0 && from !== dropTarget) {
                        const to = dropTarget > from ? dropTarget - 1 : dropTarget;
                        reorderSteps(from, to);
                      }
                      dragFrom.current = -1;
                      setDropTarget(-1);
                    }}
                  >
                    <GripVertical className="h-4 w-4" />
                  </div>
                  <span className="text-xs text-muted-foreground/40 w-4 text-center shrink-0">
                    {i + 1}
                  </span>
                  {isSkillRef(step) ? (
                    <div
                      className={`flex-1 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-1.5${onNavigateToSkill ? " cursor-pointer hover:bg-amber-500/20 transition-colors" : ""}`}
                      onClick={() => onNavigateToSkill?.(step.skillId)}
                    >
                      <Puzzle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                      <span className="text-sm text-amber-300 font-medium truncate">
                        {skills.find((s) => s.id === step.skillId)?.name ?? "Unknown skill"}
                      </span>
                      <span className="text-[10px] text-amber-400/60 shrink-0">
                        {skills.find((s) => s.id === step.skillId)?.steps.filter((s): s is string => typeof s === "string").length ?? 0} steps
                      </span>
                    </div>
                  ) : (
                    <VariableStepInput
                      value={step}
                      onChange={(v) => handleStepChange(i, v)}
                      variables={variables}
                      placeholder={isSkillMode ? "e.g. Enter username in login field" : "e.g. Tap the login button"}
                      onKeyDown={(e) => handleStepKeyDown(i, e)}
                      ref={(el) => {
                        if (el) stepRefs.current.set(i, el);
                        else stepRefs.current.delete(i);
                      }}
                    />
                  )}
                  <button
                    onClick={() => removeStep(i)}
                    disabled={editSteps.length <= 1 && !isSkillRef(step)}
                    className="rounded p-1 text-muted-foreground/40 hover:text-red-400 hover:bg-red-400/10 transition disabled:opacity-20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Annotation on this step (replace or remove suggestion) */}
                {renderStepAnnotation(i)}

                {/* Insertions after this step */}
                {renderInsertionGhosts(i)}
              </div>
            ))}
          </div>
          {/* Completion curve gradient bar */}
          {completionCurve.length > 0 && (
            <div
              className="relative w-1.5 shrink-0 self-stretch cursor-default"
              onMouseMove={(e) => {
                const tip = e.currentTarget.querySelector<HTMLElement>("[data-bar-tip]");
                if (!tip) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const y = e.clientY - rect.top;
                tip.style.top = `${y}px`;
                const ratio = Math.min(y / rect.height, 1);
                const pctThrough = Math.round(ratio * 100);
                const bucketIdx = Math.min(
                  Math.floor(ratio * completionCurve.length),
                  completionCurve.length - 1,
                );
                const pctReach = Math.round(completionCurve[bucketIdx] * 100);
                tip.textContent = `${pctReach}% of runs reach here`;
              }}
            >
              <div
                className="h-full w-full rounded-full peer"
                style={{
                  background: (() => {
                    const stops = completionCurve.map((rate, i) => {
                      const pct = completionCurve.length <= 1 ? 50 : (i / (completionCurve.length - 1)) * 100;
                      return `rgba(74, 222, 128, ${rate * 0.7}) ${pct}%`;
                    });
                    return `linear-gradient(to bottom, ${stops.join(", ")})`;
                  })(),
                }}
              />
              <div
                data-bar-tip
                className="pointer-events-none absolute right-4 z-50 -translate-y-1/2 whitespace-nowrap rounded bg-zinc-900 border border-white/10 px-2 py-1 text-[10px] text-muted-foreground shadow-lg opacity-0 peer-hover:opacity-100 transition-opacity duration-150"
              />
            </div>
          )}
          </div>
          {/* Drop indicator after last step */}
          {dropTarget === editSteps.length && dragFrom.current !== -1 && dragFrom.current !== editSteps.length - 1 && (
            <div className="flex items-center gap-2 py-0.5">
              <div className="h-0.5 w-full rounded-full bg-violet-500" />
            </div>
          )}
          {/* Invisible drop zone for dropping after last step */}
          <div
            className="h-2"
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (dropTarget !== editSteps.length) setDropTarget(editSteps.length);
            }}
            onDrop={(e) => e.preventDefault()}
          />
          {runStats && (
            <p className="mt-1.5 flex items-center justify-end gap-1 text-[11px] text-muted-foreground/30">
              <Activity className="h-3 w-3" />
              {Math.round((runStats.passed / runStats.total) * 100)}% of runs finish
            </p>
          )}
          <div className="mt-2 flex items-center gap-2">
            <button
              onClick={addStep}
              className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-muted-foreground transition hover:bg-bg-subtle hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              Add step
            </button>
            {!isSkillMode && (
              <span className="relative" data-skill-dropdown>
                <button
                  onClick={() => skills.length > 0 && setShowSkillDropdown(!showSkillDropdown)}
                  disabled={skills.length === 0}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition ${skills.length > 0 ? "text-amber-400/70 hover:bg-amber-500/10 hover:text-amber-400" : "text-muted-foreground/30 cursor-not-allowed"}`}
                >
                  <Puzzle className="h-3.5 w-3.5" />
                  Add skill
                </button>
                {showSkillDropdown && (
                  <div
                    data-skill-dropdown
                    className="absolute bottom-full left-0 mb-1 rounded-md border border-border-subtle bg-card shadow-lg py-1 w-48 z-10"
                  >
                    {skills.map((skill) => (
                      <button
                        key={skill.id}
                        onClick={() => insertSkill(skill.id)}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-xs transition hover:bg-bg-subtle"
                      >
                        <Puzzle className="h-3 w-3 text-amber-400" />
                        <span className="text-foreground truncate">{skill.name}</span>
                        <span className="ml-auto text-muted-foreground/50 text-[10px]">
                          {skill.steps.filter((s): s is string => typeof s === "string").length} steps
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </span>
            )}
          </div>
        </div>
        )}

        {/* Suites — only for existing journeys (not skills) */}
        {!isNew && !isSkillMode && journey && suites.length > 0 && (
          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              Suites
            </label>
            <div className="space-y-1.5">
              {suites.map((suite) => {
                const isInSuite = suite.journeyIds.includes(journey.id);
                return (
                  <div
                    key={suite.id}
                    className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm transition ${
                      isInSuite
                        ? "border-cyan-500/20 bg-cyan-500/[0.06] text-foreground"
                        : "border-border-subtle text-muted-foreground/50"
                    }`}
                  >
                    <Route className={`h-3.5 w-3.5 shrink-0 ${isInSuite ? "text-cyan-400/60" : "text-muted-foreground/20"}`} />
                    <span className="truncate">{suite.name}</span>
                    {isInSuite ? (
                      <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-cyan-400/60" />
                    ) : (
                      <button
                        onClick={async () => {
                          if (!onSuiteAddJourney || addingSuiteId) return;
                          setAddingSuiteId(suite.id);
                          try {
                            await onSuiteAddJourney(suite.id, journey.id);
                          } catch (err) {
                            toast(err instanceof Error ? err.message : "Failed to add to suite", "error");
                          } finally {
                            setAddingSuiteId(null);
                          }
                        }}
                        disabled={addingSuiteId === suite.id}
                        className="ml-auto shrink-0 rounded px-2 py-0.5 text-[10px] uppercase tracking-wider font-mono-jetbrains text-cyan-400/60 hover:text-cyan-400 hover:bg-cyan-500/10 transition disabled:opacity-40"
                      >
                        {addingSuiteId === suite.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          "Add"
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Action buttons — pinned to bottom */}
      <div className={`flex flex-col gap-2 border-t border-border-subtle shrink-0 ${onClose ? "px-4 py-3" : "px-8 py-4"}`}>
        <Button
          onClick={handleSave}
          disabled={saving || !hasChanges}
          size="sm"
          className={`w-full ${hasChanges ? "bg-white text-black hover:bg-white/90" : "bg-bg-hover text-muted-foreground"}`}
        >
          {saving && <Loader2 className="animate-spin" />}
          {isNew ? `Create ${label}` : "Save Changes"}
        </Button>
        {!isNew && journey && (
          confirmDelete ? (
            <div className="flex items-center gap-2">
              <Button
                onClick={() => { setConfirmDelete(false); handleDelete(); }}
                disabled={deleting}
                variant="red"
                size="sm"
                className="flex-1"
              >
                {deleting && <Loader2 className="animate-spin" />}
                Yes, Delete
              </Button>
              <Button
                onClick={() => setConfirmDelete(false)}
                variant="ghost"
                size="sm"
                className="flex-1 text-muted-foreground"
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              onClick={() => setConfirmDelete(true)}
              variant="red-ghost"
              size="sm"
              className="w-full"
            >
              <Trash2 />
              Delete {label}
            </Button>
          )
        )}
      </div>
    </div>
  );
}
