import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Env } from "../../src/env";

// ── Chainable Drizzle mock ──────────────────────────────────────────────

function mockDb(opts: {
  limitResults?: unknown[][];
} = {}) {
  const limitQueue = [...(opts.limitResults ?? [])];

  const chain: Record<string, any> = {};
  for (const m of [
    "select", "from", "orderBy",
    "update", "set", "returning",
    "insert", "values", "onConflictDoNothing",
    "delete",
  ]) {
    chain[m] = vi.fn(() => chain);
  }

  chain.where = vi.fn(() => {
    const proxy = Object.create(chain);
    proxy.limit = vi.fn(() => Promise.resolve(limitQueue.shift() ?? []));
    proxy.then = (r: any) => Promise.resolve([]).then(r);
    return proxy;
  });

  chain.limit = vi.fn(() => Promise.resolve(limitQueue.shift() ?? []));
  chain.then = (r: any) => Promise.resolve([]).then(r);

  return chain as any;
}

// ── Stubs ───────────────────────────────────────────────────────────────

vi.mock("../../src/db/client", () => ({
  createDb: vi.fn(),
}));
import { createDb } from "../../src/db/client";
const mockedCreateDb = vi.mocked(createDb);

vi.mock("../../src/lib/dispatch", () => ({
  tryDispatchNext: vi.fn(() => Promise.resolve()),
}));

const mockQueueRun = vi.fn(() => Promise.resolve({ id: "run-1", status: "queued" }));
vi.mock("../../src/services/runs", () => ({
  RunService: vi.fn(() => ({ queueRun: mockQueueRun })),
}));

vi.mock("../../src/lib/s3", () => ({
  createPresigner: vi.fn(),
  presignRunLogs: vi.fn(),
}));

vi.mock("../../src/lib/session-manager", () => ({
  fetchForRun: vi.fn(),
  killRunSession: vi.fn(),
}));

import runsRouter from "../../src/handlers/authenticated/runs";


const FAKE_ENV: Env = {
  DATABASE_URL: "postgres://fake",
  WEB_RUNNER_URL: "http://localhost",
  WEB_RUNNER_API_KEY: "s",
  ASSETS: {} as any,
};

function buildApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/api/runs", runsRouter);
  return app;
}

function postJson(path: string, body: unknown) {
  return buildApp().request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, FAKE_ENV);
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("POST /api/runs — explore flag", () => {
  const JOURNEY_WITH_GOAL = { id: "j-1", appId: "app-1", steps: ["Explore the login flow"], goal: "Explore the login flow" };
  const APP = { id: "app-1" };

  beforeEach(() => vi.clearAllMocks());

  it("sets triggerSource to 'explore' when explore:true is passed", async () => {
    const db = mockDb({
      limitResults: [
        [JOURNEY_WITH_GOAL],  // journey lookup
        [APP],                // app lookup
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson("/api/runs", { journeyId: "j-1", explore: true });
    expect(res.status).toBe(201);
    expect(mockQueueRun).toHaveBeenCalledWith(
      expect.objectContaining({ triggerSource: "explore" }),
    );
  });

  it("sets triggerSource to 'dashboard' when explore flag is absent", async () => {
    const db = mockDb({
      limitResults: [
        [JOURNEY_WITH_GOAL],  // journey lookup
        [APP],                // app lookup
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson("/api/runs", { journeyId: "j-1" });
    expect(res.status).toBe(201);
    expect(mockQueueRun).toHaveBeenCalledWith(
      expect.objectContaining({ triggerSource: "dashboard" }),
    );
  });

  it("does NOT auto-explore a journey just because it has a goal and 1 step", async () => {
    const db = mockDb({
      limitResults: [
        [JOURNEY_WITH_GOAL],  // has goal + 1 step — old heuristic would make this explore
        [APP],
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson("/api/runs", { journeyId: "j-1" });
    expect(res.status).toBe(201);
    expect(mockQueueRun).toHaveBeenCalledWith(
      expect.objectContaining({ triggerSource: "dashboard" }),
    );
  });
});
