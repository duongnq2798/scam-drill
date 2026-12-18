import { FakeLlm, type FakeStep } from "../../src/llm/fake.js";
import type { ConversationItem, LlmAdapter, LlmEvent, LlmTurnRequest } from "../../src/llm/types.js";

/** A FakeLlm that also records each request's system prompt and tool names (FakeLlm keeps only the items). */
export class SpyLlm implements LlmAdapter {
  readonly systems: string[] = [];
  readonly toolNames: string[][] = [];
  private readonly fake: FakeLlm;

  constructor(steps: FakeStep[]) {
    this.fake = new FakeLlm(steps);
  }

  get requests(): ConversationItem[][] {
    return this.fake.requests;
  }

  streamTurn(req: LlmTurnRequest): AsyncIterable<LlmEvent> {
    this.systems.push(req.system);
    this.toolNames.push(req.tools.map((t) => t.name));
    return this.fake.streamTurn(req);
  }
}
