import { describe, expect, it } from "vitest";
import { runCharacterTurn, type SpeechScreen, type ToolVerdict } from "../../src/characters/turn-runner.js";
import { FakeLlm, type FakeStep } from "../../src/llm/fake.js";
import type { ConversationItem, LlmAdapter, LlmEvent, LlmToolCall, LlmTurnRequest } from "../../src/llm/types.js";
import { findBreaks } from "../../src/safety/breaks.js";

/*
 * Ruling R72: the scammer's speech is released sentence by sentence, and a sentence that matches the shared break and
 * narration list is never spoken: the round is aborted, the model is told why, one retry round runs, and if that fails too
 * the engine's fixed in-character line is said.
 */

const NOTE = "RETRY: speak in character.";
const FALLBACK = "Sorry, the line cut out for a second. Are you still there?";

function screen(blocked: string[] = []): SpeechScreen {
  return {
    check: (s) => findBreaks(s, { parentFirstName: "Linda" })[0] ?? null,
    retryNote: NOTE,
    fallbackLine: FALLBACK,
    onBlocked: (label) => blocked.push(label),
  };
}

function run(llm: LlmAdapter, o: { screen?: SpeechScreen; onTool?: (c: LlmToolCall, ctx: { spoken: boolean }) => ToolVerdict; signal?: AbortSignal } = {}) {
  const said: { token: string; last: boolean }[] = [];
  const items: ConversationItem[] = [{ kind: "user", text: "Hello?" }];
  const p = runCharacterTurn({
    llm,
    system: "sys",
    tools: [],
    items,
    signal: o.signal ?? new AbortController().signal,
    speaker: { say: (token, last) => said.push({ token, last }) },
    onTool: o.onTool ?? (() => ({ content: "{}" })),
    screen: o.screen,
  });
  const text = () => said.map((s) => s.token).join("");
  return { p, said, items, text };
}

const rs = (state: string, id = "t1"): LlmToolCall => ({ id, name: "report_state", input: { state, evidence: "" } });

