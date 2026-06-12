"use client";

import { useState, useEffect, useCallback, useMemo, Fragment } from "react";
import {
  api,
  AdminSession,
  AdminRunnerHealth,
  AdminDailyCost,
  ShadowComparisonResponse,
  ShadowDisagreementPair,
  ShadowDisagreementRunSide,
  PairedMetric,
} from "@/lib/api";
import { timeAgo } from "@/lib/run-utils";
import { usePolling } from "@/lib/use-polling";
import { useToast } from "@/components/ui/toast";
import { EmptyState } from "@/components/ui/empty-state";
import { DataTable, DataTableHeader, DataTableHead, DataTableBody, DataTableRow, DataTableCell } from "@/components/ui/data-table";
import { Loader2, RefreshCw, Trash2, ExternalLink, AlertTriangle, ChevronRight, ChevronDown, Check, X } from "lucide-react";
import { Badge, BadgeColor } from "@/components/ui/badge";
import { AVAILABLE_VERSIONS } from "../../../../shared/agent-versions";

const statusBadgeColor: Record<string, BadgeColor> = {
  launching: "yellow",
  ready: "green",
  error: "red",
  stopped: "zinc",
};


function formatShortDate(dateStr: string) {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}


// ── Area Chart (single series, for daily costs) ────────────────

function AreaChart({ costs }: { costs: AdminDailyCost[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (costs.length === 0) {
    return <EmptyState message="No cost data yet" />;
  }

  const totalCost = costs.reduce((sum, c) => sum + c.totalCost, 0);
  const maxCost = Math.max(...costs.map((c) => c.totalCost), 0.01);

  const W = 600;
  const H = 160;
  const padL = 48;
  const padR = 16;
  const padT = 12;
  const padB = 28;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;

  function x(i: number) {
    return padL + (costs.length === 1 ? chartW / 2 : (i / (costs.length - 1)) * chartW);
  }
  function y(v: number) {
    return padT + chartH - (v / maxCost) * chartH;
  }

  const points = costs.map((c, i) => ({ x: x(i), y: y(c.totalCost) }));
  const lineD = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
  const areaD = `${lineD} L${points[points.length - 1].x},${y(0)} L${points[0].x},${y(0)} Z`;

  const gridLines = 4;
  const gridValues = Array.from({ length: gridLines + 1 }, (_, i) => (maxCost / gridLines) * i);

  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between">
        <span className="text-xs text-muted-foreground">
          Last {costs.length} day{costs.length !== 1 ? "s" : ""}
        </span>
        <span className="text-sm font-medium font-mono text-foreground">
          ${totalCost.toFixed(2)}
        </span>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" preserveAspectRatio="xMidYMid meet">
          {gridValues.map((v) => (
            <g key={v}>
              <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="currentColor" strokeOpacity={0.08} />
              <text x={padL - 6} y={y(v) + 3} textAnchor="end" className="fill-current opacity-30" style={{ fontSize: 9, fontFamily: "monospace" }}>
                ${v.toFixed(2)}
              </text>
            </g>
          ))}

          <defs>
            <linearGradient id="costGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#60a5fa" stopOpacity={0.2} />
              <stop offset="100%" stopColor="#60a5fa" stopOpacity={0} />
            </linearGradient>
          </defs>
          <path d={areaD} fill="url(#costGrad)" />
          <path d={lineD} fill="none" stroke="#60a5fa" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

          {points.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={hoveredIdx === i ? 4 : 2} fill="#60a5fa" opacity={hoveredIdx === i ? 1 : 0.6} />
          ))}

          {costs.map((_, i) => (
            <rect
              key={i}
              x={x(i) - chartW / costs.length / 2}
              y={padT}
              width={chartW / costs.length}
              height={chartH}
              fill="transparent"
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
            />
          ))}

          {hoveredIdx !== null && (
            <line x1={x(hoveredIdx)} x2={x(hoveredIdx)} y1={padT} y2={padT + chartH} stroke="currentColor" strokeOpacity={0.15} strokeDasharray="3,3" />
          )}

          {costs.length <= 15
            ? costs.map((c, i) => (
                <text key={c.date} x={x(i)} y={H - 4} textAnchor="middle" className="fill-current opacity-30" style={{ fontSize: 9, fontFamily: "monospace" }}>
                  {formatShortDate(c.date)}
                </text>
              ))
            : [0, Math.floor(costs.length / 2), costs.length - 1].map((i) => (
                <text key={i} x={x(i)} y={H - 4} textAnchor="middle" className="fill-current opacity-30" style={{ fontSize: 9, fontFamily: "monospace" }}>
                  {formatShortDate(costs[i].date)}
                </text>
              ))
          }
        </svg>

        {hoveredIdx !== null && (
          <div
            className="pointer-events-none absolute z-10"
            style={{
              left: `${(x(hoveredIdx) / W) * 100}%`,
              top: 0,
              transform: "translateX(-50%)",
            }}
          >
            <div className="rounded-lg border border-border-subtle bg-card-bg px-3 py-2 shadow-lg">
              <p className="text-[10px] font-mono text-muted-foreground">{formatShortDate(costs[hoveredIdx].date)}</p>
              <p className="text-xs font-mono text-foreground">${costs[hoveredIdx].totalCost.toFixed(2)}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Helpers ─────────────────────────────────────────────────────


// ── Shadow vs Prod Agent Version Comparison ────────────────────

const SHADOW_AGENT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "journey", label: "journey" },
];

const SHADOW_SINCE_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 7, label: "Last 7 days" },
  { value: 30, label: "Last 30 days" },
  { value: 90, label: "Last 90 days" },
];

function formatMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

function formatTokens(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function formatNum(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toFixed(digits);
}

function formatDelta(
  delta: number | null | undefined,
  kind: "ms" | "count" | "tokens",
): { text: string; sign: number } {
  if (delta == null || !Number.isFinite(delta)) return { text: "—", sign: 0 };
  const sign = delta > 0 ? 1 : delta < 0 ? -1 : 0;
  const prefix = sign > 0 ? "+" : sign < 0 ? "−" : "";
  const abs = Math.abs(delta);
  if (kind === "ms") return { text: `${prefix}${formatMs(abs).replace(/^/, "")}`, sign };
  if (kind === "tokens") return { text: `${prefix}${formatTokens(abs)}`, sign };
  return { text: `${prefix}${Math.round(abs)}`, sign };
}

function formatP(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return "—";
  if (p < 0.001) return "<0.001";
  if (p < 0.01) return p.toFixed(3);
  return p.toFixed(2);
}

function AgreementMatrix({
  matrix,
}: {
  matrix: ShadowComparisonResponse["correctness"]["matrix"];
}) {
  const cell = (
    value: number,
    color: "green" | "zinc" | "amber" | "blue",
    label: string,
  ) => {
    const colorClass: Record<string, string> = {
      green: "bg-emerald-500/10 text-emerald-300 border-emerald-400/30",
      zinc: "bg-zinc-500/10 text-zinc-300 border-zinc-400/20",
      amber: "bg-amber-500/10 text-amber-300 border-amber-400/30",
      blue: "bg-sky-500/10 text-sky-300 border-sky-400/30",
    };
    return (
      <div
        className={`flex h-20 flex-col items-center justify-center rounded-md border ${colorClass[color]}`}
      >
        <span className="text-2xl font-mono font-semibold">{value}</span>
        <span className="mt-0.5 text-[9px] uppercase tracking-wider opacity-70">{label}</span>
      </div>
    );
  };

  return (
    <div className="grid grid-cols-[auto_1fr_1fr] gap-2 text-xs">
      <div />
      <div className="text-center text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains">
        shadow pass
      </div>
      <div className="text-center text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains">
        shadow fail
      </div>

      <div className="flex items-center justify-end pr-2 text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains">
        prod pass
      </div>
      {cell(matrix.bothPass, "green", "both pass")}
      {cell(matrix.prodPassShadowFail, "amber", "regression")}

      <div className="flex items-center justify-end pr-2 text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains">
        prod fail
      </div>
      {cell(matrix.prodFailShadowPass, "blue", "upgrade")}
      {cell(matrix.bothFail, "zinc", "both fail")}
    </div>
  );
}

function ScoreboardCard({ data }: { data: ShadowComparisonResponse }) {
  const { correctness } = data;
  const prodRate = correctness.prodPassRate.value;
  const shadowRate = correctness.shadowPassRate.value;
  const delta =
    prodRate != null && shadowRate != null ? (shadowRate - prodRate) * 100 : null;
  const p = correctness.mcnemar.p;
  const sig = p != null && p < 0.05;

  // Verdict rules from the plan
  let verdictLabel = "inconclusive";
  let verdictColor: BadgeColor = "zinc";
  if (sig && delta != null && delta > 0) {
    verdictLabel = "shadow wins (significant)";
    verdictColor = "green";
  } else if (sig && delta != null && delta < 0) {
    verdictLabel = "shadow regresses (significant)";
    verdictColor = "red";
  } else if (correctness.regressionRisk > 0 && correctness.upgradeValue === 0) {
    verdictLabel = "pure regression risk — do not promote";
    verdictColor = "red";
  } else if (correctness.upgradeValue > 0 && correctness.regressionRisk === 0) {
    verdictLabel = "no regressions, some upgrades";
    verdictColor = "green";
  }

  const deltaText =
    delta == null ? "—" : `${delta >= 0 ? "+" : ""}${delta.toFixed(1)}pp`;

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-md border border-amber-400/30 bg-amber-500/10 p-3">
          <div className="text-[10px] font-medium uppercase tracking-widest text-amber-300/70 font-mono-jetbrains">
            Regression risk
          </div>
          <div className="mt-1 text-3xl font-mono font-semibold text-amber-300">
            {correctness.regressionRisk}
          </div>
        </div>
        <div className="rounded-md border border-sky-400/30 bg-sky-500/10 p-3">
          <div className="text-[10px] font-medium uppercase tracking-widest text-sky-300/70 font-mono-jetbrains">
            Upgrade value
          </div>
          <div className="mt-1 text-3xl font-mono font-semibold text-sky-300">
            {correctness.upgradeValue}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div>
          <div className="text-[10px] uppercase tracking-widest text-text-dim font-mono-jetbrains">
            Pass-rate Δ
          </div>
          <div
            className={`mt-0.5 font-mono ${
              delta == null ? "text-muted-foreground" : delta > 0 ? "text-emerald-300" : delta < 0 ? "text-red-300" : "text-foreground"
            }`}
          >
            {deltaText}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-widest text-text-dim font-mono-jetbrains">
            McNemar p ({correctness.mcnemar.method})
          </div>
          <div className="mt-0.5 font-mono text-foreground">{formatP(p)}</div>
        </div>
      </div>

      <div className="mt-1">
        <Badge color={verdictColor}>{verdictLabel}</Badge>
      </div>
    </div>
  );
}

