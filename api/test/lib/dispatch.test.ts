import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mocks ──────────────────────────────────────────────────────────────

const mockRunnerFetch = vi.fn();
const mockDecrypt = vi.fn();

vi.mock("../../src/lib/session-manager", () => ({
  runnerFetch: (...args: unknown[]) => mockRunnerFetch(...args),
}));

vi.mock("../../src/lib/crypto", () => ({
  decrypt: (...args: unknown[]) => mockDecrypt(...args),
}));

const mockDbInstance = {} as any;
vi.mock("../../src/db/client", () => ({
  createDb: () => mockDbInstance,
}));

vi.mock("../../src/db/schema", () => ({
  journeyRuns: { __table: "journeyRuns", id: "journeyRuns.id", status: "journeyRuns.status", createdAt: "journeyRuns.createdAt", journeyId: "journeyRuns.journeyId", appId: "journeyRuns.appId", sessionId: "journeyRuns.sessionId", sessionManagerUrl: "journeyRuns.sessionManagerUrl", startedAt: "journeyRuns.startedAt", timeoutAt: "journeyRuns.timeoutAt", logs: "journeyRuns.logs", attempt: "journeyRuns.attempt", statusDetail: "journeyRuns.statusDetail" },
  journeys: { __table: "journeys", id: "journeys.id", appId: "journeys.appId", steps: "journeys.steps", name: "journeys.name", type: "journeys.type" },
  apps: { __table: "apps", id: "apps.id", url: "apps.url" },
  appVariables: { __table: "appVariables", appId: "appVariables.appId", name: "appVariables.name", value: "appVariables.value", isSecret: "appVariables.isSecret" },
}));

import { tryDispatchNext, resolveVariables, expandSkills } from "../../src/lib/dispatch";

// ── Mock DB ────────────────────────────────────────────────────────────

/**
 * Chainable mock DB. Each select() call pops the next result from `selectResults`.
 * All update/set calls are tracked in `_updates` for assertions.
 * Every method returns a thenable so `.catch()`, destructuring, and await all work.
 */
function mockDb(...selectResults: unknown[][]) {
  let selectIndex = 0;

  type UpdateRecord = { table: any; values: any };
  const updates: UpdateRecord[] = [];
  let pendingUpdateTable: any = null;
  let isSelect = false;

  const chain: Record<string, any> = {};

  const methods = [
    "from", "where", "orderBy", "limit",
    "insert", "values", "innerJoin",
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }

  chain.select = vi.fn(() => { isSelect = true; return chain; });
  chain.update = vi.fn((table: any) => { pendingUpdateTable = table; return chain; });
  chain.set = vi.fn((values: any) => { updates.push({ table: pendingUpdateTable, values }); return chain; });

  // returning() resolves to a claimed row by default (for atomic claim)
  chain.returning = vi.fn(() => Promise.resolve([{ id: "claimed" }]));

  // then/catch make the chain awaitable
  chain.then = (resolve: any, reject?: any) => {
    if (isSelect) {
      const data = selectResults[selectIndex] ?? [];
      selectIndex++;
      isSelect = false;
      return Promise.resolve(data).then(resolve, reject);
    }
    isSelect = false;
    return Promise.resolve([]).then(resolve, reject);
  };
  chain.catch = (handler: any) => Promise.resolve([]).catch(handler);

  (chain as any)._updates = updates;
  return chain as any;
}

function jsonOk(data: unknown) {
  return { ok: true, status: 200, json: () => Promise.resolve(data), text: () => Promise.resolve(JSON.stringify(data)) };
}

function json409() {
  return { ok: false, status: 409, json: () => Promise.resolve({}), text: () => Promise.resolve("") };
}

function json500(msg = "internal error") {
  return { ok: false, status: 500, json: () => Promise.resolve({ error: msg }), text: () => Promise.resolve(msg) };
}

const baseEnv = {
  DATABASE_URL: "postgres://test",
  WEB_RUNNER_URL: "http://web-runner",
  WEB_RUNNER_API_KEY: "web-key",

} as any;

function setupDb(...selectResults: unknown[][]) {
  const db = mockDb(...selectResults);
  // Copy all properties to mockDbInstance
  for (const key of Object.keys(mockDbInstance)) delete mockDbInstance[key];
  for (const key of Object.keys(db)) {
    Object.defineProperty(mockDbInstance, key, {
      value: db[key], configurable: true, writable: true, enumerable: true,
    });
  }
  // Also copy non-enumerable thenable properties
  for (const key of ["then", "catch", "_updates", "returning"]) {
    Object.defineProperty(mockDbInstance, key, {
      value: db[key], configurable: true, writable: true,
    });
  }
  return db;
}

