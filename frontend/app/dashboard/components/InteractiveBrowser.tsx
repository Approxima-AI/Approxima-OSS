"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { Globe, ArrowRight, Loader2, RotateCw, Chrome, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { RECORDING_SCRIPT } from "@/lib/recording-script";

interface InteractiveBrowserProps {
  initialUrl?: string;
  onStep: (step: string) => void;
}

function normalizeUrl(raw: string): string | null {
  let target = raw.trim();
  if (!target) return null;
  if (!/^https?:\/\//i.test(target)) target = "https://" + target;
  try {
    new URL(target);
  } catch {
    return null;
  }
  return target;
}

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url).origin === window.location.origin;
  } catch {
    return false;
  }
}

function injectRecordingScript(iframe: HTMLIFrameElement) {
  try {
    const doc = iframe.contentDocument;
    if (!doc) return;
    if ((iframe.contentWindow as any)?.__approxima_recording) return;
    const script = doc.createElement("script");
    script.textContent = RECORDING_SCRIPT;
    doc.head.appendChild(script);
  } catch {
    // Cross-origin — can't inject
  }
}

/**
 * Detect if an iframe failed to embed the target site.
 * Checks if the iframe body is empty or inaccessible (cross-origin block).
 */
function detectEmbedFailure(iframe: HTMLIFrameElement, isSameOriginSite: boolean): boolean {
  try {
    if (isSameOriginSite) {
      // For same-origin, we can check the document directly
      const doc = iframe.contentDocument;
      if (!doc || !doc.body) return true;
      // If the body is basically empty, something went wrong
      if (doc.body.innerHTML.trim().length < 20) return true;
      return false;
    }
    // For cross-origin via proxy: try to access contentDocument.
    // If accessible, the proxy worked (content is same-origin via proxy).
    // Check if the body looks like an error response.
    const doc = iframe.contentDocument;
    if (!doc || !doc.body) return true;
    const text = doc.body.textContent || "";
    // Check for common proxy error patterns
    if (text.includes("Failed to fetch target URL") || text.includes("Cannot proxy")) return true;
    if (doc.body.innerHTML.trim().length < 20) return true;
    return false;
  } catch {
    // Can't access contentDocument — this means the iframe loaded
    // something cross-origin that we can't inspect. Could be fine
    // (the proxy strips X-Frame-Options) or could be an error page.
    // We'll rely on the timeout-based detection below.
    return false;
  }
}

/** How long to wait after load before checking if the site embedded properly */
const EMBED_CHECK_DELAY_MS = 3000;

export function InteractiveBrowser({ initialUrl, onStep }: InteractiveBrowserProps) {
  const [url, setUrl] = useState(initialUrl ?? "");
  const [iframeSrc, setIframeSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sameOrigin, setSameOrigin] = useState(false);
  const [embedWarning, setEmbedWarning] = useState(false);
  const [warningDismissed, setWarningDismissed] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const onStepRef = useRef(onStep);
  const hasReceivedStep = useRef(false);
  const checkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  onStepRef.current = onStep;

  // Auto-navigate on mount if initialUrl is provided
  useEffect(() => {
    if (initialUrl) {
      const normalized = normalizeUrl(initialUrl);
      if (normalized) {
        const same = isSameOrigin(normalized);
        setSameOrigin(same);
        setLoading(true);
        setIframeSrc(same ? normalized : `/api/proxy?url=${encodeURIComponent(normalized)}`);
      }
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Listen for postMessage events from the recording script
  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      // Only accept messages from our own iframe — not popups or other windows
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.data?.type === "approxima-step" && typeof event.data.step === "string") {
        hasReceivedStep.current = true;
        setEmbedWarning(false);
        onStepRef.current(event.data.step);
      }
    }
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  const startNavigation = useCallback((targetUrl: string) => {
    const same = isSameOrigin(targetUrl);
    setSameOrigin(same);
    setLoading(true);
    setEmbedWarning(false);
    setWarningDismissed(false);
    hasReceivedStep.current = false;
    if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
    setIframeSrc(same ? targetUrl : `/api/proxy?url=${encodeURIComponent(targetUrl)}`);
  }, []);

  const navigate = useCallback(() => {
    const normalized = normalizeUrl(url);
    if (!normalized) return;
    startNavigation(normalized);
  }, [url, startNavigation]);

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      navigate();
    }
  }

  function handleIframeLoad() {
    setLoading(false);

    if (sameOrigin && iframeRef.current) {
      injectRecordingScript(iframeRef.current);
    }

    // Check for embed failures after a short delay
    if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
    checkTimerRef.current = setTimeout(() => {
      if (!iframeRef.current || warningDismissed) return;

      // Check DOM-level embed failure
      const failed = detectEmbedFailure(iframeRef.current, sameOrigin);
      if (failed) {
        setEmbedWarning(true);
        return;
      }

      // If we haven't received any step events and the page has been loaded
      // for a while, the recording script might not have been injected
      // (e.g. the proxy couldn't inject it, or the site blocked it).
      // This is a soft signal — the user might just not have clicked anything yet,
      // so we only show this if the iframe also looks suspicious.
    }, EMBED_CHECK_DELAY_MS);
  }

  function handleIframeError() {
    setLoading(false);
    setEmbedWarning(true);
  }

  function handleRefresh() {
    if (iframeSrc && iframeRef.current) {
      setLoading(true);
      setEmbedWarning(false);
      hasReceivedStep.current = false;
      iframeRef.current.src = iframeSrc;
    }
  }

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (checkTimerRef.current) clearTimeout(checkTimerRef.current);
    };
  }, []);

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-lg border border-border-subtle bg-black/20">
      {/* URL bar */}
      <div className="flex items-center gap-2 border-b border-border-subtle bg-bg-subtle px-3 py-2">
        <Globe className="h-4 w-4 shrink-0 text-muted-foreground" />
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Enter URL to browse..."
          className="h-8 flex-1 border-0 bg-transparent text-sm focus-visible:ring-0"
        />
        {iframeSrc && (
          <button
            onClick={handleRefresh}
            className="rounded p-1 text-muted-foreground transition hover:bg-bg-hover hover:text-foreground"
          >
            <RotateCw className="h-3.5 w-3.5" />
          </button>
        )}
        <Button size="sm" onClick={navigate} disabled={!url.trim()}>
          <ArrowRight className="h-3.5 w-3.5" />
          Go
        </Button>
      </div>

      {/* Browser content */}
      <div className="relative flex-1">
        {!iframeSrc && (
          <div className="flex h-full items-center justify-center">
            <p className="text-sm text-muted-foreground">
              Enter a URL above to start recording
            </p>
          </div>
        )}

        {iframeSrc && (
          <>
            {loading && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/40">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            )}
            <iframe
              ref={iframeRef}
              src={iframeSrc}
              onLoad={handleIframeLoad}
              onError={handleIframeError}
              className="h-full w-full border-0"
              sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
            />

            {/* Embed failure warning */}
            {embedWarning && !warningDismissed && (
              <div className="absolute bottom-3 left-3 right-3 z-20 flex items-center gap-3 rounded-lg border border-amber-500/20 bg-amber-950/90 px-4 py-3 shadow-lg backdrop-blur-sm">
                <Chrome className="h-5 w-5 shrink-0 text-amber-400" />
                <p className="flex-1 text-sm text-amber-200/90">
                  This site may not be embeddable. Some sites block being loaded in iframes.
                </p>
                <button
                  onClick={() => setWarningDismissed(true)}
                  className="shrink-0 rounded p-1 text-amber-400/60 transition hover:bg-amber-400/10 hover:text-amber-300"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
