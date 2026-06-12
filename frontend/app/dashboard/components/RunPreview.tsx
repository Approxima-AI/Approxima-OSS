"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { JourneyRunInfo, StepLog } from "@/lib/types";
import { ScreencastPlayer, type CaptionEvent } from "./ScreencastPlayer";
import { EmptyState } from "@/components/ui/empty-state";
import { Loader2, CheckCircle2, XCircle, Square, Monitor, ListOrdered, X, Volume2, VolumeX } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { StepLogList } from "./StepLogList";
import { ErrorState } from "@/components/ui/error-state";
import { api, type ApiVariable } from "@/lib/api";
import { replaceVariableValues } from "./variable-parsing";

/** Play a short two-tone success chime using Web Audio API */
function playPassChime() {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;

    for (const [freq, start] of [[660, 0], [880, 0.12]] as const) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.18, now + start);
      gain.gain.exponentialRampToValueAtTime(0.001, now + start + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + 0.2);
    }

    setTimeout(() => ctx.close(), 500);
  } catch {}
}

// --- TTS ---

const PREFERRED_VOICES = [
  "Google UK English Female",
  "Google UK English Male",
  "Google US English",
  "Samantha", // macOS
  "Karen",    // macOS Australian
  "Daniel",   // macOS British
  "Moira",    // macOS Irish
  "Tessa",    // macOS South African
];

function pickBestVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  for (const name of PREFERRED_VOICES) {
    const v = voices.find((v) => v.name === name);
    if (v) return v;
  }
  return (
    voices.find((v) => v.lang.startsWith("en") && !v.localService) ??
    voices.find((v) => v.lang.startsWith("en")) ??
    null
  );
}

function useCaptionTTS(captions: CaptionEvent[], enabled: boolean) {
  const prevTextRef = useRef<string>("");
  const voiceRef = useRef<SpeechSynthesisVoice | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const resolve = () => { voiceRef.current = pickBestVoice(); };
    resolve();
    window.speechSynthesis.addEventListener("voiceschanged", resolve);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", resolve);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    if (!enabled) {
      window.speechSynthesis.cancel();
      return;
    }
    const last = captions[captions.length - 1];
    if (!last || last.type !== "thinking") return;
    if (last.text === prevTextRef.current) return;
    prevTextRef.current = last.text;

    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(last.text);
    if (voiceRef.current) utterance.voice = voiceRef.current;
    utterance.rate = 1.15;
    utterance.pitch = 1;
    window.speechSynthesis.speak(utterance);
  }, [captions, enabled]);
}

// --- Small UI pieces ---

interface RunPreviewProps {
  run: JourneyRunInfo | null;
  journeyName: string | null;
  journeySteps?: string[];
  appId?: string;
  onRunUpdate?: (updated: JourneyRunInfo) => void;
  onClose?: () => void;
  hideHeader?: boolean;
  /** Custom view rendered instead of the default completed/error states */
  completedView?: React.ReactNode;
}

function sessionStatusText(_sessionStatus?: string): string {
  return "Launching browser...";
}

function StatusPlaceholder({ color, icon, label, detail }: { color: string; icon: React.ReactNode; label: string; detail?: string }) {
  return (
    <div className={`flex h-full flex-col items-center justify-center gap-2 px-6 text-center ${color}`}>
      {icon}
      <p className="text-sm font-medium">{label}</p>
      {detail && <p className="text-xs text-muted-foreground max-w-md">{detail}</p>}
    </div>
  );
}

/** Renders remaining journey steps that never ran (used in stopped/error states) */
function RemainingSteps({ journeySteps, completedCount }: { journeySteps?: string[]; completedCount: number }) {
  if (!journeySteps) return null;
  const remaining = journeySteps.slice(completedCount);
  if (remaining.length === 0) return null;
  return (
    <>
      {remaining.map((step, i) => (
        <div key={`remaining-${i}`} className="rounded-md border border-border-faint opacity-30">
          <div className="flex items-start gap-2 p-3">
            <div className="h-4 w-4 shrink-0 mt-0.5 rounded-full border border-border-subtle" />
            <span className="text-sm text-muted-foreground">{step}</span>
          </div>
        </div>
      ))}
    </>
  );
}

