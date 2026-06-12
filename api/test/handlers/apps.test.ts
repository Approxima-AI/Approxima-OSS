import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import type { Env } from "../../src/env";

// ── Chainable Drizzle mock ──────────────────────────────────────────────

type MockRow = Record<string, unknown>;

function mockDb(opts: { selectRows?: MockRow[]; returningRows?: MockRow[] } = {}) {
  const { selectRows = [], returningRows = [{ id: "app-1" }] } = opts;
  const chain: Record<string, any> = {};
  for (const m of [
    "select", "from", "where", "orderBy", "limit",
    "update", "set", "returning",
    "insert", "values", "delete",
  ]) {
    chain[m] = vi.fn(() => chain);
  }
  // .limit() terminates SELECT chains
  chain.limit = vi.fn(() => Promise.resolve(selectRows));
  // .returning() terminates INSERT/UPDATE chains
  chain.returning = vi.fn(() => Promise.resolve(returningRows));
  // Allow awaiting the chain directly (for DELETE which has no .returning)
  chain.then = (r: any) => Promise.resolve(returningRows).then(r);
  return chain as any;
}

// ── Stub createDb so the handler uses our mock ──────────────────────────

vi.mock("../../src/db/client", () => ({
  createDb: vi.fn(),
}));
import { createDb } from "../../src/db/client";
const mockedCreateDb = vi.mocked(createDb);

// ── Build a minimal Hono app with auth injected ─────────────────────────

import appsRouter from "../../src/handlers/authenticated/apps";


const FAKE_ENV: Env = {
  DATABASE_URL: "postgres://fake",
  WEB_RUNNER_URL: "http://localhost",
  WEB_RUNNER_API_KEY: "s",
  ASSETS: {} as any,
};

function buildApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/api/apps", appsRouter);
  return app;
}

function request(app: ReturnType<typeof buildApp>, path: string, init: RequestInit) {
  return app.request(path, init, FAKE_ENV);
}

function put(body: unknown) {
  return {
    method: "PUT" as const,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

const EXISTING_APP = {
  id: "app-1",
  name: "My App",
};

// ── Tests ───────────────────────────────────────────────────────────────

describe("PUT /api/apps/:id", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 200 with updated app on valid body", async () => {
    const updated = { ...EXISTING_APP, name: "Renamed" };
    const db = mockDb({ selectRows: [EXISTING_APP], returningRows: [updated] });
    mockedCreateDb.mockReturnValue(db);

    const app = buildApp();
    const res = await request(app, "/api/apps/app-1", put({ name: "Renamed" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: "Renamed" });
  });

  it("returns 404 when app does not exist", async () => {
    const db = mockDb({ selectRows: [] });
    mockedCreateDb.mockReturnValue(db);

    const app = buildApp();
    const res = await request(app, "/api/apps/nonexistent", put({ name: "x" }));

    expect(res.status).toBe(404);
  });

});
