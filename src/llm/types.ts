export interface LlmToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface AssistantItem {
  kind: "assistant";
  spoken: string;
  /** Provider-native content blocks, passed back unchanged (thinking blocks included). */
  native?: unknown[];
  toolCalls: LlmToolCall[];
}

export interface ToolResultItem {
  toolCallId: string;
  content: string;
  isError: boolean;
}

export type ConversationItem =
  | { kind: "user"; text: string }
  | AssistantItem
  | { kind: "tool_results"; results: ToolResultItem[] }
  | { kind: "operator"; text: string };

export interface LlmUsage { inputTokens: number; outputTokens: number }

export type LlmEvent =
  | { type: "text"; delta: string }
  | { type: "done"; assistant: AssistantItem; stopReason: string; usage?: LlmUsage };

export interface LlmTurnRequest {
  system: string;
  tools: LlmToolDef[];
  items: ConversationItem[];
  signal: AbortSignal;
  /** "none": the model must answer in text and may not call a tool this round (default "auto"). */
  toolChoice?: "auto" | "none";
}

export interface LlmAdapter {
  streamTurn(req: LlmTurnRequest): AsyncIterable<LlmEvent>;
}
