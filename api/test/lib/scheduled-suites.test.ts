import { describe, it, expect } from "vitest";
import { cronMatchesTime, cronMatchedBetween, isValidCron } from "../../src/lib/scheduled-suites";

/** Helper: create a UTC date for a specific day/time. */
function utc(year: number, month: number, day: number, hour = 0, minute = 0): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0));
}

describe("cronMatchesTime", () => {
  // ── 5-min snap: worker fires at :01 but we snap to :00 ──
  // The snap happens in checkScheduledSuites, not in cronMatchesTime itself.
  // So cronMatchesTime at :01 should NOT match "0 * * * *" — that's correct,
  // because the caller snaps before calling us.
  it("does not match hourly cron at minute 1 (snap is caller's job)", () => {
    expect(cronMatchesTime("0 * * * *", utc(2026, 3, 15, 10, 1))).toBe(false);
  });

  it("matches hourly cron at minute 0", () => {
    expect(cronMatchesTime("0 * * * *", utc(2026, 3, 15, 10, 0))).toBe(true);
  });

  // ── Sunday = 0 ──
  it("day-of-week 0 matches Sunday", () => {
    // 2026-03-15 is a Sunday
    expect(cronMatchesTime("0 0 * * 0", utc(2026, 3, 15))).toBe(true);
  });

  it("day-of-week 0 does not match Monday", () => {
    // 2026-03-16 is Monday
    expect(cronMatchesTime("0 0 * * 0", utc(2026, 3, 16))).toBe(false);
  });

  it("day-of-week 1 matches Monday", () => {
    expect(cronMatchesTime("0 0 * * 1", utc(2026, 3, 16))).toBe(true);
  });

  // ── Daily only fires at midnight UTC ──
  it("daily cron matches midnight", () => {
    expect(cronMatchesTime("0 0 * * *", utc(2026, 3, 15, 0, 0))).toBe(true);
  });

  it("daily cron does not match 13:00", () => {
    expect(cronMatchesTime("0 0 * * *", utc(2026, 3, 15, 13, 0))).toBe(false);
  });

  // ── Malformed / garbage cron ──
  it("returns false for wrong field count", () => {
    expect(cronMatchesTime("0 0 *", utc(2026, 3, 15))).toBe(false);
  });

  it("returns false for empty string", () => {
    expect(cronMatchesTime("", utc(2026, 3, 15))).toBe(false);
  });

  it("returns false for nonsense", () => {
    expect(cronMatchesTime("banana", utc(2026, 3, 15))).toBe(false);
  });

  // ── Combo: weekly Wednesday at midnight ──
  it("weekly Wed matches a Wednesday", () => {
    // 2026-03-18 is Wednesday
    expect(cronMatchesTime("0 0 * * 3", utc(2026, 3, 18))).toBe(true);
  });

  it("weekly Wed does not match Thursday", () => {
    expect(cronMatchesTime("0 0 * * 3", utc(2026, 3, 19))).toBe(false);
  });

  // ── Out-of-range fields never match (defensive against bad stored data) ──
  it("never matches an out-of-range minute", () => {
    // "99 * * * *" can't match any real time
    for (let m = 0; m < 60; m += 5) {
      expect(cronMatchesTime("99 * * * *", utc(2026, 3, 15, 10, m))).toBe(false);
    }
  });

  it("never matches an inverted range", () => {
    expect(cronMatchesTime("30-10 * * * *", utc(2026, 3, 15, 10, 15))).toBe(false);
  });
});

describe("isValidCron", () => {
  it("accepts standard expressions", () => {
    expect(isValidCron("*/15 9-17 * * 1-5")).toBe(true);
    expect(isValidCron("0 0 * * 0")).toBe(true);
    expect(isValidCron("0 9 * * *")).toBe(true);
    expect(isValidCron("0,15,30,45 * * * *")).toBe(true);
    expect(isValidCron("0 0 1 1 *")).toBe(true);
  });

  it("rejects out-of-range fields", () => {
    expect(isValidCron("99 88 77 66 55")).toBe(false);
    expect(isValidCron("60 * * * *")).toBe(false);   // minute max is 59
    expect(isValidCron("* 24 * * *")).toBe(false);   // hour max is 23
    expect(isValidCron("* * 0 * *")).toBe(false);    // day-of-month min is 1
    expect(isValidCron("* * 32 * *")).toBe(false);
    expect(isValidCron("* * * 13 *")).toBe(false);   // month max is 12
    expect(isValidCron("* * * * 7")).toBe(false);    // day-of-week max is 6
  });

  it("rejects malformed input", () => {
    expect(isValidCron("")).toBe(false);
    expect(isValidCron("0 0 * *")).toBe(false);      // 4 fields
    expect(isValidCron("0 0 * * * *")).toBe(false);  // 6 fields
    expect(isValidCron("banana * * * *")).toBe(false);
    expect(isValidCron("*/0 * * * *")).toBe(false);  // zero step
    expect(isValidCron("30-10 * * * *")).toBe(false); // inverted range
    expect(isValidCron(null)).toBe(false);
    expect(isValidCron(42)).toBe(false);
  });
});