// ── Fixtures ───────────────────────────────────────────────────────────

function makeRun(overrides: Record<string, unknown> = {}) {
  return {
    id: "r1",
    journeyId: "j1",
    appId: null,
    attempt: 1,
    createdAt: new Date().toISOString(),
    triggerSource: "dashboard",
    ...overrides,
  };
}

function makeJourney(overrides: Record<string, unknown> = {}) {
  return { id: "j1", appId: "a1", steps: ["click button"], name: "Test Journey", ...overrides };
}

function makeApp(overrides: Record<string, unknown> = {}) {
  return {
    id: "a1",
    url: "http://myapp.com",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(mockDbInstance)) delete mockDbInstance[key];
});

// ════════════════════════════════════════════════════════════════════════
// resolveVariables
// ════════════════════════════════════════════════════════════════════════

describe("resolveVariables", () => {
  function varDb(vars: { name: string; value: string; isSecret: boolean }[]) {
    return mockDb(vars);
  }

  it("returns steps unchanged when no $VAR references exist", async () => {
    const db = varDb([]);
    const result = await resolveVariables(db, "app1", ["click button", "verify text"]);
    expect(result).toEqual({ resolved: ["click button", "verify text"], hasVariables: false, secretValues: [] });
    expect(db.select).not.toHaveBeenCalled();
  });

  it("resolves a single variable", async () => {
    const db = varDb([{ name: "EMAIL", value: "alice@test.com", isSecret: false }]);
    const result = await resolveVariables(db, "app1", ["login as $EMAIL"]);
    expect(result.resolved).toEqual(["login as alice@test.com"]);
    expect(result.hasVariables).toBe(true);
  });

  it("resolves multiple variables in one step", async () => {
    const db = varDb([
      { name: "USER", value: "alice", isSecret: false },
      { name: "PASS", value: "s3cret", isSecret: false },
    ]);
    const result = await resolveVariables(db, "app1", ["login as $USER with $PASS"]);
    expect(result.resolved).toEqual(["login as alice with s3cret"]);
  });

  it("resolves variables across multiple steps", async () => {
    const db = varDb([{ name: "URL", value: "https://example.com", isSecret: false }]);
    const result = await resolveVariables(db, "app1", ["go to $URL", "verify $URL loads"]);
    expect(result.resolved).toEqual(["go to https://example.com", "verify https://example.com loads"]);
  });

  it("replaces $$ with literal $", async () => {
    const db = varDb([{ name: "PRICE", value: "10", isSecret: false }]);
    const result = await resolveVariables(db, "app1", ["costs $$$PRICE"]);
    expect(result.resolved).toEqual(["costs $10"]);
  });

  it("leaves undefined variables as literal text", async () => {
    const db = varDb([]);
    const result = await resolveVariables(db, "app1", ["login as $MISSING"]);
    expect(result.resolved).toEqual(["login as $MISSING"]);
  });

  it("leaves all missing variables as literal text", async () => {
    const db = varDb([]);
    const result = await resolveVariables(db, "app1", ["$FOO and $BAR"]);
    expect(result.resolved).toEqual(["$FOO and $BAR"]);
  });

  it("decrypts secret variables", async () => {
    const db = varDb([{ name: "TOKEN", value: "encrypted-blob", isSecret: true }]);
    mockDecrypt.mockResolvedValue("real-token-value");
    const result = await resolveVariables(db, "app1", ["use $TOKEN"], "enc-key");
    expect(result.resolved).toEqual(["use real-token-value"]);
    expect(mockDecrypt).toHaveBeenCalledWith("encrypted-blob", "enc-key");
  });

  it("throws when secret variable referenced but no encryption key", async () => {
    const db = varDb([{ name: "SECRET", value: "blob", isSecret: true }]);
    await expect(resolveVariables(db, "app1", ["use $SECRET"]))
      .rejects.toBe("Cannot resolve secret variable $SECRET: encryption is not configured");
  });

  it("ignores lowercase $references", async () => {
    const db = varDb([]);
    const result = await resolveVariables(db, "app1", ["check $lowercase value"]);
    expect(result).toEqual({ resolved: ["check $lowercase value"], hasVariables: false, secretValues: [] });
  });

});

