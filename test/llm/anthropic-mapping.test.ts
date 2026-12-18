import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { AnthropicAdapter, toAnthropicMessages, toStrictInputSchema } from "../../src/llm/anthropic.js";

describe("toAnthropicMessages", () => {
  it("maps context, greeting and a caller utterance", () => {
    const out = toAnthropicMessages([
      { kind: "user", text: "[context]" },
      { kind: "assistant", spoken: "Hi Lan", toolCalls: [] },
      { kind: "user", text: "I'm sick" },
    ]);
    expect(out).toEqual([
      { role: "user", content: [{ type: "text", text: "[context]" }] },
      { role: "assistant", content: [{ type: "text", text: "Hi Lan" }] },
      { role: "user", content: [{ type: "text", text: "I'm sick" }] },
    ]);
  });

  it("passes native assistant content through unchanged and maps tool results", () => {
    const native = [{ type: "text", text: "One sec." }, { type: "tool_use", id: "tu_1", name: "report_callout", input: {} }];
    const out = toAnthropicMessages([
      { kind: "user", text: "yes" },
      { kind: "assistant", spoken: "One sec.", native, toolCalls: [{ id: "tu_1", name: "report_callout", input: {} }] },
      { kind: "tool_results", results: [{ toolCallId: "tu_1", content: "{\"ok\":true}", isError: false }] },
    ]);
    expect(out[1]).toEqual({ role: "assistant", content: native });
    expect(out[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: "{\"ok\":true}", is_error: false }] });
  });

  it("merges a caller utterance into the pending tool-result message", () => {
    const out = toAnthropicMessages([
      { kind: "tool_results", results: [{ toolCallId: "tu_1", content: "ok", isError: false }] },
      { kind: "user", text: "wait, actually" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.content).toEqual([
      { type: "tool_result", tool_use_id: "tu_1", content: "ok", is_error: false },
      { type: "text", text: "wait, actually" },
    ]);
  });

  it("emits a system message only where the API allows it", () => {
    const last = toAnthropicMessages([{ kind: "user", text: "hi" }, { kind: "operator", text: "note" }]);
    expect(last[1]).toEqual({ role: "system", content: "note" });

    const notLast = toAnthropicMessages([{ kind: "user", text: "hi" }, { kind: "operator", text: "note" }, { kind: "user", text: "again" }]);
    expect(notLast).toEqual([
      { role: "user", content: [{ type: "text", text: "hi" }, { type: "text", text: "[Operator note] note" }, { type: "text", text: "again" }] },
    ]);
  });

  it("skips empty assistant items", () => {
    const out = toAnthropicMessages([{ kind: "user", text: "hi" }, { kind: "assistant", spoken: "  ", toolCalls: [] }]);
    expect(out).toHaveLength(1);
  });
});

