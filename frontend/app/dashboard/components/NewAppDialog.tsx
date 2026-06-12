"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, Info } from "lucide-react";

interface NewAppDialogProps {
  open: boolean;
  onClose: () => void;
  onCreate: (data: { name: string; url?: string }) => Promise<void>;
}

export function NewAppDialog({ open, onClose, onCreate }: NewAppDialogProps) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleCreate() {
    if (!name.trim()) return;
    setCreating(true);
    setError(null);
    try {
      await onCreate({
        name: name.trim(),
        ...(url.trim() ? { url: url.trim() } : {}),
      });
      setName("");
      setUrl("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create app");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg rounded-lg bg-background border border-gray-600 p-6 shadow-lg">
        <h2 className="text-lg font-semibold text-foreground">New App</h2>
        <p className="mt-1 text-sm text-muted-foreground">Create a new app to start testing.</p>

        <div className="mt-5 space-y-4">
          <div>
            <label className="field-label">Name</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My App"
              autoFocus
              className="input-ghost"
            />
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

          {error && <p className="text-sm text-red-400">{error}</p>}
        </div>

        <div className="mt-6 flex justify-end gap-3">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            Cancel
          </button>
          <Button
            onClick={handleCreate}
            disabled={creating || !name.trim()}
            size="md"
          >
            {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Create
          </Button>
        </div>
      </div>
    </div>
  );
}
