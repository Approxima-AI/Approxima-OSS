import "dotenv/config";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { sessionsRouter } from "./routes";
import { sessions } from "./session";
import { PORT, API_KEY } from "./config";
import { TERMINAL_STATUSES } from "./constants";
import { drainActiveSessions } from "./orchestrator";
import { ScreencastRelay } from "./screencast-relay";

const app = express();
let draining = false;
app.use(express.json());

// Reject new session creation while draining — keep GET/health alive for reaper
app.post("/sessions", (_req, res, next) => {
  if (draining) return res.status(503).json({ error: "draining" });
  next();
});

// Health check (no auth)
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    activeSessions: sessions.size,
    timestamp: new Date().toISOString(),
  });
});

// Session routes
app.use("/sessions", sessionsRouter);

// Error handler
app.use(
  (
    err: Error,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    console.error("[server] Unhandled error:", err);
    res.status(500).json({ error: "internal_error", message: err.message });
  },
);

const HOST = "0.0.0.0";
const server = app.listen(PORT, HOST, () => {
  console.log(`[server] Web runner listening on ${HOST}:${PORT}`);
});

// WebSocket server for screencast relay
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  const url = new URL(req.url ?? "", `http://localhost:${PORT}`);
  const match = url.pathname.match(/^\/sessions\/([^/]+)\/ws$/);

  if (!match) {
    socket.destroy();
    return;
  }

  // Auth: session ID is an unguessable UUID — knowing it is sufficient.
  // Browser WebSocket API doesn't support custom headers, so we can't
  // require X-API-Key here like we do for HTTP routes.
  const sessionId = match[1];
  const session = sessions.get(sessionId);

  if (!session || TERMINAL_STATUSES.has(session.status)) {
    socket.destroy();
    return;
  }

  // If screencast not ready yet, poll for it instead of rejecting immediately
  const waitForScreencastHost = async (): Promise<string | null> => {
    if (session.screencastHost) return session.screencastHost;
    // Poll for up to 60s — covers clone + build + browser launch time
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 500));
      // Re-check session validity
      const s = sessions.get(sessionId);
      if (!s || TERMINAL_STATUSES.has(s.status)) return null;
      if (s.screencastHost) return s.screencastHost;
    }
    return null;
  };

  waitForScreencastHost().then((host) => {
    if (!host || socket.destroyed) {
      if (!socket.destroyed) socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      wss.emit("connection", ws, req);

      const relay = new ScreencastRelay(ws, host, session);
      relay.start();
    });
  });
});

// Graceful shutdown: reject new work, keep server alive for reaper health checks,
// wait for active sessions to finish, then close.
async function shutdown(signal: string) {
  console.log(`[server] Received ${signal}, draining...`);
  draining = true;
  await drainActiveSessions(signal);
  server.close();
  console.log(`[server] Shutdown complete`);
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
