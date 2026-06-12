import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Env } from "../../src/env";

// ── Chainable Drizzle mock ──────────────────────────────────────────────

function mockDb(opts: {
  limitResults?: unknown[][];
  whereResults?: unknown[][];
} = {}) {
  const limitQueue = [...(opts.limitResults ?? [])];
  const whereQueue = [...(opts.whereResults ?? [])];

  /** Every argument passed to .set() is recorded here for assertion. */
  const setCalls: unknown[] = [];

  const chain: Record<string, any> = {};
  for (const m of [
    "select", "from", "orderBy",
    "update", "returning",
    "insert", "values", "onConflictDoNothing",
    "delete",
  ]) {
    chain[m] = vi.fn(() => chain);
  }

  // Track .set() arguments so tests can inspect what was written
  chain.set = vi.fn((arg: unknown) => {
    setCalls.push(arg);
    return chain;
  });

  chain.where = vi.fn(() => {
    const proxy = Object.create(chain);
    proxy.limit = vi.fn(() => Promise.resolve(limitQueue.shift() ?? []));
    proxy.then = (r: any) => Promise.resolve(whereQueue.shift() ?? []).then(r);
    return proxy;
  });

  chain.limit = vi.fn(() => Promise.resolve(limitQueue.shift() ?? []));
  chain.then = (r: any) => Promise.resolve([]).then(r);

  // Expose setCalls for test assertions
  chain._setCalls = setCalls;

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

vi.mock("../../src/services/runs", () => {
  const queueRun = vi.fn(() => Promise.resolve({ id: "run-validation" }));
  return {
    RunService: vi.fn(() => ({ queueRun })),
    __queueRun: queueRun,
  };
});

import internalRouter from "../../src/handlers/internal/internal";

const FAKE_ENV: Env = {
  DATABASE_URL: "postgres://fake",
  WEB_RUNNER_URL: "http://localhost",
  WEB_RUNNER_API_KEY: "test-key",
  ASSETS: {} as any,
};

function buildApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/api/internal", internalRouter);
  return app;
}

const FAKE_EXEC_CTX = {
  waitUntil: vi.fn((p: Promise<unknown>) => p.catch(() => {})),
  passThroughOnException: vi.fn(),
};

function postJson(path: string, body: unknown) {
  return buildApp().request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": "test-key",
    },
    body: JSON.stringify(body),
  }, FAKE_ENV, FAKE_EXEC_CTX as any);
}

// ── Tests ───────────────────────────────────────────────────────────────

