"use client";

import { useState, useRef, useEffect, useCallback, forwardRef, useImperativeHandle } from "react";
import type { ApiVariable } from "@/lib/api";
import { replaceVariableValues } from "./variable-parsing";

interface VariableStepInputProps {
  value: string;
  onChange: (value: string) => void;
  variables: ApiVariable[];
  placeholder?: string;
  className?: string;
  onKeyDown?: (e: React.KeyboardEvent) => void;
}

/**
 * A step input that shows a dropdown of available variables when the user types `$`,
 * and visually highlights $VARIABLE tokens with styled pills.
 */
export const VariableStepInput = forwardRef<HTMLTextAreaElement, VariableStepInputProps>(
  function VariableStepInput(
    { value, onChange, variables, placeholder, className, onKeyDown: externalKeyDown },
    ref,
  ) {
  const [showDropdown, setShowDropdown] = useState(false);
  const [dropdownFilter, setDropdownFilter] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [cursorPos, setCursorPos] = useState<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => inputRef.current!, []);

  // Auto-resize textarea to fit content
  const autoResize = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, []);

  useEffect(() => {
    autoResize();
  }, [value, autoResize]);

  // Find the $ token being typed at cursor position
  const getActiveToken = useCallback(
    (text: string, cursor: number): { start: number; prefix: string } | null => {
      // Walk backward from cursor to find a $
      let i = cursor - 1;
      while (i >= 0) {
        if (text[i] === "$") {
          // Check for escaped $$
          if (i > 0 && text[i - 1] === "$") return null;
          const prefix = text.slice(i + 1, cursor).toUpperCase();
          // Only match if prefix is valid variable name chars
          if (/^[A-Z0-9_]*$/.test(prefix)) {
            return { start: i, prefix };
          }
          return null;
        }
        // Stop at whitespace or non-variable chars
        if (!/[A-Z0-9_]/i.test(text[i])) return null;
        i--;
      }
      return null;
    },
    [],
  );

  const filteredVars = variables.filter((v) =>
    v.name.startsWith(dropdownFilter),
  );

  function handleInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const newValue = e.target.value;
    const cursor = e.target.selectionStart ?? newValue.length;
    onChange(newValue);
    setCursorPos(cursor);

    const token = getActiveToken(newValue, cursor);
    if (token) {
      setDropdownFilter(token.prefix);
      setShowDropdown(true);
      setSelectedIndex(0);
    } else {
      setShowDropdown(false);
    }
  }

  function handleSelect(varName: string) {
    const cursor = cursorPos ?? value.length;
    const token = getActiveToken(value, cursor);
    if (!token) return;

    // Replace from $ to cursor with $VARNAME + trailing space
    const before = value.slice(0, token.start);
    const after = value.slice(cursor);
    const inserted = "$" + varName + " ";
    const newValue = before + inserted + after;
    onChange(newValue);
    setShowDropdown(false);

    // Restore focus and cursor position after the inserted variable + space
    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        const newCursor = before.length + inserted.length;
        inputRef.current.setSelectionRange(newCursor, newCursor);
      }
    });
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (showDropdown && filteredVars.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(i + 1, filteredVars.length - 1));
        return;
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(i - 1, 0));
        return;
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        handleSelect(filteredVars[selectedIndex].name);
        return;
      } else if (e.key === "Escape") {
        setShowDropdown(false);
        return;
      }
    }
    // Forward unhandled keys to external handler
    externalKeyDown?.(e);
  }

  // Close dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node) &&
        inputRef.current &&
        !inputRef.current.contains(e.target as Node)
      ) {
        setShowDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  // Check if value contains any $VARIABLE tokens for highlighting
  const hasVariables = /\$[A-Z][A-Z0-9_]*/.test(value);

  // Auto-replace literal variable/secret values with $VARNAME references
  useEffect(() => {
    const replaced = replaceVariableValues(value, variables);
    if (replaced !== value) {
      onChange(replaced);
    }
  }, [value, variables]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="relative flex-1">
      {/* Actual input */}
      <textarea
        ref={inputRef}
        value={value}
        onChange={handleInput}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        rows={1}
        className={`w-full resize-none overflow-hidden rounded-md border border-border-subtle bg-card px-3 py-2 text-sm placeholder:text-muted-foreground/50 focus:border-border-hover focus:outline-none ${hasVariables ? "text-transparent caret-foreground" : "text-foreground"} ${className ?? ""}`}
      />

      {/* Highlight overlay — mirrors input text exactly, with variable pills colored */}
      {hasVariables && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-md border border-transparent px-3 py-2 text-sm whitespace-pre-wrap break-words"
          style={{ lineHeight: "inherit" }}
        >
          {renderHighlighted(value, variables)}
        </div>
      )}

      {/* Autocomplete dropdown */}
      {showDropdown && filteredVars.length > 0 && (
        <div
          ref={dropdownRef}
          className="absolute left-0 top-full z-50 mt-1 max-h-48 w-full overflow-y-auto rounded-md border border-border-subtle bg-card shadow-lg"
        >
          {filteredVars.map((v, i) => (
            <button
              key={v.id}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault(); // keep input focused
                handleSelect(v.name);
              }}
              className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition ${
                i === selectedIndex
                  ? "bg-bg-hover text-foreground"
                  : "text-muted-foreground hover:bg-bg-subtle hover:text-foreground"
              }`}
            >
              <code className="rounded bg-violet-500/15 px-1.5 py-0.5 text-xs font-mono text-violet-400">
                ${v.name}
              </code>
              {v.isSecret && (
                <span className="text-xs text-muted-foreground/60">secret</span>
              )}
            </button>
          ))}
        </div>
      )}

    </div>
  );
});

/** Render step text with $VARIABLE tokens highlighted as inline pills. */
function renderHighlighted(text: string, variables: ApiVariable[]) {
  const varNames = new Set(variables.map((v) => v.name));
  const parts: React.ReactNode[] = [];
  const pattern = /\$\$|\$([A-Z][A-Z0-9_]*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    // Visible text before the token
    if (match.index > lastIndex) {
      parts.push(
        <span key={lastIndex} className="text-foreground">
          {text.slice(lastIndex, match.index)}
        </span>,
      );
    }

    if (match[1] && varNames.has(match[1])) {
      // Matched variable — highlight with background color only, no layout-affecting styles
      parts.push(
        <span
          key={match.index}
          className="text-violet-400"
          style={{ backgroundColor: "rgba(139, 92, 246, 0.15)", borderRadius: "3px", boxDecorationBreak: "clone" }}
        >
          ${match[1]}
        </span>,
      );
    } else {
      // $$ or unknown var — render as normal text
      parts.push(
        <span key={match.index} className="text-foreground">
          {match[0]}
        </span>,
      );
    }
    lastIndex = pattern.lastIndex;
  }

  // Remaining text after last match
  if (lastIndex < text.length) {
    parts.push(
      <span key={lastIndex} className="text-foreground">
        {text.slice(lastIndex)}
      </span>,
    );
  }

  return parts;
}
