import { type ReactNode } from "react";
import { cn } from "@/lib/utils";

export function StatCard({
  label,
  children,
  valueClassName,
  className,
}: {
  label: string;
  children: ReactNode;
  valueClassName?: string;
  className?: string;
}) {
  return (
    <div className={cn("rounded-lg border border-border-faint bg-panel p-4", className)}>
      <p className="text-[10px] font-medium uppercase tracking-widest text-text-faint font-mono-jetbrains">{label}</p>
      <p className={cn("mt-2 text-2xl font-bold tabular-nums font-mono-jetbrains", valueClassName ?? "text-foreground")}>{children}</p>
    </div>
  );
}
