"use client";

import { useState, useMemo, useEffect, useCallback } from "react";
import { api, ApiApp, isApiError } from "@/lib/api";
import { getLastAppId, setLastAppId } from "@/lib/storage";
import { Sidebar, AppItem } from "./components/Sidebar";
import { NewAppDialog } from "./components/NewAppDialog";
import { AdminPanel } from "./components/AdminPanel";
import { OverviewPanel } from "./components/OverviewPanel";
import { AppSettingsPanel } from "./components/AppSettingsPanel";
import { useToast } from "@/components/ui/toast";
import { type SystemStatus } from "@/components/ui/panel-header";
import { usePolling } from "@/lib/use-polling";
import { Box } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { SetupBanner, useSetupIncomplete } from "./components/SetupBanner";

export default function DashboardPage() {
  const { toast } = useToast();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const validTabs = ["suites", "journeys", "skills", "settings", "admin"];
  const [activeNav, setActiveNavState] = useState(() => {
    if (typeof window === "undefined") return "suites";
    const seg = window.location.pathname.split("/").filter(Boolean)[0];
    // Support old URLs
    if (seg === "overview") return "suites";
    return validTabs.includes(seg ?? "") ? seg! : "suites";
  });

  function setActiveNav(tab: string) {
    setActiveNavState(tab);
    window.history.replaceState(null, "", `/${tab}`);
  }

  // --- Core data ---
  const [apps, setApps] = useState<ApiApp[]>([]);
  const [loading, setLoading] = useState(true);

  // --- Selection state (app ID is the source of truth) ---
  const [selectedAppId, setSelectedAppIdState] = useState<string | null>(null);
  const [deepLinkedRunId, setDeepLinkedRunId] = useState<string | null>(null);
  const [deepLinkedJourneyId, setDeepLinkedJourneyId] = useState<string | null>(null);
  const [deepLinkedSkillId, setDeepLinkedSkillId] = useState<string | null>(null);
  const [showNewAppDialog, setShowNewAppDialog] = useState(false);

  // System status — polled globally so all panel headers can show it
  const [systemStatus, setSystemStatus] = useState<SystemStatus>("loading");
  const pollSystemStatus = useCallback(
    () => api.getSystemStatus()
      .then((s) => setSystemStatus(s.sessionManager === "up" ? "up" : "down"))
      .catch(() => setSystemStatus("down")),
    []
  );
  usePolling(pollSystemStatus, 30_000);

  function selectApp(appId: string | null) {
    setSelectedAppIdState(appId);
    if (appId) setLastAppId(appId);
  }

  // Derive selected app from selected app ID
  const selectedApp = useMemo(
    () => apps.find((a) => a.id === selectedAppId) ?? null,
    [apps, selectedAppId],
  );

  // Setup banner state
  const setupIncomplete = useSetupIncomplete(selectedApp);

  // Build app items for sidebar
  const appItems: AppItem[] = useMemo(
    () =>
      apps.map((app) => ({
        id: app.id,
        name: app.name,
      })),
    [apps],
  );

  // --- Load all data in one effect ---
  useEffect(() => {
    setLoading(true);

    // Parse a deeplink off the URL and resolve which app owns it, so the
    // dashboard can auto-select that app and open the entity.
    // On any failure (404/network) we toast and strip the param so the URL is clean.
    const consumeDeepLink = async (): Promise<{ appId: string } | null> => {
      const params = new URLSearchParams(window.location.search);
      const path = window.location.pathname.replace(/^\//, "");

      let kind: "run" | "journey" | "skill" | null = null;
      let id: string | null = null;
      let label = "link";

      if (path === "suites" && params.get("runId")) {
        kind = "run"; id = params.get("runId"); label = "run";
      } else if (path === "journeys" && params.get("journeyId")) {
        kind = "journey"; id = params.get("journeyId"); label = "journey";
      } else if (path === "skills" && params.get("skillId")) {
        kind = "skill"; id = params.get("skillId"); label = "skill";
      }

      if (!kind || !id) return null;

      const stripParam = () => {
        const url = new URL(window.location.href);
        for (const k of ["runId", "journeyId", "skillId"]) {
          url.searchParams.delete(k);
        }
        window.history.replaceState(null, "", url.pathname + (url.search || ""));
      };

      // Map the resolver's kind to the tab + URL shape we should land on.
      const targetForKind = (k: string, resolvedId: string) => {
        if (k === "run") return { tab: "suites" as const, path: "/suites", param: "runId", value: resolvedId };
        if (k === "journey") return { tab: "journeys" as const, path: "/journeys", param: "journeyId", value: resolvedId };
        if (k === "skill") return { tab: "skills" as const, path: "/skills", param: "skillId", value: resolvedId };
        return null;
      };

      try {
        const res = await api.resolveDeepLink(kind, id);

        const target = targetForKind(res.kind, res.id);
        if (!target) {
          stripParam();
          return null;
        }

        // If the resolver rewrote kind/id, update the URL so the user lands on
        // the canonical deeplink for what they're seeing.
        if (res.kind !== kind || res.id !== id) {
          window.history.replaceState(null, "", `${target.path}?${target.param}=${encodeURIComponent(target.value)}`);
        }

        setActiveNavState(target.tab);
        if (res.kind === "run") setDeepLinkedRunId(res.id);
        else if (res.kind === "journey") setDeepLinkedJourneyId(res.id);
        else if (res.kind === "skill") setDeepLinkedSkillId(res.id);

        return { appId: res.appId };
      } catch (err) {
        if (isApiError(err, 404)) {
          toast(`This ${label} no longer exists`, "error");
        } else {
          toast(`Couldn't open ${label} link, try again`, "error");
        }
        stripParam();
        return null;
      }
    };

    const loadData = async () => {
      let appsData: ApiApp[] = [];
      try {
        appsData = await api.getApps();
      } catch (err) {
        console.error("[dashboard] failed to fetch apps:", err);
      }

      setApps(appsData);

      if (window.location.pathname === "/dashboard") {
        window.history.replaceState(null, "", "/suites");
      }

      // Try to consume any deeplink in the URL.
      const deeplinkResult = await consumeDeepLink();

      // Auto-select app: deeplinked app > last app > first app.
      let appIdToSelect: string | null = null;
      if (deeplinkResult?.appId && appsData.some((a) => a.id === deeplinkResult.appId)) {
        appIdToSelect = deeplinkResult.appId;
      } else {
        const lastAppId = getLastAppId();
        if (lastAppId && appsData.some((a) => a.id === lastAppId)) {
          appIdToSelect = lastAppId;
        } else if (appsData.length > 0) {
          appIdToSelect = appsData[0].id;
        }
      }
      if (appIdToSelect) selectApp(appIdToSelect);
    };

    loadData().catch((err) => console.error("[dashboard] loadData failed:", err)).finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Handlers ---
  function handleNavigateToJourney(journeyId: string) {
    setActiveNav("journeys");
    setDeepLinkedJourneyId(journeyId);
    window.history.replaceState(null, "", `/journeys?journeyId=${journeyId}`);
  }

  function handleNavigateToSkill(skillId: string) {
    setActiveNav("skills");
    setDeepLinkedSkillId(skillId);
    window.history.replaceState(null, "", `/skills?skillId=${skillId}`);
  }

  function handleAppSelect(app: AppItem) {
    selectApp(app.id);
    setActiveNav("suites");
  }

  async function handleCreateApp(data: { name: string; url?: string }) {
    const created = await api.createApp({
      name: data.name,
      ...(data.url ? { url: data.url } : {}),
    });
    setApps((prev) => [...prev, created]);
    selectApp(created.id);
    setActiveNav("suites");
  }

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Spinner size={64} />
      </div>
    );
  }

  return (
    <div className="flex h-screen">
      <Sidebar
        apps={appItems}
        appsLoading={false}
        selectedAppId={selectedAppId}
        onAppSelect={handleAppSelect}
        onNewApp={() => setShowNewAppDialog(true)}
        activeNav={activeNav}
        onNavChange={setActiveNav}
        settingsBadge={setupIncomplete}
      />

      <NewAppDialog
        open={showNewAppDialog}
        onClose={() => setShowNewAppDialog(false)}
        onCreate={handleCreateApp}
      />

      <main className="flex-1 flex flex-col overflow-hidden bg-grid relative scanline">
        {activeNav === "admin" && <AdminPanel />}
        {!selectedApp ? (
          activeNav !== "admin" && <EmptyState onNewApp={() => setShowNewAppDialog(true)} />
        ) : (
          <>
            {setupIncomplete && (
              <SetupBanner
                app={selectedApp}
                onNavigate={setActiveNav}
              />
            )}
            <div className={activeNav === "suites" || activeNav === "journeys" || activeNav === "skills" ? "flex flex-col flex-1 min-h-0" : "hidden"}>
              <OverviewPanel appId={selectedApp.id} appUrl={selectedApp.url} mounted={mounted} deepLinkedRunId={deepLinkedRunId} deepLinkedJourneyId={deepLinkedJourneyId} deepLinkedSkillId={deepLinkedSkillId} onDeepLinkConsumed={() => { setDeepLinkedRunId(null); setDeepLinkedJourneyId(null); setDeepLinkedSkillId(null); }} systemStatus={systemStatus} subTab={activeNav === "journeys" ? "journeys" : activeNav === "skills" ? "skills" : "suites"} onNavigateToJourney={handleNavigateToJourney} onNavigateToSkill={handleNavigateToSkill} />
            </div>
            <div className={activeNav === "settings" ? "flex flex-col flex-1 min-h-0" : "hidden"}>
              <AppSettingsPanel
                app={selectedApp}
                systemStatus={systemStatus}
                onAppUpdate={(updated) => {
                  setApps((prev) =>
                    prev.map((a) =>
                      a.id === updated.id
                        ? { ...a, ...updated }
                        : a
                    )
                  );
                }}
                onAppDelete={(id) => {
                  setApps((prev) => prev.filter((a) => a.id !== id));
                  const remaining = apps.filter((a) => a.id !== id);
                  selectApp(remaining[0]?.id ?? null);
                  setActiveNav("suites");
                }}
              />
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function EmptyState({ onNewApp }: { onNewApp: () => void }) {
  return (
    <div className="relative flex h-full items-center justify-center">
      <div className="w-full max-w-md space-y-6 px-4">
        <div className="relative flex flex-col items-center gap-5">
          <Box className="h-12 w-12 text-muted-foreground/30" aria-hidden="true" />
          <div className="flex flex-col items-center gap-3">
            <Button size="md" onClick={onNewApp}>
              <Box className="h-3.5 w-3.5" />
              Create your first app
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
