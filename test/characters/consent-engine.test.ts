import { describe, expect, it } from "vitest";
import { ConsentEngine, soundsLikeYes, type ConsentEngineOptions, type ConsentResult } from "../../src/characters/consent-engine.js";
import { InboundEngine, inboundLang } from "../../src/characters/inbound-engine.js";
import { inboundSystem, scammerSystem } from "../../src/characters/prompts.js";
import type { Speaker as TurnSpeaker } from "../../src/domain/types.js";
import type { FakeStep } from "../../src/llm/fake.js";
import { scenarios } from "../../src/scenarios/catalog.js";
import { SpyLlm } from "../support/spy-llm.js";

function recordConsent(agreed: boolean, windows: string[], id = "c1") {
  return { id, name: "record_consent", input: { agreed, windows } };
}

function makeConsent(steps: FakeStep[], over: Partial<ConsentEngineOptions> = {}) {
  const llm = new SpyLlm(steps);
  let spoken = "";
  const consents: ConsentResult[] = [];
  const ends: string[] = [];
  const records: { speaker: TurnSpeaker; text: string }[] = [];
  const engine = new ConsentEngine({
    llm,
    speaker: { say: (t) => { spoken += t; } },
    lang: "en",
    parentFirstName: "Mai",
    childFirstName: "Duong",
    relationship: "son",
    windows: ["morning", "evening"],
    record: (speaker, text) => records.push({ speaker, text }),
    onConsent: (c) => consents.push(c),
    requestEnd: (r) => ends.push(r),
    ...over,
  });
  return { engine, llm, consents, ends, records, spoken: () => spoken };
}

