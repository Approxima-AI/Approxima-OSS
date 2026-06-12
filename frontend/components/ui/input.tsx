import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        "w-full rounded-md border border-border-subtle bg-card px-3 py-2 text-sm text-foreground placeholder:text-text-dim focus:border-border-hover focus:outline-none",
        className
      )}
      {...props}
    />
  )
);
Input.displayName = "Input";
