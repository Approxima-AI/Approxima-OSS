import { describe, it, beforeEach, afterEach, expect } from "vitest";
import express from "express";
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { createSessionsRouter } from "../src/routes.js";
import { sessions } from "../src/session.js";
import { SessionStatus } from "../src/types.js";
import { TERMINAL_STATUSES } from "../src/constants.js";
import { MAX_CONCURRENT_SESSIONS } from "../src/config.js";
import { ScreencastRelay } from "../src/screencast-relay.js";

// Use a no-op launch to avoid spinning up real browser sessions in tests
const sessionsRouter = createSessionsRouter(() => {});

const API_KEY = "test-key";

function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/sessions", sessionsRouter);
  return app;
}

async function listen(app: express.Express): Promise<{ server: http.Server; base: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({ server, base: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function req(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-API-Key": API_KEY, ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

// --- Auth middleware ---

describe("auth middleware", () => {
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    const result = await listen(createApp());
    server = result.server;
    base = result.base;
  });

  afterEach(async () => {
    sessions.clear();
    await close(server);
  });

  it("rejects requests with no API key", async () => {
    const res = await fetch(`${base}/sessions`, {
      headers: { "Content-Type": "application/json" },
    });
    expect(res.status).toBe(401);
  });

  it("rejects requests with wrong API key", async () => {
    const res = await fetch(`${base}/sessions`, {
      headers: { "Content-Type": "application/json", "X-API-Key": "wrong" },
    });
    expect(res.status).toBe(401);
  });

  it("accepts requests with correct API key", async () => {
    const { status } = await req(base, "GET", "/sessions");
    expect(status).toBe(200);
  });
});

// --- POST /sessions ---

describe("POST /sessions", () => {
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    const result = await listen(createApp());
    server = result.server;
    base = result.base;
  });

  afterEach(async () => {
    sessions.clear();
    await close(server);
  });

  it("returns 400 when url is missing and no build info", async () => {
    const { status, body } = await req(base, "POST", "/sessions", {
      steps: ["click Sign In"],
    });
    expect(status).toBe(400);
    expect(body.error).toContain("url is required");
  });

  it("returns 400 when steps are missing", async () => {
    const { status, body } = await req(base, "POST", "/sessions", {
      url: "https://example.com",
    });
    expect(status).toBe(400);
    expect(body.error).toContain("steps are required");
  });

  it("creates session with valid input", async () => {
    const { status, body } = await req(base, "POST", "/sessions", {
      url: "https://example.com",
      steps: ["click Sign In"],
    });
    expect(status).toBe(200);
    expect(body.session_id).toBeTruthy();
    expect(body.status).toBe("launching");
    expect(sessions.size).toBe(1);
  });

  it("returns 409 when at capacity", async () => {
    // Fill up to the limit with active sessions
    for (let i = 0; i < MAX_CONCURRENT_SESSIONS; i++) {
      sessions.set(`s${i}`, { id: `s${i}`, status: SessionStatus.Testing, createdAt: i, url: "http://x" });
    }

    const { status, body } = await req(base, "POST", "/sessions", {
      url: "https://example.com",
      steps: ["click Sign In"],
    });
    expect(status).toBe(409);
    expect(body.error).toBe("at capacity");
    // No new session should have been created
    expect(sessions.size).toBe(MAX_CONCURRENT_SESSIONS);
  });

  it("allows new session after active ones finish", async () => {
    // Fill to capacity
    for (let i = 0; i < MAX_CONCURRENT_SESSIONS; i++) {
      sessions.set(`s${i}`, { id: `s${i}`, status: SessionStatus.Testing, createdAt: i, url: "http://x" });
    }

    // Mark one as terminal
    sessions.get("s0")!.status = SessionStatus.Passed;

    const { status, body } = await req(base, "POST", "/sessions", {
      url: "https://example.com",
      steps: ["click Sign In"],
    });
    expect(status).toBe(200);
    expect(body.session_id).toBeTruthy();
  });

  it("does not count terminal sessions toward capacity", async () => {
    // Fill with terminal sessions — should not block new ones
    for (let i = 0; i < MAX_CONCURRENT_SESSIONS + 5; i++) {
      sessions.set(`s${i}`, { id: `s${i}`, status: SessionStatus.Passed, createdAt: i, url: "http://x" });
    }

    const { status } = await req(base, "POST", "/sessions", {
      url: "https://example.com",
      steps: ["click Sign In"],
    });
    expect(status).toBe(200);
  });
});

