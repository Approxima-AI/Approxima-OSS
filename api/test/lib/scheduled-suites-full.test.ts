import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Mocks ──────────────────────────────────────────────────────────────

const mockTryDispatchNext = vi.fn();

vi.mock("../../src/lib/dispatch", () => ({
  tryDispatchNext: (...args: unknown[]) => mockTryDispatchNext(...args),
}));

vi.mock("../../src/db/schema", () => ({
  suites: { id: "id", appId: "appId", name: "name", schedule: "schedule", lastScheduledAt: "lastScheduledAt" },
  suiteJourneys: { suiteId: "suiteId", journeyId: "journeyId" },
  journeyRuns: { journeyId: "journeyRuns.journeyId", appId: "journeyRuns.appId", status: "journeyRuns.status", triggerSource: "journeyRuns.triggerSource", timeoutAt: "journeyRuns.timeoutAt" },
}));

// Mock RunService to pass through to raw insert (tests don't need limit logic)
vi.mock("../../src/services/runs", () => ({
  RunService: class {
    db: any;
    constructor(db: any) { this.db = db; }
    async queueRun(params: any) {
      const chain = this.db.insert();
      await chain.values(params);
    }
  },
}));

import { checkScheduledSuites } from "../../src/lib/scheduled-suites";

// ── Helpers ────────────────────────────────────────────────────────────

function mockDb(...selectResults: unknown[][]) {
  let selectIndex = 0;
  const chain: Record<string, any> = {};
  chain._insertValuesCalls = [] as any[];
  chain._updateSetCalls = [] as any[];

  for (const m of [
    "select", "from", "where", "orderBy", "limit",
    "returning", "insert",
  ]) {
    chain[m] = vi.fn(() => chain);
  }

  chain.values = vi.fn((vals: any) => {
    chain._insertValuesCalls.push(vals);
    return chain;
  });
  chain.update = vi.fn(() => chain);
  chain.set = vi.fn((vals: any) => {
    chain._updateSetCalls.push(vals);
    return chain;
  });

  let isSelect = false;
  const origSelect = chain.select;
  chain.select = vi.fn((...args: any[]) => { isSelect = true; return origSelect(...args); });
  chain.then = (r: any) => {
    if (isSelect) {
      const data = selectResults[selectIndex] ?? [];
      selectIndex++;
      isSelect = false;
      return Promise.resolve(data).then(r);
    }
    isSelect = false;
    return Promise.resolve([]).then(r);
  };
  chain.returning = vi.fn(() => Promise.resolve([]));
  return chain as any;
}

const env = {} as any;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// ── Tests ──────────────────────────────────────────────────────────────

