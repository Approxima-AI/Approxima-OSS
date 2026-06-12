import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Env } from "../../src/env";

// ── Chainable Drizzle mock ──────────────────────────────────────────────

/**
 * Builds a mock DB that supports multiple sequential query chains.
 * Each call to .limit() or awaiting the chain pops the next result from the queue.
 * - limitResults: sequential results for .limit() calls (SELECT ... LIMIT 1)
 * - whereResults: sequential results for .where() calls that resolve directly (SELECT without .limit())
 */
function mockDb(opts: {
  limitResults?: unknown[][];
  whereResults?: unknown[][];
} = {}) {
  const limitQueue = [...(opts.limitResults ?? [])];
  const whereQueue = [...(opts.whereResults ?? [])];

  const chain: Record<string, any> = {};
  for (const m of [
    "select", "from", "orderBy",
    "update", "set", "returning",
    "insert", "values", "onConflictDoNothing",
    "delete",
  ]) {
    chain[m] = vi.fn(() => chain);
  }

  // .where() — if next call is .limit(), defer. Otherwise resolve from whereQueue.
  chain.where = vi.fn(() => {
    const proxy = Object.create(chain);
    proxy.limit = vi.fn(() => Promise.resolve(limitQueue.shift() ?? []));
    // If awaited directly (no .limit()), pop from whereQueue
    proxy.then = (r: any) => Promise.resolve(whereQueue.shift() ?? []).then(r);
    return proxy;
  });

  chain.limit = vi.fn(() => Promise.resolve(limitQueue.shift() ?? []));
  chain.then = (r: any) => Promise.resolve([]).then(r);

  return chain as any;
}

// ── Stub createDb ────────────────────────────────────────────────────────

vi.mock("../../src/db/client", () => ({
  createDb: vi.fn(),
}));
import { createDb } from "../../src/db/client";
const mockedCreateDb = vi.mocked(createDb);

// ── Build test app ───────────────────────────────────────────────────────

import suitesRouter from "../../src/handlers/authenticated/suites";


const FAKE_ENV: Env = {
  DATABASE_URL: "postgres://fake",
  WEB_RUNNER_URL: "http://localhost",
  WEB_RUNNER_API_KEY: "s",
  ASSETS: {} as any,
};

function buildApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/api/suites", suitesRouter);
  return app;
}

function request(app: ReturnType<typeof buildApp>, path: string, init: RequestInit) {
  return app.request(path, init, FAKE_ENV);
}

function post(body: unknown) {
  return {
    method: "POST" as const,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

const EXISTING_SUITE = { id: "suite-1", appId: "app-1", name: "Smoke Tests" };
const EXISTING_APP = { id: "app-1" };

// ── Tests ────────────────────────────────────────────────────────────────

describe("POST /api/suites/:id/journeys/add", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 200 on valid add", async () => {
    const db = mockDb({
      // 1st .limit() → suite lookup, 2nd .limit() → ownership check
      limitResults: [[EXISTING_SUITE], [EXISTING_APP]],
      // 1st .where() resolved directly → journey validation (1 match)
      whereResults: [[{ id: "j-1" }]],
    });
    mockedCreateDb.mockReturnValue(db);

    const app = buildApp();
    const res = await request(app, "/api/suites/suite-1/journeys/add", post({ journeyIds: ["j-1"] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it("returns 400 for empty journeyIds", async () => {
    const app = buildApp();
    const res = await request(app, "/api/suites/suite-1/journeys/add", post({ journeyIds: [] }));

    expect(res.status).toBe(400);
  });

  it("returns 400 for missing journeyIds", async () => {
    const app = buildApp();
    const res = await request(app, "/api/suites/suite-1/journeys/add", post({}));

    expect(res.status).toBe(400);
  });

  it("returns 404 when suite does not exist", async () => {
    const db = mockDb({ limitResults: [[]] });
    mockedCreateDb.mockReturnValue(db);

    const app = buildApp();
    const res = await request(app, "/api/suites/nonexistent/journeys/add", post({ journeyIds: ["j-1"] }));

    expect(res.status).toBe(404);
  });

  it("returns 400 when journeyIds don't belong to the app", async () => {
    const db = mockDb({
      limitResults: [[EXISTING_SUITE], [EXISTING_APP]],
      // Journey validation returns 0 matches for 2 requested
      whereResults: [[]],
    });
    mockedCreateDb.mockReturnValue(db);

    const app = buildApp();
    const res = await request(app, "/api/suites/suite-1/journeys/add", post({ journeyIds: ["j-1", "j-bad"] }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("do not belong") });
  });

  it("calls onConflictDoNothing for idempotent adds", async () => {
    const db = mockDb({
      limitResults: [[EXISTING_SUITE], [EXISTING_APP]],
      whereResults: [[{ id: "j-1" }]],
    });
    mockedCreateDb.mockReturnValue(db);

    const app = buildApp();
    await request(app, "/api/suites/suite-1/journeys/add", post({ journeyIds: ["j-1"] }));

    expect(db.onConflictDoNothing).toHaveBeenCalled();
  });
});

describe("POST /api/suites/:id/journeys/remove", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 200 on valid remove", async () => {
    const db = mockDb({
      limitResults: [[EXISTING_SUITE], [EXISTING_APP]],
    });
    mockedCreateDb.mockReturnValue(db);

    const app = buildApp();
    const res = await request(app, "/api/suites/suite-1/journeys/remove", post({ journeyIds: ["j-1"] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it("returns 400 for empty journeyIds", async () => {
    const app = buildApp();
    const res = await request(app, "/api/suites/suite-1/journeys/remove", post({ journeyIds: [] }));

    expect(res.status).toBe(400);
  });

  it("returns 404 when suite does not exist", async () => {
    const db = mockDb({ limitResults: [[]] });
    mockedCreateDb.mockReturnValue(db);

    const app = buildApp();
    const res = await request(app, "/api/suites/nonexistent/journeys/remove", post({ journeyIds: ["j-1"] }));

    expect(res.status).toBe(404);
  });

  it("succeeds even if journeyId is not in the suite (no-op delete)", async () => {
    const db = mockDb({
      limitResults: [[EXISTING_SUITE], [EXISTING_APP]],
    });
    mockedCreateDb.mockReturnValue(db);

    const app = buildApp();
    const res = await request(app, "/api/suites/suite-1/journeys/remove", post({ journeyIds: ["not-in-suite"] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });
});