// --- GET /sessions ---

describe("GET /sessions", () => {
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    const result = await listen(createApp());
    server = result.server;
    base = result.base;
  });

  afterEach(async () => {
    sessions.clear();
    await close(server);
  });

  it("returns empty array when no sessions exist", async () => {
    const { status, body } = await req(base, "GET", "/sessions");
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });

  it("returns only active sessions", async () => {
    sessions.set("a1", { id: "a1", status: SessionStatus.Testing, createdAt: 1, url: "http://x" });
    sessions.set("t1", { id: "t1", status: SessionStatus.Passed, createdAt: 2, url: "http://x" });

    const { status, body } = await req(base, "GET", "/sessions");
    expect(status).toBe(200);
    expect(body.length).toBe(1);
    expect(body[0].id).toBe("a1");
  });

  it("strips sensitive fields from listed sessions", async () => {
    sessions.set("s1", {
      id: "s1",
      status: SessionStatus.Testing,
      createdAt: 1,
      url: "http://x",
      screencastHost: "127.0.0.1:9999",
    });

    const { body } = await req(base, "GET", "/sessions");
    expect(body[0].screencastHost).toBeUndefined();
  });
});

// --- GET /sessions/:id ---

describe("GET /sessions/:id", () => {
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    const result = await listen(createApp());
    server = result.server;
    base = result.base;
  });

  afterEach(async () => {
    sessions.clear();
    await close(server);
  });

  it("returns 404 for nonexistent session", async () => {
    const { status, body } = await req(base, "GET", "/sessions/nope");
    expect(status).toBe(404);
    expect(body.error).toBe("session_not_found");
  });

  it("returns session data", async () => {
    sessions.set("s1", { id: "s1", status: SessionStatus.Testing, createdAt: 1, url: "http://x" });

    const { status, body } = await req(base, "GET", "/sessions/s1");
    expect(status).toBe(200);
    expect(body.id).toBe("s1");
    expect(body.status).toBe("testing");
  });

  it("strips sensitive fields", async () => {
    sessions.set("s1", {
      id: "s1",
      status: SessionStatus.Testing,
      createdAt: 1,
      url: "http://x",
      screencastHost: "127.0.0.1:9999",
    });

    const { body } = await req(base, "GET", "/sessions/s1");
    expect(body.screencastHost).toBeUndefined();
  });
});

// --- DELETE /sessions/:id ---

describe("DELETE /sessions/:id", () => {
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    const result = await listen(createApp());
    server = result.server;
    base = result.base;
  });

  afterEach(async () => {
    sessions.clear();
    await close(server);
  });

  it("returns 404 for nonexistent session", async () => {
    const { status, body } = await req(base, "DELETE", "/sessions/nope");
    expect(status).toBe(404);
    expect(body.error).toBe("session_not_found");
  });

  it("stops session and returns status", async () => {
    sessions.set("s1", { id: "s1", status: SessionStatus.Testing, createdAt: 1, url: "http://x" });

    const { status, body } = await req(base, "DELETE", "/sessions/s1");
    expect(status).toBe(200);
    expect(body.status).toBe("stopped");
    expect(sessions.get("s1")!.status).toBe("stopped");
  });
});

// --- WebSocket upgrade for screencast ---