describe("checkScheduledSuites", () => {
  it("returns false when no scheduled suites exist", async () => {
    const db = mockDb([]);
    expect(await checkScheduledSuites(db, env)).toBe(false);
    expect(mockTryDispatchNext).not.toHaveBeenCalled();
  });

  it("returns false when cron has not matched since lastScheduledAt", async () => {
    // now=10:05 (snapped from 10:07), cron=0 12, lastScheduledAt=today 00:00
    // No 12:00 slot between 00:00 and 10:05 today → no match
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 15, 10, 7)));
    const db = mockDb([{
      id: "s1", appId: "a1", name: "Suite", schedule: "0 12 * * *",
      lastScheduledAt: new Date(Date.UTC(2026, 2, 15, 0, 0)),
    }]);

    expect(await checkScheduledSuites(db, env)).toBe(false);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("creates QUEUED runs with correct triggerSource for each journey", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 15, 12, 2)));
    const db = mockDb(
      [{ id: "s1", appId: "a1", name: "Daily Suite", schedule: "0 12 * * *", lastScheduledAt: new Date(Date.UTC(2026, 2, 14, 12, 0)) }],
      [{ journeyId: "j1" }, { journeyId: "j2" }],
    );

    expect(await checkScheduledSuites(db, env)).toBe(true);

    // Verify 2 runs were created (status/timeoutAt now handled by RunService)
    expect(db._insertValuesCalls).toHaveLength(2);
    expect(db._insertValuesCalls[0].journeyId).toBe("j1");
    expect(db._insertValuesCalls[0].appId).toBe("a1");
    expect(db._insertValuesCalls[0].triggerSource).toBe("schedule");
    expect(db._insertValuesCalls[1].journeyId).toBe("j2");

    // Verify lastScheduledAt was updated to snapped now (12:00)
    expect(db._updateSetCalls).toHaveLength(1);
    expect(db._updateSetCalls[0].lastScheduledAt).toBeInstanceOf(Date);
    expect(db._updateSetCalls[0].lastScheduledAt.getUTCMinutes()).toBe(0);
    expect(db._updateSetCalls[0].lastScheduledAt.getUTCHours()).toBe(12);

    expect(mockTryDispatchNext).toHaveBeenCalledWith(env);
  });

  it("passes correct params to RunService.queueRun", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 15, 12, 0)));
    const db = mockDb(
      [{ id: "s1", appId: "a1", name: "Suite", schedule: "0 12 * * *", lastScheduledAt: new Date(Date.UTC(2026, 2, 14, 12, 0)) }],
      [{ journeyId: "j1" }],
    );

    await checkScheduledSuites(db, env);

    expect(db._insertValuesCalls).toHaveLength(1);
    expect(db._insertValuesCalls[0].appId).toBe("a1");
    expect(db._insertValuesCalls[0].journeyId).toBe("j1");
    expect(db._insertValuesCalls[0].triggerSource).toBe("schedule");
  });

  it("skips suites with no journeys (does not create runs)", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 15, 12, 0)));
    const db = mockDb(
      [{ id: "s1", appId: "a1", name: "Empty Suite", schedule: "0 12 * * *", lastScheduledAt: new Date(Date.UTC(2026, 2, 14, 12, 0)) }],
      [],
    );

    expect(await checkScheduledSuites(db, env)).toBe(false);
    expect(db._insertValuesCalls).toHaveLength(0);
    expect(mockTryDispatchNext).not.toHaveBeenCalled();
  });

  it("catches up missed schedule when worker fires late", async () => {
    // Cron: daily at 05:00. Worker fires at 07:35. lastScheduledAt: yesterday 05:00.
    // Should find the 05:00 slot and trigger.
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 19, 7, 37)));
    const db = mockDb(
      [{ id: "s1", appId: "a1", name: "Base Suite", schedule: "0 5 * * *", lastScheduledAt: new Date(Date.UTC(2026, 2, 18, 5, 0)) }],
      [{ journeyId: "j1" }],
    );

    expect(await checkScheduledSuites(db, env)).toBe(true);
    expect(db._insertValuesCalls).toHaveLength(1);
  });

  it("only triggers suites whose cron matches since lastScheduledAt", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 16, 12, 0))); // Monday noon
    const db = mockDb(
      [
        // lastScheduledAt=yesterday noon → today noon matches
        { id: "s1", appId: "a1", name: "Noon daily", schedule: "0 12 * * *", lastScheduledAt: new Date(Date.UTC(2026, 2, 15, 12, 0)) },
        // lastScheduledAt=today midnight → no midnight slot after that
        { id: "s2", appId: "a1", name: "Midnight", schedule: "0 0 * * *", lastScheduledAt: new Date(Date.UTC(2026, 2, 16, 0, 0)) },
      ],
      [{ journeyId: "j1" }], // members for s1
    );

    expect(await checkScheduledSuites(db, env)).toBe(true);
    expect(db._insertValuesCalls).toHaveLength(1);
    expect(db._insertValuesCalls[0].journeyId).toBe("j1");
  });

  it("matches even when snapped past the exact cron minute", async () => {
    // 12:08 → snaps to 12:05. Old code would miss. New code walks back and finds 12:00.
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 15, 12, 8)));
    const db = mockDb(
      [{ id: "s1", appId: "a1", name: "Suite", schedule: "0 12 * * *", lastScheduledAt: new Date(Date.UTC(2026, 2, 14, 12, 0)) }],
      [{ journeyId: "j1" }],
    );

    expect(await checkScheduledSuites(db, env)).toBe(true);
  });

  it("matches */5 cron (every 5 minutes)", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 15, 14, 22))); // snaps to 14:20
    const db = mockDb(
      [{ id: "s1", appId: "a1", name: "Frequent", schedule: "*/5 * * * *", lastScheduledAt: new Date(Date.UTC(2026, 2, 15, 14, 15)) }],
      [{ journeyId: "j1" }],
    );

    expect(await checkScheduledSuites(db, env)).toBe(true);
  });

  it("handles suite with null schedule gracefully", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 15, 12, 0)));
    const db = mockDb([{ id: "s1", appId: "a1", name: "Manual", schedule: null, lastScheduledAt: null }]);

    expect(await checkScheduledSuites(db, env)).toBe(false);
  });

  it("does not call dispatch when no suites triggered", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 15, 10, 0)));
    const db = mockDb([{
      id: "s1", appId: "a1", name: "Suite", schedule: "0 12 * * *",
      lastScheduledAt: new Date(Date.UTC(2026, 2, 15, 0, 0)),
    }]);

    await checkScheduledSuites(db, env);
    expect(mockTryDispatchNext).not.toHaveBeenCalled();
  });

  it("triggers suite with null lastScheduledAt (first run)", async () => {
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 15, 12, 2)));
    const db = mockDb(
      [{ id: "s1", appId: "a1", name: "New Suite", schedule: "0 12 * * *", lastScheduledAt: null }],
      [{ journeyId: "j1" }],
    );

    expect(await checkScheduledSuites(db, env)).toBe(true);
    expect(db._insertValuesCalls).toHaveLength(1);
  });
});
