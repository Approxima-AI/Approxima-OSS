import { GoogleGenAI, FunctionCallingConfigMode, type Content, type Part, type FunctionDeclaration, type GenerateContentResponse } from "@google/genai";
import type {
  LLMProvider, ChatParams, LLMResponse,
  Message, ContentBlock, ToolSchema,
  TextBlock, ToolCallBlock,
} from "./types";

/**
 * Metadata key used to store raw Gemini Part[] on assistant messages.
 * Gemini 3 requires thought signatures to be preserved in conversation history;
 * by keeping the raw parts we avoid losing them during internal type round-trips.
 */
const RAW_PARTS_KEY = "_geminiRawParts";

export class GeminiProvider implements LLMProvider {
  private ai: GoogleGenAI;

  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async chat(params: ChatParams): Promise<LLMResponse> {
    const contents = this.convertMessages(params.messages);
    const tools = this.convertTools(params.tools);

    const toolConfig = params.toolChoice
      ? params.toolChoice.type === "specific"
        ? { functionCallingConfig: { mode: FunctionCallingConfigMode.ANY, allowedFunctionNames: [params.toolChoice.name] } }
        : { functionCallingConfig: { mode: FunctionCallingConfigMode.ANY } }
      : undefined;

    const config = {
      systemInstruction: params.system,
      maxOutputTokens: params.maxTokens,
      tools: tools.length > 0 ? [{ functionDeclarations: tools }] : undefined,
      ...(toolConfig && { toolConfig }),
      thinkingConfig: params.toolChoice?.type === "specific"
        ? undefined
        : { includeThoughts: true },
    };

    let response = await this.ai.models.generateContent({
      model: params.model, contents, config,
    });

    // Gemini sometimes generates malformed function call arguments. Retry up
    // to 2 times when this happens — the next attempt usually succeeds.
    let retries = 0;
    while (
      response.candidates?.[0]?.finishReason === "MALFORMED_FUNCTION_CALL" &&
      retries < 2
    ) {
      retries++;
      console.warn(`[gemini] MALFORMED_FUNCTION_CALL, retry ${retries}/2`);
      response = await this.ai.models.generateContent({
        model: params.model, contents, config,
      });
    }

    return this.convertResponse(response);
  }

  // ── Conversion: Internal → Gemini ───────────────────────────────────────

  private convertMessages(messages: Message[]): Content[] {
    const contents: Content[] = [];

    for (const msg of messages) {
      const role = msg.role === "assistant" ? "model" : "user";

      // For assistant messages with raw Gemini parts, use them directly to
      // preserve thought signatures and other Gemini-specific fields.
      const rawParts = msg.metadata?.[RAW_PARTS_KEY] as Part[] | undefined;
      if (role === "model" && rawParts) {
        if (contents.length > 0 && contents[contents.length - 1].role === role) {
          contents[contents.length - 1].parts!.push(...rawParts);
        } else {
          contents.push({ role, parts: [...rawParts] });
        }
        continue;
      }

      const parts: Part[] = [];

      for (const block of msg.content) {
        switch (block.type) {
          case "text":
            parts.push({ text: block.text });
            break;
          case "image":
            parts.push({
              inlineData: { mimeType: block.mediaType, data: block.base64Data },
            });
            break;
          case "tool_call":
            parts.push({
              functionCall: { id: block.id, name: block.name, args: block.input },
            });
            break;
          case "tool_result": {
            // Convert tool result content to a text representation for Gemini
            const resultText = typeof block.content === "string"
              ? block.content
              : block.content
                  .filter((b) => b.type === "text")
                  .map((b) => b.text)
                  .join("\n");

            // For tool results that contain images, we add them as separate inlineData parts
            const imageParts: Part[] = typeof block.content !== "string"
              ? block.content
                  .filter((b): b is { type: "image"; base64Data: string; mediaType: string } => b.type === "image")
                  .map((b) => ({ inlineData: { mimeType: b.mediaType, data: b.base64Data } }))
              : [];

            parts.push({
              functionResponse: {
                id: block.toolCallId,
                name: block.name ?? block.toolCallId,
                response: { result: block.isError ? `ERROR: ${resultText}` : resultText },
              } as Part["functionResponse"],
            });

            // Add image parts after the function response so the model can see them
            parts.push(...imageParts);
            break;
          }
        }
      }

      // Gemini requires alternating user/model turns. If we'd create consecutive
      // same-role messages, merge them into one.
      if (contents.length > 0 && contents[contents.length - 1].role === role) {
        contents[contents.length - 1].parts!.push(...parts);
      } else {
        contents.push({ role, parts });
      }
    }

    return contents;
  }

  private convertTools(tools: ToolSchema[]): FunctionDeclaration[] {
    return tools.map((t) => ({
      name: t.name,
      description: t.description,
      // Use parametersJsonSchema to pass standard JSON Schema directly;
      // the `parameters` field expects Gemini's own Schema type with uppercase types.
      parametersJsonSchema: t.inputSchema,
    }));
  }

  // ── Conversion: Gemini → Internal ───────────────────────────────────────

  private convertResponse(response: GenerateContentResponse): LLMResponse {
    const content: ContentBlock[] = [];
    const thoughts: string[] = [];
    const candidate = response.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];

    if (!candidate || !candidate.content?.parts?.length) {
      console.warn(
        `[gemini] Empty response — finishReason=${candidate?.finishReason ?? "NO_CANDIDATE"}, ` +
        `safetyRatings=${JSON.stringify(candidate?.safetyRatings ?? response.promptFeedback)}`,
      );
    }

    for (const part of parts) {
      if (part.text && part.thought) {
        thoughts.push(part.text);
      } else if (part.text) {
        content.push({ type: "text", text: part.text } satisfies TextBlock);
      }
      if (part.functionCall) {
        content.push({
          type: "tool_call",
          id: part.functionCall.id ?? `fc_${part.functionCall.name}_${crypto.randomUUID()}`,
          name: part.functionCall.name!,
          input: (part.functionCall.args ?? {}) as Record<string, unknown>,
        } satisfies ToolCallBlock);
      }
    }

    const usage = response.usageMetadata;

    return {
      content,
      stopReason: candidate?.finishReason ?? "STOP",
      usage: {
        input: usage?.promptTokenCount ?? 0,
        output: usage?.candidatesTokenCount ?? 0,
        cache_read: usage?.cachedContentTokenCount ?? 0,
        cache_creation: 0, // Gemini doesn't report cache creation separately
      },
      // Store raw parts so thought signatures are preserved when this response
      // is added to conversation history as an assistant message.
      metadata: { [RAW_PARTS_KEY]: parts },
      ...(thoughts.length > 0 && { thinking: thoughts.join(" ") }),
    };
  }
}
