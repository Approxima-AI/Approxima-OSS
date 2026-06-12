import type { AgentVersionOverrides } from "../../shared/agent-versions";

export interface TokenUsage {
  input: number;
  output: number;
  cache_read?: number;
  cache_creation?: number;
}

export type ExploreOutcome = "accomplished" | "blocked" | "plateaued";

export interface ExploreMissingTransition {
  fromStep: string;
  toGoal: string;
  whyItFailed: string;
  evidence?: string[];
}

export interface ExploreCompletion {
  outcome: ExploreOutcome;
  refinedSteps: string[];
  reason: string;
  missingTransition?: ExploreMissingTransition;
}

export interface StepResult {
  step: string;
  status: "pass" | "fail" | "skip";
  screenshot: string;
  attempts: number;
  reason?: string;
  tokens?: TokenUsage;
  /** Agent-suggested replacement steps, only present when the original was vague. One step can expand to many. */
  refinedSteps?: string[];
  /** Explore-mode terminal outcome, only present for explore runs. */
  exploreOutcome?: ExploreOutcome;
  /** Extra context for why an explore run could not bridge the final gap to the goal. */
  missingTransition?: ExploreMissingTransition;
}

export interface DeviceInfo {
  osName: string;
  osVersion: string;
  deviceName: string;
}

export enum SessionStatus {
  Launching = "launching",
  Ready = "ready",
  Testing = "testing",
  Error = "error",
  Stopped = "stopped",
  Timeout = "timeout",
  Passed = "passed",
  Failed = "failed",
}

export interface BrowserDriver {
  takeScreenshot(): Promise<Buffer>;
  getPageHtml(maxChars?: number, selector?: string): Promise<string>;
  getPageUrl(): Promise<string>;
  querySelector(selector: string, limit?: number): Promise<{ tag: string; text: string; attrs: Record<string, string> }[]>;
  navigate(url: string): Promise<void>;
  refresh(): Promise<void>;
  click(target: string, coords?: { x: number; y: number }): Promise<void>;
  hover(target: string, coords?: { x: number; y: number }): Promise<void>;
  type(target: string, text: string): Promise<void>;
  select(target: string, value: string): Promise<void>;
  scroll(direction: "up" | "down"): Promise<void>;
  setViewport(width: number, height: number): Promise<void>;
  takeRegionScreenshot(x: number, y: number): Promise<Buffer>;
  /** Drain and return all buffered messages (console errors, network failures, page-lifecycle warnings) since last drain. */
  drainMessages(): Promise<string[]>;
}

export type SessionMode = "journey";

/** Caption event emitted by agent loops for live closed-caption overlay */
export interface CaptionEvent {
  type: "thinking" | "tool" | "check" | "step";
  text: string;
}

export type CaptionListener = (event: CaptionEvent) => void;

export interface WebSession {
  id: string;
  /** Short prefix (8 chars) of runId or session id for log readability */
  logTag: string;
  status: SessionStatus;
  createdAt: number;
  error?: string;
  runId?: string;
  url: string;
  mode: SessionMode;
  journeySteps?: string[];           // resolved step values (secrets substituted)
  journeyStepLabels?: string[];      // original unresolved step text for display
  secretValues?: string[];           // decrypted secret values, for scrubbing logs/captions
  results?: StepResult[];
  /** Public hostname for the screencast WebSocket server (set after browser launch). */
  screencastHost?: string;
  goal?: string;
  /** When true, this is an exploration run — the agent must produce an explicit terminal explore result */
  explore?: boolean;
  /** Available skills the explore agent can choose to use */
  skills?: { id: string; name: string; steps: string[] }[];
  /** Internal: journey agent messages persisted across steps */
  _journeyMessages?: unknown[];
  /** Internal: cleanup callback for stopping the session (closes the browser) */
  _cleanup?: () => Promise<void>;
  /** Internal: caption listeners for live overlay */
  _captionListeners?: CaptionListener[];
  /** Internal: cached secret redactor for captions (built lazily from secretValues) */
  _redactCaption?: (s: string) => string;
  /** Per-agent version overrides for this session (e.g. { journey: "v2" }) */
  agentVersions?: AgentVersionOverrides;
}
