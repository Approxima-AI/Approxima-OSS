import { cn } from "@/lib/utils";

export type LedColor = "green" | "red" | "amber" | "blue" | "off";

const ledClasses: Record<LedColor, string> = {
  green: "led-green",
  red: "led-red",
  amber: "led-amber",
  blue: "led-blue",
  off: "led-off",
};

interface LedProps {
  color: LedColor;
  size?: "sm" | "md";
  className?: string;
}

export function Led({ color, size = "md", className }: LedProps) {
  return (
    <span
      className={cn(
        "rounded-full shrink-0",
        size === "sm" ? "h-1.5 w-1.5" : "h-2 w-2",
        ledClasses[color],
        className
      )}
    />
  );
}

/** Map a run status string to an LED color */
export function statusToLed(status?: string, isActive?: boolean): LedColor {
  if (isActive) return "blue";
  switch (status) {
    case "passed":
      return "green";
    case "failed":
      return "red";
    case "error":
      return "amber";
    case "running":
    case "pending":
    case "queued":
      return "blue";
    default:
      return "off";
  }
}

/** Map a pass rate to an LED color */
export function passRateToLed(passRate: number | null, isActive?: boolean): LedColor {
  if (isActive) return "blue";
  if (passRate === null) return "off";
  if (passRate === 100) return "green";
  if (passRate >= 50) return "amber";
  return "red";
}
