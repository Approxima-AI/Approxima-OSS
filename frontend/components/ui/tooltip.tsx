"use client";

import { type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface TooltipProps {
  content: string;
  children: ReactNode;
  className?: string;
}

export function Tooltip({ content, children, className }: TooltipProps) {
  return (
    <div className={cn("relative group", className)}>
      {children}
      <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 opacity-0 group-hover:opacity-100 transition-opacity duration-150 z-50">
        <div className="whitespace-nowrap rounded bg-zinc-900 border border-white/10 px-2 py-1 text-[10px] text-muted-foreground shadow-lg">
          {content}
        </div>
      </div>
    </div>
  );
}
