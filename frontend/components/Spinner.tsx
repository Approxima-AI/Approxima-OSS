"use client";

import { Loader2 } from "lucide-react";

/**
 * Centered loading spinner with an optional label.
 * @param size - footprint of the spinner area in px (default 96)
 * @param className - additional classes on the outer wrapper
 */
export function Spinner({
  size = 96,
  className = "",
  label = true,
}: {
  size?: number;
  className?: string;
  label?: boolean;
}) {
  const compact = size <= 48;

  return (
    <div className={`flex ${compact ? "flex-row items-center gap-2" : "flex-col items-center gap-3"} ${className}`}>
      <div
        className="flex items-center justify-center shrink-0"
        style={{ width: size, height: size }}
      >
        <Loader2
          className="animate-spin text-muted-foreground/60"
          style={{ width: size / 2, height: size / 2 }}
        />
      </div>
      {label && (
        <span className={`font-mono-jetbrains tracking-widest text-muted-foreground/40 ${compact ? "text-[10px]" : "text-[11px]"}`}>
          loading…
        </span>
      )}
    </div>
  );
}
