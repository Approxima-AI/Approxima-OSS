import WebSocket from "ws";
import type { WebSession, CaptionEvent } from "./types";
import { onCaption } from "./captions";

const RECONNECT_DELAY_MS = 2000;
const MAX_RECONNECT_ATTEMPTS = 15;

/**
 * Max bytes buffered on the frontend WebSocket before we start dropping frames.
 * Prevents unbounded memory growth when the frontend can't keep up.
 */
const MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MB

/**
 * Relays screencast frames from the local browser screencast WebSocket server
 * to a frontend WebSocket client.
 *
 * Streams CDP screencast JPEG frames.
 *
 * Protocol (frontend perspective):
 *   1. Connect WS to /sessions/:id/ws
 *   2. Receive text message: { type: "config", width, height, format }
 *   3. Receive binary messages: raw JPEG frame data
 */
export class ScreencastRelay {
  private closed = false;
  private upstreamWs: WebSocket | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubCaption: (() => void) | null = null;

  constructor(
    private frontendWs: WebSocket,
    private screencastHost: string,
    private session?: WebSession,
  ) {}

  start(): void {
    this.frontendWs.on("close", () => {
      this.close();
    });
    this.frontendWs.on("error", () => {
      this.close();
    });

    // Subscribe to agent caption events and forward to frontend
    if (this.session) {
      this.unsubCaption = onCaption(this.session, (event) => {
        if (this.frontendWs.readyState === WebSocket.OPEN) {
          try {
            this.frontendWs.send(JSON.stringify({ type: "caption", captionType: event.type, text: event.text }));
          } catch {}
        }
      });
    }

    this.connectToScreencast();
  }

  private connectToScreencast(): void {
    if (this.closed) return;

    // Remote hosts use TLS; local/test hosts do not
    const isLocal = this.screencastHost.startsWith("127.0.0.1") || this.screencastHost.startsWith("localhost");
    const protocol = isLocal ? "ws" : "wss";
    const wsUrl = `${protocol}://${this.screencastHost}/screencast`;
    console.log(`[screencast-relay] connecting to screencast: ${wsUrl}`);

    const ws = new WebSocket(wsUrl);
    this.upstreamWs = ws;

    ws.on("open", () => {
      console.log("[screencast-relay] connected to screencast");
      this.reconnectAttempts = 0;
    });

    ws.on("message", (data, isBinary) => {
      if (this.closed || this.frontendWs.readyState !== WebSocket.OPEN) return;

      // Backpressure: if the frontend WS buffer is full, drop this frame.
      // JPEG screencast frames are individually decodable so dropping is safe.
      if (isBinary && this.frontendWs.bufferedAmount > MAX_BUFFERED_AMOUNT) {
        return;
      }

      try {
        if (isBinary) {
          this.frontendWs.send(data, { binary: true });
        } else {
          // Text message (config) — always forward, never drop
          this.frontendWs.send(data.toString());
        }
      } catch {
        // Frontend disconnected mid-send
        this.close();
      }
    });

    ws.on("close", () => {
      // Guard: if close() was already called, don't attempt reconnect.
      // This also prevents the race where close() sets this.closed=true
      // after this handler has already been dispatched.
      if (this.closed) return;

      if (this.reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
        this.reconnectAttempts++;
        console.log(`[screencast-relay] screencast WS closed, reconnecting (${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`);
        this.reconnectTimer = setTimeout(() => this.connectToScreencast(), RECONNECT_DELAY_MS);
      } else {
        console.log("[screencast-relay] max reconnect attempts reached");
        this.sendError("Screencast connection lost");
        this.close();
      }
    });

    ws.on("error", (err) => {
      console.error("[screencast-relay] screencast WS error:", err.message);
      // Forward the actual error to frontend so it's visible in devtools
      this.sendError(`Screencast connection error: ${err.message}`);
    });
  }

  private sendError(message: string): void {
    if (this.frontendWs.readyState === WebSocket.OPEN) {
      try {
        this.frontendWs.send(JSON.stringify({ type: "error", error: message }));
      } catch {}
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;

    if (this.unsubCaption) {
      this.unsubCaption();
      this.unsubCaption = null;
    }

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.upstreamWs) {
      // Remove listeners before closing to prevent the "close" handler
      // from scheduling a reconnect in the gap before this.closed is read.
      this.upstreamWs.removeAllListeners();
      // Re-add a no-op error handler so errors during close don't become
      // uncaught exceptions (the underlying socket can emit errors
      // asynchronously after removeAllListeners + close).
      this.upstreamWs.on("error", () => {});
      this.upstreamWs.close();
      this.upstreamWs = null;
    }
    if (this.frontendWs.readyState === WebSocket.OPEN) {
      this.frontendWs.close();
    }
  }
}
