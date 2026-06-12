import OpenAI from "openai";
import type {
  LLMProvider, ChatParams, LLMResponse,
  Message, ContentBlock, ToolSchema,
  TextBlock, ToolCallBlock,
} from "./types";

type ChatCompletionMessageParam = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type ChatCompletionContentPart = OpenAI.Chat.Completions.ChatCompletionContentPart;
type ChatCompletionTool = OpenAI.Chat.Completions.ChatCompletionTool;

export class OpenAIProvider implements LLMProvider {
  private client: OpenAI;

  constructor(apiKey: string) {
    this.client = new OpenAI({ apiKey });
  }

  async chat(params: ChatParams): Promise<LLMResponse> {
    const messages = this.convertMessages(params.messages, params.system);
    const tools = this.convertTools(params.tools);

    const toolChoice = params.toolChoice
      ? params.toolChoice.type === "specific"
        ? { type: "function" as const, function: { name: params.toolChoice.name } }
        : ("required" as const)
      : undefined;

    const response = await this.client.chat.completions.create({
      model: params.model,
      messages,
      // gpt-5.x models reject the legacy max_tokens param
      max_completion_tokens: params.maxTokens,
      ...(tools.length > 0 && { tools }),
      ...(toolChoice && { tool_choice: toolChoice }),
      // gpt-5.x reasoning models default to minimal effort; the screenshot→
      // coordinate grounding the click loop relies on needs more.
      reasoning_effort: "medium",
    });

    return this.convertResponse(response);
  }

  // ── Conversion: Internal → OpenAI ───────────────────────────────────────

  private convertMessages(messages: Message[], system: string): ChatCompletionMessageParam[] {
    const out: ChatCompletionMessageParam[] = [
      { role: "system", content: system },
    ];

    for (const msg of messages) {
      if (msg.role === "assistant") {
        const text = msg.content
          .filter((b): b is TextBlock => b.type === "text")
          .map((b) => b.text)
          .join("");
        const toolCalls = msg.content
          .filter((b): b is ToolCallBlock => b.type === "tool_call")
          .map((b) => ({
            id: b.id,
            type: "function" as const,
            function: { name: b.name, arguments: JSON.stringify(b.input) },
          }));

        out.push({
          role: "assistant",
          content: text || null,
          ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
        });
        continue;
      }

      // User message — may interleave text/images with tool results. OpenAI
      // requires tool results as standalone `tool` messages, and `tool`
      // messages can't carry images, so tool-result images are re-attached
      // as a trailing user message (mirrors the Gemini provider's approach).
      const userParts: ChatCompletionContentPart[] = [];
      const pendingToolImages: ChatCompletionContentPart[] = [];

      for (const block of msg.content) {
        switch (block.type) {
          case "text":
            userParts.push({ type: "text", text: block.text });
            break;
          case "image":
            userParts.push({
              type: "image_url",
              // High detail preserves resolution so coordinate estimates stay accurate.
              image_url: { url: `data:${block.mediaType};base64,${block.base64Data}`, detail: "high" },
            });
            break;
          case "tool_result": {
            const resultText = typeof block.content === "string"
              ? block.content
              : block.content
                  .filter((b) => b.type === "text")
                  .map((b) => b.text)
                  .join("\n");

            out.push({
              role: "tool",
              tool_call_id: block.toolCallId,
              content: block.isError ? `ERROR: ${resultText}` : resultText,
            });

            if (typeof block.content !== "string") {
              for (const b of block.content) {
                if (b.type === "image") {
                  pendingToolImages.push({
                    type: "image_url",
                    image_url: { url: `data:${b.mediaType};base64,${b.base64Data}`, detail: "high" },
                  });
                }
              }
            }
            break;
          }
          case "tool_call":
            // tool_call blocks only appear on assistant messages
            break;
        }
      }

      const allUserParts = [...userParts, ...pendingToolImages];
      if (allUserParts.length > 0) {
        out.push({ role: "user", content: allUserParts });
      }
    }

    return out;
  }

  private convertTools(tools: ToolSchema[]): ChatCompletionTool[] {
    return tools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));
  }

  // ── Conversion: OpenAI → Internal ───────────────────────────────────────

  private convertResponse(response: OpenAI.Chat.Completions.ChatCompletion): LLMResponse {
    const content: ContentBlock[] = [];
    const choice = response.choices[0];
    const message = choice?.message;

    if (!message) {
      console.warn(`[openai] Empty response — finish_reason=${choice?.finish_reason ?? "NO_CHOICE"}`);
    }

    if (message?.content) {
      content.push({ type: "text", text: message.content } satisfies TextBlock);
    }

    for (const call of message?.tool_calls ?? []) {
      if (call.type !== "function") continue;
      let input: Record<string, unknown> = {};
      try {
        input = JSON.parse(call.function.arguments || "{}");
      } catch {
        console.warn(`[openai] Failed to parse tool call arguments for ${call.function.name}`);
      }
      content.push({
        type: "tool_call",
        id: call.id,
        name: call.function.name,
        input,
      } satisfies ToolCallBlock);
    }

    const usage = response.usage;

    return {
      content,
      stopReason: choice?.finish_reason ?? "stop",
      usage: {
        input: usage?.prompt_tokens ?? 0,
        output: usage?.completion_tokens ?? 0,
        cache_read: usage?.prompt_tokens_details?.cached_tokens ?? 0,
        cache_creation: 0, // OpenAI caches automatically; no creation cost reported
      },
    };
  }
}
