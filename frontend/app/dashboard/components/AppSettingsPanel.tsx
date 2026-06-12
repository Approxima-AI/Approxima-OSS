"use client";

import { useState, useEffect } from "react";
import { api, ApiApp, ApiVariable } from "@/lib/api";
import { Loader2, Trash2, Settings2, FlaskConical, Variable, Plus, Pencil, X, Check, Shield, Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { PanelHeader, type SystemStatus } from "@/components/ui/panel-header";
import { Input } from "@/components/ui/input";

function VariablesSection({ appId }: { appId: string }) {
  const { toast } = useToast();
  const [variables, setVariables] = useState<ApiVariable[]>([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");
  const [newIsSecret, setNewIsSecret] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editValue, setEditValue] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    api.getVariables(appId).then(setVariables).catch(() => {}).finally(() => setLoading(false));
  }, [appId]);

  async function handleAdd() {
    if (!newName || !newValue) return;
    setAdding(true);
    try {
      const created = await api.createVariable(appId, { name: newName, value: newValue, isSecret: newIsSecret });
      setVariables((prev) => [...prev, created]);
      setNewName("");
      setNewValue("");
      setNewIsSecret(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to create variable", "error");
    } finally {
      setAdding(false);
    }
  }

  async function handleSaveEdit(v: ApiVariable) {
    setSavingId(v.id);
    try {
      const updated = await api.updateVariable(appId, v.id, { value: editValue, name: editName });
      setVariables((prev) => prev.map((x) => (x.id === v.id ? updated : x)));
      setEditingId(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to update variable", "error");
    } finally {
      setSavingId(null);
    }
  }

  async function handleDelete(v: ApiVariable) {
    if (!confirm(`Delete variable "${v.name}"?`)) return;
    try {
      await api.deleteVariable(appId, v.id);
      setVariables((prev) => prev.filter((x) => x.id !== v.id));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to delete variable", "error");
    }
  }

  return (
    <section className="settings-section">
      <div className="flex items-center gap-2 text-muted-foreground">
        <Variable className="h-4 w-4" />
        <h3 className="text-sm font-medium">Variables & Secrets</h3>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> Loading…
        </div>
      ) : (
        <>
          {variables.length > 0 && (
            <div className="space-y-2">
              {variables.map((v) => (
                <div key={v.id} className="flex items-center gap-2 rounded-md bg-bg-subtle px-3 py-2">
                  {editingId === v.id ? (
                    <Input
                      value={editName}
                      onChange={(e) => setEditName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))}
                      className="h-7 border-transparent bg-bg-hover font-mono text-xs shrink-0 min-w-[120px] w-[120px]"
                    />
                  ) : (
                    <code className="text-xs font-mono text-foreground shrink-0 min-w-[120px]">{v.name}</code>
                  )}
                  <div className="flex-1 min-w-0">
                    {editingId === v.id ? (
                      <Input
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        className="h-7 border-transparent bg-bg-hover font-mono text-xs"
                        autoFocus
                      />
                    ) : (
                      <span className="block truncate text-xs font-mono text-muted-foreground">
                        {v.isSecret ? "••••••••" : v.value}
                      </span>
                    )}
                  </div>
                  {v.isSecret && (
                    <Badge color="amber" className="shrink-0 text-[10px]">
                      <Shield className="h-2.5 w-2.5" /> secret
                    </Badge>
                  )}
                  <div className="flex items-center gap-1 shrink-0">
                    {editingId === v.id ? (
                      <>
                        <button
                          onClick={() => handleSaveEdit(v)}
                          disabled={savingId === v.id}
                          className="rounded p-1 text-green-400 hover:bg-green-500/10 transition"
                        >
                          {savingId === v.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                        </button>
                        <button onClick={() => setEditingId(null)} className="rounded p-1 text-muted-foreground hover:bg-bg-hover transition">
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => { setEditingId(v.id); setEditName(v.name); setEditValue(v.value); }}
                          className="rounded p-1 text-muted-foreground hover:bg-bg-hover transition"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button onClick={() => handleDelete(v)} className="rounded p-1 text-red-400 hover:bg-red-500/10 transition">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Add new variable */}
          <div className="flex items-end gap-2">
            <div className="flex-1 min-w-0">
              <label className="mb-1 block text-[10px] font-medium text-muted-foreground uppercase tracking-wider">Name</label>
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))}
                placeholder="QA_PASSWORD"
                className="h-8 input-ghost font-mono text-xs"
              />
            </div>
            <div className="flex-1 min-w-0">
              <label className="mb-1 block text-[10px] font-medium text-muted-foreground uppercase tracking-wider">Value</label>
              <Input
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                placeholder="value"
                type={newIsSecret ? "password" : "text"}
                className="h-8 input-ghost font-mono text-xs"
              />
            </div>
            <button
              type="button"
              onClick={() => setNewIsSecret(!newIsSecret)}
              className={`shrink-0 h-8 px-2.5 rounded-md border text-xs font-medium flex items-center gap-1.5 transition cursor-pointer select-none ${
                newIsSecret
                  ? "border-amber-500/30 bg-amber-500/10 text-amber-400"
                  : "border-dashed border-border-subtle text-muted-foreground/40 hover:text-muted-foreground/60 hover:border-border-hover"
              }`}
            >
              <Shield className="h-3 w-3" />
              Secret
            </button>
            <Button
              type="button"
              size="sm"
              disabled={adding || !newName || !newValue}
              onClick={handleAdd}
              className="shrink-0 h-8"
            >
              {adding ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
              Add
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Variables can be referenced in journey steps. Secrets are encrypted at rest and masked in the UI.
          </p>
        </>
      )}
    </section>
  );
}

interface AppSettingsPanelProps {
  app: ApiApp;
  onAppUpdate: (updated: Partial<ApiApp> & { id: string }) => void;
  onAppDelete: (id: string) => void;
  systemStatus?: SystemStatus;
}

export function AppSettingsPanel({
  app,
  onAppUpdate,
  onAppDelete,
  systemStatus,
}: AppSettingsPanelProps) {
  const { toast } = useToast();
  const [name, setName] = useState(app.name);
  const [url, setUrl] = useState(app.url ?? "");
  const [savingSection, setSavingSection] = useState<string | null>(null);

  // Track last-saved values so hasChanges works even when parent prop is stale
  const [saved, setSaved] = useState({
    name: app.name,
    url: app.url ?? "",
  });

  // Sync form when app prop changes (switching apps)
  useEffect(() => {
    const s = {
      name: app.name,
      url: app.url ?? "",
    };
    setName(s.name);
    setUrl(s.url);
    setSaved(s);
  }, [app.id]);

  const testingChanged = url !== saved.url;

  async function handleSave(section: string, overrides: Record<string, unknown> = {}) {
    setSavingSection(section);
    const currentName = (overrides.name as string | undefined) ?? name;
    try {
      const updated = await api.updateApp(app.id, {
        name: currentName.trim() || app.name,
        url: url.trim() || null,
      });
      setSaved({
        name: updated.name,
        url: updated.url ?? "",
      });
      onAppUpdate(updated);
    } catch (err) {
      console.error("Save settings failed:", err);
      toast(err instanceof Error ? err.message : "Failed to save settings", "error");
    } finally {
      setSavingSection(null);
    }
  }

  async function handleDelete() {
    if (!confirm(`Delete "${app.name}"? This cannot be undone.`)) return;
    try {
      await api.deleteApp(app.id);
      onAppDelete(app.id);
    } catch (err) {
      console.error("[settings] deleteApp failed:", err);
      toast(err instanceof Error ? err.message : "Failed to delete app", "error");
    }
  }

  return (
    <div className="flex flex-col h-full">
      <PanelHeader title="Settings" systemStatus={systemStatus} />
      <div className="flex-1 overflow-y-auto scrollbar-dark p-8 pb-12">
        <form
          onSubmit={(e) => e.preventDefault()}
          className="space-y-6"
        >
          {/* — General — */}
          <section className="settings-section">
            <div className="flex items-center gap-2 text-muted-foreground">
              <Settings2 className="h-4 w-4" />
              <h3 className="text-sm font-medium">General</h3>
              {savingSection === "general" && (
                <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
              )}
            </div>
            <div>
              <label className="field-label">App name</label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => { if (name !== saved.name) handleSave("general"); }}
                className="input-ghost"
              />
            </div>
          </section>

          {/* — Testing — */}
          <section className="settings-section">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-muted-foreground">
                <FlaskConical className="h-4 w-4" />
                <h3 className="text-sm font-medium">Testing</h3>
              </div>
              {(testingChanged || savingSection === "testing") && (
                <Button type="button" size="sm" disabled={savingSection === "testing"} onClick={() => handleSave("testing")} className="h-7 px-3 text-xs">
                  {savingSection === "testing" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                  {savingSection === "testing" ? "Saving..." : "Save"}
                </Button>
              )}
            </div>
            <div>
              <label className="field-label !flex items-center gap-1.5">
                Testing URL
                <span className="relative group">
                  <Info className="h-3 w-3 text-muted-foreground/50 cursor-help" />
                  <span className="info-tooltip">
                    The URL used when running journeys from the dashboard.
                  </span>
                </span>
              </label>
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://myapp.com"
                className="input-ghost font-mono text-xs"
              />
            </div>
          </section>

          {/* — Variables & Secrets — */}
          <VariablesSection appId={app.id} />
        </form>

        {(
          <div className="mt-10 rounded-lg border border-red-500/10 bg-red-500/[0.03] p-5 flex items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-red-400/80">
                <Trash2 className="h-4 w-4" />
                <h3 className="text-sm font-medium">Danger Zone</h3>
              </div>
              <p className="mt-2 text-sm text-muted-foreground">
                Permanently delete this app and all its journeys and runs. This action cannot be undone.
              </p>
            </div>
            <button
              onClick={handleDelete}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-md border border-red-500/20 px-3 py-1.5 text-sm text-red-400 hover:bg-red-500/10 hover:text-red-300 transition"
            >
              Delete App
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
