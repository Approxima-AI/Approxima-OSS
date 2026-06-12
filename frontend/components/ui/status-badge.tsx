"use client";

import { RunStatus } from "@/lib/types";
import { statusConfig } from "@/lib/run-utils";
import { Badge } from "@/components/ui/badge";

function StatusIcon({ status }: { status: RunStatus }) {
  const cls = "h-3 w-3";
  switch (status) {
    case "passed":
      return (
        <svg className={cls} viewBox="0 0 16 16" fill="none">
          <path d="M3 8.5l3.5 3.5L13 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "failed":
      return (
        <svg className={cls} viewBox="0 0 16 16" fill="none">
          <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case "error":
    case "timeout":
      return (
        <svg className={cls} viewBox="0 0 16 16" fill="none">
          <path d="M8 2L1.5 13h13L8 2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M8 6.5v3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="11.5" r="0.75" fill="currentColor" />
        </svg>
      );
    case "running":
    case "pending":
      return (
        <svg className={`${cls} animate-spin`} viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" opacity="0.25" />
          <path d="M8 2a6 6 0 014.5 10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case "queued":
      return (
        <svg className={cls} viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
          <path d="M8 5v3.5l2.5 1.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "stopped":
      return (
        <svg className={cls} viewBox="0 0 16 16" fill="none">
          <rect x="4" y="4" width="8" height="8" rx="1" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
  }
}

export function SuggestionBadge() {
  return (
    <span className="ml-2 inline-flex items-center justify-center px-1.5 py-0.5 rounded-full text-[10px] font-bold text-emerald-400 bg-emerald-400/10 ring-1 ring-inset ring-emerald-400/20 leading-none" title="Optimization available">✱</span>
  );
}

export function StatusBadge({ status }: { status: RunStatus }) {
  const cfg = statusConfig[status];
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] uppercase tracking-wider font-mono-jetbrains font-medium ${cfg.color}`}>
      <StatusIcon status={status} />
      {cfg.label}
    </span>
  );
}
