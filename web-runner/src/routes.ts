import { Router, type Request, type Response, type NextFunction } from "express";
import { API_KEY, MAX_CONCURRENT_SESSIONS } from "./config";
import {
  sessions,
  sanitizeSession,
  listActiveSessions,
  createSession,
  stopSession,
} from "./session";
import { launchInBackground } from "./orchestrator";
import type { WebSession } from "./types";

export function createSessionsRouter(launch: (s: WebSession) => void = launchInBackground) {
  const router = Router();

  /** Auth middleware — X-API-Key must match the configured API_KEY */
  router.use((req: Request, res: Response, next: NextFunction) => {
    if (req.headers["x-api-key"] !== API_KEY) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    next();
  });

  // POST /sessions — create a new web test session
  router.post("/", (req: Request, res: Response) => {
    if (listActiveSessions().length >= MAX_CONCURRENT_SESSIONS) {
      return res.status(409).json({ error: "at capacity" });
    }
    const result = createSession(req.body);
    if ("error" in result) {
      return res.status(400).json({ error: result.error });
    }
    res.json({ session_id: result.session.id, status: result.session.status });
    launch(result.session);
  });

  // GET /sessions — list active sessions
  router.get("/", (_req: Request, res: Response) => {
    res.json(listActiveSessions().map(sanitizeSession));
  });

  // GET /sessions/:id
  router.get("/:id", (req: Request, res: Response) => {
    const session = sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: "session_not_found" });
    res.json(sanitizeSession(session));
  });

  // DELETE /sessions/:id
  router.delete("/:id", (req: Request, res: Response) => {
    const session = sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: "session_not_found" });
    stopSession(session);
    res.json({ status: "stopped" });
  });

  return router;
}

export const sessionsRouter = createSessionsRouter();
