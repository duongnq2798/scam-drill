import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "../config.js";
import type { AssistantItem, ConversationItem, LlmAdapter, LlmEvent, LlmToolCall, LlmTurnRequest, LlmUsage } from "./types.js";

/** Tokens billed for one response: cache writes and reads are input tokens too (priced conservatively at the input rate). */
export function usageOf(u: { input_tokens?: number | null; output_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null } | undefined): LlmUsage | undefined {
  if (!u) return undefined;
  return { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0 };
}

export interface AnthropicWireMessage {
  role: "user" | "assistant" | "system";
  content: string | unknown[];
}

/**
 * Maps provider-neutral items to Anthropic messages.
 * Rules: consecutive user-side content merges into one user message (tool_result blocks first);
 * an operator item becomes a mid-conversation system message only when it follows a user message
 * and is last or followed by an assistant item — otherwise it is inlined as "[Operator note]" text.
 */
export function toAnthropicMessages(items: ConversationItem[]): AnthropicWireMessage[] {
  const out: AnthropicWireMessage[] = [];
  const isToolResult = (b: unknown) => (b as { type?: string }).type === "tool_result";
  const pushUserBlocks = (blocks: unknown[]) => {
    const last = out[out.length - 1];
    if (last && last.role === "user" && Array.isArray(last.content)) {
      // The API requires tool_result blocks first: insert them before the first non-tool_result block.
      const at = blocks.every(isToolResult) ? last.content.findIndex((b) => !isToolResult(b)) : -1;
      if (at === -1) last.content.push(...blocks);
      else last.content.splice(at, 0, ...blocks);
    } else out.push({ role: "user", content: [...blocks] });
  };

  items.forEach((item, i) => {
    switch (item.kind) {
      case "user":
        pushUserBlocks([{ type: "text", text: item.text }]);
        break;
      case "tool_results":
        pushUserBlocks(item.results.map((r) => ({ type: "tool_result", tool_use_id: r.toolCallId, content: r.content, is_error: r.isError })));
        break;
      case "assistant": {
        if (item.native && item.native.length > 0) {
          out.push({ role: "assistant", content: [...item.native] }); // copy: later text may merge into it
        } else if (item.spoken.trim()) {
          const last = out[out.length - 1];
          if (last && last.role === "assistant" && Array.isArray(last.content)) last.content.push({ type: "text", text: item.spoken });
          else out.push({ role: "assistant", content: [{ type: "text", text: item.spoken }] });
        }
        break;
      }
      case "operator": {
        const prev = out[out.length - 1];
        const next = items[i + 1];
        const legal = prev?.role === "user" && (next === undefined || next.kind === "assistant");
        if (legal) out.push({ role: "system", content: item.text });
        else pushUserBlocks([{ type: "text", text: `[Operator note] ${item.text}` }]);
        break;
      }
    }
  });
  return out;
}

// Strict tool use rejects these keywords; the tool registry still enforces them with zod when a tool runs.
const STRICT_UNSUPPORTED = new Set([
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "minItems", "maxItems", "uniqueItems", "minProperties", "maxProperties",
]);
const SCHEMA_MAPS = new Set(["properties", "$defs", "definitions", "patternProperties"]);

/** Returns a copy of a JSON Schema with the keywords strict tool use does not support removed. */
export function toStrictInputSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (STRICT_UNSUPPORTED.has(k)) continue;
      out[k] = SCHEMA_MAPS.has(k) && v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([name, sub]) => [name, walk(sub)]))
        : walk(v);
    }
    return out;
  };
  return walk(schema) as Record<string, unknown>;
}

export class AnthropicAdapter implements LlmAdapter {
  constructor(
    private readonly client: Anthropic,
    private readonly opts: { model: string; effort: "low" | "medium" | "high"; maxTokens: number; fallbacks: boolean },
  ) {}

  async *streamTurn(req: LlmTurnRequest): AsyncIterable<LlmEvent> {
    const params = {
      model: this.opts.model,
      max_tokens: this.opts.maxTokens,
      system: [{ type: "text" as const, text: req.system, cache_control: { type: "ephemeral" as const } }],
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: toStrictInputSchema(t.inputSchema), strict: true })),
      messages: toAnthropicMessages(req.items),
      output_config: { effort: this.opts.effort },
      ...(req.toolChoice === "none" ? { tool_choice: { type: "none" as const } } : {}),
      ...(this.opts.fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
    };
    // Server-side refusal fallbacks are opt-in (LLM_FALLBACKS, default off). The scalar "default" form with beta
    // server-side-fallback-2026-07-01 is documented for claude-opus-5-5 as well as the Fable 5.x models;
    // it stays off by default until a test call on the chosen model confirms it.
    // If the SDK's types reject a field, fix the type at this boundary only (compile-fix), not the shape.
    const stream = this.client.beta.messages.stream(params as Parameters<typeof this.client.beta.messages.stream>[0], {
      signal: req.signal,
    });
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        yield { type: "text", delta: event.delta.text };
      }
    }
    const message = await stream.finalMessage();
    const toolCalls: LlmToolCall[] = [];
    let spoken = "";
    for (const block of message.content) {
      if (block.type === "text") spoken += block.text;
      if (block.type === "tool_use") toolCalls.push({ id: block.id, name: block.name, input: block.input });
    }
    const assistant: AssistantItem = { kind: "assistant", spoken, native: message.content as unknown[], toolCalls };
    yield { type: "done", assistant, stopReason: String(message.stop_reason ?? "end_turn"), usage: usageOf(message.usage) };
  }
}

/** Adapter settings from Config: the model is always `LLM_MODEL` (default claude-haiku-5-5). */
export function anthropicOptions(config: Pick<Config, "LLM_MODEL">, o: { maxTokens?: number; effort?: "low" | "medium" | "high" } = {}): ConstructorParameters<typeof AnthropicAdapter>[1] {
  return { model: config.LLM_MODEL, effort: o.effort ?? "low", maxTokens: o.maxTokens ?? 2048, fallbacks: false };
}