describe("tool_result ordering", () => {
  it("puts tool_result blocks before earlier text in the merged user message", () => {
    const out = toAnthropicMessages([
      { kind: "user", text: "hi" },
      { kind: "tool_results", results: [{ toolCallId: "tu_1", content: "ok", isError: false }] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.content).toEqual([
      { type: "tool_result", tool_use_id: "tu_1", content: "ok", is_error: false },
      { type: "text", text: "hi" },
    ]);
  });
});

describe("toStrictInputSchema", () => {
  it("drops keywords strict tool use does not support, at any depth, and keeps the rest", () => {
    const schema = {
      type: "object", additionalProperties: false, required: ["a", "b", "c"],
      properties: {
        a: { type: "string", minLength: 1, maxLength: 200, description: "keep" },
        b: { type: "integer", minimum: 1, maximum: 180, exclusiveMinimum: 0, exclusiveMaximum: 999, multipleOf: 1 },
        c: { anyOf: [{ type: "string", maxLength: 5 }, { type: "null" }] },
        d: { type: "array", items: { type: "string", minLength: 2 }, minItems: 3, maxItems: 9 },
      },
    };
    expect(toStrictInputSchema(schema)).toEqual({
      type: "object", additionalProperties: false, required: ["a", "b", "c"],
      properties: {
        a: { type: "string", description: "keep" },
        b: { type: "integer" },
        c: { anyOf: [{ type: "string" }, { type: "null" }] },
        d: { type: "array", items: { type: "string" } },
      },
    });
    expect(schema.properties.a.minLength).toBe(1); // input not mutated
  });

  it("makes a zod-style tool schema strict-compatible", () => {
    const strict = toStrictInputSchema({ type: "object", properties: { outcome: { type: "string", minLength: 1, maxLength: 40 }, n: { type: "integer", minimum: 0, maximum: 9 } }, required: ["outcome", "n"], additionalProperties: false });
    expect(JSON.stringify(strict)).not.toMatch(/"(minimum|maximum|minLength|maxLength|minItems|maxItems|multipleOf)"/);
    expect(strict).toMatchObject({ type: "object", additionalProperties: false });
  });

  it("keeps a property that happens to be named like a dropped keyword", () => {
    const schema = { type: "object", properties: { minimum: { type: "number" } }, required: ["minimum"], additionalProperties: false };
    expect(toStrictInputSchema(schema)).toEqual(schema);
  });
});

describe("toAnthropicMessages native content", () => {
  it("does not mutate a native assistant item when a following text item merges into it", () => {
    const native = [{ type: "text", text: "partial" }];
    const out = toAnthropicMessages([
      { kind: "user", text: "hi" },
      { kind: "assistant", spoken: "partial", native, toolCalls: [] },
      { kind: "assistant", spoken: "Sorry.", toolCalls: [] },
    ]);
    expect(out[1]?.content).toEqual([{ type: "text", text: "partial" }, { type: "text", text: "Sorry." }]);
    expect(native).toEqual([{ type: "text", text: "partial" }]);
  });
});

describe("AnthropicAdapter.streamTurn", () => {
  const content = [
    { type: "text", text: "Hi there" },
    { type: "tool_use", id: "tu_1", name: "end_call", input: { outcome: "x" } },
  ];
  const run = async (fallbacks: boolean, toolChoice?: "auto" | "none") => {
    const captured: { params?: Record<string, any>; opts?: { signal: AbortSignal } } = {};
    const client = {
      beta: {
        messages: {
          stream: (params: Record<string, any>, opts: { signal: AbortSignal }) => {
            captured.params = params;
            captured.opts = opts;
            return {
              async *[Symbol.asyncIterator]() {
                yield { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } };
                yield { type: "content_block_delta", delta: { type: "text_delta", text: " there" } };
              },
              finalMessage: async () => ({ content, stop_reason: "tool_use" }),
            };
          },
        },
      },
    } as unknown as Anthropic;
    const signal = new AbortController().signal;
    const adapter = new AnthropicAdapter(client, { model: "m", effort: "low", maxTokens: 100, fallbacks });
    const events = [];
    for await (const e of adapter.streamTurn({
      system: "sys",
      tools: [{ name: "end_call", description: "d", inputSchema: { type: "object" } }],
      items: [{ kind: "user", text: "yo" }],
      signal,
      ...(toolChoice ? { toolChoice } : {}),
    })) events.push(e);
    return { events, captured, signal };
  };

  it("streams text deltas then done, with the expected request", async () => {
    const { events, captured, signal } = await run(false);
    expect(events.slice(0, 2)).toEqual([{ type: "text", delta: "Hi" }, { type: "text", delta: " there" }]);
    const done = events[2] as any;
    expect(done.type).toBe("done");
    expect(done.stopReason).toBe("tool_use");
    expect(done.assistant.spoken).toBe("Hi there");
    expect(done.assistant.toolCalls).toEqual([{ id: "tu_1", name: "end_call", input: { outcome: "x" } }]);
    expect(done.assistant.native).toBe(content);
    const p = captured.params!;
    expect(p.model).toBe("m");
    expect(p.output_config).toEqual({ effort: "low" });
    expect(p.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(p.tools).toEqual([{ name: "end_call", description: "d", input_schema: { type: "object" }, strict: true }]);
    expect("betas" in p).toBe(false);
    expect("fallbacks" in p).toBe(false);
    expect("tool_choice" in p).toBe(false);
    expect(captured.opts!.signal).toBe(signal);
  });

  it("R72: toolChoice none asks for a spoken reply with no tool call", async () => {
    expect((await run(false, "none")).captured.params!.tool_choice).toEqual({ type: "none" });
    expect("tool_choice" in (await run(false, "auto")).captured.params!).toBe(false);
  });

  it("adds betas and fallbacks only when enabled", async () => {
    const { captured } = await run(true);
    expect(captured.params!.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(captured.params!.fallbacks).toBe("default");
  });
});

import { usageOf } from "../../src/llm/anthropic.js";

describe("usageOf", () => {
  it("counts cache writes and reads as input tokens", () => {
    expect(usageOf({ input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 50, cache_read_input_tokens: 400 })).toEqual({ inputTokens: 550, outputTokens: 20 });
    expect(usageOf(undefined)).toBeUndefined();
  });
});
