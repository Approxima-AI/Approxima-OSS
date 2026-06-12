import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

interface ErrorStateProps {
  title: string;
  detail?: string | null;
  compact?: boolean;
  className?: string;
  footer?: ReactNode;
}

export function ErrorState({
  title,
  detail,
  compact = false,
  className,
  footer,
}: ErrorStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center",
        compact ? "gap-2 p-4" : "gap-4 p-6",
        className,
      )}
    >
      <CircleAlert
        aria-hidden="true"
        className={cn(
          "text-muted-foreground/40",
          compact ? "h-8 w-8" : "h-12 w-12",
        )}
      />
      <div className="space-y-1">
        <p
          className={cn(
            "font-medium text-foreground",
            compact ? "text-sm" : "text-base",
          )}
        >
          {title}
        </p>
        {detail ? (
          <p
            className={cn(
              "mx-auto max-w-xl text-muted-foreground/70",
              compact ? "text-xs" : "text-sm",
            )}
          >
            {detail}
          </p>
        ) : null}
      </div>
      {footer}
    </div>
  );
}
