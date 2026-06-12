// ── Route Registry ──────────────────────────────────────────────────────
// Every API route in one place. The self-hosted deployment has no user
// auth — only the internal callback routes require a key:
//   internal  → API key (WEB_RUNNER_API_KEY)
//   app       → no auth (dashboard routes)

import internalHandler from "./internal/internal";

import appsHandler from "./authenticated/apps";
import journeysHandler from "./authenticated/journeys";
import runsHandler from "./authenticated/runs";
import adminHandler from "./authenticated/admin";
import suitesHandler from "./authenticated/suites";
import proxyHandler from "./authenticated/proxy";
import deeplinksHandler from "./authenticated/deeplinks";

export const internalRoutes = {
  "/api/internal": internalHandler,
} as const;

export const appRoutes = {
  "/api/apps": appsHandler,
  "/api/journeys": journeysHandler,
  "/api/runs": runsHandler,
  "/api/admin": adminHandler,
  "/api/suites": suitesHandler,
  "/api/proxy": proxyHandler,
  "/api/deeplinks": deeplinksHandler,
} as const;
