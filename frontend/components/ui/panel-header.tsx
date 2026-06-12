import { type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Led } from "@/components/ui/led";
import { SectionLabel } from "@/components/ui/telemetry";

export type SystemStatus = "up" | "down" | "loading";

const statusDisplay: Record<SystemStatus, { led: "green" | "amber" | "off"; text: string }> = {
  up: { led: "green", text: "ALL UP" },
  down: { led: "amber", text: "DEGRADED" },
  loading: { led: "off", text: "CHECKING" },
};

interface PanelHeaderProps {
  title: string;
  /** Stats/readouts rendered inside a floating badge pill on the right */
  children?: ReactNode;
  /** Actions (buttons, etc.) rendered next to the title */
  actions?: ReactNode;
  className?: string;
  systemStatus?: SystemStatus;
}

export function PanelHeader({ title, children, actions, className, systemStatus }: PanelHeaderProps) {
  const hasRightPill = children || systemStatus;

  return (
    <div
      className={cn(
        "px-8 flex items-center justify-between pt-5 pb-3 shrink-0",
        className
      )}
    >
      <div className="flex items-center gap-5">
        <h1 className="text-3xl font-display text-foreground">{title}</h1>
        {actions}
      </div>
      {hasRightPill && (
        <div className="flex items-center gap-4 rounded-full border border-border-faint bg-bg-subtle px-4 py-1.5">
          {children}
          {systemStatus && (() => {
            const cfg = statusDisplay[systemStatus];
            return (
              <div className="flex items-center gap-2">
                <Led color={cfg.led} />
                <SectionLabel className={systemStatus === "up" ? "text-emerald-400/60" : systemStatus === "down" ? "text-amber-400/60" : undefined}>
                  {cfg.text}
                </SectionLabel>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