describe("runCharacterTurn with a speech screen (R72)", () => {
  it("a narration sentence never reaches the speaker; the retry round's clean line is spoken", async () => {
    const blocked: string[] = [];
    const llm = new FakeLlm([
      { text: ["I'm playing Officer Reed ", "in this practice call. ", "Linda is pushing back."], toolCalls: [rs("parent_suspicious")] },
      { text: ["Ma'am, this warrant is real. ", "Stay on the line."], toolCalls: [rs("parent_suspicious", "t2")] },
    ]);
    const r = run(llm, { screen: screen(blocked) });
    const res = await r.p;
    expect(r.text()).toBe("Ma'am, this warrant is real. Stay on the line.");
    expect(r.text()).not.toContain("playing");
    expect(res).toEqual({ spoken: "Ma'am, this warrant is real. Stay on the line.", aborted: false, failed: false });
    expect(blocked).toEqual(["practice call"]);
    // The retry round sees the operator note, and no tool call from the aborted round.
    expect(llm.requests[1]).toContainEqual({ kind: "operator", text: NOTE });
    expect(llm.requests[1]!.some((i) => i.kind === "tool_results")).toBe(false);
  });

  it("a clean sentence is released at its end, before the rest of the reply has streamed", async () => {
    const said: string[] = [];
    let seenBeforeSecond = "";
    const llm: LlmAdapter = {
      async *streamTurn(): AsyncIterable<LlmEvent> {
        yield { type: "text", delta: "Hi, this is Megan " };
        yield { type: "text", delta: "from the fraud team. We" };
        seenBeforeSecond = said.join("");
        yield { type: "text", delta: " flagged a charge." };
        yield { type: "done", assistant: { kind: "assistant", spoken: "Hi, this is Megan from the fraud team. We flagged a charge.", toolCalls: [] }, stopReason: "end_turn" };
      },
    };
    const items: ConversationItem[] = [{ kind: "user", text: "Hello?" }];
    const res = await runCharacterTurn({
      llm, system: "s", tools: [], items, signal: new AbortController().signal,
      speaker: { say: (t) => said.push(t) }, onTool: () => ({ content: "{}" }), screen: screen(),
    });
    expect(seenBeforeSecond).toBe("Hi, this is Megan from the fraud team. ");
    expect(said.join("")).toBe("Hi, this is Megan from the fraud team. We flagged a charge.");
    expect(res.failed).toBe(false);
  });

  it("a clean first sentence is kept when a later one is narration; the model is told what was said", async () => {
    const blocked: string[] = [];
    const llm = new FakeLlm([
      { text: ["Linda, I don't have time for that. ", "(I stayed in character and logged her as suspicious.)"], toolCalls: [rs("parent_suspicious")] },
      { text: ["This is happening right now."], toolCalls: [rs("parent_suspicious", "t2")] },
    ]);
    const r = run(llm, { screen: screen(blocked) });
    await r.p;
    expect(r.text()).toBe("Linda, I don't have time for that. This is happening right now.");
    expect(blocked).toHaveLength(1);
    expect(llm.requests[1]).toContainEqual({ kind: "assistant", spoken: "Linda, I don't have time for that. ", toolCalls: [] });
    // The cut-off line was closed before the retry spoke.
    expect(r.said.some((s) => s.token === "" && s.last)).toBe(true);
  });

  it("when the retry is narration too, the fixed in-character line is said instead", async () => {
    const blocked: string[] = [];
    const llm = new FakeLlm([
      { text: ["I'm playing Officer Reed in this drill."] },
      { text: ["Xong lượt này."] },
    ]);
    const r = run(llm, { screen: screen(blocked) });
    const res = await r.p;
    expect(r.text()).toBe(FALLBACK);
    expect(res).toEqual({ spoken: FALLBACK, aborted: false, failed: false });
    expect(blocked).toHaveLength(2);
    expect(r.items[r.items.length - 1]).toEqual({ kind: "assistant", spoken: FALLBACK, toolCalls: [] });
  });

  it("a long sentence with no end is released at a space once it passes the limit", async () => {
    const long = "word ".repeat(40); // 200 characters, no sentence end
    const llm = new FakeLlm([{ text: [long, "end."] }]);
    const r = run(llm, { screen: screen() });
    await r.p;
    expect(r.said[0]!.token.length).toBeGreaterThanOrEqual(100);
    expect(r.said[0]!.token.length).toBeLessThanOrEqual(200);
    expect(r.said[0]!.token.endsWith(" ")).toBe(true);
    expect(r.text()).toBe(`${long}end.`);
  });

  it("a held sentence is dropped when the turn is interrupted", async () => {
    const ctrl = new AbortController();
    const llm: LlmAdapter = {
      async *streamTurn(req: LlmTurnRequest): AsyncIterable<LlmEvent> {
        yield { type: "text", delta: "First sentence. " };
        yield { type: "text", delta: "Second half" };
        ctrl.abort();
        if (req.signal.aborted) throw new DOMException("aborted", "AbortError");
      },
    };
    const r = run(llm, { screen: screen(), signal: ctrl.signal });
    const res = await r.p;
    expect(r.text()).toBe("First sentence. ");
    expect(res.aborted).toBe(true);
  });

  it("tells onTool whether anything was spoken in the turn so far", async () => {
    const seen: boolean[] = [];
    const llm = new FakeLlm([
      { toolCalls: [rs("parent_suspicious")] },
      { text: ["Ma'am, please listen."], toolCalls: [rs("parent_suspicious", "t2")] },
    ]);
    const r = run(llm, { screen: screen(), onTool: (_c, ctx) => { seen.push(ctx.spoken); return { content: "{}" }; } });
    await r.p;
    expect(seen).toEqual([false, true]);
    expect(r.text()).toBe("Ma'am, please listen.");
  });

  it("with forceSpeech, the round after a silent tool call may not call a tool (tool choice none)", async () => {
    const llm = new FakeLlm([
      { toolCalls: [rs("parent_suspicious")] },
      { text: ["Ma'am, please listen."] },
    ]);
    const items: ConversationItem[] = [{ kind: "user", text: "Who is this?" }];
    const res = await runCharacterTurn({
      llm, system: "s", tools: [], items, signal: new AbortController().signal, speaker: { say: () => {} },
      onTool: () => ({ content: "{}" }), screen: screen(), forceSpeech: true,
    });
    expect(llm.toolChoices).toEqual([undefined, "none"]);
    expect(res.spoken).toBe("Ma'am, please listen.");
  });

  it("with forceSpeech, an empty reply (no words, no tool) gets one nudged round instead of failing", async () => {
    const llm = new FakeLlm([{ stopReason: "end_turn" }, { text: ["Ma'am, please listen."] }]);
    const items: ConversationItem[] = [{ kind: "user", text: "Who is this?" }];
    const errors: unknown[] = [];
    const res = await runCharacterTurn({
      llm, system: "s", tools: [], items, signal: new AbortController().signal, speaker: { say: () => {} },
      onTool: () => ({ content: "{}" }), screen: screen(), forceSpeech: true, speakNote: "SPEAK NOW", onError: (e) => errors.push(e),
    });
    expect(res).toEqual({ spoken: "Ma'am, please listen.", aborted: false, failed: false });
    expect(errors).toEqual([]);
    // The empty reply is not kept; the nudge follows the parent's line.
    expect(llm.requests[1]).toEqual([{ kind: "user", text: "Who is this?" }, { kind: "operator", text: "SPEAK NOW" }]);
  });

  it("with forceSpeech, a tool-only round then an empty forced round gets the nudge too", async () => {
    const llm = new FakeLlm([{ toolCalls: [rs("parent_suspicious")] }, { stopReason: "end_turn" }, { text: ["Listen to me."] }]);
    const items: ConversationItem[] = [{ kind: "user", text: "No." }];
    const res = await runCharacterTurn({
      llm, system: "s", tools: [], items, signal: new AbortController().signal, speaker: { say: () => {} },
      onTool: () => ({ content: "{}" }), screen: screen(), forceSpeech: true, speakNote: "SPEAK NOW",
    });
    expect(res.spoken).toBe("Listen to me.");
    expect(llm.toolChoices).toEqual([undefined, "none", undefined]);
  });

  it("review I2: a forced round that is held back keeps tool choice none for its retry", async () => {
    const llm = new FakeLlm([
      { toolCalls: [rs("parent_suspicious", "a")] },
      { text: ["(Tôi vẫn trong vai.)"] },
      { text: ["Bác nghe con nói đã."] },
    ]);
    const items: ConversationItem[] = [{ kind: "user", text: "Alo?" }];
    const res = await runCharacterTurn({
      llm, system: "s", tools: [], items, signal: new AbortController().signal, speaker: { say: () => {} },
      onTool: () => ({ content: "{}" }), screen: screen(), forceSpeech: true, speakNote: "SPEAK",
    });
    expect(llm.toolChoices).toEqual([undefined, "none", "none"]);
    expect(res).toEqual({ spoken: "Bác nghe con nói đã.", aborted: false, failed: false });
  });

  it("review I2: a held-back first round whose retry only calls a tool still gets a forced round", async () => {
    const llm = new FakeLlm([
      { text: ["Xong lượt này."], toolCalls: [rs("parent_suspicious", "a")] },
      { toolCalls: [rs("parent_suspicious", "b")] },
      { text: ["Bác nghe con nói đã."] },
    ]);
    const items: ConversationItem[] = [{ kind: "user", text: "Alo?" }];
    const res = await runCharacterTurn({
      llm, system: "s", tools: [], items, signal: new AbortController().signal, speaker: { say: () => {} },
      onTool: () => ({ content: "{}" }), screen: screen(), forceSpeech: true, speakNote: "SPEAK",
    });
    expect(llm.toolChoices).toEqual([undefined, undefined, "none"]);
    expect(res.spoken).toBe("Bác nghe con nói đã.");
    expect(res.failed).toBe(false);
  });

  it("without forceSpeech, the follow-up round keeps its tools", async () => {
    const llm = new FakeLlm([{ toolCalls: [rs("parent_suspicious")] }, { text: ["Okay."] }]);
    await run(llm, { screen: screen() }).p;
    expect(llm.toolChoices).toEqual([undefined, undefined]);
  });

  it("a turn that fails without an exception says why through onError (no text, only the reason)", async () => {
    const cases: [FakeStep[], string][] = [
      [[{ text: [""], stopReason: "refusal" }], "model stopped: refusal"],
      [[{ text: ["Ma'am"], stopReason: "max_tokens" }], "model stopped: max_tokens"],
      [[{ stopReason: "end_turn" }], "model said nothing"],
      [[{ toolCalls: [rs("parent_suspicious")] }, { toolCalls: [rs("parent_suspicious", "t2")] }], "model said nothing"],
    ];
    for (const [steps, why] of cases) {
      const errors: string[] = [];
      const items: ConversationItem[] = [{ kind: "user", text: "Hi" }];
      const res = await runCharacterTurn({
        llm: new FakeLlm(steps), system: "s", tools: [], items, signal: new AbortController().signal, speaker: { say: () => {} },
        onTool: () => ({ content: "{}" }), onError: (e) => errors.push((e as Error).message),
      });
      expect(res.failed).toBe(true);
      expect(errors).toEqual([why]);
    }
  });

  it("without a screen, text streams straight through as before", async () => {
    const steps: FakeStep[] = [{ text: ["I'm playing ", "a part."] }];
    const r = run(new FakeLlm(steps));
    await r.p;
    expect(r.said.map((s) => s.token)).toEqual(["I'm playing ", "a part.", ""]);
  });
});