// ════════════════════════════════════════════════════════════════════════
// expandSkills
// ════════════════════════════════════════════════════════════════════════

describe("expandSkills", () => {
  it("returns plain string steps unchanged", async () => {
    const db = mockDb();
    const result = await expandSkills(db, ["step1", "step2"]);
    expect(result).toEqual(["step1", "step2"]);
    expect(db.select).not.toHaveBeenCalled();
  });

  it("filters out non-string, non-skill steps", async () => {
    const db = mockDb();
    const result = await expandSkills(db, ["step1", 42, null, "step2"]);
    expect(result).toEqual(["step1", "step2"]);
  });

  it("replaces skill references with their steps", async () => {
    const skillRows = [{ id: "skill-login", steps: ["enter email", "enter password", "click submit"] }];
    const db = mockDb(skillRows);
    const result = await expandSkills(db, ["open app", { skillId: "skill-login" }, "verify dashboard"]);
    expect(result).toEqual(["open app", "enter email", "enter password", "click submit", "verify dashboard"]);
  });

  it("drops skill references that don't exist", async () => {
    const db = mockDb([]);
    const result = await expandSkills(db, ["step1", { skillId: "nonexistent" }, "step2"]);
    expect(result).toEqual(["step1", "step2"]);
  });

  it("handles multiple skill references", async () => {
    const skillRows = [
      { id: "s1", steps: ["a", "b"] },
      { id: "s2", steps: ["c"] },
    ];
    const db = mockDb(skillRows);
    const result = await expandSkills(db, [{ skillId: "s1" }, "middle", { skillId: "s2" }]);
    expect(result).toEqual(["a", "b", "middle", "c"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
// tryDispatchNext
// ════════════════════════════════════════════════════════════════════════

describe("tryDispatchNext", () => {
  describe("empty queue", () => {
    it("does nothing when no runs are queued", async () => {
      setupDb([]);
      await tryDispatchNext(baseEnv);
      expect(mockRunnerFetch).not.toHaveBeenCalled();
    });
  });

  // ── Web dispatch: happy path ───────────────────────────────────────

  describe("web dispatch", () => {
    it("dispatches a web journey run with correct payload", async () => {
      const run = makeRun();
      const journey = makeJourney();
      const app = makeApp();

      setupDb([run], [journey], [app], []);
      mockRunnerFetch.mockResolvedValue(jsonOk({ session_id: "sess-1" }));

      await tryDispatchNext(baseEnv);

      expect(mockRunnerFetch).toHaveBeenCalledTimes(1);
      const [baseUrl, apiKey, path, init] = mockRunnerFetch.mock.calls[0];
      expect(baseUrl).toBe("http://web-runner");
      expect(apiKey).toBe("web-key");
      expect(path).toBe("/sessions");

      const body = JSON.parse(init.body);
      expect(body.runId).toBe("r1");
      expect(body.steps).toEqual(["click button"]);
      expect(body.goal).toBe("Test Journey");
      expect(body.url).toBe("http://myapp.com");
      expect(body.mode).toBe("journey");
    });

    it("sets PENDING status, sessionId, and 60-min timeout on success", async () => {
      const run = makeRun();
      const journey = makeJourney();
      const app = makeApp();

      const db = setupDb([run], [journey], [app], []);
      mockRunnerFetch.mockResolvedValue(jsonOk({ session_id: "sess-1" }));

      await tryDispatchNext(baseEnv);

      const sessionUpdate = db._updates.find((u: any) => u.values.sessionId === "sess-1");
      expect(sessionUpdate).toBeDefined();
      expect(sessionUpdate.values.sessionManagerUrl).toBe("http://web-runner");
      expect(sessionUpdate.values.timeoutAt).toBeInstanceOf(Date);
      const delta = sessionUpdate.values.timeoutAt.getTime() - Date.now();
      expect(delta).toBeGreaterThan(59 * 60 * 1000);
      expect(delta).toBeLessThanOrEqual(60 * 60 * 1000);
    });

    it("sends resolved steps but original labels (no leaked secrets)", async () => {
      const run = makeRun();
      const journey = makeJourney({ steps: ["enter $PASSWORD"] });
      const app = makeApp();
      const vars = [{ name: "PASSWORD", value: "hunter2", isSecret: false, appId: "a1" }];

      setupDb([run], [journey], [app], vars);
      mockRunnerFetch.mockResolvedValue(jsonOk({ session_id: "s1" }));

      await tryDispatchNext(baseEnv);

      const body = JSON.parse(mockRunnerFetch.mock.calls[0][3].body);
      expect(body.steps).toEqual(["enter hunter2"]);
      expect(body.stepLabels).toEqual(["enter $PASSWORD"]);
    });
  });

  // ── Web dispatch: error handling ───────────────────────────────────

  describe("web error handling", () => {
    it("re-queues run on 409 (runner full) and skips remaining web runs", async () => {
      const run1 = makeRun({ id: "r1" });
      const run2 = makeRun({ id: "r2", journeyId: "j2" });
      const journey = makeJourney();
      const app = makeApp();

      const db = setupDb([run1, run2], [journey], [app], []);
      mockRunnerFetch.mockResolvedValue(json409());

      await tryDispatchNext(baseEnv);

      expect(mockRunnerFetch).toHaveBeenCalledTimes(1);
      const requeue = db._updates.find((u: any) => u.values.status === "queued");
      expect(requeue).toBeDefined();
    });

    it("fails run with ERROR on 500 from runner", async () => {
      const run = makeRun();
      const journey = makeJourney();
      const app = makeApp();

      const db = setupDb([run], [journey], [app], []);
      mockRunnerFetch.mockResolvedValue(json500());

      await tryDispatchNext(baseEnv);

      const errorUpdate = db._updates.find((u: any) => u.values.status === "error");
      expect(errorUpdate).toBeDefined();
      expect(errorUpdate.values.finishedAt).toBeInstanceOf(Date);
    });

    it("re-queues run when runner is unreachable (network error)", async () => {
      const run = makeRun();
      const journey = makeJourney();
      const app = makeApp();

      const db = setupDb([run], [journey], [app], []);
      mockRunnerFetch.mockRejectedValue(new Error("ECONNREFUSED"));

      await tryDispatchNext(baseEnv);

      const errorUpdate = db._updates.find((u: any) => u.values.status === "error");
      expect(errorUpdate).toBeUndefined();
      const requeue = db._updates.find((u: any) => u.values.status === "queued");
      expect(requeue).toBeDefined();
    });

    it("fails run when journey not found", async () => {
      const run = makeRun({ journeyId: "j-gone" });
      const db = setupDb([run], []);

      await tryDispatchNext(baseEnv);

      const errorUpdate = db._updates.find((u: any) => u.values.status === "error");
      expect(errorUpdate).toBeDefined();
      expect(mockRunnerFetch).not.toHaveBeenCalled();
    });

    it("fails run when app not found", async () => {
      const run = makeRun();
      const journey = makeJourney();

      const db = setupDb([run], [journey], []);

      await tryDispatchNext(baseEnv);

      const errorUpdate = db._updates.find((u: any) => u.values.status === "error");
      expect(errorUpdate).toBeDefined();
      expect(mockRunnerFetch).not.toHaveBeenCalled();
    });

    it("fails run when no app.url configured", async () => {
      const run = makeRun();
      const journey = makeJourney();
      const app = makeApp({ url: null });

      const db = setupDb([run], [journey], [app]);

      await tryDispatchNext(baseEnv);

      const errorUpdate = db._updates.find((u: any) => u.values.status === "error");
      expect(errorUpdate).toBeDefined();
      expect(errorUpdate.values.statusDetail).toMatch(/no url configured/i);
      expect(mockRunnerFetch).not.toHaveBeenCalled();
    });

    it("proceeds with literal text when a variable is undefined", async () => {
      const run = makeRun();
      const journey = makeJourney({ steps: ["login as $UNKNOWN_USER"] });
      const app = makeApp();

      setupDb([run], [journey], [app], []);

      await tryDispatchNext(baseEnv);

      // Run should be dispatched (not failed) with the $UNKNOWN_USER left as literal text
      expect(mockRunnerFetch).toHaveBeenCalled();
    });

    it("fails run when WEB_RUNNER_URL not configured", async () => {
      const run = makeRun();
      const journey = makeJourney();
      const app = makeApp();

      const db = setupDb([run], [journey], [app], []);

      await tryDispatchNext({ ...baseEnv, WEB_RUNNER_URL: undefined });

      const errorUpdate = db._updates.find((u: any) => u.values.status === "error");
      expect(errorUpdate).toBeDefined();
      expect(mockRunnerFetch).not.toHaveBeenCalled();
    });
  });

  // ── Atomic claim (duplicate dispatch prevention) ───────────────────

  describe("atomic claim", () => {
    it("skips web run if already claimed by another dispatch", async () => {
      const run = makeRun();
      const journey = makeJourney();
      const app = makeApp();

      const db = setupDb([run], [journey], [app], []);
      db.returning = vi.fn(() => Promise.resolve([]));
      Object.defineProperty(mockDbInstance, "returning", {
        value: db.returning, configurable: true, writable: true,
      });

      await tryDispatchNext(baseEnv);

      expect(mockRunnerFetch).not.toHaveBeenCalled();
    });

  });

  // ── Explore runs with skills ───────────────────────────────────────

  describe("explore runs with skills", () => {
    it("includes app skills in the payload for explore runs", async () => {
      const run = makeRun({ triggerSource: "explore" });
      const journey = makeJourney({ steps: ["Test the checkout flow"] });
      const app = makeApp();

      // selectResults: [queuedRuns], [journey], [app], [skills]
      // Note: expandSkills skips select (no skill refs), resolveVariables skips select (no $VAR)
      const skillRows = [
        { id: "sk-1", name: "Login", steps: ["Enter email", "Enter password", "Click submit"] },
        { id: "sk-2", name: "Add to cart", steps: ["Search for item", "Click add to cart"] },
      ];
      setupDb([run], [journey], [app], skillRows);
      mockRunnerFetch.mockResolvedValue(jsonOk({ session_id: "sess-1" }));

      await tryDispatchNext(baseEnv);

      expect(mockRunnerFetch).toHaveBeenCalledTimes(1);
      const body = JSON.parse(mockRunnerFetch.mock.calls[0][3].body);
      expect(body.explore).toBe(true);
      expect(body.skills).toBeDefined();
      expect(body.skills).toHaveLength(2);
      expect(body.skills[0]).toEqual({ id: "sk-1", name: "Login", steps: ["Enter email", "Enter password", "Click submit"] });
      expect(body.skills[1]).toEqual({ id: "sk-2", name: "Add to cart", steps: ["Search for item", "Click add to cart"] });
    });

    it("resolves variables in skill steps before sending", async () => {
      const run = makeRun({ triggerSource: "explore" });
      const journey = makeJourney({ steps: ["Test login"] });
      const app = makeApp();

      const skillRows = [
        { id: "sk-1", name: "Login", steps: ["Enter $EMAIL", "Enter $PASS", "Click submit"] },
      ];
      const varRows = [
        { name: "EMAIL", value: "alice@test.com", isSecret: false },
        { name: "PASS", value: "s3cret", isSecret: false },
      ];
      // selects: [queuedRuns], [journey], [app], [skills], [variables for skill resolution]
      setupDb([run], [journey], [app], skillRows, varRows);
      mockRunnerFetch.mockResolvedValue(jsonOk({ session_id: "sess-1" }));

      await tryDispatchNext(baseEnv);

      const body = JSON.parse(mockRunnerFetch.mock.calls[0][3].body);
      expect(body.skills).toHaveLength(1);
      expect(body.skills[0]).toEqual({
        id: "sk-1",
        name: "Login",
        steps: ["Enter alice@test.com", "Enter s3cret", "Click submit"],
      });
    });

    it("does not include skills for non-explore runs", async () => {
      const run = makeRun({ triggerSource: "dashboard" });
      const journey = makeJourney();
      const app = makeApp();

      setupDb([run], [journey], [app], []);
      mockRunnerFetch.mockResolvedValue(jsonOk({ session_id: "sess-1" }));

      await tryDispatchNext(baseEnv);

      const body = JSON.parse(mockRunnerFetch.mock.calls[0][3].body);
      expect(body.skills).toBeUndefined();
    });
  });

  // ── Orphan runs ────────────────────────────────────────────────────

  describe("orphan runs", () => {
    it("fails run with no journeyId", async () => {
      const run = makeRun({ journeyId: null, appId: null });
      const db = setupDb([run]);

      await tryDispatchNext(baseEnv);

      const errorUpdate = db._updates.find((u: any) => u.values.status === "error");
      expect(errorUpdate).toBeDefined();
    });
  });
});
