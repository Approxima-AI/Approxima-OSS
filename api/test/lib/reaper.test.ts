import { describe, it, expect, vi, beforeEach } from "vitest";

import { reconcileTimedOut } from "../../src/lib/reaper";

/**
 * Creates a mock DB where update().set().where().returning() resolves to
 * `updatedRows` — matching the reaper's single guarded UPDATE.
 */
function mockDb(updatedRows: unknown[]) {
  const chain: Record<string, any> = {};
  for (const m of ["select", "from", "where", "orderBy", "limit", "update", "set", "insert", "values"]) {
    chain[m] = vi.fn(() => chain);
  }
  chain.returning = vi.fn(() => Promise.resolve(updatedRows));
  return chain as any;
}

const env = {} as any;

beforeEach(() => {
  vi.clearAllMocks();
});

// ── reconcileTimedOut ──────────────────────────────────────────────────

describe("reconcileTimedOut", () => {
  it("returns 0 when no timed-out runs", async () => {
    const db = mockDb([]);
    expect(await reconcileTimedOut(db, env)).toBe(0);
  });

  it("marks timed-out runs", async () => {
    const db = mockDb([{ id: "run-1" }]);

    expect(await reconcileTimedOut(db, env)).toBe(1);
    expect(db.update).toHaveBeenCalled();
    const setCall = (db.set as any).mock.calls[0][0];
    expect(setCall.statusDetail).toBe("Run exceeded maximum duration");
    expect(setCall.status).toBe("timeout");
  });

  it("handles multiple timed-out runs", async () => {
    const db = mockDb([
      { id: "run-1" },
      { id: "run-2" },
      { id: "run-3" },
    ]);

    expect(await reconcileTimedOut(db, env)).toBe(3);
    // One guarded UPDATE for the whole batch, not one per run
    expect((db.update as any).mock.calls.length).toBe(1);
  });
});
