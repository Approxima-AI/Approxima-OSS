import { describe, it, expect } from "vitest";
import {
  getActiveToken,
  parseVariableSegments,
  hasVariableTokens,
  replaceVariableValues,
  VAR_PATTERN,
} from "./variable-parsing";

// ════════════════════════════════════════════════════════════════════════
// VAR_PATTERN regex
// ════════════════════════════════════════════════════════════════════════

describe("VAR_PATTERN", () => {
  function findMatches(text: string) {
    VAR_PATTERN.lastIndex = 0;
    const matches: { full: string; name: string | undefined }[] = [];
    let m: RegExpExecArray | null;
    while ((m = VAR_PATTERN.exec(text)) !== null) {
      matches.push({ full: m[0], name: m[1] });
    }
    return matches;
  }

  it("matches a simple variable", () => {
    expect(findMatches("$EMAIL")).toEqual([{ full: "$EMAIL", name: "EMAIL" }]);
  });

  it("matches variable with digits and underscores", () => {
    expect(findMatches("$API_KEY_2")).toEqual([{ full: "$API_KEY_2", name: "API_KEY_2" }]);
  });

  it("matches multiple variables", () => {
    expect(findMatches("$USER and $PASS")).toEqual([
      { full: "$USER", name: "USER" },
      { full: "$PASS", name: "PASS" },
    ]);
  });

  it("matches escaped $$", () => {
    expect(findMatches("costs $$100")).toEqual([{ full: "$$", name: undefined }]);
  });

  it("matches $$ followed by variable", () => {
    expect(findMatches("costs $$$PRICE")).toEqual([
      { full: "$$", name: undefined },
      { full: "$PRICE", name: "PRICE" },
    ]);
  });

  it("does not match lowercase $references", () => {
    expect(findMatches("$lowercase")).toEqual([]);
  });

  it("does not match $ followed by a digit", () => {
    expect(findMatches("$100")).toEqual([]);
  });

  it("does not match $ followed by underscore", () => {
    expect(findMatches("$_FOO")).toEqual([]);
  });

  it("matches variable embedded in text", () => {
    expect(findMatches("login as $EMAIL then click")).toEqual([
      { full: "$EMAIL", name: "EMAIL" },
    ]);
  });

  it("matches variable at end of string", () => {
    expect(findMatches("use $TOKEN")).toEqual([{ full: "$TOKEN", name: "TOKEN" }]);
  });

  it("matches adjacent variables", () => {
    expect(findMatches("$A$B")).toEqual([
      { full: "$A", name: "A" },
      { full: "$B", name: "B" },
    ]);
  });
});

// ════════════════════════════════════════════════════════════════════════
// getActiveToken (autocomplete cursor detection)
// ════════════════════════════════════════════════════════════════════════

describe("getActiveToken", () => {
  it("finds token when cursor is right after $", () => {
    expect(getActiveToken("$", 1)).toEqual({ start: 0, prefix: "" });
  });

  it("finds token with partial prefix typed", () => {
    expect(getActiveToken("$EM", 3)).toEqual({ start: 0, prefix: "EM" });
  });

  it("finds token mid-text", () => {
    expect(getActiveToken("login as $EM", 12)).toEqual({ start: 9, prefix: "EM" });
  });

  it("converts prefix to uppercase", () => {
    expect(getActiveToken("$em", 3)).toEqual({ start: 0, prefix: "EM" });
  });

  it("returns null when no $ is found", () => {
    expect(getActiveToken("hello", 5)).toBeNull();
  });

  it("returns null for escaped $$", () => {
    expect(getActiveToken("$$", 2)).toBeNull();
  });

  it("returns null when stopped by whitespace", () => {
    expect(getActiveToken("hello EM", 8)).toBeNull();
  });

  it("returns null for non-variable chars", () => {
    expect(getActiveToken("$foo-bar", 8)).toBeNull();
  });

  it("handles cursor at start of text", () => {
    expect(getActiveToken("hello", 0)).toBeNull();
  });

  it("finds token with underscore and digits", () => {
    expect(getActiveToken("$API_KEY_2", 10)).toEqual({ start: 0, prefix: "API_KEY_2" });
  });
});

// ════════════════════════════════════════════════════════════════════════
// parseVariableSegments
// ════════════════════════════════════════════════════════════════════════

