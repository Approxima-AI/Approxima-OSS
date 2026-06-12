import { type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon?: ReactNode;
  message: string;
  className?: string;
}

export function EmptyState({ icon, message, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-subtle p-8 text-muted-foreground",
        className
      )}
    >
      {icon && <div className="opacity-50">{icon}</div>}
      <p className="text-sm">{message}</p>
    </div>
  );
}
