import { ReactNode } from "react";

const colorMap = {
  green: "bg-green-500/20 text-green-400",
  red: "bg-red-500/20 text-red-400",
  amber: "bg-amber-500/10 text-amber-400",
  yellow: "bg-yellow-500/20 text-yellow-400",
  blue: "bg-blue-500/20 text-blue-400",
  purple: "bg-purple-500/20 text-purple-400",
  zinc: "bg-zinc-500/20 text-zinc-400",
  emerald: "bg-emerald-400/15 text-emerald-400",
  violet: "bg-violet-500/20 text-violet-400",
  cyan: "bg-cyan-500/20 text-cyan-400",
} as const;

export type BadgeColor = keyof typeof colorMap;

export function Badge({
  color = "zinc",
  dot,
  children,
  className = "",
  title,
}: {
  color?: BadgeColor;
  dot?: boolean;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${colorMap[color]} ${className}`}
      title={title}
    >
      {dot && (
        <span className={`h-1.5 w-1.5 rounded-full bg-current`} />
      )}
      {children}
    </span>
  );
}