describe("parseVariableSegments", () => {
  const known = new Set(["EMAIL", "PASS", "PRICE"]);

  it("parses plain text", () => {
    expect(parseVariableSegments("hello world", known)).toEqual([
      { type: "text", value: "hello world" },
    ]);
  });

  it("parses a known variable", () => {
    expect(parseVariableSegments("login as $EMAIL", known)).toEqual([
      { type: "text", value: "login as " },
      { type: "variable", name: "EMAIL", known: true },
    ]);
  });

  it("parses an unknown variable", () => {
    expect(parseVariableSegments("use $UNKNOWN", known)).toEqual([
      { type: "text", value: "use " },
      { type: "variable", name: "UNKNOWN", known: false },
    ]);
  });

  it("parses escaped $$", () => {
    expect(parseVariableSegments("costs $$100", known)).toEqual([
      { type: "text", value: "costs " },
      { type: "escaped", value: "$$" },
      { type: "text", value: "100" },
    ]);
  });

  it("parses $$ followed by variable", () => {
    expect(parseVariableSegments("costs $$$PRICE", known)).toEqual([
      { type: "text", value: "costs " },
      { type: "escaped", value: "$$" },
      { type: "variable", name: "PRICE", known: true },
    ]);
  });

  it("parses multiple variables in one string", () => {
    expect(parseVariableSegments("login $EMAIL with $PASS", known)).toEqual([
      { type: "text", value: "login " },
      { type: "variable", name: "EMAIL", known: true },
      { type: "text", value: " with " },
      { type: "variable", name: "PASS", known: true },
    ]);
  });

  it("returns empty array for empty string", () => {
    expect(parseVariableSegments("", known)).toEqual([]);
  });

  it("ignores lowercase $references", () => {
    expect(parseVariableSegments("$lowercase text", known)).toEqual([
      { type: "text", value: "$lowercase text" },
    ]);
  });
});

// ════════════════════════════════════════════════════════════════════════
// hasVariableTokens
// ════════════════════════════════════════════════════════════════════════

describe("hasVariableTokens", () => {
  it("returns true when text has a variable", () => {
    expect(hasVariableTokens("hello $WORLD")).toBe(true);
  });

  it("returns false for plain text", () => {
    expect(hasVariableTokens("hello world")).toBe(false);
  });

  it("returns false for escaped $$", () => {
    expect(hasVariableTokens("costs $$100")).toBe(false);
  });

  it("returns false for lowercase $ref", () => {
    expect(hasVariableTokens("$lowercase")).toBe(false);
  });

  it("returns true for $$ followed by variable", () => {
    expect(hasVariableTokens("$$$PRICE")).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════════════════
// replaceVariableValues
// ════════════════════════════════════════════════════════════════════════

describe("replaceVariableValues", () => {
  const vars = [
    { name: "EMAIL", value: "alice@example.com", isSecret: false },
    { name: "PASSWORD", value: "hunter42", isSecret: true },
    { name: "SHORT", value: "ab", isSecret: false },
  ];

  it("replaces a literal value with $VARNAME", () => {
    expect(replaceVariableValues("login as alice@example.com", vars)).toBe(
      "login as $EMAIL",
    );
  });

  it("replaces multiple values in one string", () => {
    expect(
      replaceVariableValues("login as alice@example.com with hunter42", vars),
    ).toBe("login as $EMAIL with $PASSWORD");
  });

  it("returns original text when no matches", () => {
    expect(replaceVariableValues("click the button", vars)).toBe(
      "click the button",
    );
  });

  it("does not replace values shorter than 3 chars", () => {
    expect(replaceVariableValues("use ab here", vars)).toBe("use ab here");
  });

  it("does not replace inside existing $VARIABLE tokens", () => {
    expect(replaceVariableValues("login as $EMAIL", vars)).toBe(
      "login as $EMAIL",
    );
  });

  it("prefers longer value match over shorter overlapping one", () => {
    const overlapping = [
      { name: "FULL", value: "alice@example.com", isSecret: false },
      { name: "PARTIAL", value: "alice@example", isSecret: false },
    ];
    expect(replaceVariableValues("use alice@example.com here", overlapping)).toBe(
      "use $FULL here",
    );
  });

  it("replaces multiple occurrences of the same value", () => {
    expect(
      replaceVariableValues("alice@example.com and alice@example.com", vars),
    ).toBe("$EMAIL and $EMAIL");
  });
});
