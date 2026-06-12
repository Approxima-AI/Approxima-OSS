import type { TokenUsage } from "../../types";

// ── Content blocks (provider-agnostic) ──────────────────────────────────────

export interface TextBlock { type: "text"; text: string }
export interface ImageBlock { type: "image"; base64Data: string; mediaType: string }
export interface ToolCallBlock { type: "tool_call"; id: string; name: string; input: Record<string, unknown> }

export type ToolResultContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; base64Data: string; mediaType: string };

export interface ToolResultBlock {
  type: "tool_result";
  toolCallId: string;
  /** The name of the function that was called (needed by Gemini's functionResponse). */
  name?: string;
  content: string | ToolResultContentBlock[];
  isError?: boolean;
}

export type ContentBlock = TextBlock | ImageBlock | ToolCallBlock | ToolResultBlock;

// ── Messages ────────────────────────────────────────────────────────────────

export interface Message {
  role: "user" | "assistant";
  content: ContentBlock[];
  /** Provider-specific metadata (e.g. Anthropic cache_control on content blocks). */
  metadata?: Record<string, unknown>;
}

// ── Tool schema ─────────────────────────────────────────────────────────────

export interface ToolSchema {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema object
}

// ── LLM response ────────────────────────────────────────────────────────────

export interface LLMResponse {
  content: ContentBlock[];
  stopReason: string;
  usage: TokenUsage;
  /** Provider-specific metadata to preserve on assistant messages (e.g. Gemini thought signatures). */
  metadata?: Record<string, unknown>;
  /** Model thinking/reasoning text (e.g. Gemini thought parts). Not included in content blocks. */
  thinking?: string;
}

// ── Chat request params ─────────────────────────────────────────────────────

export interface ChatParams {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolSchema[];
  maxTokens: number;
  toolChoice?: { type: "any" } | { type: "specific"; name: string };
  /** Hints for provider-specific caching optimizations. */
  cache?: {
    systemPrompt?: boolean;
    lastTool?: boolean;
    firstUserMessage?: boolean;
  };
}

// ── Provider interface ──────────────────────────────────────────────────────

export interface LLMProvider {
  chat(params: ChatParams): Promise<LLMResponse>;
}