describe("cronMatchedBetween", () => {
  it("finds match when exact slot was missed but is within window", () => {
    // Cron: daily at 05:00. lastScheduledAt: yesterday 05:00. Now: today 07:35.
    // Should find the 05:00 slot today.
    const after = utc(2026, 3, 18, 5, 0);
    const upTo = utc(2026, 3, 19, 7, 35);
    const match = cronMatchedBetween("0 5 * * *", after, upTo);
    expect(match).toEqual(utc(2026, 3, 19, 5, 0));
  });

  it("returns null when cron has not matched since lastScheduledAt", () => {
    // Cron: daily at 05:00. lastScheduledAt: today 05:00. Now: today 07:35.
    const after = utc(2026, 3, 19, 5, 0);
    const upTo = utc(2026, 3, 19, 7, 35);
    expect(cronMatchedBetween("0 5 * * *", after, upTo)).toBeNull();
  });

  it("returns null when cron time has not arrived yet", () => {
    // Cron: daily at 12:00. lastScheduledAt: yesterday 12:00. Now: today 07:35.
    const after = utc(2026, 3, 18, 12, 0);
    const upTo = utc(2026, 3, 19, 7, 35);
    expect(cronMatchedBetween("0 12 * * *", after, upTo)).toBeNull();
  });

  it("matches at exact upTo boundary", () => {
    const after = utc(2026, 3, 18, 5, 0);
    const upTo = utc(2026, 3, 19, 5, 0);
    expect(cronMatchedBetween("0 5 * * *", after, upTo)).toEqual(utc(2026, 3, 19, 5, 0));
  });

  it("does not match at exact after boundary (exclusive)", () => {
    // after and the cron slot are the same — should not re-trigger
    const after = utc(2026, 3, 19, 5, 0);
    const upTo = utc(2026, 3, 19, 5, 0);
    expect(cronMatchedBetween("0 5 * * *", after, upTo)).toBeNull();
  });

  it("handles every-5-min cron correctly", () => {
    const after = utc(2026, 3, 19, 10, 10);
    const upTo = utc(2026, 3, 19, 10, 22);
    const match = cronMatchedBetween("*/5 * * * *", after, upTo);
    expect(match).toEqual(utc(2026, 3, 19, 10, 15));
  });

  it("handles weekly cron — skips non-matching days", () => {
    // Cron: Monday at 09:00 (day 1). after: Saturday 09:00. now: Sunday 12:00.
    // 2026-03-14 is Saturday, 2026-03-15 is Sunday — no Monday in range.
    const after = utc(2026, 3, 14, 9, 0);
    const upTo = utc(2026, 3, 15, 12, 0);
    expect(cronMatchedBetween("0 9 * * 1", after, upTo)).toBeNull();
  });

  it("handles weekly cron — finds matching day", () => {
    // 2026-03-16 is Monday
    const after = utc(2026, 3, 14, 9, 0);
    const upTo = utc(2026, 3, 16, 12, 0);
    expect(cronMatchedBetween("0 9 * * 1", after, upTo)).toEqual(utc(2026, 3, 16, 9, 0));
  });

  it("caps look-back at 24 hours", () => {
    // Cron: daily at 05:00. lastScheduledAt: 3 days ago. Should still find today's.
    const after = utc(2026, 3, 16, 5, 0);
    const upTo = utc(2026, 3, 19, 7, 0);
    const match = cronMatchedBetween("0 5 * * *", after, upTo);
    // Should only look back 24h from upTo, so finds 2026-03-19 05:00
    expect(match).toEqual(utc(2026, 3, 19, 5, 0));
  });
});
