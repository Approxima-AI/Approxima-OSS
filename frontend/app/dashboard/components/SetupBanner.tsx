"use client";

import { useState, useEffect, useCallback } from "react";
import { api, ApiApp, ApiVariable, ApiJourney, ApiRun } from "@/lib/api";
import { Check, Circle, ArrowRight, Wrench } from "lucide-react";

interface SetupStep {
  label: string;
  description: string;
  complete: boolean;
  targetTab: string;
}

interface SetupBannerProps {
  app: ApiApp;
  onNavigate: (tab: string) => void;
}

export function SetupBanner({ app, onNavigate }: SetupBannerProps) {
  const [variables, setVariables] = useState<ApiVariable[]>([]);
  const [skills, setSkills] = useState<ApiJourney[]>([]);
  const [runs, setRuns] = useState<ApiRun[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchSetupData = useCallback(() => {
    setLoading(true);
    Promise.all([
      api.getVariables(app.id),
      api.getSkills(app.id),
      api.getRuns(app.id),
    ])
      .then(([vars, sk, rns]) => {
        setVariables(vars);
        setSkills(sk);
        setRuns(rns);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [app.id]);

  useEffect(() => {
    fetchSetupData();
  }, [fetchSetupData]);

  const hasUrl = !!app.url;
  const hasCredentials = variables.length >= 2;
  const hasLoginSkill = skills.length > 0;
  const hasCompletedRun = runs.some((r) => r.status === "passed" || r.status === "failed");

  const steps: SetupStep[] = [
    {
      label: "Add a testing URL",
      description: "Set the URL where your app can be tested",
      complete: hasUrl,
      targetTab: "settings",
    },
    {
      label: "Add login credentials",
      description: "Store at least two variables or secrets (e.g. username and password)",
      complete: hasCredentials,
      targetTab: "settings",
    },
    {
      label: "Create a login skill",
      description: "Teach Approxima how to log in to your app",
      complete: hasLoginSkill,
      targetTab: "skills",
    },
    {
      label: "Run a journey",
      description: "Verify everything works end-to-end",
      complete: hasCompletedRun,
      targetTab: "journeys",
    },
  ];

  const completedCount = steps.filter((s) => s.complete).length;

  if (loading) return null;

  return (
    <div className="border-b border-border-subtle bg-bg-subtle/30">
      <div className="px-6 py-4">
        <div className="flex items-center gap-2 mb-3">
          <Wrench className="h-4 w-4 text-violet-400" />
          <h3 className="text-sm font-medium text-foreground">Get started with Approxima</h3>
          <span className="text-xs text-muted-foreground ml-auto">
            {completedCount}/{steps.length} complete
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {steps.map((step, i) => (
            <button
              key={i}
              onClick={() => !step.complete && onNavigate(step.targetTab)}
              className={`group flex items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
                step.complete
                  ? "opacity-60"
                  : "hover:bg-bg-hover cursor-pointer"
              }`}
              disabled={step.complete}
            >
              <span className="mt-0.5 shrink-0">
                {step.complete ? (
                  <Check className="h-4 w-4 text-emerald-400" />
                ) : (
                  <Circle className="h-4 w-4 text-muted-foreground/40" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className={`text-sm ${step.complete ? "text-muted-foreground line-through" : "text-foreground"}`}>
                  {step.label}
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">{step.description}</div>
              </div>
              {!step.complete && (
                <ArrowRight className="h-3.5 w-3.5 mt-1 shrink-0 text-muted-foreground/30 group-hover:text-muted-foreground transition-colors" />
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Hook to determine if the setup banner should show for a given app.
 * Returns true if setup is not yet complete.
 */
export function useSetupIncomplete(app: ApiApp | null): boolean {
  const [incomplete, setIncomplete] = useState(false);
  const [checkedAppId, setCheckedAppId] = useState<string | null>(null);

  useEffect(() => {
    if (!app) {
      setIncomplete(false);
      return;
    }

    // Already checked this app
    if (checkedAppId === app.id) return;
    setCheckedAppId(app.id);

    Promise.all([
      api.getVariables(app.id),
      api.getSkills(app.id),
      api.getRuns(app.id),
    ])
      .then(([vars, skills, runs]) => {
        const allDone =
          !!app.url &&
          vars.length >= 2 &&
          skills.length > 0 &&
          runs.some((r) => r.status === "passed" || r.status === "failed");

        setIncomplete(!allDone);
      })
      .catch(() => setIncomplete(false));
  }, [app?.id]);

  return incomplete;
}
