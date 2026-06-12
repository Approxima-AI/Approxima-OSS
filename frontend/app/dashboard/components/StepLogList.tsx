import { useState } from "react";
import { CheckCircle2, XCircle, AlertCircle, ChevronRight, Loader2 } from "lucide-react";
import type { StepLog } from "@/lib/types";

/**
 * Render a list of step logs. Screenshots are only rendered when the
 * `screenshot` field is an already-resolved https URL. Raw S3 keys are only
 * treated as "loading" while the parent is actively fetching presigned URLs;
 * once that fetch settles, unresolved keys show a lightweight unavailable
 * state instead of a permanent spinner.
 */
function isRenderableScreenshot(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("https://");
}

export function StepLogList({
  logs,
  screenshotsLoading = false,
  screenshotLoadFailed = false,
}: {
  logs: StepLog[];
  screenshotsLoading?: boolean;
  screenshotLoadFailed?: boolean;
}) {
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  const toggle = (i: number) => setExpanded((prev) => ({ ...prev, [i]: !prev[i] }));

  return (
    <>
      {logs.map((log, i) => (
        <div key={i} className="rounded-md border border-border-subtle">
          <button
            type="button"
            onClick={() => toggle(i)}
            className="flex w-full items-start gap-2 p-3 text-left hover:bg-bg-subtle transition-colors"
          >
            <ChevronRight
              className={`h-4 w-4 shrink-0 mt-0.5 text-muted-foreground transition-transform ${expanded[i] ? "rotate-90" : ""}`}
            />
            {log.status === "pass" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-green-400" />
            ) : log.status === "fail" ? (
              <XCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-yellow-400" />
            )}
            <span className="text-sm text-foreground">{log.step}</span>
            <span className="ml-auto text-xs text-muted-foreground relative group cursor-default">
              #{log.attempts}
              <span className="absolute right-0 top-full mt-1 hidden group-hover:block whitespace-nowrap rounded bg-zinc-800 border border-border-subtle px-2 py-1 text-xs text-foreground z-10">
                Attempts to complete the step
              </span>
            </span>
          </button>
          {expanded[i] && (
            <div className="flex flex-col gap-2 px-3 pb-3">
              {log.reason && (
                <p className="text-xs pl-6 text-muted-foreground">{log.reason}</p>
              )}
              {isRenderableScreenshot(log.screenshot) ? (
                <img
                  src={log.screenshot}
                  alt={`Step ${i + 1} screenshot`}
                  className="rounded border border-border-subtle mt-1"
                />
              ) : log.screenshot && screenshotsLoading ? (
                <div className="flex items-center gap-2 text-xs text-muted-foreground pl-6">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Loading screenshot…
                </div>
              ) : log.screenshot && screenshotLoadFailed ? (
                <p className="text-xs pl-6 text-muted-foreground">
                  Screenshot unavailable.
                </p>
              ) : null}
            </div>
          )}
        </div>
      ))}
    </>
  );
}