describe("POST /api/internal/suggestions-callback", () => {
  beforeEach(() => vi.clearAllMocks());

  const ENDPOINT = "/api/internal/suggestions-callback";

  it("returns 400 when runId is missing", async () => {
    const res = await postJson(ENDPOINT, { suggestedSteps: ["step 1"] });
    expect(res.status).toBe(400);
  });

  it("returns 400 when suggestedSteps is empty", async () => {
    const res = await postJson(ENDPOINT, { runId: "run-1", suggestedSteps: [] });
    expect(res.status).toBe(400);
  });

  it("returns 400 when suggestedSteps is not an array", async () => {
    const res = await postJson(ENDPOINT, { runId: "run-1", suggestedSteps: "step 1" });
    expect(res.status).toBe(400);
  });

  it("returns 404 when run does not exist", async () => {
    const db = mockDb({ limitResults: [[]] });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson(ENDPOINT, { runId: "nonexistent", suggestedSteps: ["step 1"] });
    expect(res.status).toBe(404);
  });

  it("auto-applies steps and returns autoApplied:true for explore runs", async () => {
    const journey = { id: "j-1", appId: "app-1", steps: ["Explore goal"] };
    const db = mockDb({
      limitResults: [
        [{ journeyId: "j-1", triggerSource: "explore" }],
        [journey],
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson(ENDPOINT, {
      runId: "run-explore",
      suggestedSteps: ["Click login", "Enter email", "Click submit"],
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.autoApplied).toBe(true);

    // Should have written the discovered steps to the journey
    const stepsWrite = db._setCalls.find((c: any) => c.steps);
    expect(stepsWrite).toBeDefined();
    expect(stepsWrite.steps).toEqual(["Click login", "Enter email", "Click submit"]);

    // Should have inserted suggestion with status "applied"
    expect(db.insert).toHaveBeenCalled();
  });

  it("does NOT auto-apply steps for dashboard runs", async () => {
    const journey = { id: "j-1", appId: "app-1", steps: ["Step 1", "Step 2"] };
    const db = mockDb({
      limitResults: [
        [{ journeyId: "j-1", triggerSource: "dashboard" }],
        [journey],
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson(ENDPOINT, {
      runId: "run-regular",
      suggestedSteps: ["Step 1 refined", "Step 2 refined"],
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.autoApplied).toBeUndefined();

    // Must NOT have written steps to the journey — only status dismissals
    const stepsWrite = db._setCalls.find((c: any) => c.steps);
    expect(stepsWrite).toBeUndefined();
  });

  it("does NOT auto-apply steps for pull_request runs", async () => {
    const journey = { id: "j-1", appId: "app-1", steps: ["Step 1"] };
    const db = mockDb({
      limitResults: [
        [{ journeyId: "j-1", triggerSource: "pull_request" }],
        [journey],
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson(ENDPOINT, {
      runId: "run-pr",
      suggestedSteps: ["Step 1 refined"],
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.autoApplied).toBeUndefined();

    const stepsWrite = db._setCalls.find((c: any) => c.steps);
    expect(stepsWrite).toBeUndefined();
  });

  it("does NOT auto-apply when triggerSource is null", async () => {
    const journey = { id: "j-1", appId: "app-1", steps: ["Step 1"] };
    const db = mockDb({
      limitResults: [
        [{ journeyId: "j-1", triggerSource: null }],
        [journey],
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson(ENDPOINT, {
      runId: "run-1",
      suggestedSteps: ["Step 1 refined"],
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.autoApplied).toBeUndefined();

    const stepsWrite = db._setCalls.find((c: any) => c.steps);
    expect(stepsWrite).toBeUndefined();
  });

  it("auto-applies steps but does NOT dispatch validation run when exploreFailed is true", async () => {
    const journey = { id: "j-1", appId: "app-1", steps: ["Explore goal"], draft: false };
    const db = mockDb({
      limitResults: [
        [{ journeyId: "j-1", triggerSource: "explore" }],
        [journey],
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson(ENDPOINT, {
      runId: "run-explore-fail",
      suggestedSteps: ["Click login", "Enter email"],
      exploreFailed: true,
      failureDetail: "Could not find the submit button",
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.autoApplied).toBe(true);
    expect(body.exploreFailed).toBe(true);

    // Should have written the discovered steps to the journey
    const stepsWrite = db._setCalls.find((c: any) => c.steps);
    expect(stepsWrite).toBeDefined();
    expect(stepsWrite.steps).toEqual(["Click login", "Enter email"]);

    // Should NOT have queued a validation run
    const { __queueRun } = await import("../../src/services/runs");
    expect(__queueRun).not.toHaveBeenCalled();
  });

  it("dispatches validation run when explore succeeds (exploreFailed not set)", async () => {
    const journey = { id: "j-1", appId: "app-1", steps: ["Explore goal"], draft: false };
    const db = mockDb({
      limitResults: [
        [{ journeyId: "j-1", triggerSource: "explore" }],
        [journey],
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson(ENDPOINT, {
      runId: "run-explore-ok",
      suggestedSteps: ["Click login", "Enter email", "Click submit"],
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.autoApplied).toBe(true);
    expect(body.exploreFailed).toBeUndefined();

    // Should have queued a validation run
    const { __queueRun } = await import("../../src/services/runs");
    expect(__queueRun).toHaveBeenCalled();
  });

  it("does NOT dispatch validation run when the explored journey is still a draft", async () => {
    const journey = { id: "j-1", appId: "app-1", steps: ["Explore goal"], draft: true };
    const db = mockDb({
      limitResults: [
        [{ journeyId: "j-1", triggerSource: "explore" }],
        [journey],
      ],
    });
    mockedCreateDb.mockReturnValue(db);

    const res = await postJson(ENDPOINT, {
      runId: "run-explore-draft",
      suggestedSteps: ["Click login", "Enter email", "Click submit"],
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.autoApplied).toBe(true);
    expect(body.draft).toBe(true);

    const stepsWrite = db._setCalls.find((c: any) => c.steps);
    expect(stepsWrite).toBeDefined();
    expect(stepsWrite.steps).toEqual(["Click login", "Enter email", "Click submit"]);

    const { __queueRun } = await import("../../src/services/runs");
    expect(__queueRun).not.toHaveBeenCalled();
  });

  it("returns 401 without API key", async () => {
    const app = buildApp();
    const res = await app.request(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: "run-1", suggestedSteps: ["step"] }),
    }, FAKE_ENV, FAKE_EXEC_CTX as any);
    expect(res.status).toBe(401);
  });
});
