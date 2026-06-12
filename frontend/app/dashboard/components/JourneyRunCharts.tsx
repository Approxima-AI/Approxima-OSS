"use client";

interface Run {
  status: string;
  started_at?: string;
  finished_at?: string;
  created_at: string;
}

function getDurationSecs(run: Run): number | null {
  if (!run.started_at || !run.finished_at) return null;
  const ms = new Date(run.finished_at).getTime() - new Date(run.started_at).getTime();
  return ms > 0 ? Math.floor(ms / 1000) : null;
}

const HISTORY_SLOTS = 7;

/** Last 7 runs as a heatmap strip. Grey slots for missing runs. */
export function StatusStrip({ runs }: { runs: Run[] }) {
  const completed = runs
    .filter((r) => r.status === "passed" || r.status === "failed")
    .slice(0, HISTORY_SLOTS)
    .reverse(); // oldest first

  const slots = Array.from({ length: HISTORY_SLOTS }, (_, i) => {
    const run = completed[i - (HISTORY_SLOTS - completed.length)];
    return run ?? null;
  });

  return (
    <div className="flex gap-[2px] items-center">
      {slots.map((run, i) => (
        <div
          key={i}
          className="w-[5px] h-3 rounded-[1px]"
          style={{
            backgroundColor: run === null
              ? "rgba(255, 255, 255, 0.06)"
              : run.status === "passed"
                ? "rgba(52, 211, 153, 0.7)"
                : "rgba(248, 113, 113, 0.7)",
          }}
        />
      ))}
    </div>
  );
}

/** Tiny SVG sparkline showing duration trend, with a % change label. */
export function DurationSparkline({ runs }: { runs: Run[] }) {
  const passedRuns = runs
    .filter((r) => r.status === "passed")
    .slice()
    .reverse();

  const points = passedRuns
    .map((r, i) => ({ i, secs: getDurationSecs(r) }))
    .filter((d): d is { i: number; secs: number } => d.secs !== null);

  if (points.length < 2) return null;

  const W = 48;
  const H = 16;
  const maxDur = Math.max(...points.map((d) => d.secs));
  const minDur = Math.min(...points.map((d) => d.secs));
  const range = maxDur - minDur || 1;

  const coords = points.map((d) => ({
    x: (d.i / (passedRuns.length - 1)) * W,
    y: 1 + (1 - (d.secs - minDur) / range) * (H - 2),
  }));

  const linePath = coords.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
  const areaPath = linePath + ` L${coords[coords.length - 1].x},${H} L${coords[0].x},${H} Z`;

  // Trend: compare average of last 3 vs first 3 for stability
  const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const secs = points.map((p) => p.secs);
  const recentAvg = avg(secs.slice(-Math.min(3, secs.length)));
  const oldAvg = avg(secs.slice(0, Math.min(3, secs.length)));
  const pctChange = oldAvg > 0 ? Math.round(((recentAvg - oldAvg) / oldAvg) * 100) : 0;

  const trending = pctChange > 5 ? "up" : pctChange < -5 ? "down" : "flat";
  const color = trending === "up" ? "248, 113, 113" : trending === "down" ? "52, 211, 153" : "96, 165, 250";
  const textColor = trending === "up" ? "text-red-400/70" : trending === "down" ? "text-emerald-400/70" : "text-muted-foreground/30";

  return (
    <div className="flex items-center gap-1.5">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-[48px] h-4"
        preserveAspectRatio="none"
      >
        <path d={areaPath} fill={`rgba(${color}, 0.1)`} />
        <path d={linePath} fill="none" stroke={`rgba(${color}, 0.6)`} strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
      {pctChange !== 0 && (
        <span className={`text-[10px] font-mono tabular-nums ${textColor}`}>
          {pctChange > 0 ? "+" : ""}{pctChange}%
        </span>
      )}
    </div>
  );
}
