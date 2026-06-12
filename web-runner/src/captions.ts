import type { WebSession, CaptionEvent, CaptionListener } from "./types";
import { makeRedactor } from "./redact";

/** Subscribe to caption events for a session. Returns an unsubscribe function. */
export function onCaption(session: WebSession, listener: CaptionListener): () => void {
  if (!session._captionListeners) session._captionListeners = [];
  session._captionListeners.push(listener);
  return () => {
    session._captionListeners = session._captionListeners?.filter((l) => l !== listener);
  };
}

/** Emit a caption event to all listeners on a session. */
export function emitCaption(session: WebSession, event: CaptionEvent): void {
  if (!session._captionListeners?.length) return;
  // Captions stream live to the dashboard, and resolved step text / agent reasoning can
  // contain secret values — scrub them at this single chokepoint before broadcasting.
  if (!session._redactCaption) session._redactCaption = makeRedactor(session.secretValues);
  const safeEvent = { ...event, text: session._redactCaption(event.text) };
  for (const listener of session._captionListeners) {
    try {
      listener(safeEvent);
    } catch {}
  }
}
