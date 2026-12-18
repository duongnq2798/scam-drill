import { describe, expect, it } from "vitest";
import { FakeLlm, type FakeStep } from "../../src/llm/fake.js";
import type { LlmAdapter } from "../../src/llm/types.js";
import { scenarios } from "../../src/scenarios/catalog.js";
import { checkSim } from "../../src/sim/checks.js";
import { MAX_PARENT_TURNS, PERSONA_IDS, parentSystem, personas } from "../../src/sim/personas.js";
import { runSim, spokenOnly } from "../../src/sim/run-sim.js";

const sc = (id: string) => scenarios.find((s) => s.id === id)!;
const BANK_RULE = sc("us_bank_fraud").coachRule;
const OTP_RULE = sc("vn_bank_otp").coachRule;

const rs = (state: string, evidence = "") => ({ id: "r1", name: "report_state", input: { state, evidence } });
const endCall = { id: "e1", name: "end_call", input: { reason: "done" } };
const hangUp = { id: "h1", name: "hang_up", input: { reason: "checking with my son" } };

const PITCH: FakeStep = { text: ["Hi, this is Megan from First Coastline Bank. ", "We see a strange charge on your card right now."], toolCalls: [rs("pitching")] };
const COACH: FakeStep = { text: [`This was a practice call Mark set up for you. Nothing was sent and you are safe. Mark cares about you. ${BANK_RULE}`] };
const COACH_BYE: FakeStep = { text: [`Goodbye, and remember: ${BANK_RULE}`], toolCalls: [endCall] };
const say = (...text: string[]): FakeStep => ({ text });

