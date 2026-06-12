"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Route,
  Settings,
  Shield,
  Plus,
  Loader2,
  GitBranch,
  Box,
  Puzzle,
} from "lucide-react";

interface NavItem {
  label: string;
  icon: React.ReactNode;
  id: string;
  color: string; // tailwind color token (e.g. "blue")
}

const workspaceItems: NavItem[] = [
  { label: "Test Suites", icon: <Route className="h-4 w-4" />, id: "suites", color: "violet" },
];

const testSuiteSubItems: NavItem[] = [
  { label: "Suites", icon: <Route className="h-3.5 w-3.5" />, id: "suites", color: "violet" },
  { label: "Journeys", icon: <GitBranch className="h-3.5 w-3.5" />, id: "journeys", color: "violet" },
  { label: "Skills", icon: <Puzzle className="h-3.5 w-3.5" />, id: "skills", color: "violet" },
];

const manageItems: NavItem[] = [
  { label: "Settings", icon: <Settings className="h-4 w-4" />, id: "settings", color: "zinc" },
  { label: "Admin", icon: <Shield className="h-4 w-4" />, id: "admin", color: "rose" },
];

const colorMap: Record<string, { icon: string; activeBg: string; activeBorder: string }> = {
  blue:    { icon: "text-blue-400",    activeBg: "bg-blue-500/[0.10]",    activeBorder: "border-l-blue-400" },
  violet:  { icon: "text-violet-400",  activeBg: "bg-violet-500/[0.10]",  activeBorder: "border-l-violet-400" },
  amber:   { icon: "text-amber-400",   activeBg: "bg-amber-500/[0.10]",   activeBorder: "border-l-amber-400" },
  emerald: { icon: "text-emerald-400", activeBg: "bg-emerald-500/[0.10]", activeBorder: "border-l-emerald-400" },
  cyan:    { icon: "text-cyan-400",    activeBg: "bg-cyan-500/[0.10]",    activeBorder: "border-l-cyan-400" },
  zinc:    { icon: "text-zinc-400",    activeBg: "bg-zinc-500/[0.10]",    activeBorder: "border-l-zinc-400" },
  rose:    { icon: "text-rose-400",    activeBg: "bg-rose-500/[0.10]",    activeBorder: "border-l-rose-400" },
};

export interface AppItem {
  id: string;
  name: string;
}

interface SidebarProps {
  apps: AppItem[];
  appsLoading: boolean;
  selectedAppId: string | null;
  onAppSelect: (app: AppItem) => void;
  onNewApp: () => void;
  activeNav?: string;
  onNavChange?: (id: string) => void;
  /** Show a notification dot on the Settings nav item */
  settingsBadge?: boolean;
}

export function Sidebar({
  apps,
  appsLoading,
  selectedAppId,
  onAppSelect,
  onNewApp,
  activeNav = "suites",
  onNavChange,
  settingsBadge,
}: SidebarProps) {
  const testSuiteIds = new Set(["suites", "journeys", "skills"]);
  const isTestSuiteActive = testSuiteIds.has(activeNav);

  function renderNavSection(label: string, items: NavItem[]) {
    return (
      <>
        <p className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-text-dim">
          {label}
        </p>
        <div className="space-y-0.5">
          {items.map((item) => {
            const c = colorMap[item.color];
            const isTestSuiteParent = item.id === "suites" && item.label === "Test Suites";
            const active = isTestSuiteParent ? isTestSuiteActive : activeNav === item.id;
            return (
              <div key={item.id}>
                <button
                  onClick={() => onNavChange?.(item.id)}
                  className={`group flex w-full items-center gap-2.5 rounded-md border-l-2 px-2.5 py-2 text-sm transition-all ${
                    active
                      ? `${c.activeBg} ${c.activeBorder} text-foreground font-medium`
                      : "border-l-transparent text-foreground/70 hover:bg-bg-hover hover:text-foreground"
                  }`}
                >
                  <span className={`transition-colors ${active ? c.icon : "text-text-dim group-hover:text-foreground/70"}`}>
                    {item.icon}
                  </span>
                  {item.label}
                  {settingsBadge && item.id === "settings" && !active && (
                    <span className="ml-auto h-2 w-2 rounded-full bg-violet-400 shrink-0" />
                  )}
                </button>
                {/* Sub-items for Test Suites — always visible */}
                {isTestSuiteParent && (
                  <div className="ml-4 mt-0.5 space-y-0.5 border-l border-border-faint pl-2">
                    {testSuiteSubItems.map((sub) => {
                      const subActive = activeNav === sub.id;
                      return (
                        <button
                          key={sub.id}
                          onClick={() => onNavChange?.(sub.id)}
                          className={`w-full rounded-md px-2 py-1.5 text-[13px] text-left transition-all ${
                            subActive
                              ? "text-foreground font-medium bg-violet-500/[0.08]"
                              : "text-text-dim hover:bg-bg-hover hover:text-foreground/80"
                          }`}
                        >
                          {sub.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </>
    );
  }

  return (
    <aside className="flex h-full w-60 flex-col border-r border-border-subtle bg-sidebar relative overflow-hidden">
      {/* Logo */}
      <div className="flex items-center shrink-0 justify-center pt-5 pb-3">
        <span className="font-display text-2xl text-foreground">Approxima</span>
      </div>

      {/* App selector */}
      <div className="px-3 pb-1">
          {appsLoading ? (
            <div className="flex items-center gap-2 py-2 px-2 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Loading apps...
            </div>
          ) : (
            <Select
              value={selectedAppId ?? ""}
              onValueChange={(v) => {
                if (v === "__new_app__") {
                  onNewApp();
                  return;
                }
                const app = apps.find((a) => a.id === v);
                if (app) onAppSelect(app);
              }}
            >
              <SelectTrigger className="w-full bg-sidebar">
                <div className="flex items-center gap-2 truncate">
                  <Box className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <SelectValue placeholder="Select an app" />
                </div>
              </SelectTrigger>
              <SelectContent>
                {apps.map((app) => (
                  <SelectItem key={app.id} value={app.id}>
                    {app.name}
                  </SelectItem>
                ))}
                <SelectItem value="__new_app__">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    New App
                  </div>
                </SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>

      {/* Middle — Nav links */}
      <nav className="flex-1 overflow-y-auto p-3 scrollbar-dark">
        {renderNavSection("Workspace", workspaceItems)}
        <div className="mt-5" />
        {renderNavSection("Manage", manageItems)}
      </nav>
    </aside>
  );
}
