import { FakeLlm, type FakeStep } from "../../src/llm/fake.js";
import type { RelayEngine, Speaker, UtteranceOptions } from "../../src/relay/engine.js";

/**
 * A RelayEngine for session tests: each utterance consumes one FakeLlm step, streams its text through the speaker, and a
 * step with an `end_call` tool call asks the session to end. Interrupt and dispose abort the turn in flight.
 */
export class ScriptedEngine implements RelayEngine {
  readonly utterances: { text: string; synthetic: boolean; wrapUp?: boolean }[] = [];
  private readonly llm: FakeLlm;
  private controller: AbortController | null = null;
  private pending = 0;
  private chain: Promise<void> = Promise.resolve();
  private disposed = false;
  readonly interrupts: string[] = [];

  constructor(steps: FakeStep[], private readonly o: { speaker: Speaker; requestEnd: (reason: string) => void; greeting?: string }) {
    this.llm = new FakeLlm(steps);
  }

  get greeting(): string { return this.o.greeting ?? ""; }
  get busy(): boolean { return this.pending > 0; }

  handleUtterance(text: string, opts: UtteranceOptions = {}): Promise<void> {
    this.pending++;
    this.chain = this.chain.then(() => this.turn(text, opts.synthetic ?? false, opts.wrapUp)).catch(() => undefined).finally(() => { this.pending--; });
    return this.chain;
  }

  interrupt(heard: string): void {
    this.interrupts.push(heard);
    this.controller?.abort();
  }

  dispose(): void {
    this.disposed = true;
    this.controller?.abort();
  }

  private async turn(text: string, synthetic: boolean, wrapUp?: boolean): Promise<void> {
    if (this.disposed) return;
    this.utterances.push(wrapUp ? { text, synthetic, wrapUp } : { text, synthetic });
    const controller = (this.controller = new AbortController());
    try {
      for await (const e of this.llm.streamTurn({ system: "s", tools: [], items: [{ kind: "user", text }], signal: controller.signal })) {
        if (this.disposed) return;
        if (e.type === "text") this.o.speaker.say(e.delta, false);
        else {
          this.o.speaker.say("", true);
          for (const c of e.assistant.toolCalls) {
            if (c.name === "end_call") this.o.requestEnd(String((c.input as { outcome?: string }).outcome ?? "done"));
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") throw err;
    }
  }
}
