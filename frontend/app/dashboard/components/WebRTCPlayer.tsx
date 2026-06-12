"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { Loader2 } from "lucide-react";
import { ErrorState } from "@/components/ui/error-state";

interface WebRTCPlayerProps {
  sessionId: string;
  sessionManagerUrl: string;
}

type ConnectionState = "connecting" | "connected" | "error";

const MAX_RETRIES = 15;
const RETRY_DELAY_MS = 2000;

export function WebRTCPlayer({ sessionId, sessionManagerUrl }: WebRTCPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<ConnectionState>("connecting");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const cleanupRef = useRef<(() => void) | null>(null);
  const connectedRef = useRef(false);

  const connect = useCallback(() => {
    const url = new URL(sessionManagerUrl);
    const wsProtocol = url.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProtocol}//${url.host}/sessions/${sessionId}/ws`;

    let pc: RTCPeerConnection | null = null;
    let connected = false;

    const ws = new WebSocket(wsUrl);

    ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);

        if (msg.type === "config") {
          const iceServers = msg.ice_servers ?? [{ urls: "stun:stun.l.google.com:19302" }];
          pc = new RTCPeerConnection({ iceServers });

          pc.ontrack = (event) => {
            // Only attach the video track's stream — audio ontrack would overwrite it
            if (event.track.kind === "video" && videoRef.current && event.streams[0]) {
              videoRef.current.srcObject = event.streams[0];
            }
            if (!connected) {
              connected = true;
              connectedRef.current = true;
              setState("connected");
            }
          };

          pc.onconnectionstatechange = () => {
            if (pc?.connectionState === "failed" || pc?.connectionState === "disconnected") {
              if (connected) {
                setState("error");
                setErrorMsg("WebRTC connection lost");
              }
            }
          };

          pc.onicecandidate = (event) => {
            if (event.candidate && event.candidate.candidate && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({
                type: "ice-candidate",
                candidate: event.candidate,
              }));
            }
          };
          return;
        }

        if (msg.type === "device_info") {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: "request-offer",
              ice_servers: [],
            }));
          }
          return;
        }

        if (msg.type === "offer" && pc) {
          await pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: msg.sdp }));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          ws.send(JSON.stringify({ type: "answer", sdp: answer.sdp }));
          return;
        }

        if (msg.type === "answer" && pc) {
          await pc.setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp: msg.sdp }));
          return;
        }

        if (msg.type === "ice-candidate" && pc) {
          await pc.addIceCandidate(new RTCIceCandidate({
            sdpMid: msg.mid ?? msg.sdpMid,
            sdpMLineIndex: msg.mLineIndex ?? msg.sdpMLineIndex,
            candidate: msg.candidate,
          }));
          return;
        }

        if (msg.type === "error") {
          console.error("Signaling error:", msg.error);
          return;
        }
      } catch (err) {
        console.warn("Error handling signaling message:", err);
      }
    };

    ws.onerror = () => {
      // Will trigger onclose
    };

    ws.onclose = () => {
      if (!connected) {
        pc?.close();
        setAttempt((prev) => prev + 1);
      }
      // If connected, leave the PeerConnection open — media flows directly
    };

    return () => {
      connected = true; // prevent retry on intentional cleanup
      ws.close();
      pc?.close();
    };
  }, [sessionId, sessionManagerUrl]);

  // Retry effect — only manages connection attempts, not teardown of successful connections
  useEffect(() => {
    if (state === "connected") return;

    if (attempt > MAX_RETRIES) {
      setState("error");
      setErrorMsg("Could not connect to emulator after multiple attempts");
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
      // Only tear down the connection if we haven't successfully connected
      if (!connectedRef.current) {
        cleanupRef.current?.();
      }
    };
  }, [attempt, connect, state]);

  // Cleanup on unmount — always tear down
  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      connectedRef.current = false;
    };
  }, []);

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-lg bg-black">
      {state === "connecting" && (
        <div className="flex flex-col items-center gap-2 text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin" />
          <p className="text-sm">
            {attempt > 0
              ? `Connecting to emulator... (attempt ${attempt + 1})`
              : "Connecting to emulator..."}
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
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`h-full w-full object-contain ${state === "connected" ? "" : "hidden"}`}
      />
    </div>
  );
}
