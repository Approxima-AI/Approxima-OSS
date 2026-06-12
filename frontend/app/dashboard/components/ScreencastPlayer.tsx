"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { Loader2 } from "lucide-react";
import { ErrorState } from "@/components/ui/error-state";

interface ScreencastPlayerProps {
  sessionId: string;
  sessionManagerUrl: string;
  onCaption?: (event: CaptionEvent) => void;
}

export interface CaptionEvent {
  type: "thinking" | "tool" | "check" | "step";
  text: string;
}

type ConnectionState = "connecting" | "connected" | "error";

const MAX_RETRIES = 15;
const RETRY_DELAY_MS = 2000;

/**
 * Streams live browser screenshots from the web runner's screencast relay.
 *
 * Protocol:
 *   1. Opens WS to /sessions/:id/ws
 *   2. Receives text { type: "config", width, height } message
 *   3. Receives text { type: "caption", ... } messages for agent reasoning
 *   4. Receives binary JPEG frames, displayed via blob URL on <img>
 *
 * Mirrors WebRTCPlayer's retry/state logic for consistency.
 */
export function ScreencastPlayer({ sessionId, sessionManagerUrl, onCaption }: ScreencastPlayerProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [state, setState] = useState<ConnectionState>("connecting");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const cleanupRef = useRef<(() => void) | null>(null);
  const connectedRef = useRef(false);
  const blobUrlRef = useRef<string | null>(null);
  const onCaptionRef = useRef(onCaption);
  onCaptionRef.current = onCaption;

  const connect = useCallback(() => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(sessionManagerUrl);
    } catch {
      setState("error");
      setErrorMsg("Invalid session manager URL");
      return () => {};
    }
    const wsProtocol = parsedUrl.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProtocol}//${parsedUrl.host}/sessions/${sessionId}/ws`;

    let connected = false;
    let intentional = false;
    const ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";

    ws.onmessage = (event) => {
      try {
        if (typeof event.data === "string") {
          // Text message — config, error, or caption
          const msg = JSON.parse(event.data);
          if (msg.type === "error") {
            console.error("Screencast error:", msg.error);
            return;
          }
          if (msg.type === "caption") {
            onCaptionRef.current?.({ type: msg.captionType, text: msg.text });
            return;
          }
          // config message — just acknowledge, frames will follow
          return;
        }

        // Binary message — JPEG frame
        if (!connected) {
          connected = true;
          connectedRef.current = true;
          setState("connected");
        }

        // Revoke previous blob URL to avoid memory leaks
        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
        }

        const blob = new Blob([event.data], { type: "image/jpeg" });
        const blobUrl = URL.createObjectURL(blob);
        blobUrlRef.current = blobUrl;

        if (imgRef.current) {
          imgRef.current.src = blobUrl;
        }
      } catch (err) {
        console.warn("Error handling screencast message:", err);
      }
    };

    ws.onerror = () => {
      // Will trigger onclose
    };

    ws.onclose = () => {
      if (intentional) return;
      if (!connected) {
        setAttempt((prev) => prev + 1);
      } else {
        // Stream dropped after connecting — re-enter the retry loop instead
        // of silently freezing on the last frame.
        connectedRef.current = false;
        setAttempt(1);
        setState("connecting");
      }
    };

    return () => {
      intentional = true; // prevent retry on intentional cleanup
      ws.close();
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, [sessionId, sessionManagerUrl]);

  // Retry effect
  useEffect(() => {
    if (state === "connected") return;

    if (attempt > MAX_RETRIES) {
      setState("error");
      setErrorMsg("Could not connect to browser stream after multiple attempts");
      return;
    }

    const delay = attempt === 0 ? 0 : RETRY_DELAY_MS;
    const timer = setTimeout(() => {
      setState("connecting");
      const cleanup = connect();
      cleanupRef.current = cleanup;
    }, delay);

    return () => {
      clearTimeout(timer);
      if (!connectedRef.current) {
        cleanupRef.current?.();
      }
    };
  }, [attempt, connect, state]);

  // Cleanup on unmount — close WS and revoke any leaked blob URL
  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      connectedRef.current = false;
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-lg bg-black">
      {state === "connecting" && (
        <div className="flex flex-col items-center gap-2 text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin" />
          <p className="text-sm">
            {attempt > 0
              ? `Connecting to browser stream... (attempt ${attempt + 1})`
              : "Connecting to browser stream..."}
          </p>
        </div>
      )}
      {state === "error" && (
        <ErrorState
          compact
          title="Infra is having a moment"
          detail={errorMsg ?? "Connection error"}
          className="max-w-sm"
        />
      )}
      <img
        ref={imgRef}
        alt="Browser screencast"
        className={`h-full w-full object-contain ${state === "connected" ? "" : "hidden"}`}
      />
    </div>
  );
}
