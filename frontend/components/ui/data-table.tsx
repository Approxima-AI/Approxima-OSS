import { type ReactNode, type MouseEvent, useState, useCallback } from "react";
import { cn } from "@/lib/utils";
import { RotateCw, Trash2, Loader2 } from "lucide-react";

function useAsyncClick(onClick: (e: MouseEvent) => void | Promise<void>) {
  const [pending, setPending] = useState(false);
  const handleClick = useCallback(async (e: MouseEvent) => {
    if (pending) return;
    setPending(true);
    try { await onClick(e); } finally { setPending(false); }
  }, [onClick, pending]);
  return { pending, handleClick };
}

export function DataTable({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-hidden rounded-lg bg-card-bg", className)}>
      <table className="w-full text-sm">{children}</table>
    </div>
  );
}

export function DataTableHeader({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <thead className={className}>
      <tr className="border-b border-border-subtle bg-card">{children}</tr>
    </thead>
  );
}

export function DataTableHead({
  children,
  className,
  align,
}: {
  children?: ReactNode;
  className?: string;
  align?: "left" | "center" | "right";
}) {
  return (
    <th
      className={cn(
        "px-4 py-2.5 text-[10px] font-medium uppercase tracking-widest text-text-dim font-mono-jetbrains",
        align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left",
        className
      )}
    >
      {children}
    </th>
  );
}

export function DataTableBody({ children }: { children: ReactNode }) {
  return <tbody className="divide-y divide-border-row">{children}</tbody>;
}

export function DataTableRow({
  children,
  className,
  onClick,
}: {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <tr
      onClick={onClick}
      className={cn("transition hover:bg-bg-subtle", onClick && "cursor-pointer", className)}
    >
      {children}
    </tr>
  );
}

export function DataTableCell({
  children,
  className,
  align,
  muted,
  mono,
  nowrap,
}: {
  children?: ReactNode;
  className?: string;
  align?: "left" | "center" | "right";
  muted?: boolean;
  mono?: boolean;
  nowrap?: boolean;
}) {
  return (
    <td
      className={cn(
        "px-4 py-2.5",
        align === "right" && "text-right",
        align === "center" && "text-center",
        muted && "text-xs text-muted-foreground",
        mono && "font-mono",
        nowrap && "whitespace-nowrap",
        className
      )}
    >
      {children}
    </td>
  );
}

// ── Row action buttons ────────────────────────────────────────────

export function RetriggerButton({
  onClick,
  disabled,
}: {
  onClick: (e: MouseEvent) => void | Promise<void>;
  disabled?: boolean;
}) {
  const { pending, handleClick } = useAsyncClick(onClick);
  return (
    <button
      onClick={(e) => { e.stopPropagation(); handleClick(e); }}
      disabled={disabled || pending}
      className="rounded-md p-1 text-muted-foreground hover:bg-bg-hover hover:text-foreground transition disabled:opacity-50"
      title="Retrigger"
    >
      <RotateCw className={`h-3 w-3 ${pending ? "animate-spin" : ""}`} />
    </button>
  );
}

export function AdminDeleteButton({
  onClick,
  disabled,
}: {
  onClick: (e: MouseEvent) => void | Promise<void>;
  disabled?: boolean;
}) {
  const { pending, handleClick } = useAsyncClick(onClick);
  return (
    <button
      onClick={(e) => { e.stopPropagation(); handleClick(e); }}
      disabled={disabled || pending}
      className="rounded-md p-1 text-yellow-400/50 hover:bg-yellow-500/10 hover:text-yellow-300 transition disabled:opacity-50"
      title="Delete"
    >
      {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
    </button>
  );
}
