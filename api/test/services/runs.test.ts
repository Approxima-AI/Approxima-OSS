import { describe, it, expect, vi } from "vitest";
import { RunService } from "../../src/services/runs";

/**
 * Build a mock DB for RunService.
 *
 * `insertedRows` — successive results for insert().values().returning() chains
 */
function mockDb(opts: { insertedRows?: unknown[][] } = {}) {
  let insertCall = 0;
  const { insertedRows = [] } = opts;

  const db: any = {};
  const insertedValues: unknown[] = [];

  db.insert = vi.fn(() => {
    const chain: Record<string, any> = {};
    chain.values = vi.fn((vals: unknown) => {
      insertedValues.push(vals);
      return chain;
    });
    chain.returning = vi.fn(() => Promise.resolve(insertedRows[insertCall++] ?? []));
    return chain;
  });

  db._insertedValues = insertedValues;
  return db;
}

describe("RunService.queueRun", () => {
  it("inserts a queued run with the right fields", async () => {
    const insertedRow = { id: "run-1", appId: "app-1", status: "queued" };
    const db = mockDb({ insertedRows: [[insertedRow]] });

    const runs = new RunService(db);
    const result = await runs.queueRun({ appId: "app-1", journeyId: "j-1", triggerSource: "dashboard" });

    expect(result).toEqual(insertedRow);
    expect(db.insert).toHaveBeenCalledTimes(1);
    const values = db._insertedValues[0] as Record<string, unknown>;
    expect(values.appId).toBe("app-1");
    expect(values.journeyId).toBe("j-1");
    expect(values.status).toBe("queued");
    expect(values.triggerSource).toBe("dashboard");
    expect(values.shadow).toBe(false);
    expect(values.attempt).toBe(1);
    expect(values.timeoutAt).toBeInstanceOf(Date);
  });

  it("marks shadow runs as shadow", async () => {
    const insertedRow = { id: "run-1", appId: "app-1", status: "queued", shadow: true };
    const db = mockDb({ insertedRows: [[insertedRow]] });

    const runs = new RunService(db);
    const result = await runs.queueRun({ appId: "app-1", shadow: true });

    expect(result).toEqual(insertedRow);
    const values = db._insertedValues[0] as Record<string, unknown>;
    expect(values.shadow).toBe(true);
  });

  it("passes through attempt and agentVersions", async () => {
    const insertedRow = { id: "run-2", appId: "app-1", status: "queued" };
    const db = mockDb({ insertedRows: [[insertedRow]] });

    const runs = new RunService(db);
    await runs.queueRun({
      appId: "app-1",
      journeyId: "j-1",
      attempt: 3,
      agentVersions: { journey: "v2" },
    });

    const values = db._insertedValues[0] as Record<string, unknown>;
    expect(values.attempt).toBe(3);
    expect(values.agentVersions).toEqual({ journey: "v2" });
  });

  it("does not auto-shadow explore runs", async () => {
    const insertedRow = { id: "run-1", appId: "app-1", status: "queued" };
    const db = mockDb({ insertedRows: [[insertedRow]] });

    const runs = new RunService(db);
    await runs.queueRun({ appId: "app-1", journeyId: "j-1", triggerSource: "explore" });

    // Exactly one insert — auto-shadow must be skipped for explore runs
    // (and is disabled globally via AUTO_SHADOW_ENABLED anyway).
    expect(db.insert).toHaveBeenCalledTimes(1);
  });
});