// --- CurrentStepOverlay ---

function CurrentStepOverlay({ logs, journeySteps, statusDetail, lastCaption }: { logs?: JourneyRunInfo["logs"]; journeySteps?: string[]; statusDetail?: string; lastCaption?: CaptionEvent | null }) {
  const completedCount = logs?.length ?? 0;
  const currentStep = journeySteps?.[completedCount];
  const label = currentStep ?? statusDetail ?? "Running...";
  const [expanded, setExpanded] = useState(false);

  const prevCountRef = useRef(completedCount);
  const [flash, setFlash] = useState<"green" | "red" | null>(null);

  useEffect(() => {
    if (completedCount > prevCountRef.current && logs && logs.length > 0) {
      const latest = logs[logs.length - 1];
      const color = latest.status === "pass" ? "green" : "red";
      setFlash(color);
      const timer = setTimeout(() => setFlash(null), 800);
      prevCountRef.current = completedCount;
      return () => clearTimeout(timer);
    }
    prevCountRef.current = completedCount;
  }, [completedCount, logs]);

  const checkMatch = statusDetail?.match(/Check (\d+)\/(\d+)/);
  const prevCheckCountRef = useRef(0);

  useEffect(() => {
    if (!checkMatch) return;
    const current = parseInt(checkMatch[1], 10);
    if (current > prevCheckCountRef.current) {
      setFlash("green");
      const timer = setTimeout(() => setFlash(null), 800);
      prevCheckCountRef.current = current;
      return () => clearTimeout(timer);
    }
    prevCheckCountRef.current = current;
  }, [checkMatch?.[1]]);

  useEffect(() => {
    if (!lastCaption) return;
    if (lastCaption.type === "check" || lastCaption.type === "step") {
      const isPass = lastCaption.text.startsWith("PASS");
      const isFail = lastCaption.text.startsWith("FAIL");
      if (isPass || isFail) {
        setFlash(isPass ? "green" : "red");
        if (isPass) playPassChime();
        const timer = setTimeout(() => setFlash(null), 800);
        return () => clearTimeout(timer);
      }
    }
  }, [lastCaption]);

  const flashBorder = flash === "green"
    ? "border-green-400/60 shadow-[0_0_12px_rgba(52,211,153,0.3)]"
    : flash === "red"
    ? "border-red-400/60 shadow-[0_0_12px_rgba(248,113,113,0.3)]"
    : "border-border-subtle";

  const hasSteps = journeySteps && journeySteps.length > 0;
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!expanded || !listRef.current) return;
    const activeEl = listRef.current.querySelector("[data-active]");
    activeEl?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [expanded, completedCount]);

  return (
    <div className="absolute top-3 right-3 z-10 flex flex-col items-end w-72">
      <button
        type="button"
        onClick={() => hasSteps && setExpanded((v) => !v)}
        className={`flex items-center gap-2 rounded-md bg-black/70 backdrop-blur-sm border px-3 py-1.5 transition-all duration-300 w-full ${flashBorder} ${hasSteps ? "cursor-pointer hover:bg-bg-subtle" : "cursor-default"}`}
      >
        <Loader2 className="h-3 w-3 shrink-0 text-blue-400 animate-spin" />
        <span className="text-xs text-white truncate">{label}</span>
        {hasSteps && (
          <span className="text-[10px] text-white/50 shrink-0 tabular-nums">{completedCount}/{journeySteps.length}</span>
        )}
      </button>

      {hasSteps && (
        <div
          className="mt-1 w-72 rounded-lg bg-black/70 backdrop-blur-sm border border-border-subtle overflow-hidden transition-all duration-300 ease-in-out origin-top"
          style={{
            maxHeight: expanded ? "260px" : "0px",
            opacity: expanded ? 1 : 0,
            borderWidth: expanded ? undefined : 0,
            marginTop: expanded ? undefined : 0,
            padding: expanded ? undefined : 0,
          }}
        >
          <div ref={listRef} className="overflow-y-auto py-1.5 px-1.5" style={{ maxHeight: "260px" }}>
            {journeySteps.map((step, i) => {
              const log = logs?.[i];
              const isCurrent = i === completedCount;
              return (
                <div
                  key={i}
                  {...(isCurrent ? { "data-active": true } : {})}
                  className={`flex items-start gap-2 rounded-md px-2 py-1.5 transition-colors duration-200 ${isCurrent ? "bg-bg-hover" : ""}`}
                >
                  <div className="h-4 w-4 shrink-0 mt-px flex items-center justify-center">
                    {log ? (
                      log.status === "pass" ? (
                        <svg className="h-4 w-4 text-green-400" viewBox="0 0 16 16" fill="none">
                          <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" fill="currentColor" fillOpacity="0.15" />
                          <path d="M5 8l2 2 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      ) : (
                        <svg className="h-4 w-4 text-red-400" viewBox="0 0 16 16" fill="none">
                          <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" fill="currentColor" fillOpacity="0.15" />
                          <path d="M6 6l4 4M10 6l-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                      )
                    ) : isCurrent ? (
                      <Loader2 className="h-3.5 w-3.5 text-blue-400 animate-spin" />
                    ) : (
                      <div className="h-3.5 w-3.5 rounded-full border-[1.5px] border-white/20" />
                    )}
                  </div>
                  <span className={`text-xs leading-snug ${log ? "text-white/70" : isCurrent ? "text-white" : "text-white/30"}`}>
                    {step}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** YouTube-style closed-caption overlay */
function CaptionOverlay({ captions }: { captions: CaptionEvent[] }) {
  const filtered = captions.filter((c) => c.type !== "tool");
  if (filtered.length === 0) return null;

  const text = filtered[filtered.length - 1].text;

  return (
    <div className="absolute bottom-[8%] inset-x-0 z-10 flex justify-center pointer-events-none px-8">
      <div
        className="max-w-[80%] text-[1.15rem] font-medium leading-relaxed text-white text-center rounded line-clamp-3"
        style={{ backgroundColor: "rgba(8, 8, 8, 0.78)", padding: "6px 14px" }}
      >
        {text}
      </div>
    </div>
  );
}

// --- RunContent: the state machine ---

export interface RunContentProps {
  run: JourneyRunInfo;
  journeySteps?: string[];
  captions: CaptionEvent[];
  onCaption: (event: CaptionEvent) => void;
  screenshotsLoading?: boolean;
  screenshotLoadFailed?: boolean;
  /** Custom view rendered instead of the default completed/error states */
  completedView?: React.ReactNode;
}

export function RunContent({
  run,
  journeySteps,
  captions,
  onCaption,
  screenshotsLoading = false,
  screenshotLoadFailed = false,
  completedView,
}: RunContentProps) {
  const lastCaption = captions[captions.length - 1] ?? null;
  const completedCount = run.logs?.length ?? 0;

  if (run.status === "queued") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
        <ListOrdered className="h-8 w-8 text-purple-400" />
        <p className="text-sm text-purple-400">{run.status_detail ?? "Waiting in queue..."}</p>
        {!run.status_detail && (
          <p className="text-xs opacity-60">Will start when the current session finishes</p>
        )}
      </div>
    );
  }

  if (run.status === "pending") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
        <Spinner size={48} label={false} />
        <p className="text-sm">{sessionStatusText(run.session_status)}</p>
        <p className="text-xs opacity-60">This may take a few minutes</p>
      </div>
    );
  }

  if (run.status === "running") {
    // Screencast stream (web runner)
    if (run.session_id && run.session_manager_url) {
      return (
        <div className="relative h-full">
          <CurrentStepOverlay logs={run.logs} journeySteps={journeySteps} statusDetail={run.status_detail} lastCaption={lastCaption} />
          <ScreencastPlayer sessionId={run.session_id} sessionManagerUrl={run.session_manager_url} onCaption={onCaption} />
          <CaptionOverlay captions={captions} />
        </div>
      );
    }

    // No stream yet — show step list if we have data, otherwise a spinner
    if (run.logs?.length > 0 || (journeySteps && journeySteps.length > 0)) {
      return (
        <div className="flex h-full flex-col overflow-y-auto p-4 gap-2">
          {run.status_detail && (
            <p className="text-xs text-muted-foreground mb-1">{run.status_detail}</p>
          )}
          <StepLogList
            logs={run.logs ?? []}
            screenshotsLoading={screenshotsLoading}
            screenshotLoadFailed={screenshotLoadFailed}
          />
          {journeySteps && (() => {
            const pending = journeySteps.slice(completedCount);
            return pending.map((step, i) => (
              <div key={`pending-${i}`} className="rounded-md border border-border-faint opacity-40">
                <div className="flex items-start gap-2 p-3">
                  {i === 0 ? (
                    <Loader2 className="h-4 w-4 shrink-0 mt-0.5 text-yellow-400 animate-spin" />
                  ) : (
                    <div className="h-4 w-4 shrink-0 mt-0.5 rounded-full border border-border-subtle" />
                  )}
                  <span className="text-sm text-muted-foreground">{step}</span>
                </div>
              </div>
            ));
          })()}
        </div>
      );
    }

    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-blue-400">
        <Spinner size={48} label={false} />
        <p className="text-sm">{run.status_detail ?? "Running..."}</p>
      </div>
    );
  }

  // Terminal states — use completedView if provided
  if (completedView && (run.status === "passed" || run.status === "failed" || run.status === "stopped" || run.status === "error" || run.status === "timeout")) {
    return <>{completedView}</>;
  }

  if (run.status === "passed" || run.status === "failed") {
    if (run.logs?.length > 0) {
      return (
        <div className="flex h-full flex-col overflow-y-auto p-4 gap-3">
          <StepLogList
            logs={run.logs}
            screenshotsLoading={screenshotsLoading}
            screenshotLoadFailed={screenshotLoadFailed}
          />
        </div>
      );
    }
    const passed = run.status === "passed";
    return (
      <StatusPlaceholder
        color={passed ? "text-green-400" : "text-red-400"}
        icon={passed ? <CheckCircle2 className="h-12 w-12" /> : <XCircle className="h-12 w-12" />}
        label={`Journey ${passed ? "Passed" : "Failed"}`}
      />
    );
  }

  if (run.status === "stopped") {
    if (!run.logs || run.logs.length === 0) {
      return <StatusPlaceholder color="text-zinc-400" icon={<Square className="h-12 w-12" />} label="Journey Stopped" />;
    }
    return (
      <div className="flex h-full flex-col overflow-y-auto p-4 gap-2">
        <StepLogList
          logs={run.logs}
          screenshotsLoading={screenshotsLoading}
          screenshotLoadFailed={screenshotLoadFailed}
        />
        <RemainingSteps journeySteps={journeySteps} completedCount={completedCount} />
        <div className="mt-2 rounded-md border border-zinc-400/20 bg-zinc-400/[0.04] p-3 flex items-center gap-2 text-zinc-400">
          <Square className="h-4 w-4 shrink-0" />
          <span className="text-sm font-medium">Journey stopped</span>
        </div>
      </div>
    );
  }

  if (run.status === "error" || run.status === "timeout") {
    return (
      <div className="flex h-full flex-col overflow-y-auto p-4 gap-2">
        {run.logs?.length > 0 && (
          <StepLogList
            logs={run.logs}
            screenshotsLoading={screenshotsLoading}
            screenshotLoadFailed={screenshotLoadFailed}
          />
        )}
        <RemainingSteps journeySteps={journeySteps} completedCount={completedCount} />
        <ErrorState
          compact
          title={run.status === "error" ? "Infrastructure error" : "Session timed out"}
          detail={run.status_detail}
          className="mt-2 rounded-md border border-orange-400/20 bg-orange-400/[0.04]"
        />
      </div>
    );
  }

  return null;
}

// --- Main component ---

export function RunPreview({ run, journeyName, journeySteps, appId, onClose, hideHeader, completedView }: RunPreviewProps) {
  const [captions, setCaptions] = useState<CaptionEvent[]>([]);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [variables, setVariables] = useState<ApiVariable[]>([]);
  // Presigned logs fetched from the single-run endpoint. List endpoints return
  // raw S3 keys, so we have to ask /api/runs/:id for URLs the browser can load.
  // See api/src/lib/s3.ts for the presigning logic.
  const [presignedLogs, setPresignedLogs] = useState<StepLog[] | null>(null);
  const [presignedFetchState, setPresignedFetchState] = useState<"idle" | "loading" | "loaded" | "error">("idle");

  // Fetch variables once for secret redaction
  useEffect(() => {
    if (!appId) return;
    api.getVariables(appId).then(setVariables).catch(() => {});
  }, [appId]);

  // Fetch presigned logs whenever the run id or log count changes. Errors are
  // logged so a broken presigner doesn't degrade silently into a broken <img>.
  useEffect(() => {
    setPresignedLogs(null);
    const runId = run?.id;
    setPresignedFetchState(runId ? "loading" : "idle");
    if (!runId) return;
    let cancelled = false;
    api.getRun(runId)
      .then((fetched) => {
        if (cancelled) return;
        if (Array.isArray(fetched.logs)) {
          setPresignedLogs(fetched.logs as unknown as StepLog[]);
        }
        setPresignedFetchState("loaded");
      })
      .catch((err) => {
        if (cancelled) return;
        setPresignedFetchState("error");
        console.error("[RunPreview] failed to fetch presigned logs:", err);
      });
    return () => { cancelled = true; };
  }, [run?.id, run?.logs?.length]);

  const secretVars = useMemo(
    () => variables.filter((v) => v.isSecret),
    [variables],
  );

  const redact = useCallback(
    (text: string) => secretVars.length > 0 ? replaceVariableValues(text, secretVars) : text,
    [secretVars],
  );

  const handleCaption = useCallback((event: CaptionEvent) => {
    setCaptions((prev) => [
      ...prev.slice(-49),
      secretVars.length > 0 ? { ...event, text: redact(event.text) } : event,
    ]);
  }, [secretVars, redact]);

  // Redact secret values from journey steps and run logs
  const redactedSteps = useMemo(
    () => journeySteps?.map(redact),
    [journeySteps, redact],
  );
  // Merge presigned logs (if available) with redaction. Redaction must run
  // AFTER the presigned-fetch swap, otherwise the unredacted server response
  // would leak secret values that the raw logs had already stripped.
  const redactedRun = useMemo(() => {
    if (!run) return run;
    const baseLogs = (presignedLogs ?? run.logs ?? []) as StepLog[];
    const finalLogs = secretVars.length > 0
      ? baseLogs.map((log) => ({
          ...log,
          step: redact(log.step),
          ...(log.reason && { reason: redact(log.reason) }),
        }))
      : baseLogs;
    return finalLogs === run.logs ? run : { ...run, logs: finalLogs };
  }, [run, secretVars, redact, presignedLogs]);
  const screenshotsLoading = presignedFetchState === "loading";
  const screenshotLoadFailed = presignedFetchState === "error";

  useCaptionTTS(captions, ttsEnabled);

  const prevRunId = useRef(run?.id);
  useEffect(() => {
    if (run?.id !== prevRunId.current) {
      setCaptions([]);
      prevRunId.current = run?.id;
    }
  }, [run?.id]);

  if (!run) {
    return (
      <EmptyState
        icon={<Monitor className="h-8 w-8" />}
        message="Select a run to preview"
        className="h-full"
      />
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      {!hideHeader && (
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3 shrink-0">
          <p className="text-sm font-medium text-foreground truncate">
            {journeyName ?? run.journey_id ?? "Run"}
          </p>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground capitalize">{run.status}</span>
            {run.status === "running" && (
              <button
                onClick={() => setTtsEnabled((v) => !v)}
                className="rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-bg-hover transition"
                title={ttsEnabled ? "Mute agent narration" : "Enable agent narration"}
              >
                {ttsEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
              </button>
            )}
            {onClose && (
              <button
                onClick={onClose}
                className="rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-bg-hover transition"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Content */}
      <div className="flex-1 min-h-0">
        <RunContent
          run={redactedRun!}
          journeySteps={redactedSteps}
          captions={captions}
          onCaption={handleCaption}
          screenshotsLoading={screenshotsLoading}
          screenshotLoadFailed={screenshotLoadFailed}
          completedView={completedView}
        />
      </div>
    </div>
  );
}