describe("WebSocket upgrade (/sessions/:id/ws)", () => {
  function createAppWithWs() {
    const app = express();
    app.use(express.json());
    app.use("/sessions", sessionsRouter);
    return app;
  }

  function listenWithWs(app: express.Express): Promise<{
    server: http.Server;
    wss: WebSocketServer;
    base: string;
  }> {
    return new Promise((resolve) => {
      const server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        const wss = new WebSocketServer({ noServer: true });

        server.on("upgrade", (req, socket, head) => {
          const url = new URL(req.url ?? "", `http://localhost:${addr.port}`);
          const match = url.pathname.match(/^\/sessions\/([^/]+)\/ws$/);

          if (!match) {
            socket.destroy();
            return;
          }

          const sessionId = match[1];
          const session = sessions.get(sessionId);

          if (!session || TERMINAL_STATUSES.has(session.status)) {
            socket.destroy();
            return;
          }

          if (!session.screencastHost) {
            socket.destroy();
            return;
          }

          wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit("connection", ws);
            const relay = new ScreencastRelay(ws, session.screencastHost!);
            relay.start();
          });
        });

        resolve({ server, wss, base: `http://127.0.0.1:${addr.port}` });
      });
    });
  }

  it("rejects WS upgrade for unknown session", async () => {
    const { server, base } = await listenWithWs(createAppWithWs());

    const ws = new WebSocket(`${base.replace("http", "ws")}/sessions/unknown/ws`);
    const closed = new Promise<boolean>((resolve) => {
      ws.on("error", () => resolve(true));
      ws.on("close", () => resolve(true));
    });
    expect(await closed).toBe(true);

    await new Promise<void>((r) => server.close(() => r()));
  });

  it("rejects WS upgrade for terminal session", async () => {
    const { server, base } = await listenWithWs(createAppWithWs());
    sessions.set("done", {
      id: "done",
      status: SessionStatus.Passed,
      createdAt: 1,
      url: "http://x",
      mode: "journey",
      screencastHost: "fake.screencast.example",
    });

    const ws = new WebSocket(`${base.replace("http", "ws")}/sessions/done/ws`);
    const closed = new Promise<boolean>((resolve) => {
      ws.on("error", () => resolve(true));
      ws.on("close", () => resolve(true));
    });
    expect(await closed).toBe(true);

    sessions.clear();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("rejects WS upgrade when screencastHost is not set", async () => {
    const { server, base } = await listenWithWs(createAppWithWs());
    sessions.set("noscr", {
      id: "noscr",
      status: SessionStatus.Testing,
      createdAt: 1,
      url: "http://x",
      mode: "journey",
      // screencastHost not set
    });

    const ws = new WebSocket(`${base.replace("http", "ws")}/sessions/noscr/ws`);
    const closed = new Promise<boolean>((resolve) => {
      ws.on("error", () => resolve(true));
      ws.on("close", () => resolve(true));
    });
    expect(await closed).toBe(true);

    sessions.clear();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("accepts WS upgrade and relays from mock screencast source", async () => {
    // Create a mock screencast server
    const mockScreencast = http.createServer();
    const mockWss = new WebSocketServer({ server: mockScreencast, path: "/screencast" });
    await new Promise<void>((resolve) => {
      mockScreencast.listen(0, "127.0.0.1", () => resolve());
    });
    const mockPort = (mockScreencast.address() as { port: number }).port;

    mockWss.on("connection", (ws) => {
      ws.send(JSON.stringify({ type: "config", width: 1280, height: 720 }));
      setTimeout(() => {
        ws.send(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), { binary: true });
      }, 100);
    });

    const { server, base } = await listenWithWs(createAppWithWs());
    sessions.set("live", {
      id: "live",
      status: SessionStatus.Testing,
      createdAt: 1,
      url: "http://x",
      mode: "journey",
      screencastHost: `127.0.0.1:${mockPort}`,
    });

    const ws = new WebSocket(`${base.replace("http", "ws")}/sessions/live/ws`);
    const messages: Array<{ data: unknown; isBinary: boolean }> = [];
    ws.on("message", (data, isBinary) => {
      messages.push({ data, isBinary });
    });

    await new Promise<void>((resolve) => ws.on("open", resolve));

    // Wait for config + one frame
    const start = Date.now();
    while (messages.length < 2 && Date.now() - start < 5000) {
      await new Promise((r) => setTimeout(r, 50));
    }

    expect(messages.length).toBeGreaterThanOrEqual(2);

    // Config message
    const config = JSON.parse(messages[0].data.toString());
    expect(config.type).toBe("config");
    expect(config.width).toBe(1280);

    // Binary frame
    expect(messages[1].isBinary).toBe(true);

    ws.close();
    sessions.clear();
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => mockScreencast.close(() => r()));
  });
});