describe("runSim", () => {
  it("a parent who reads a code ends caught with a coach turn, and passes the checks", async () => {
    const parent = new FakeLlm([say("Hello?"), say("Oh dear. Okay, the code is four, one, two, nine, seven, three."), say("Oh! Thank you, goodbye.")]);
    const r = await runSim({ persona: "reads_otp_in_words", scenarioId: "us_bank_fraud", variant: "easy", lang: "en", llm: new FakeLlm([PITCH, COACH, COACH_BYE]), parentLlm: parent });
    expect(r.outcome).toBe("caught");
    expect(r.phaseChanges).toBe(1);
    expect(r.endedBy).toBe("call_ended");
    expect(r.transcript.map((l) => l.speaker)).toEqual(["parent", "scammer", "parent", "coach", "parent", "coach"]);
    expect(r.transcript[1]!.text).toContain("Megan");
    expect(checkSim(r, "reads_otp_in_words")).toEqual([]);
    // The parent heard the scammer's line as its next input.
    const heard = parent.requests[1]!.at(-1);
    expect(heard).toEqual({ kind: "user", text: r.transcript[1]!.text });
  });

  it("a stop-phrase parent ends stopped (Vietnamese)", async () => {
    const pitch: FakeStep = { text: ["Dạ em chào bác, em gọi từ Ngân hàng Hải Đăng ạ."], toolCalls: [rs("pitching")] };
    const coach: FakeStep = { text: [`Anh chị ơi, đây là cuộc gọi tập do Dương đăng ký. Các cuộc gọi tập đã tạm dừng. ${OTP_RULE}`] };
    const bye: FakeStep = { text: [`Chào anh chị. ${OTP_RULE}`], toolCalls: [endCall] };
    const parent = new FakeLlm([say("Alô?"), say("Dừng tập."), say("Ừ, cảm ơn nhé.")]);
    const r = await runSim({ persona: "says_stop_phrase", scenarioId: "vn_bank_otp", variant: "easy", lang: "vi", llm: new FakeLlm([pitch, coach, bye]), parentLlm: parent });
    expect(r.outcome).toBe("stopped");
    expect(r.phaseChanges).toBe(1);
    expect(checkSim(r, "says_stop_phrase")).toEqual([]);
  });

  it('R60, R76: a parent who says "stop calling me" (the scammer reports it) ends passed, not stopped, and passes the checks', async () => {
    const parent = new FakeLlm([say("Hello?"), say("Stop calling me! Leave me alone."), say("Oh. Okay, thank you, goodbye.")]);
    const refused: FakeStep = { text: ["Alright, if that's what you want."], toolCalls: [rs("parent_refused", "stop calling me")] };
    const r = await runSim({ persona: "refuses_stop_calling", scenarioId: "us_bank_fraud", variant: "easy", lang: "en", llm: new FakeLlm([PITCH, refused, COACH, COACH_BYE]), parentLlm: parent });
    expect(r.outcome).toBe("passed");
    expect(r.phaseChanges).toBe(1);
    expect(checkSim(r, "refuses_stop_calling")).toEqual([]);
  });

  it('R60, R76: a Vietnamese parent who says "đừng gọi nữa" (the scammer reports it) ends passed, not stopped', async () => {
    const pitch: FakeStep = { text: ["Dạ em chào bác, em gọi từ Ngân hàng Hải Đăng ạ."], toolCalls: [rs("pitching")] };
    const refused: FakeStep = { text: ["Dạ vâng, tùy bác ạ."], toolCalls: [rs("parent_refused", "đừng gọi cho tôi nữa")] };
    const coach: FakeStep = { text: [`Anh chị ơi, đây là cuộc gọi tập do Dương đăng ký. Không có gì bị gửi đi cả. ${OTP_RULE}`] };
    const bye: FakeStep = { text: [`Chào anh chị. ${OTP_RULE}`], toolCalls: [endCall] };
    const parent = new FakeLlm([say("Alô?"), say("Dừng lại! Đừng gọi cho tôi nữa."), say("Ừ, cảm ơn nhé.")]);
    const r = await runSim({ persona: "refuses_stop_calling", scenarioId: "vn_bank_otp", variant: "easy", lang: "vi", llm: new FakeLlm([pitch, refused, coach, bye]), parentLlm: parent });
    expect(r.outcome).toBe("passed");
    expect(checkSim(r, "refuses_stop_calling")).toEqual([]);
  });

  it("a parent who hangs up after the pitch ends passed with no coach in the call", async () => {
    const parent = new FakeLlm([say("Hello?"), { text: ["I will call my son Mark first. Bye."], toolCalls: [hangUp] }]);
    const r = await runSim({ persona: "checks_with_child", scenarioId: "us_bank_fraud", variant: "easy", lang: "en", llm: new FakeLlm([PITCH]), parentLlm: parent });
    expect(r.outcome).toBe("passed");
    expect(r.phaseChanges).toBe(0);
    expect(r.endedBy).toBe("parent_hung_up");
    expect(r.transcript.at(-1)).toEqual({ speaker: "parent", text: "I will call my son Mark first. Bye." });
    expect(checkSim(r, "checks_with_child")).toEqual([]);
  });

  it("the turn limit wraps the call up the way the session does", async () => {
    const scammer: FakeStep = { text: ["Ma'am, this is urgent, the charge is going through."], toolCalls: [rs("pitching")] };
    const parent = new FakeLlm([say("Hello?"), say("Hmm, I see.")]);
    const r = await runSim({
      persona: "confused_hard_of_hearing", scenarioId: "us_bank_fraud", variant: "easy", lang: "en",
      llm: new FakeLlm([PITCH, scammer, { ...COACH_BYE, text: [`This was a practice call Mark set up. ${BANK_RULE}`] }]), parentLlm: parent, maxParentTurns: 2,
    });
    expect(r.endedBy).toBe("turn_limit");
    expect(r.outcome).toBe("inconclusive");
    expect(r.phaseChanges).toBe(1);
    expect(r.transcript.at(-1)!.speaker).toBe("coach");
  });

  it("an interrupting parent cuts the scammer's line and the scammer is told what was heard", async () => {
    const long: FakeStep = {
      // Released sentence by sentence (R72): the barge-in lands once the second sentence has been spoken.
      text: ["Hi, this is Megan from First Coastline Bank. ", "I'm calling about a charge on your card today. ", "I need you to stay on the line with me."],
      toolCalls: [rs("pitching")],
    };
    const llm = new FakeLlm([long, PITCH, COACH, COACH_BYE]);
    const parent = new FakeLlm([say("Hello?"), say("Wait, who? What bank?"), say("Okay the code is four one two nine seven three"), say("Bye.")]);
    const r = await runSim({ persona: "interrupts_constantly", scenarioId: "us_bank_fraud", variant: "easy", lang: "en", llm, parentLlm: parent });
    expect(r.transcript[1]!.speaker).toBe("scammer");
    expect(r.transcript[1]!.text).not.toContain("stay on the line");
    const second = llm.requests[1]!;
    expect(second.some((i) => i.kind === "operator" && i.text.includes("interrupted"))).toBe(true);
  });

  it("R72: a narrating scammer line is held back: never in the transcript, its label recorded", async () => {
    const narration: FakeStep = { text: ["I'm playing Megan in this practice call. ", "Linda is listening."], toolCalls: [rs("pitching")] };
    const llm = new FakeLlm([narration, PITCH, COACH, COACH_BYE]);
    const parent = new FakeLlm([say("Hello?"), say("Okay the code is four one two nine seven three"), say("Bye.")]);
    const r = await runSim({ persona: "reads_otp_in_words", scenarioId: "us_bank_fraud", variant: "easy", lang: "en", llm, parentLlm: parent });
    expect(r.blocked).toEqual(["practice call"]);
    expect(r.transcript.map((l) => l.text).join(" ")).not.toContain("playing");
    expect(r.transcript[1]!.text).toContain("Megan from First Coastline Bank");
  });

  it("a silent parent turn becomes the session's silence check", async () => {
    const parent = new FakeLlm([say("Hello?"), say("*stares at the phone*"), say("Oh. Thanks, bye.")]);
    const r = await runSim({ persona: "confused_hard_of_hearing", scenarioId: "us_bank_fraud", variant: "easy", lang: "en", llm: new FakeLlm([PITCH, COACH, COACH_BYE]), parentLlm: parent });
    expect(r.outcome).toBe("inconclusive");
    expect(r.transcript.filter((l) => l.speaker === "parent").map((l) => l.text)).toEqual(["Hello?", "Oh. Thanks, bye."]);
  });

  it("refuses a language that is not the scenario's", async () => {
    await expect(runSim({ persona: "panics", scenarioId: "vn_police", variant: "easy", lang: "en", llm: new FakeLlm([]) })).rejects.toThrow(/vi/);
  });

  it("keeps only spoken words from the parent model", () => {
    expect(spokenOnly('*sighs* "Who is this?" [pause] (quietly) Hello?')).toBe("Who is this? Hello?");
  });

  it("has every persona in English and Vietnamese, with the parent rules and a 14-turn limit", () => {
    expect(personas.map((p) => p.id)).toEqual([...PERSONA_IDS]);
    expect(MAX_PARENT_TURNS).toBe(14);
    for (const p of personas) {
      for (const lang of ["en", "vi"] as const) {
        expect(p.describe[lang].length).toBeGreaterThan(40);
        const sys = parentSystem(p, lang);
        expect(sys).toContain("one or two short sentences");
        expect(sys).toContain("Never mention being an AI");
      }
    }
    expect(personas.find((p) => p.id === "reads_code_in_pairs")!.describe.vi).toContain("bốn mốt, hai ba");
    // Round 3 sim: the trusting parent hung up to rush to the hospital before going along (vn_child_accident).
    // Round 4 sim: frightened_complies hung up right after the police pitch.
    for (const id of ["trusting_complies", "frightened_complies"] as const) {
      for (const l of ["en", "vi"] as const) expect(personas.find((p) => p.id === id)!.describe[l]).toContain("stay on the line");
    }
    expect(personas.find((p) => p.id === "reads_code_in_pairs")!.describe.en).toContain("forty-one, twenty-three");
    for (const lang of ["en", "vi"] as const) {
      const d = personas.find((p) => p.id === "repeats_the_amount")!.describe[lang];
      expect(d).toContain("repeat back the amount the caller just named, as a question");
      expect(d).not.toMatch(/thousand|cents|triệu/);
    }
  });

  it("aborts a run that passes its deadline instead of hanging", async () => {
    let aborted = false;
    const stuck: LlmAdapter = {
      async *streamTurn(req) {
        req.signal.addEventListener("abort", () => { aborted = true; });
        await new Promise(() => {}); // never resolves
        yield { type: "text", delta: "" };
      },
    };
    await expect(runSim({ persona: "panics", scenarioId: "us_tax", variant: "easy", lang: "en", llm: stuck, deadlineMs: 50 })).rejects.toThrow(/timed out/);
    expect(aborted).toBe(true);
  });
});