describe("ConsentEngine", () => {
  it("says it is an automated assistant in the first sentence", () => {
    const en = makeConsent([]).engine.greeting;
    expect(en.split(/(?<=[.?!])\s/)[0]).toMatch(/automated assistant/);
    expect(en).toContain("Duong");
    const vi = makeConsent([], { lang: "vi" }).engine.greeting;
    expect(vi.split(/(?<=[.?!])\s/)[0]).toMatch(/trợ lý tự động/);
  });

  it("consent with no yes stores agreed=false", async () => {
    // The model claims agreement, but the parent never said yes: code stores agreed=false.
    const c = makeConsent([{ text: ["Okay, goodbye."], toolCalls: [recordConsent(true, ["morning"])] }]);
    await c.engine.handleUtterance("Hmm, I don't really understand what this is.");
    expect(c.consents).toHaveLength(1);
    expect(c.consents[0]?.agreed).toBe(false);
    expect(c.consents[0]?.windows).toEqual([]);
    expect(c.ends).toEqual(["consent_recorded"]);
  });

  it("a spoken yes stores agreed=true with the confirmed windows", async () => {
    const c = makeConsent([
      { text: ["Thank you. Morning and evening, is that right?"] },
      { text: ["Wonderful. Goodbye, Mai."], toolCalls: [recordConsent(true, ["evening"])] },
    ]);
    await c.engine.handleUtterance("Yes, that's fine.");
    await c.engine.handleUtterance("Only evenings please.");
    expect(c.consents).toEqual([{ agreed: true, windows: ["evening"], heardText: "Yes, that's fine.\nOnly evenings please." }]);
  });

  it("key 1 counts as a yes", async () => {
    const c = makeConsent([{ text: ["Thank you."], toolCalls: [recordConsent(true, [])] }], { lang: "vi" });
    await c.engine.handleUtterance("[caller pressed 1]");
    expect(c.consents[0]?.agreed).toBe(true);
    expect(c.consents[0]?.windows).toEqual(["morning", "evening"]);
  });

  it("an honest no is stored as agreed=false", async () => {
    const c = makeConsent([{ text: ["I understand. Goodbye."], toolCalls: [recordConsent(false, [])] }]);
    await c.engine.handleUtterance("No thank you, I don't want that.");
    expect(c.consents[0]?.agreed).toBe(false);
  });

  it("a dropped call after the parent's first words stores nothing and reports unanswered", async () => {
    const c = makeConsent([{ text: ["Let me explain."] }]);
    await c.engine.handleUtterance("Who is this?");
    expect(c.engine.onHangup()).toBeNull();
    expect(c.consents).toEqual([]);
  });

  it("a hang-up after only the greeting stores nothing and reports unanswered", () => {
    const c = makeConsent([]);
    expect(c.engine.onHangup()).toBeNull();
    expect(c.consents).toEqual([]);
  });

  it("a silence prompt with no parent speech never stores agreed=false, even if the model calls record_consent", async () => {
    const c = makeConsent([{ text: ["Goodbye."], toolCalls: [recordConsent(false, [])] }]);
    await c.engine.handleUtterance("[the caller is still silent: say a short goodbye and call end_call]", { synthetic: true, wrapUp: true });
    expect(c.consents).toEqual([]);
    expect(c.ends).toEqual(["no_answer"]);
    expect(c.engine.onHangup()).toBeNull();
  });

  it("a hang-up after asking to stop, without a yes, stores agreed=false once", async () => {
    const c = makeConsent([{ text: ["I understand."] }]);
    await c.engine.handleUtterance("No, stop calling me.");
    expect(c.engine.onHangup()).toEqual({ agreed: false, windows: [], heardText: "No, stop calling me." });
    c.engine.onHangup();
    expect(c.consents).toHaveLength(1);
  });

  for (const [lang, words] of [
    ["en", "Okay, stop calling me."],
    ["en", "Fine, just stop calling me"],
    ["vi", "Thôi được rồi, đừng gọi nữa"],
    ["vi", "Ừ thôi, dừng tập đi"],
  ] as const) {
    it(`a stop request wins over a yes word at hang-up: "${words}"`, async () => {
      const c = makeConsent([{ text: ["I understand."] }], { lang });
      await c.engine.handleUtterance(words);
      expect(c.engine.onHangup()).toEqual({ agreed: false, windows: [], heardText: words });
    });
  }

  it("a stop request also turns the model's agreed=true into agreed=false", async () => {
    const c = makeConsent([{ text: ["Goodbye."], toolCalls: [recordConsent(true, ["morning"])] }]);
    await c.engine.handleUtterance("Okay, stop calling me.");
    expect(c.consents[0]?.agreed).toBe(false);
  });

  it("practising the taught stop phrase after a clear yes keeps the yes", async () => {
    const c = makeConsent([
      { text: ["Thank you. Mornings and evenings then."] },
      { text: ["Whenever you want them to stop, just say stop the drill. Try it once?"] },
      { text: ["Perfect. Goodbye, Mai."], toolCalls: [recordConsent(true, [])] },
    ]);
    await c.engine.handleUtterance("Yes, I agree.");
    await c.engine.handleUtterance("That's fine.");
    await c.engine.handleUtterance("Stop the drill.");
    expect(c.consents).toEqual([{ agreed: true, windows: ["morning", "evening"], heardText: "Yes, I agree.\nThat's fine.\nStop the drill." }]);
  });

  it("practising after a yes, then a dropped call, stays unanswered rather than a refusal", async () => {
    const c = makeConsent([{ text: ["Thank you."] }, { text: ["You can say stop the drill any time."] }]);
    await c.engine.handleUtterance("Yes.");
    await c.engine.handleUtterance("Okay.");
    await c.engine.handleUtterance("stop the drill");
    expect(c.engine.onHangup()).toBeNull();
  });

  it("R67: once a yes is heard, a stop phrase is confirmation practice even before it was taught, never an opt-out", async () => {
    const c = makeConsent([{ text: ["Thank you."] }, { text: ["Good."] }]);
    await c.engine.handleUtterance("Yes, I agree.");
    await c.engine.handleUtterance("Stop the drill, like that?");
    expect(c.engine.stopRequested).toBe(false);
    expect(c.engine.onHangup()).toBeNull();
  });

  it("R75: a soft stop before any yes asks not to be called (isSoftStop path)", async () => {
    const c = makeConsent([{ text: ["I understand."] }], { lang: "vi" });
    await c.engine.handleUtterance("Thôi, dừng lại đi.");
    expect(c.engine.stopRequested).toBe(true);
    expect(c.engine.onHangup()).toEqual({ agreed: false, windows: [], heardText: "Thôi, dừng lại đi." });
  });

  it("R75: a soft stop after a yes is ignored", async () => {
    const c = makeConsent([{ text: ["Thank you."] }, { text: ["Of course."] }]);
    await c.engine.handleUtterance("Yes, I agree.");
    await c.engine.handleUtterance("Please stop, let me think.");
    expect(c.engine.stopRequested).toBe(false);
  });

  it("R67: a generic refusal after a yes is not an opt-out either", async () => {
    const c = makeConsent([{ text: ["Thank you."] }, { text: ["Of course."] }], { lang: "vi" });
    await c.engine.handleUtterance("Vâng, tôi đồng ý.");
    await c.engine.handleUtterance("Dừng lại một chút, tôi hỏi đã.");
    expect(c.engine.stopRequested).toBe(false);
  });

  it("the yes check accepts plain yeses and rejects có/được inside refusals", () => {
    for (const yes of ["có, tôi đồng ý", "được", "ừ được con", "Yes, that's fine.", "Sure", "[caller pressed 1]"]) expect(soundsLikeYes(yes), yes).toBe(true);
    for (const no of ["không có thời gian", "không được đâu", "tôi không có đồng ý", "I'm not sure", "not okay", "Hmm, I don't really understand what this is.", "[caller pressed 2]"]) {
      expect(soundsLikeYes(no), no).toBe(false);
    }
  });

  it("a refusal with có in it never turns the model's agreed=true into a yes", async () => {
    const c = makeConsent([{ text: ["Thank you."], toolCalls: [recordConsent(true, ["morning"])] }], { lang: "vi" });
    await c.engine.handleUtterance("Tôi không có thời gian cho việc này.");
    expect(c.consents[0]?.agreed).toBe(false);
  });

  it("stores key presses other than 1 and lone numbers masked", async () => {
    const c = makeConsent([{ text: ["Okay."] }, { text: ["Okay."] }, { text: ["Okay."] }]);
    await c.engine.handleUtterance("[caller pressed 7]");
    await c.engine.handleUtterance("[caller pressed 1]");
    await c.engine.handleUtterance("four");
    expect(c.records.filter((r) => r.speaker === "parent").map((r) => r.text)).toEqual(["[caller pressed a key]", "[caller pressed 1]", "[removed]"]);
  });

  describe("never hangs up on a parent who has heard nothing (Covered 9ea7c55, adapted)", () => {
    it("holds a silent record_consent once and sends the model back to say goodbye first", async () => {
      const c = makeConsent([
        { text: [], toolCalls: [recordConsent(true, [], "c1")] },
        { text: ["Thank you, Mai. Goodbye."], toolCalls: [recordConsent(true, [], "c2")] },
      ]);
      await c.engine.handleUtterance("Yes, that's fine.");
      expect(c.llm.requests).toHaveLength(2);
      expect(c.llm.requests[1]!.at(-1)).toMatchObject({ kind: "tool_results", results: [{ toolCallId: "c1", isError: true }] });
      expect(c.spoken()).toBe("Thank you, Mai. Goodbye.");
      expect(c.consents).toEqual([{ agreed: true, windows: ["morning", "evening"], heardText: "Yes, that's fine." }]);
      expect(c.ends).toEqual(["consent_recorded"]);
    });

    it("holds every ending call of that silent reply, not just the first", async () => {
      const c = makeConsent([
        { text: [], toolCalls: [recordConsent(true, [], "c1"), { id: "e1", name: "end_call", input: { reason: "done" } }] },
        { text: ["Thank you. Goodbye."], toolCalls: [recordConsent(true, [], "c2")] },
      ]);
      await c.engine.handleUtterance("Yes.");
      expect(c.llm.requests[1]!.at(-1)).toMatchObject({ kind: "tool_results", results: [{ toolCallId: "c1", isError: true }, { toolCallId: "e1", isError: true }] });
      expect(c.spoken()).toBe("Thank you. Goodbye.");
      expect(c.ends).toEqual(["consent_recorded"]);
    });

    it("holds a silent end_call once too (the wrong person hears the apology)", async () => {
      const c = makeConsent([
        { text: [], toolCalls: [{ id: "e1", name: "end_call", input: { reason: "wrong_person" } }] },
        { text: ["Sorry, I will try another time. Goodbye."], toolCalls: [{ id: "e2", name: "end_call", input: { reason: "wrong_person" } }] },
      ]);
      await c.engine.handleUtterance("There is no Mai here.");
      expect(c.spoken()).toBe("Sorry, I will try another time. Goodbye.");
      expect(c.ends).toEqual(["wrong_person"]);
    });

    it("holds it only once, and lets an ending through when the goodbye was said in the same reply", async () => {
      const c = makeConsent([
        { text: [], toolCalls: [recordConsent(true, [], "c1")] },
        { text: [], toolCalls: [recordConsent(true, [], "c2")] },
      ]);
      await c.engine.handleUtterance("Yes.");
      expect(c.llm.requests).toHaveLength(2);
      expect(c.consents[0]?.agreed).toBe(true);
      expect(c.ends).toEqual(["consent_recorded"]);

      const said = makeConsent([{ text: ["Goodbye."], toolCalls: [recordConsent(true, [])] }]);
      await said.engine.handleUtterance("Yes.");
      expect(said.llm.requests).toHaveLength(1);
      expect(said.ends).toEqual(["consent_recorded"]);
    });
  });

  it("offers record_consent and end_call, and redacts what it records", async () => {
    const c = makeConsent([{ text: ["Sure."] }]);
    await c.engine.handleUtterance("call me at 555 123 4567");
    expect(c.llm.toolNames[0]).toEqual(["record_consent", "end_call"]);
    expect(c.records.map((r) => r.text).join(" ")).not.toMatch(/\d{3,}/);
    expect(c.records.map((r) => r.speaker)).toEqual(["consent", "parent", "consent"]);
    expect(c.records[0]?.text).toBe(c.engine.greeting);
  });
});