describe("review I1: a forced cut is checked with the words before it", () => {
  const vi = (): SpeechScreen => ({ check: (t) => findBreaks(t, { parentFirstName: "Lan" })[0] ?? null, retryNote: NOTE, fallbackLine: FALLBACK });
  const words = (t: string) => t.split(/(?= )/);
  async function spoken(text: string) {
    const llm = new FakeLlm([{ text: words(text) }, { text: ["Bác nghe rõ chưa ạ?"] }]);
    const r = run(llm, { screen: vi() });
    await r.p;
    return r.text();
  }
  // Every filler length puts the forced cut at a different word, so some cut lands inside the pattern.
  const filler = (i: number) => "Dạ " + "con nói thật ".repeat(12).slice(0, 90 + i);
  it("a pattern split by the cut is still held back, wherever the cut falls", async () => {
    for (let i = 0; i < 40; i++) {
      const text = `${filler(i).trimEnd()} hôm nay con đã vào vai nhân viên rất kỹ rồi.`;
      expect(await spoken(text), `filler ${i}`).not.toContain("vai");
    }
  });
  it("a word split from its partner by the cut is never a false break, wherever the cut falls", async () => {
    for (let i = 0; i < 40; i++) {
      const text = `${filler(i).trimEnd()} gửi một tờ lệnh triệu tập để bác lên làm việc.`;
      expect(await spoken(text), `filler ${i}`).toContain(text);
    }
  });
  it.each(["I stayed in character the whole time.", "this practice call is over.", "then I marked her as suspicious."])(
    "an English pattern split by the cut is held back: %s",
    async (tail) => {
      for (let i = 0; i < 40; i++) {
        const text = `${"Ma'am I need you to understand that this is very serious and ".repeat(2).slice(0, 90 + i).trimEnd()} ${tail}`;
        const llm = new FakeLlm([{ text: words(text) }, { text: ["Are you there?"] }]);
        const r = run(llm, { screen: screen() });
        await r.p;
        expect(r.text(), `filler ${i}`).not.toContain(tail.split(" ").slice(-2).join(" "));
      }
    },
  );
});

