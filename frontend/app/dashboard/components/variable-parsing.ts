/**
 * Pure variable-parsing utilities shared by VariableStepInput and tests.
 *
 * Variable syntax: $VARNAME where VARNAME starts with [A-Z] and contains [A-Z0-9_].
 * Escaped: $$ becomes a literal $.
 */

/** Regex matching $VARIABLE tokens and escaped $$ */
export const VAR_PATTERN = /\$\$|\$([A-Z][A-Z0-9_]*)/g;

/** Result of finding an active $-token at the cursor for autocomplete. */
export interface ActiveToken {
  /** Index of the $ character in the text */
  start: number;
  /** Uppercase prefix typed after the $ (may be empty) */
  prefix: string;
}

/**
 * Walk backward from cursor to find a $TOKEN being typed.
 * Returns null if cursor isn't inside a valid variable token.
 */
export function getActiveToken(text: string, cursor: number): ActiveToken | null {
  let i = cursor - 1;
  while (i >= 0) {
    if (text[i] === "$") {
      // Escaped $$
      if (i > 0 && text[i - 1] === "$") return null;
      const prefix = text.slice(i + 1, cursor).toUpperCase();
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
}

/** Parsed segment from variable-aware text splitting. */
export type ParsedSegment =
  | { type: "text"; value: string }
  | { type: "variable"; name: string; known: boolean }
  | { type: "escaped"; value: "$$" };

/**
 * Parse text into segments, identifying $VARIABLE tokens and escaped $$.
 * `knownNames` is the set of defined variable names used to tag known vs unknown.
 */
export function parseVariableSegments(text: string, knownNames: Set<string>): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  let lastIndex = 0;

  VAR_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = VAR_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: "text", value: text.slice(lastIndex, match.index) });
    }

    if (match[1]) {
      segments.push({ type: "variable", name: match[1], known: knownNames.has(match[1]) });
    } else {
      segments.push({ type: "escaped", value: "$$" });
    }
    lastIndex = VAR_PATTERN.lastIndex;
  }

  if (lastIndex < text.length) {
    segments.push({ type: "text", value: text.slice(lastIndex) });
  }

  return segments;
}

/** Check if a string contains any $VARIABLE references. */
export function hasVariableTokens(text: string): boolean {
  return /\$[A-Z][A-Z0-9_]*/.test(text);
}

/** A match where a variable's literal value appears in step text. */
export interface VariableValueMatch {
  /** Variable name (e.g. "EMAIL") */
  name: string;
  /** Whether the variable is a secret */
  isSecret: boolean;
  /** Start index of the matched value in the text */
  start: number;
  /** End index (exclusive) of the matched value in the text */
  end: number;
}

/**
 * Scan step text for literal occurrences of variable/secret values.
 * Skips variables whose values are too short (< 3 chars) to avoid false positives,
 * and skips values that already appear inside an existing $VARIABLE token.
 * Longer values are matched first so overlapping matches prefer the most specific variable.
 */
export function findVariableValueMatches(
  text: string,
  variables: { name: string; value: string; isSecret: boolean }[],
): VariableValueMatch[] {
  if (!text) return [];

  // Filter to variables with meaningful values (≥3 chars, non-empty after trim)
  const candidates = variables
    .filter((v) => v.value.trim().length >= 3)
    // Sort longest value first so longer matches take precedence
    .sort((a, b) => b.value.length - a.value.length);

  if (candidates.length === 0) return [];

  // Build ranges covered by existing $VARIABLE tokens so we skip those
  const varTokenRanges: { start: number; end: number }[] = [];
  VAR_PATTERN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VAR_PATTERN.exec(text)) !== null) {
    varTokenRanges.push({ start: m.index, end: m.index + m[0].length });
  }

  const matches: VariableValueMatch[] = [];
  const claimed: { start: number; end: number }[] = [];

  for (const v of candidates) {
    // Escape special regex chars in the value and match as a case-sensitive literal
    const escaped = v.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const valuePattern = new RegExp(escaped, "g");
    let hit: RegExpExecArray | null;

    while ((hit = valuePattern.exec(text)) !== null) {
      const start = hit.index;
      const end = start + hit[0].length;

      // Skip if this range overlaps an existing $VARIABLE token
      const insideVarToken = varTokenRanges.some(
        (r) => start < r.end && end > r.start,
      );
      if (insideVarToken) continue;

      // Skip if this range overlaps a previously claimed match
      const overlaps = claimed.some(
        (r) => start < r.end && end > r.start,
      );
      if (overlaps) continue;

      matches.push({ name: v.name, isSecret: v.isSecret, start, end });
      claimed.push({ start, end });
    }
  }

  // Sort by position in text
  matches.sort((a, b) => a.start - b.start);
  return matches;
}

/**
 * Replace all literal variable/secret values in text with their $VARNAME references.
 * Returns the original text unchanged if no matches are found.
 */
export function replaceVariableValues(
  text: string,
  variables: { name: string; value: string; isSecret: boolean }[],
): string {
  const matches = findVariableValueMatches(text, variables);
  if (matches.length === 0) return text;

  // Build result by splicing in $VARNAME references (process right-to-left to preserve indices)
  let result = text;
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i];
    result = result.slice(0, m.start) + "$" + m.name + result.slice(m.end);
  }
  return result;
}
