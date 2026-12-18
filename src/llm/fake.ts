import type { AssistantItem, ConversationItem, LlmAdapter, LlmEvent, LlmToolCall, LlmTurnRequest, LlmUsage } from "./types.js";

export interface FakeStep {
  text?: string[];
  toolCalls?: LlmToolCall[];
  stopReason?: string;
  usage?: LlmUsage;
  delayMs?: number;
  throws?: Error;
  /** Throw this after all text deltas have been yielded. */
  throwsAfterText?: Error;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class FakeLlm implements LlmAdapter {
  readonly requests: ConversationItem[][] = [];
  /** Each request's toolChoice (undefined when not set). */
  readonly toolChoices: (string | undefined)[] = [];
  private i = 0;

  constructor(private readonly steps: FakeStep[]) {}

  async *streamTurn(req: LlmTurnRequest): AsyncIterable<LlmEvent> {
    this.requests.push(structuredClone(req.items));
    this.toolChoices.push(req.toolChoice);
    const step = this.steps[this.i++] ?? { text: ["(no more scripted steps)"] };
    if (step.throws) throw step.throws;
    let spoken = "";
    for (const delta of step.text ?? []) {
      if (step.delayMs) await sleep(step.delayMs);
      if (req.signal.aborted) throw new DOMException("The operation was aborted", "AbortError");
      spoken += delta;
      yield { type: "text", delta };
    }
    if (step.throwsAfterText) throw step.throwsAfterText;
    if (req.signal.aborted) throw new DOMException("The operation was aborted", "AbortError");
    const assistant: AssistantItem = { kind: "assistant", spoken, toolCalls: step.toolCalls ?? [] };
    yield { type: "done", assistant, stopReason: step.stopReason ?? (step.toolCalls?.length ? "tool_use" : "end_turn"), usage: step.usage };
  }
}
