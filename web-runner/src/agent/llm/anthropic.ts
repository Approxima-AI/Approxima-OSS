import Anthropic from "@anthropic-ai/sdk";
import type {
  LLMProvider, ChatParams, LLMResponse,
  Message, ContentBlock, ToolSchema,
  TextBlock, ToolCallBlock, ToolResultContentBlock,
} from "./types";

export class AnthropicProvider implements LLMProvider {
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async chat(params: ChatParams): Promise<LLMResponse> {
    const tools = this.convertTools(params.tools, params.cache?.lastTool ?? false);
    const messages = params.messages.map((m) => this.convertMessage(m));

    // Apply cache_control to first user message if requested
    if (params.cache?.firstUserMessage && messages.length > 0 && messages[0].role === "user") {
      const firstMsg = messages[0];
      if (Array.isArray(firstMsg.content)) {
        const lastBlock = firstMsg.content[firstMsg.content.length - 1];
        if (lastBlock && typeof lastBlock === "object" && "type" in lastBlock) {
          (lastBlock as unknown as Record<string, unknown>).cache_control = { type: "ephemeral" };
        }
      }
    }

    const systemParam: Anthropic.MessageCreateParams["system"] = params.cache?.systemPrompt
      ? [{ type: "text", text: params.system, cache_control: { type: "ephemeral" } }]
      : [{ type: "text", text: params.system }];

    const toolChoice = params.toolChoice
      ? params.toolChoice.type === "specific"
        ? { type: "tool" as const, name: params.toolChoice.name }
        : { type: "any" as const }
      : undefined;

    const response = await this.client.messages.create({
      model: params.model,
      max_tokens: params.maxTokens,
      system: systemParam,
      tools: tools.length > 0 ? tools : undefined,
      messages,
      ...(toolChoice && { tool_choice: toolChoice }),
    });

    return {
      content: this.convertResponseContent(response.content),
      stopReason: response.stop_reason ?? "end_turn",
      usage: {
        input: response.usage.input_tokens,
        output: response.usage.output_tokens,
        cache_read: response.usage.cache_read_input_tokens ?? 0,
        cache_creation: response.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }

  // ── Conversion: Internal → Anthropic ────────────────────────────────────

  private convertTools(tools: ToolSchema[], cacheLast: boolean): Anthropic.Tool[] {
    return tools.map((t, i, arr) => {
      const tool: Anthropic.Tool = {
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Tool["input_schema"],
      };
      if (cacheLast && i === arr.length - 1) {
        return { ...tool, cache_control: { type: "ephemeral" as const } };
      }
      return tool;
    });
  }

  private convertMessage(msg: Message): Anthropic.MessageParam {
    const content: Anthropic.ContentBlockParam[] = [];

    for (const block of msg.content) {
      switch (block.type) {
        case "text":
          content.push({ type: "text", text: block.text });
          break;
        case "image":
          content.push({
            type: "image",
            source: { type: "base64", media_type: block.mediaType as "image/png", data: block.base64Data },
          });
          break;
        case "tool_call":
          content.push({
            type: "tool_use",
            id: block.id,
            name: block.name,
            input: block.input,
          });
          break;
        case "tool_result":
          content.push({
            type: "tool_result",
            tool_use_id: block.toolCallId,
            content: this.convertToolResultContent(block.content),
            ...(block.isError && { is_error: true }),
          });
          break;
      }
    }

    return { role: msg.role, content };
  }

  private convertToolResultContent(
    content: string | ToolResultContentBlock[],
  ): string | (Anthropic.TextBlockParam | Anthropic.ImageBlockParam)[] {
    if (typeof content === "string") return content;
    return content.map((b): Anthropic.TextBlockParam | Anthropic.ImageBlockParam => {
      if (b.type === "text") return { type: "text", text: b.text };
      return {
        type: "image",
        source: { type: "base64", media_type: b.mediaType as "image/png", data: b.base64Data },
      };
    });
  }

  // ── Conversion: Anthropic → Internal ────────────────────────────────────

  private convertResponseContent(content: Anthropic.ContentBlock[]): ContentBlock[] {
    return content.map((block): ContentBlock => {
      if (block.type === "text") {
        return { type: "text", text: block.text } satisfies TextBlock;
      }
      if (block.type === "tool_use") {
        return {
          type: "tool_call",
          id: block.id,
          name: block.name,
          input: block.input as Record<string, unknown>,
        } satisfies ToolCallBlock;
      }
      // Shouldn't happen for message responses, but handle gracefully
      return { type: "text", text: `[unsupported block type: ${block.type}]` } satisfies TextBlock;
    });
  }
}