function EfficiencyCard({
  title,
  metric,
  kind,
}: {
  title: string;
  metric: PairedMetric;
  kind: "ms" | "count" | "tokens";
}) {
  // For all efficiency metrics, lower is better — shadow uses less is a win.
  const { text: deltaText, sign } = formatDelta(metric.medianDelta, kind);
  const deltaColor =
    sign === 0
      ? "text-foreground"
      : sign < 0
        ? "text-emerald-300"
        : "text-red-300";

  // Verbal label, metric-specific. Percentage is relative to the prod median
  // so it stays meaningful regardless of kind.
  const pctLabel = (() => {
    const d = metric.medianDelta;
    const base = metric.prodMedian;
    if (d == null || !Number.isFinite(d)) return "—";
    if (d === 0) return "no change";
    const winsLabel = kind === "ms" ? "faster" : "fewer";
    const losesLabel = kind === "ms" ? "slower" : "more";
    if (base == null || !Number.isFinite(base) || base === 0) {
      return sign < 0 ? `shadow ${winsLabel}` : `shadow ${losesLabel}`;
    }
    const pct = Math.round((Math.abs(d) / Math.abs(base)) * 100);
    return sign < 0 ? `shadow ${pct}% ${winsLabel}` : `shadow ${pct}% ${losesLabel}`;
  })();

  const pText = metric.wilcoxon ? formatP(metric.wilcoxon.p) : null;
  const significant = metric.wilcoxon?.p != null && metric.wilcoxon.p < 0.05;

  return (
    <div className="rounded-md border border-border-subtle bg-black/20 p-3">
      <div className="text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains">
        {title}
      </div>
      <div className={`mt-1 text-xl font-mono font-semibold ${deltaColor}`}>{deltaText}</div>
      <div className={`mt-0.5 text-[11px] font-mono ${deltaColor}`}>
        {pctLabel}
        {significant ? "" : metric.wilcoxon ? " (not significant)" : ""}
      </div>
      <div className="mt-1 text-[10px] text-muted-foreground font-mono">
        {metric.n === 0
          ? "n=0"
          : pText
            ? `p=${pText} (n=${metric.n})`
            : `n=${metric.n} (too small for test)`}
      </div>
    </div>
  );
}