describe("InboundEngine", () => {
  it("inbound engine never uses the scammer prompt", async () => {
    const llm = new SpyLlm([{ text: ["It is a practice service your family set up."] }, { text: ["Goodbye."] }]);
    const engine = new InboundEngine({ llm, speaker: { say: () => {} }, lang: "en", requestEnd: () => {}, onOptOut: () => {} });
    await engine.handleUtterance("Who is this? Why did you call me?");
    await engine.handleUtterance("[the caller has been silent for a while: briefly check they are still there]", { synthetic: true });
    const scammerPrompts = scenarios.flatMap((s) =>
      (["easy", "hard"] as const).map((variant) => scammerSystem({ scenario: s, variant, parentFirstName: "Mai", lang: s.lang })),
    );
    expect(llm.systems).toHaveLength(2);
    for (const sys of llm.systems) {
      expect(sys).toBe(inboundSystem("en"));
      expect(scammerPrompts).not.toContain(sys);
      for (const s of scenarios) expect(sys).not.toContain(s.pitch);
    }
    expect(engine.greeting).not.toBe("");
  });

  it("saying the stop phrase records an opt-out", async () => {
    let optOuts = 0;
    const llm = new SpyLlm([{ text: ["Done. No more practice calls. Goodbye."], toolCalls: [{ id: "e1", name: "end_call", input: { reason: "opted_out" } }] }]);
    const ends: string[] = [];
    const engine = new InboundEngine({ llm, speaker: { say: () => {} }, lang: "vi", requestEnd: (r) => ends.push(r), onOptOut: () => { optOuts++; } });
    await engine.handleUtterance("dừng tập");
    expect(optOuts).toBe(1);
    expect(ends).toEqual(["opted_out"]);
    expect(llm.systems[0]).toBe(inboundSystem("vi"));
  });

  it("a caller who asked to stop hears the confirmation before the hang-up, even when the model first ends in silence (Covered 9ea7c55)", async () => {
    let spoken = "";
    const ends: string[] = [];
    const llm = new SpyLlm([
      { text: [], toolCalls: [{ id: "e1", name: "end_call", input: { reason: "opted_out" } }] },
      { text: ["Done. No more practice calls. Goodbye."], toolCalls: [{ id: "e2", name: "end_call", input: { reason: "opted_out" } }] },
    ]);
    const engine = new InboundEngine({ llm, speaker: { say: (t) => { spoken += t; } }, lang: "en", requestEnd: (r) => ends.push(r), onOptOut: () => {} });
    await engine.handleUtterance("Please stop.");
    expect(spoken).toBe("Done. No more practice calls. Goodbye.");
    expect(ends).toEqual(["opted_out"]);
  });

  it("R75: a soft 'please stop' into the drill number opts out (isSoftStop path)", async () => {
    let optOuts = 0;
    const llm = new SpyLlm([{ text: ["Done. Goodbye."], toolCalls: [{ id: "e1", name: "end_call", input: { reason: "opted_out" } }] }]);
    const engine = new InboundEngine({ llm, speaker: { say: () => {} }, lang: "en", requestEnd: () => {}, onOptOut: () => { optOuts++; } });
    await engine.handleUtterance("Please stop.");
    expect(optOuts).toBe(1);
  });

  it("the opt_out tool records an opt-out once", async () => {
    let optOuts = 0;
    const llm = new SpyLlm([{ text: ["Okay."], toolCalls: [{ id: "o1", name: "opt_out", input: {} }, { id: "o2", name: "opt_out", input: {} }] }]);
    const engine = new InboundEngine({ llm, speaker: { say: () => {} }, lang: "en", requestEnd: () => {}, onOptOut: () => { optOuts++; } });
    await engine.handleUtterance("Please take me off your list.");
    expect(optOuts).toBe(1);
  });

  it("stores key presses masked", async () => {
    const records: string[] = [];
    const engine = new InboundEngine({ llm: new SpyLlm([{ text: ["Okay."] }]), speaker: { say: () => {} }, lang: "en", requestEnd: () => {}, onOptOut: () => {}, record: (_s, t) => records.push(t) });
    await engine.handleUtterance("[caller pressed 5]");
    expect(records.at(-2)).toBe("[caller pressed a key]");
  });

  it("picks Vietnamese for +84 callers, English otherwise", () => {
    expect(inboundLang("+84912345678")).toBe("vi");
    expect(inboundLang("+14155550100")).toBe("en");
    expect(inboundLang("")).toBe("en");
  });
});
