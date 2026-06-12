import { type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Mission-control style uppercase label (also used as section header) */
export function SectionLabel({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "text-[10px] uppercase tracking-widest font-medium text-muted-foreground/40",
        className
      )}
    >
      {children}
    </span>
  );
}

/** Mission-control style value readout */
export function TelemetryValue({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "text-xs text-foreground/80 tabular-nums font-semibold",
        className
      )}
    >
      {children}
    </span>
  );
}

/** Label + value pair in a telemetry bar */
export function TelemetryReadout({
  label,
  children,
  className,
  valueClassName,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  valueClassName?: string;
}) {
  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <SectionLabel>{label}</SectionLabel>
      <TelemetryValue className={valueClassName}>{children}</TelemetryValue>
    </div>
  );
}