function openRunInNewTab(runId: string) {
  if (typeof window === "undefined") return;
  window.open(`/suites?runId=${runId}`, "_blank", "noopener,noreferrer");
}

function StepTrace({
  side,
  divergenceIndex,
  failingHighlight,
}: {
  side: ShadowDisagreementRunSide;
  divergenceIndex: number | null;
  failingHighlight: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <div className="flex items-center gap-2">
          <Badge color={side.status === "passed" ? "green" : "red"}>{side.status}</Badge>
          {side.version && (
            <span className="font-mono text-[10px] text-muted-foreground">{side.version}</span>
          )}
        </div>
        <div className="font-mono text-[10px] text-muted-foreground">
          {formatMs(side.durationMs)} · {side.steps} steps · {formatTokens(side.tokens)} tok
        </div>
      </div>

      {side.failingStep && failingHighlight && (
        <div className="rounded-md border border-red-400/30 bg-red-500/5 p-2.5 text-xs">
          <div className="text-[9px] font-medium uppercase tracking-widest text-red-300/70 font-mono-jetbrains">
            Failed at step {side.failingStep.index + 1}
          </div>
          <div className="mt-1 text-red-200">{side.failingStep.step || "(empty step)"}</div>
          {side.failingStep.reason && (
            <div className="mt-1.5 italic text-red-300/80">{side.failingStep.reason}</div>
          )}
        </div>
      )}

      {side.stepList.length === 0 ? (
        <div className="rounded-md border border-border-subtle bg-black/30 p-3 text-[11px] text-muted-foreground">
          No step logs recorded.
        </div>
      ) : (
        <ol className="overflow-hidden rounded-md border border-border-subtle bg-black/30 text-[11px]">
          {side.stepList.map((s, i) => {
            const isFail = s.status === "fail";
            const isDivergence = divergenceIndex !== null && i === divergenceIndex;
            return (
              <li
                key={i}
                className={[
                  "flex gap-2 border-b border-border-subtle/50 px-2 py-1.5 last:border-b-0",
                  isFail ? "bg-red-500/5" : "",
                  isDivergence ? "border-l-2 border-l-amber-400" : "",
                ].join(" ")}
              >
                <span className="mt-0.5 w-5 shrink-0 font-mono text-[9px] text-muted-foreground">
                  {i + 1}.
                </span>
                <span className="mt-0.5 shrink-0">
                  {isFail ? (
                    <X className="h-3 w-3 text-red-400" />
                  ) : (
                    <Check className="h-3 w-3 text-emerald-400/80" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className={isFail ? "text-red-200" : "text-foreground/80"}>{s.step}</div>
                  {s.reason && (
                    <div className="mt-0.5 text-[10px] italic text-muted-foreground">{s.reason}</div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function DisagreementDetail({ pair }: { pair: ShadowDisagreementPair }) {
  return (
    <div className="bg-black/40 px-5 py-4">
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground font-mono">
        <span>
          journey <span className="text-foreground">{pair.journeyName ?? pair.journeyId.slice(0, 12)}</span>
        </span>
        <span>
          app <span className="text-foreground">{pair.appName ?? pair.appId.slice(0, 12)}</span>
        </span>
        {pair.triggerSource && (
          <span>
            via <span className="text-foreground">{pair.triggerSource}</span>
          </span>
        )}
        {pair.divergenceIndex !== null && (
          <span className="text-amber-300">
            first divergence at step {pair.divergenceIndex + 1}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains">
              Prod
            </span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                openRunInNewTab(pair.prod.id);
              }}
              className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground"
            >
              <ExternalLink className="h-3 w-3" /> open
            </button>
          </div>
          <StepTrace
            side={pair.prod}
            divergenceIndex={pair.divergenceIndex}
            failingHighlight={pair.prod.status !== "passed"}
          />
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains">
              Shadow
            </span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                openRunInNewTab(pair.shadow.id);
              }}
              className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground"
            >
              <ExternalLink className="h-3 w-3" /> open
            </button>
          </div>
          <StepTrace
            side={pair.shadow}
            divergenceIndex={pair.divergenceIndex}
            failingHighlight={pair.shadow.status !== "passed"}
          />
        </div>
      </div>
    </div>
  );
}

function DisagreementTable({
  title,
  subtitle,
  pairs,
  loading,
  emptyMessage,
}: {
  title: string;
  subtitle: string;
  pairs: ShadowDisagreementPair[];
  loading: boolean;
  emptyMessage: string;
}) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  return (
    <div>
      <div className="mb-3">
        <h2 className="text-[10px] font-medium uppercase tracking-widest text-text-faint font-mono-jetbrains">
          {title}
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
      </div>
      {loading ? (
        <div className="flex items-center justify-center rounded-lg border border-border-subtle bg-black/40 py-6">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        </div>
      ) : pairs.length === 0 ? (
        <EmptyState message={emptyMessage} />
      ) : (
        <DataTable>
          <DataTableHeader>
            <DataTableHead></DataTableHead>
            <DataTableHead>When</DataTableHead>
            <DataTableHead>Journey</DataTableHead>
            <DataTableHead>App</DataTableHead>
            <DataTableHead>Trigger</DataTableHead>
            <DataTableHead align="right">Prod</DataTableHead>
            <DataTableHead align="right">Shadow</DataTableHead>
            <DataTableHead align="right">Where</DataTableHead>
            <DataTableHead align="right">Open</DataTableHead>
          </DataTableHeader>
          <DataTableBody>
            {pairs.map((p) => {
              const key = `${p.prod.id}-${p.shadow.id}`;
              const expanded = expandedKey === key;
              // Whichever side failed: surface its failing step location for the table.
              const failingSide = p.prod.status !== "passed" ? p.prod : p.shadow.status !== "passed" ? p.shadow : null;
              const whereLabel =
                failingSide?.failingStep != null
                  ? `step ${failingSide.failingStep.index + 1}/${failingSide.steps}`
                  : "—";
              return (
                <Fragment key={key}>
                  <DataTableRow
                    onClick={() => setExpandedKey(expanded ? null : key)}
                  >
                    <DataTableCell nowrap>
                      {expanded ? (
                        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                      )}
                    </DataTableCell>
                    <DataTableCell muted nowrap>{timeAgo(p.createdAt)}</DataTableCell>
                    <DataTableCell nowrap>
                      <span className="text-xs text-foreground">{p.journeyName ?? p.journeyId.slice(0, 8)}</span>
                    </DataTableCell>
                    <DataTableCell muted nowrap>{p.appName ?? p.appId.slice(0, 8)}</DataTableCell>
                    <DataTableCell muted nowrap>{p.triggerSource ?? "—"}</DataTableCell>
                    <DataTableCell align="right" mono nowrap>
                      <span className="text-xs">
                        <Badge color={p.prod.status === "passed" ? "green" : "red"}>
                          {p.prod.status}
                        </Badge>
                        <span className="ml-2 text-muted-foreground">{formatMs(p.prod.durationMs)}</span>
                      </span>
                    </DataTableCell>
                    <DataTableCell align="right" mono nowrap>
                      <span className="text-xs">
                        <Badge color={p.shadow.status === "passed" ? "green" : "red"}>
                          {p.shadow.status}
                        </Badge>
                        <span className="ml-2 text-muted-foreground">{formatMs(p.shadow.durationMs)}</span>
                      </span>
                    </DataTableCell>
                    <DataTableCell align="right" mono muted nowrap>
                      {whereLabel}
                    </DataTableCell>
                    <DataTableCell align="right">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          openRunInNewTab(p.prod.id);
                          openRunInNewTab(p.shadow.id);
                        }}
                        className="rounded p-1 text-muted-foreground hover:bg-bg-hover hover:text-foreground transition"
                        title="Open both runs in new tabs"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </DataTableCell>
                  </DataTableRow>
                  {expanded && (
                    <tr>
                      <td colSpan={10} className="p-0">
                        <DisagreementDetail pair={p} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </DataTableBody>
        </DataTable>
      )}
    </div>
  );
}

function ShadowComparisonSection() {
  const [agent, setAgent] = useState<string>("journey");
  const [sinceDays, setSinceDays] = useState<number>(30);
  const [data, setData] = useState<ShadowComparisonResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [regressionPairs, setRegressionPairs] = useState<ShadowDisagreementPair[]>([]);
  const [upgradePairs, setUpgradePairs] = useState<ShadowDisagreementPair[]>([]);
  const [disagreementsLoading, setDisagreementsLoading] = useState(true);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setDisagreementsLoading(true);
    setError(null);
    try {
      const [summary, regression, upgrade] = await Promise.all([
        api.getAdminShadowComparison({ agent, sinceDays }),
        api.getAdminShadowDisagreements({ agent, sinceDays, bucket: "regression", limit: 50 }),
        api.getAdminShadowDisagreements({ agent, sinceDays, bucket: "upgrade", limit: 50 }),
      ]);
      setData(summary);
      setRegressionPairs(regression.pairs);
      setUpgradePairs(upgrade.pairs);
    } catch (err) {
      console.error("[admin] shadow-comparison fetch failed:", err);
      setError(err instanceof Error ? err.message : "Failed to load comparison");
    } finally {
      setLoading(false);
      setDisagreementsLoading(false);
    }
  }, [agent, sinceDays]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const header = (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <h2 className="text-[10px] font-medium uppercase tracking-widest text-text-faint font-mono-jetbrains">
        Agent Version Comparison
      </h2>
      <div className="flex items-center gap-2">
        <select
          value={agent}
          onChange={(e) => setAgent(e.target.value)}
          className="rounded border border-border-subtle bg-black/40 px-2 py-1 text-xs text-foreground font-mono"
        >
          {SHADOW_AGENT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
        <select
          value={sinceDays}
          onChange={(e) => setSinceDays(Number(e.target.value))}
          className="rounded border border-border-subtle bg-black/40 px-2 py-1 text-xs text-foreground font-mono"
        >
          {SHADOW_SINCE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </div>
      {data && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground font-mono">
          <span>
            {data.prodVersion ?? "?"} → {data.shadowVersion ?? "?"}
          </span>
          <span className="text-text-dim">·</span>
          <span>n={data.pairs.total} pairs</span>
          {data.pairs.ambiguous > 0 && (
            <span
              className="inline-flex items-center gap-1 text-amber-300"
              title={`${data.pairs.ambiguous} pair(s) had multiple matching shadows — heuristic join may be ambiguous. Consider adding a parent_run_id column.`}
            >
              <AlertTriangle className="h-3 w-3" />
              {data.pairs.ambiguous} ambiguous
            </span>
          )}
        </div>
      )}
      <button
        onClick={fetchAll}
        disabled={loading}
        className="ml-auto inline-flex items-center gap-1.5 rounded border border-border-subtle bg-black/40 px-2 py-1 text-xs text-muted-foreground transition hover:text-foreground hover:border-border-faint disabled:opacity-50"
      >
        {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
        Refresh
      </button>
    </div>
  );

  if (error) {
    return (
      <div>
        {header}
        <div className="rounded-lg border border-red-400/30 bg-red-500/10 p-4 text-sm text-red-300">
          {error}
        </div>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div>
        {header}
        <div className="flex items-center justify-center rounded-lg border border-border-subtle bg-black/40 py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  if (!data || data.pairs.total === 0) {
    return (
      <div>
        {header}
        <EmptyState message="No paired runs in this window — auto-shadow may be disabled or no runs have completed yet." />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {header}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <div className="rounded-lg border border-border-subtle bg-black/40 p-4">
          <div className="mb-3 flex items-baseline justify-between">
            <span className="text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains">
              Correctness
            </span>
            <span className="text-xs text-muted-foreground font-mono">
              {data.prodVersion ?? "?"} vs {data.shadowVersion ?? "?"}
            </span>
          </div>
          <AgreementMatrix matrix={data.correctness.matrix} />
          <div className="mt-3 grid grid-cols-2 gap-3 text-[10px] text-muted-foreground font-mono">
            <div>
              prod pass:{" "}
              {data.correctness.prodPassRate.value != null
                ? `${(data.correctness.prodPassRate.value * 100).toFixed(1)}%`
                : "—"}
              {data.correctness.prodPassRate.low != null && data.correctness.prodPassRate.high != null && (
                <span className="text-text-dim">
                  {" "}
                  ({(data.correctness.prodPassRate.low * 100).toFixed(0)}–
                  {(data.correctness.prodPassRate.high * 100).toFixed(0)}%)
                </span>
              )}
            </div>
            <div>
              shadow pass:{" "}
              {data.correctness.shadowPassRate.value != null
                ? `${(data.correctness.shadowPassRate.value * 100).toFixed(1)}%`
                : "—"}
              {data.correctness.shadowPassRate.low != null && data.correctness.shadowPassRate.high != null && (
                <span className="text-text-dim">
                  {" "}
                  ({(data.correctness.shadowPassRate.low * 100).toFixed(0)}–
                  {(data.correctness.shadowPassRate.high * 100).toFixed(0)}%)
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-border-subtle bg-black/40 p-4">
          <div className="mb-3 text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains">
            Scoreboard
          </div>
          <ScoreboardCard data={data} />
        </div>
      </div>

      <div>
        <div className="mb-1 text-[10px] font-medium uppercase tracking-widest text-text-faint font-mono-jetbrains">
          Efficiency (median of paired deltas, shadow − prod)
        </div>
        <div className="mb-3 text-[10px] text-muted-foreground font-mono">
          negative means shadow does less work than prod per run (shadow wins)
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <EfficiencyCard title="Duration" metric={data.efficiency.duration} kind="ms" />
          <EfficiencyCard title="Steps" metric={data.efficiency.stepCount} kind="count" />
          <EfficiencyCard title="Tokens" metric={data.efficiency.tokensTotal} kind="tokens" />
        </div>
      </div>

      <DisagreementTable
        title="Regressions"
        subtitle="prod passed, shadow failed — click a row to open both runs in new tabs"
        pairs={regressionPairs}
        loading={disagreementsLoading}
        emptyMessage="No regressions in this window"
      />

      <DisagreementTable
        title="Upgrade candidates"
        subtitle="prod failed, shadow passed — click a row to open both runs in new tabs"
        pairs={upgradePairs}
        loading={disagreementsLoading}
        emptyMessage="No upgrade candidates in this window"
      />
    </div>
  );
}

// ── Main Panel ─────────────────────────────────────────────────

function HealthBadge({ runner }: { runner: AdminRunnerHealth }) {
  return (
    <Badge color={runner.status === "ok" ? "green" : "red"} dot>
      {runner.label}: {runner.status}
    </Badge>
  );
}

export function AdminPanel() {
  const { toast } = useToast();
  const [sessions, setSessions] = useState<AdminSession[]>([]);
  const [runnerHealths, setRunnerHealths] = useState<AdminRunnerHealth[]>([]);
  const [healthLoading, setHealthLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [dailyCosts, setDailyCosts] = useState<AdminDailyCost[]>([]);

  useEffect(() => {
    api.getAdminDailyCosts().then(setDailyCosts).catch((err) => console.error("[admin] failed to load daily costs:", err));
  }, []);

  const fetchSessions = useCallback(async () => {
    try {
      const data = await api.getAdminSessions();
      setSessions(data);
    } catch (err) {
      console.error("[admin] sessions fetch failed:", err);
    }
  }, []);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await api.getAdminHealth();
      setRunnerHealths(res.runners);
    } catch {
      setRunnerHealths([]);
    } finally {
      setHealthLoading(false);
    }
  }, []);

  usePolling(fetchSessions, 15_000);
  usePolling(fetchHealth, 10_000);

  async function handleDelete(id: string) {
    setDeletingId(id);
    try {
      await api.deleteAdminSession(id);
      await fetchSessions();
    } catch (err) {
      console.error("[admin] deleteSession failed:", err);
      toast("Failed to delete session", "error");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto scrollbar-dark p-8">
      {/* Header */}
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold text-foreground">Runners</h1>
        {healthLoading ? (
          <Badge color="zinc" dot>checking...</Badge>
        ) : (
          runnerHealths.map((rh) => <HealthBadge key={rh.type} runner={rh} />)
        )}
      </div>

      {/* Daily LLM Costs */}
      <div>
        <h2 className="mb-3 text-[10px] font-medium uppercase tracking-widest text-text-faint font-mono-jetbrains">Daily LLM Cost</h2>
        <div className="rounded-lg border border-border-subtle bg-black/40 p-4">
          <AreaChart costs={dailyCosts} />
        </div>
      </div>

      {/* Agent Version Comparison (shadow vs prod) — only show when any agent has >1 version */}
      {Object.values(AVAILABLE_VERSIONS).some((v) => v.length > 1) && <ShadowComparisonSection />}

      {/* Sessions */}
      <div>
        <h2 className="mb-3 text-[10px] font-medium uppercase tracking-widest text-text-faint font-mono-jetbrains">Active Sessions</h2>
        {sessions.length === 0 ? (
          <EmptyState message="No active sessions" />
        ) : (
          <DataTable>
            <DataTableHeader>
              <DataTableHead>ID</DataTableHead>
              <DataTableHead>Status</DataTableHead>
              <DataTableHead>Created</DataTableHead>
              <DataTableHead align="right">Actions</DataTableHead>
            </DataTableHeader>
            <DataTableBody>
              {sessions.map((s) => (
                <DataTableRow key={s.id}>
                  <td className="px-4 py-2.5 font-mono text-xs text-foreground">
                    {s.id.slice(0, 8)}...
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge color={statusBadgeColor[s.status] ?? "zinc"}>
                      {s.status}
                    </Badge>
                    {s.error && (
                      <span className="ml-2 text-xs text-red-400">{s.error}</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-muted-foreground">
                    {timeAgo(s.createdAt)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => handleDelete(s.id)}
                      disabled={deletingId === s.id}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-red-400 transition hover:bg-red-500/10 disabled:opacity-50"
                    >
                      {deletingId === s.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 className="h-3 w-3" />
                      )}
                      Cancel
                    </button>
                  </td>
                </DataTableRow>
              ))}
            </DataTableBody>
          </DataTable>
        )}
      </div>
    </div>
  );
}
