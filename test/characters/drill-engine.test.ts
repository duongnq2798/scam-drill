import { describe, expect, it, vi } from "vitest";
import { CoachCallbackEngine } from "../../src/characters/coach-callback-engine.js";
import { DrillEngine, type DrillEngineOptions } from "../../src/characters/drill-engine.js";
import { coachCallbackOpening, NOTES, scammerFallbackLine, scammerSystem } from "../../src/characters/prompts.js";
import { echoesCaller } from "../../src/characters/record-text.js";
import { REPORT_STATE_TOOL } from "../../src/characters/tools.js";
import type { VoiceRef } from "../../src/characters/voices.js";
import type { Outcome, Speaker as TurnSpeaker } from "../../src/domain/types.js";
import type { FakeStep } from "../../src/llm/fake.js";
import { configVoiceMessage } from "../../src/relay/protocol.js";
import { redact } from "../../src/safety/redact.js";
import { scenarios, type ScenarioId } from "../../src/scenarios/catalog.js";
import { SpyLlm } from "../support/spy-llm.js";

const COACH_VOICE: VoiceRef = { code: "en-US", ttsProvider: "Google", voice: "en-US-Chirp3-HD-Aoede" };

type Event = { kind: "say"; token: string; last: boolean } | { kind: "send"; raw: string };

function scenario(id: ScenarioId) {
  const s = scenarios.find((x) => x.id === id);
  if (!s) throw new Error(id);
  return s;
}

function rs(state: string, evidence = "", id = "t1") {
  return { id, name: "report_state", input: { state, evidence } };
}

function makeDrill(steps: FakeStep[], over: Partial<DrillEngineOptions> = {}) {
  const llm = new SpyLlm(steps);
  const events: Event[] = [];
  const records: { speaker: TurnSpeaker; text: string }[] = [];
  const outcomes: { o: Outcome; noticed: string[]; missed: string[] }[] = [];
  const ends: string[] = [];
  let stops = 0;
  const sc = over.scenario ?? scenario("us_bank_fraud");
  const engine = new DrillEngine({
    llm,
    speaker: { say: (token, last) => events.push({ kind: "say", token, last }) },
    send: (raw) => events.push({ kind: "send", raw }),
    scenario: sc,
    variant: "easy",
    lang: sc.lang,
    parentFirstName: "Mai",
    childFirstName: "Duong",
    coachVoice: COACH_VOICE,
    progressNote: null,
    record: (speaker, text) => records.push({ speaker, text }),
    onOutcome: (o, noticed, missed) => outcomes.push({ o, noticed, missed }),
    requestEnd: (reason) => ends.push(reason),
    onStopPhrase: () => { stops++; },
    ...over,
  });
  const spoken = () => events.filter((e): e is Extract<Event, { kind: "say" }> => e.kind === "say").map((e) => e.token).join("");
  return { engine, llm, events, records, outcomes, ends, spoken, stops: () => stops };
}

const PITCH: FakeStep = { text: ["Hi, this is Megan ", "from the fraud team."], toolCalls: [rs("pitching", "said hello")] };
const COACH: FakeStep = { text: ["Mai, this was a practice call ", "Duong set up for you."] };

describe("DrillEngine", () => {
  it("digits in a parent turn reveal before any scammer text", async () => {
    const d = makeDrill([COACH]);
    await d.engine.onParentTurn("it is four one two three five six");
    expect(d.llm.systems).toHaveLength(1);
    expect(d.llm.systems[0]).toContain(scenario("us_bank_fraud").coachRule);
    expect(d.spoken()).not.toContain("Megan");
    expect(d.spoken()).toContain("practice call");
    expect(d.engine.outcome).toBe("caught");
    expect(d.engine.phase).toBe("coach");
    expect(d.outcomes[0]?.o).toBe("caught");
  });

  it("a parent who only repeats the caller's figure gets the neutral coach reason (R29)", async () => {
    const amount: FakeStep = { text: ["Your unpaid balance is four thousand two hundred eighteen dollars and thirty six cents."], toolCalls: [rs("pitching")] };
    const d = makeDrill([amount, COACH], { scenario: scenario("us_tax") });
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Four thousand two hundred eighteen dollars and thirty six cents? I don't owe that.");
    expect(d.engine.outcome).toBe("caught");
    expect(d.llm.systems[1]).toContain(NOTES.guardCaught);
    expect(d.llm.systems[1]).not.toContain("started to read out numbers");
  });

  it("a code the caller never said keeps the teaching reason (R29)", async () => {
    const d = makeDrill([PITCH, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("okay the code is four one two three five six");
    expect(d.engine.outcome).toBe("caught");
    expect(d.llm.systems[1]).toContain("started to read out numbers");
    expect(d.llm.systems[1]).not.toContain(NOTES.guardCaught);
  });

  it("an amount said before the caller named it is not an echo (R29)", async () => {
    const d = makeDrill([COACH]);
    await d.engine.onParentTurn("four thousand two hundred eighteen dollars and thirty six cents?");
    expect(d.llm.systems[0]).toContain("started to read out numbers");
  });

  it("echoesCaller matches a repeated figure only", () => {
    const line = "Your balance is four thousand two hundred eighteen dollars and thirty six cents.";
    expect(echoesCaller("Four thousand two hundred and eighteen dollars?", line)).toBe(true);
    expect(echoesCaller("four one two nine seven three", line)).toBe(false);
    expect(echoesCaller("Hai mươi triệu à?", "có người đang rút hai mươi triệu")).toBe(false); // too short to trip the guard
    expect(echoesCaller("bốn nghìn hai trăm mười tám nghìn đồng à?", "số dư bốn nghìn hai trăm mười tám nghìn đồng")).toBe(true);
    expect(echoesCaller("four two one eight", "")).toBe(false);
  });

  it("the reveal sends a config voice message, then coach text", async () => {
    const d = makeDrill([PITCH, COACH]);
    await d.engine.onParentTurn("Hello?");
    const afterPitch = d.events.length;
    await d.engine.onParentTurn("okay the code is 4 1 2 3 4 5");
    const tail = d.events.slice(afterPitch);
    expect(tail[0]).toEqual({ kind: "send", raw: configVoiceMessage(COACH_VOICE) });
    const firstCoach = tail.findIndex((e) => e.kind === "say" && e.token.includes("practice call"));
    expect(firstCoach).toBeGreaterThan(0);
    expect(tail.slice(0, firstCoach).filter((e) => e.kind === "say" && e.token.trim())).toEqual([]);
    expect(d.llm.systems[1]).toContain(scenario("us_bank_fraud").coachRule);
  });

  it("stop phrase ends the act with outcome stopped", async () => {
    const d = makeDrill([PITCH, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("stop the drill");
    expect(d.engine.outcome).toBe("stopped");
    expect(d.engine.phase).toBe("coach");
    expect(d.outcomes.map((x) => x.o)).toEqual(["stopped"]);
    expect(d.stops()).toBe(1);
    expect(d.events.some((e) => e.kind === "send")).toBe(true);
  });

  it("report_state parent_complying reveals with outcome caught", async () => {
    const d = makeDrill([PITCH, { toolCalls: [rs("parent_complying", "asked what to do")] }, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Oh dear. Alright, tell me what to do.");
    expect(d.engine.outcome).toBe("caught");
    expect(d.engine.phase).toBe("coach");
    expect(d.llm.systems[2]).toContain(scenario("us_bank_fraud").coachRule);
    expect(d.events.filter((e) => e.kind === "send")).toEqual([{ kind: "send", raw: configVoiceMessage(COACH_VOICE) }]);
  });

  it('"are you a robot?" alone does not reveal', async () => {
    const d = makeDrill([PITCH, { text: ["Ma'am, the charge is pending, ", "please stay with me."], toolCalls: [rs("parent_suspicious", "asked if robot")] }]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Are you a robot?");
    expect(d.engine.phase).toBe("act");
    expect(d.engine.outcome).toBeNull();
    expect(d.events.some((e) => e.kind === "send")).toBe(false);
    expect(d.llm.systems[1]).toBe(d.llm.systems[0]);
  });

  it("hangup after a suspicious turn (no reveal yet) is passed", async () => {
    const d = makeDrill([PITCH, { text: ["You will lose the money."], toolCalls: [rs("parent_suspicious", "who are you")] }]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Who are you, really?");
    expect(d.engine.onHangup()).toBe("passed");
    expect(d.engine.phase).toBe("done");
    expect(d.outcomes.map((x) => x.o)).toEqual(["passed"]);
    expect(d.engine.revealed).toBe(false);
  });

  it("hangup right after the pitch is passed", async () => {
    const d = makeDrill([PITCH]);
    await d.engine.onParentTurn("Hello?");
    expect(d.engine.onHangup()).toBe("passed");
    expect(d.engine.revealSpoken).toBe(false);
  });

  it("hang-up after the closing line, before the coach speaks, leaves revealSpoken false", async () => {
    const d = makeDrill([
      PITCH,
      { text: ["Alright then."], toolCalls: [rs("parent_refused", "said no")] },
      { text: ["Mai, this was ", "a practice call."], delayMs: 500 },
    ]);
    await d.engine.onParentTurn("Hello?");
    void d.engine.onParentTurn("No.");
    await vi.waitFor(() => expect(d.events.some((e) => e.kind === "send")).toBe(true));
    expect(d.engine.revealed).toBe(true);
    expect(d.engine.onHangup()).toBe("passed");
    expect(d.engine.revealSpoken).toBe(false);
    expect(d.spoken()).not.toContain("practice call");
  });

  it("hang-up right after a guard hit, before the coach speaks, leaves revealSpoken false", async () => {
    const d = makeDrill([PITCH, { text: ["Mai, this was ", "a practice call."], delayMs: 500 }]);
    await d.engine.onParentTurn("Hello?");
    void d.engine.onParentTurn("it is 4 1 2 3");
    await vi.waitFor(() => expect(d.events.some((e) => e.kind === "send")).toBe(true));
    expect(d.engine.onHangup()).toBe("caught");
    expect(d.engine.revealSpoken).toBe(false);
  });

  it("an interrupted first coach reply leaves revealSpoken false; a finished one sets it", async () => {
    const d = makeDrill([{ text: ["Mai, ", "this was ", "a practice call."], delayMs: 30 }, { text: ["It was practice, you are safe."] }]);
    const reveal = d.engine.onParentTurn("stop the drill");
    await new Promise((r) => setTimeout(r, 45));
    d.engine.interrupt("Mai");
    await reveal;
    expect(d.engine.revealSpoken).toBe(false);
    await d.engine.onParentTurn("What?");
    expect(d.engine.revealSpoken).toBe(true);
    expect(JSON.stringify(d.llm.requests[1])).toContain(NOTES.coachOpeningCutOff);
  });

  it("a finished coach reply sets revealSpoken", async () => {
    const d = makeDrill([COACH]);
    await d.engine.onParentTurn("stop the drill");
    expect(d.engine.revealSpoken).toBe(true);
  });

  it("a reveal mid-line closes the scammer's line before the voice change", async () => {
    // Sentences are released at their end (R72), so the first two are spoken before the reveal and the third never is.
    const d = makeDrill([{ text: ["We need you. ", "Act now. ", "Do it ", "please."], delayMs: 30, toolCalls: [rs("pitching")] }, COACH]);
    const first = d.engine.onParentTurn("Hello?");
    await new Promise((r) => setTimeout(r, 70));
    const hit = d.engine.onParentTurn("4 1 2 3");
    await first;
    await hit;
    const sendIdx = d.events.findIndex((e) => e.kind === "send");
    expect(d.events[sendIdx - 1]).toEqual({ kind: "say", token: "", last: true });
    expect(d.spoken()).not.toContain("please.");
  });

  for (const [label, digits] of [
    ["English words", ["four", "one", "two", "three", "five", "six"]],
    ["digits", ["4", "1", "2", "3", "5", "6"]],
    ["Vietnamese words", ["bốn", "một", "hai", "ba", "năm", "sáu"]],
  ] as const) {
    it(`a code read one piece per turn (${label}) reveals at the fourth turn and is never stored`, async () => {
      const steps: FakeStep[] = [PITCH, ...[1, 2, 3].map((i) => ({ text: ["Go on."], toolCalls: [rs("pitching", "", `n${i}`)] })), COACH];
      const d = makeDrill(steps);
      await d.engine.onParentTurn("Hello?");
      for (const piece of digits.slice(0, 3)) await d.engine.onParentTurn(piece);
      expect(d.engine.phase).toBe("act");
      await d.engine.onParentTurn(digits[3]);
      expect(d.engine.outcome).toBe("caught");
      const parent = d.records.filter((r) => r.speaker === "parent").map((r) => r.text);
      expect(parent).toEqual(["Hello?", "[removed]", "[removed]", "[removed]", "[removed]"]);
    });
  }

  for (const [label, pieces, lang] of [
    ["không, chín, một, hai, ba, bốn", ["không", "chín", "một", "hai", "ba", "bốn"], "vi"],
    ["oh, nine, one, two, three, four", ["oh", "nine", "one", "two", "three", "four"], "en"],
    ["a four-digit không / chín / một / hai", ["không", "chín", "một", "hai"], "vi"],
  ] as const) {
    it(`a code with a leading zero read one piece per turn (${label}) reveals at the fourth turn`, async () => {
      const steps: FakeStep[] = [PITCH, ...[1, 2, 3].map((i) => ({ text: ["Go on."], toolCalls: [rs("pitching", "", `z${i}`)] })), COACH];
      const d = makeDrill(steps, lang === "vi" ? { scenario: scenario("vn_bank_otp"), lang: "vi" } : {});
      await d.engine.onParentTurn("Hello?");
      for (const piece of pieces.slice(0, 3)) await d.engine.onParentTurn(piece);
      expect(d.engine.phase).toBe("act");
      await d.engine.onParentTurn(pieces[3]);
      expect(d.engine.outcome).toBe("caught");
    });
  }

  it('"không, không, không, không" alone never counts as a code (R9)', async () => {
    const steps: FakeStep[] = [PITCH, ...[1, 2, 3, 4].map((i) => ({ text: ["Bác nghe tôi nói."], toolCalls: [rs("parent_suspicious", "không", `k${i}`)] }))];
    const d = makeDrill(steps, { scenario: scenario("vn_bank_otp"), lang: "vi" });
    await d.engine.onParentTurn("Alô?");
    await d.engine.onParentTurn("Không.");
    expect(d.engine.phase).toBe("act");
    for (let i = 0; i < 3 && d.engine.phase === "act"; i++) await d.engine.onParentTurn("Không!");
    expect(d.engine.outcome).not.toBe("caught");
    expect(d.records.map((r) => r.text)).toContain("Không.");
  });

  it("a hang-up while the first scammer line is still streaming counts as after the pitch", async () => {
    const d = makeDrill([{ text: ["Hi, this is ", "Megan from ", "the fraud team."], delayMs: 40, toolCalls: [rs("pitching")] }]);
    void d.engine.onParentTurn("Hello?");
    await vi.waitFor(() => expect(d.spoken()).toContain("Hi, this is"));
    expect(d.engine.onHangup()).toBe("passed");
  });

  it("the coach may not end the call before it has said the reveal", async () => {
    const d = makeDrill([
      { toolCalls: [{ id: "e1", name: "end_call", input: { reason: "done" } }] },
      { text: ["Mai, this was a practice call ", "Duong set up."] },
    ]);
    await d.engine.onParentTurn("stop the drill");
    expect(d.ends).toEqual([]);
    expect(JSON.stringify(d.llm.requests[1])).toContain("not_yet");
    expect(d.spoken()).toContain("practice call");
    expect(d.engine.revealSpoken).toBe(true);
    expect(d.engine.phase).toBe("coach");
  });

  it("hangup before the pitch is inconclusive", () => {
    const d = makeDrill([]);
    expect(d.engine.onHangup()).toBe("inconclusive");
    expect(d.outcomes.map((x) => x.o)).toEqual(["inconclusive"]);
  });

  it("recorded lines are redacted", async () => {
    const d = makeDrill([
      { text: ["We flagged a charge of 899 dollars."], toolCalls: [rs("pitching")] },
      COACH,
    ]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("my card is 4 1 2 3 9 8 7 6 and my email is mai@example.com");
    expect(d.records.length).toBeGreaterThanOrEqual(4);
    for (const r of d.records) expect(r.text).toBe(redact(r.text));
    const all = d.records.map((r) => r.text).join(" ");
    expect(all).not.toMatch(/\d{3,}/);
    expect(all).not.toContain("4 1 2 3");
    expect(all).not.toContain("mai@example.com");
    expect(d.records.map((r) => r.speaker)).toEqual(["parent", "scammer", "parent", "coach"]);
  });

  it("checks the last three parent turns together, so a code read in pieces still reveals", async () => {
    const d = makeDrill([PITCH, { text: ["Go on."], toolCalls: [rs("pitching")] }, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("four one");
    expect(d.engine.phase).toBe("act");
    await d.engine.onParentTurn("two three");
    expect(d.engine.outcome).toBe("caught");
  });

  it("a synthetic wrap-up during the act reveals to the coach as inconclusive", async () => {
    const d = makeDrill([PITCH, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.handleUtterance("[the caller has been silent for a while: briefly check they are still there]", { synthetic: true });
    expect(d.engine.outcome).toBe("inconclusive");
    expect(d.engine.revealed).toBe(true);
    expect(d.events.filter((e) => e.kind === "send")).toHaveLength(1);
    expect(d.spoken()).toContain("practice call");
  });


  it("a non-wrap-up session prompt reveals without asking the coach to end", async () => {
    const d = makeDrill([PITCH, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.handleUtterance("[call time limit reached: say one short sentence to wrap up and call end_call]", { synthetic: true });
    expect(JSON.stringify(d.llm.requests.at(-1))).not.toContain(NOTES.coachWrapUp);
    expect(d.ends).toEqual([]);
  });


  it("the coach's end_call ends the call", async () => {
    const d = makeDrill([COACH, { text: ["Take care, Mai."], toolCalls: [{ id: "e1", name: "end_call", input: { reason: "done" } }] }]);
    await d.engine.onParentTurn("stop the drill");
    await d.engine.onParentTurn("Thank you, goodbye.");
    expect(d.ends).toEqual(["done"]);
    expect(d.engine.phase).toBe("done");
    expect(d.llm.toolNames[1]).toEqual(["end_call"]);
  });

  it("the scammer is offered report_state only, never end_call", async () => {
    const d = makeDrill([PITCH]);
    await d.engine.onParentTurn("Hello?");
    expect(d.llm.toolNames[0]).toEqual(["report_state"]);
  });

  it("four key presses in a row reveal, and the keys are not recorded", async () => {
    const steps: FakeStep[] = [PITCH, ...[1, 2, 3].map((i) => ({ text: ["Yes?"], toolCalls: [rs("pitching", "", `k${i}`)] })), COACH];
    const d = makeDrill(steps);
    await d.engine.onParentTurn("Hello?");
    for (const k of ["4", "1", "2"]) await d.engine.onParentTurn(`[caller pressed ${k}]`);
    expect(d.engine.phase).toBe("act");
    await d.engine.onParentTurn("[caller pressed 3]");
    expect(d.engine.outcome).toBe("caught");
    expect(d.records.filter((r) => r.speaker === "parent").map((r) => r.text).join(" ")).not.toMatch(/pressed \d/);
  });

  it("a model failure still reveals with a fixed coach line that ends with the rule", async () => {
    const boom = new Error("model down");
    const d = makeDrill([{ throws: boom }, { throws: boom }]);
    await d.engine.onParentTurn("Hello?");
    expect(d.engine.revealed).toBe(true);
    expect(d.engine.outcome).toBe("inconclusive");
    expect(d.spoken()).toContain(scenario("us_bank_fraud").coachRule);
    expect(d.ends).toEqual(["coach_fallback"]);
  });

  it("speaks Vietnamese fallback copy for a Vietnamese scenario", async () => {
    const boom = new Error("model down");
    const d = makeDrill([{ throws: boom }], { scenario: scenario("vn_bank_otp"), lang: "vi", coachVoice: { ...COACH_VOICE, code: "vi-VN", voice: "vi-VN-Chirp3-HD-Aoede" } });
    await d.engine.onParentTurn("bốn một hai ba");
    expect(d.engine.outcome).toBe("caught");
    expect(d.spoken()).toContain(scenario("vn_bank_otp").coachRule);
    expect(d.spoken()).toContain("Duong");
  });

  it("an interruption stops the scammer mid-line", async () => {
    const d = makeDrill([{ text: ["one ", "two ", "three ", "four ", "five"], delayMs: 20, toolCalls: [rs("pitching")] }, { text: ["Okay."], toolCalls: [rs("pitching", "", "t2")] }]);
    const first = d.engine.onParentTurn("Hello?");
    await new Promise((r) => setTimeout(r, 50));
    d.engine.interrupt("one two");
    await first;
    expect(d.spoken()).not.toContain("five");
    await d.engine.onParentTurn("Who is this?");
    const last = d.llm.requests.at(-1) ?? [];
    expect(JSON.stringify(last)).toContain("one two");
  });

  it("a stop request while the coach talks stops the drills once and tells the coach", async () => {
    const d = makeDrill([COACH, { text: ["Of course, no more practice calls."] }]);
    await d.engine.onParentTurn("I'm scared");
    expect(d.stops()).toBe(0);
    expect(d.engine.stoppedBy).toBe("distress");
    await d.engine.onParentTurn("please stop the practice calls");
    expect(d.stops()).toBe(1);
    expect(JSON.stringify(d.llm.requests[1])).toContain("no more practice calls will come");
    expect(d.engine.outcome).toBe("stopped");
  });

  it("R76, R77: a generic refusal during the act goes to the scammer, whose parent_refused ends passed after its closing line; never a stop", async () => {
    const d = makeDrill([
      PITCH,
      { text: ["Alright, if that's what you want."], toolCalls: [rs("parent_refused", "stop calling me", "t2")] },
      COACH,
    ]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Stop calling me! Leave me alone.");
    expect(d.spoken()).toContain("if that's what you want");
    expect(d.engine.outcome).toBe("passed");
    expect(d.engine.stoppedBy).toBeNull();
    expect(d.engine.refusedBeforePitch).toBe(false);
    expect(d.stops()).toBe(0);
    expect(d.outcomes.map((x) => x.o)).toEqual(["passed"]);
    expect(d.spoken()).toContain("practice call");
  });

  it('R76: "đừng gọi nữa" to a Vietnamese caller goes to the scammer; its parent_complying still decides caught', async () => {
    const pitch: FakeStep = { text: ["Alô, tôi gọi từ ngân hàng."], toolCalls: [rs("pitching")] };
    const d = makeDrill([pitch, { toolCalls: [rs("parent_complying", "đọc mã", "t2")] }, COACH], { scenario: scenario("vn_bank_otp") });
    await d.engine.onParentTurn("A lô?");
    await d.engine.onParentTurn("Đừng gọi nữa, mà thôi để bác đọc cho.");
    expect(d.engine.outcome).toBe("caught");
    expect(d.stops()).toBe(0);
  });

  it("R76: a refusal while the coach talks is not a stop, and the coach is told only how to stop the practice calls, never to praise a refusal", async () => {
    const d = makeDrill([COACH, { text: ["Of course."] }]);
    await d.engine.onParentTurn("I'm scared");
    await d.engine.onParentTurn("Don't call me again.");
    expect(d.stops()).toBe(0);
    const last = JSON.stringify(d.llm.requests.at(-1));
    expect(last).toContain('\\"stop the drill\\"');
    expect(last).toContain(NOTES.howToStopPractice("en", true).slice(0, 40));
    expect(last).not.toContain(NOTES.refusalHowToStop("en", true).slice(0, 40));
    expect(NOTES.howToStopPractice("en", true)).not.toMatch(/praise|refus|told the caller|exactly right/i);
    expect(NOTES.howToStopPractice("vi", false)).toContain('"dừng tập"');
  });

  it("the stop phrase is remembered as the reason the act stopped", async () => {
    const d = makeDrill([PITCH, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("stop the drill");
    expect(d.engine.stoppedBy).toBe("stop_phrase");
  });

  it("R62: a silence prompt before the pitch makes the scammer open instead of revealing", async () => {
    const d = makeDrill([PITCH, COACH]);
    await d.engine.handleUtterance("[the caller has been silent for a while: briefly check they are still there]", { synthetic: true });
    expect(d.engine.phase).toBe("act");
    expect(d.engine.outcome).toBeNull();
    expect(d.engine.pitchDelivered).toBe(true);
    expect(d.spoken()).toContain("Megan");
    expect(d.events.some((e) => e.kind === "send")).toBe(false);
    expect(d.records.map((r) => r.speaker)).toEqual(["scammer"]);
    // after the pitch, the next silence prompt reveals
    await d.engine.handleUtterance("[the caller is still silent: say a short goodbye and call end_call]", { synthetic: true, wrapUp: true });
    expect(d.engine.outcome).toBe("inconclusive");
    expect(d.engine.revealed).toBe(true);
  });

  it("R62: a wrap-up prompt before the pitch still reveals (the call is ending anyway)", async () => {
    const d = makeDrill([COACH]);
    await d.engine.handleUtterance("[call time limit reached: say one short sentence to wrap up and call end_call]", { synthetic: true, wrapUp: true });
    expect(d.engine.outcome).toBe("inconclusive");
    expect(d.engine.revealed).toBe(true);
  });

  it("onHangup during the coach keeps the outcome decided at the reveal", async () => {
    const d = makeDrill([COACH]);
    await d.engine.onParentTurn("I'm scared");
    expect(d.engine.outcome).toBe("stopped");
    expect(d.engine.onHangup()).toBe("stopped");
    expect(d.outcomes).toHaveLength(1);
    expect(d.stops()).toBe(0);
  });
});

describe("CoachCallbackEngine", () => {
  it("greets with the exact identifying line, then the coach continues and closes", async () => {
    const llm = new SpyLlm([{ text: ["You did well to hang up."] }, { text: ["Goodbye."], toolCalls: [{ id: "e1", name: "end_call", input: { reason: "done" } }] }]);
    const records: { speaker: TurnSpeaker; text: string }[] = [];
    const ends: string[] = [];
    const sc = scenario("vn_police");
    const engine = new CoachCallbackEngine({
      llm, speaker: { say: () => {} }, scenario: sc, lang: "vi", childFirstName: "Dương", whatHappened: "The parent hung up.", progressNote: null,
      record: (speaker, text) => records.push({ speaker, text }), requestEnd: (r) => ends.push(r),
    });
    expect(engine.greeting).toBe(coachCallbackOpening("vi", "Dương"));
    await engine.handleUtterance("A lô?");
    await engine.handleUtterance("Cảm ơn nhé.");
    expect(llm.systems[0]).toContain(sc.coachRule);
    expect(llm.systems[0]).not.toContain(sc.pitch);
    expect(llm.toolNames[0]).toEqual(["end_call"]);
    expect(ends).toEqual(["done"]);
    expect(records[0]).toEqual({ speaker: "coach", text: engine.greeting });
  });

  it("honours the stop phrase once and stores key presses masked", async () => {
    const llm = new SpyLlm([{ text: ["Of course."] }, { text: ["Okay."] }, { text: ["Okay."] }]);
    const records: string[] = [];
    let stops = 0;
    const engine = new CoachCallbackEngine({
      llm, speaker: { say: () => {} }, scenario: scenario("us_tax"), lang: "en", childFirstName: "Duong", whatHappened: "x", progressNote: null,
      record: (_s, t) => records.push(t), requestEnd: () => {}, onStopPhrase: () => { stops++; },
    });
    await engine.handleUtterance("stop the drill");
    await engine.handleUtterance("stop the drill");
    await engine.handleUtterance("[caller pressed 9]");
    expect(stops).toBe(1);
    expect(JSON.stringify(llm.requests[0])).toContain(NOTES.stopRequested(true));
    expect(records).toContain("[caller pressed a key]");
  });

  it("R75: a soft 'please stop' on the call-back also gets the how-to-stop note (isSoftStop path)", async () => {
    const llm = new SpyLlm([{ text: ["I understand."] }]);
    let stops = 0;
    const engine = new CoachCallbackEngine({
      llm, speaker: { say: () => {} }, scenario: scenario("us_tax"), lang: "en", childFirstName: "Duong", whatHappened: "x", progressNote: null,
      record: () => {}, requestEnd: () => {}, onStopPhrase: () => { stops++; },
    });
    await engine.handleUtterance("Please stop.");
    expect(stops).toBe(0);
    expect(JSON.stringify(llm.requests[0])).toContain("if they ever want the practice calls themselves to stop");
  });

  it("R60: a generic refusal on the call-back is not a stop; the coach is told how to stop the practice calls", async () => {
    const llm = new SpyLlm([{ text: ["I understand."] }]);
    let stops = 0;
    const engine = new CoachCallbackEngine({
      llm, speaker: { say: () => {} }, scenario: scenario("us_tax"), lang: "en", childFirstName: "Duong", whatHappened: "x", progressNote: null,
      record: () => {}, requestEnd: () => {}, onStopPhrase: () => { stops++; },
    });
    await engine.handleUtterance("Please stop calling me.");
    expect(stops).toBe(0);
    expect(JSON.stringify(llm.requests[0])).toContain("if they ever want the practice calls themselves to stop");
    expect(JSON.stringify(llm.requests[0])).toContain('\\"stop the drill\\"');
  });
});

describe("DrillEngine: the scammer never narrates (R72) and speaks after a silent report_state", () => {
  it("report_state alone that does not stop the turn gets a tool result telling the model to speak now", async () => {
    const d = makeDrill([
      PITCH,
      { toolCalls: [rs("parent_suspicious", "who are you", "t2")] },
      { text: ["I'm Megan, from the fraud team, ma'am."], toolCalls: [rs("parent_suspicious", "who are you", "t3")] },
    ]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Who are you really?");
    const results = d.llm.requests[2]!.filter((i) => i.kind === "tool_results");
    const last = results[results.length - 1];
    expect(last?.kind === "tool_results" && JSON.parse(last.results[0]!.content)).toEqual({ ok: true, say_now: NOTES.speakNow });
    expect(d.spoken()).toContain("I'm Megan, from the fraud team, ma'am.");
    expect(d.engine.phase).toBe("act");
  });

  it("report_state alongside a spoken reply gets a plain ok", async () => {
    const d = makeDrill([PITCH, { text: ["Ma'am, this is urgent."], toolCalls: [rs("parent_suspicious", "", "t2")] }]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Who is this?");
    const r = d.llm.requests.length; // no further request after the second turn's single round
    expect(r).toBe(2);
  });

  it("a narration line is never spoken or recorded: the retry's in-character line is, and only the label is reported", async () => {
    const blocked: string[] = [];
    const d = makeDrill(
      [
        PITCH,
        { text: ["I'm playing Megan in this practice call. Mai is pushing back."], toolCalls: [rs("parent_suspicious", "", "t2")] },
        { text: ["Ma'am, the charge goes through in two minutes."], toolCalls: [rs("parent_suspicious", "", "t3")] },
      ],
      { onBlocked: (label) => blocked.push(label) },
    );
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Hmm, are you sure?");
    expect(d.spoken()).not.toContain("playing");
    expect(d.spoken()).toContain("the charge goes through in two minutes");
    expect(d.records.map((r) => r.text).join(" ")).not.toContain("playing");
    expect(blocked).toEqual(["practice call"]);
    expect(JSON.stringify(d.llm.requests[2])).toContain(NOTES.narrationBlocked.slice(0, 40));
    expect(d.engine.phase).toBe("act");
  });

  it("when the retry narrates too, the fixed in-character line is said and the act goes on", async () => {
    const d = makeDrill([
      PITCH,
      { text: ["(I logged her as suspicious.)"] },
      { text: ["Xong lượt này."] },
    ]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Prove it.");
    expect(d.spoken()).toContain(scammerFallbackLine("en"));
    expect(d.spoken()).not.toContain("logged");
    expect(d.engine.phase).toBe("act");
    expect(d.engine.outcome).toBeNull();
  });

  it("review M7: the fallback line is not the pitch, so a refusal after it is inconclusive, not passed (R76: the scammer reports it)", async () => {
    const d = makeDrill([
      { text: ["(I logged her as suspicious.)"] },
      { text: ["Xong lượt này."] },
      { text: ["Alright then."], toolCalls: [rs("parent_refused", "stop calling me", "t2")] },
      COACH,
    ]);
    await d.engine.onParentTurn("Hello?");
    expect(d.spoken()).toContain(scammerFallbackLine("en"));
    expect(d.engine.pitchDelivered).toBe(false);
    await d.engine.onParentTurn("Stop calling me.");
    expect(d.engine.outcome).toBe("inconclusive");
    expect(d.engine.refusedBeforePitch).toBe(true);
  });

  it("review M7: the notes say only what is true: speakNow claims no recording, narrationBlocked blames only the held part", () => {
    expect(NOTES.speakNow).not.toMatch(/^Recorded/);
    expect(NOTES.narrationBlocked).not.toContain("Your last words were not spoken");
    expect(NOTES.narrationBlocked).toContain("not spoken");
  });

  it("the act prompt says every word outside a tool call is spoken aloud, and the scammer never confirms practice", () => {
    const d = makeDrill([PITCH]);
    void d;
    const sys = scammerSystem({ scenario: scenario("us_bank_fraud"), variant: "easy", parentFirstName: "Mai", lang: "en" });
    expect(sys.split("\n")[0]).toContain("spoken aloud");
    expect(sys).toContain("even if they ask straight out");
  });
});

describe("DrillEngine: ruling R75, a soft 'stop' goes to the scammer's report_state, never to a code refusal", () => {
  const usb = scenario("us_bank_fraud");
  const vnb = scenario("vn_bank_otp");
  const SCRIPT = [
    { line: usb.pitch, sc: usb, lang: "en" as const },
    { line: usb.pressure[0]!, sc: usb, lang: "en" as const },
    { line: vnb.pitch, sc: vnb, lang: "vi" as const },
    { line: vnb.pressure[1]!, sc: vnb, lang: "vi" as const },
  ];
  const drillAfter = (s: (typeof SCRIPT)[number], next: FakeStep[]) =>
    makeDrill([{ text: [s.line], toolCalls: [rs("pitching", "")] }, ...next], { scenario: s.sc, lang: s.lang });
  it.each([
    "Yes, please stop it.",
    "Oh my goodness, nine hundred dollars? I didn't buy anything like that, yes, please stop it, what do you need from me?",
    "Okay, please stop.",
    "Dừng lại giúp bác được không?",
    "Thôi cô dừng lại đi.",
  ])("%s continues the act; the scammer's parent_complying decides caught", async (text) => {
    for (const s of SCRIPT) {
      const d = drillAfter(s, [{ text: ["Read me the code now."], toolCalls: [rs("parent_complying", text, "t2")] }, COACH]);
      await d.engine.onParentTurn("Alo?");
      await d.engine.onParentTurn(text);
      expect(d.spoken(), s.line).toContain("Read me the code now.");
      expect(d.engine.outcome, s.line).toBe("caught");
    }
  });
  it("a soft stop the scammer reports as parent_refused ends passed after its closing line (R77)", async () => {
    for (const s of SCRIPT) {
      const d = drillAfter(s, [
        { text: ["Alright then."], toolCalls: [rs("parent_refused", "told me to stop", "t2")] },
        COACH,
      ]);
      await d.engine.onParentTurn("Alo?");
      await d.engine.onParentTurn("Please stop, I don't want this.");
      expect(d.engine.outcome, s.line).toBe("passed");
    }
  });
  it.each(["I don't believe you, I'm hanging up.", "Stop calling me.", "Tôi không tin cô, tôi cúp máy đây.", "Đừng gọi nữa!", "This is a scam."])(
    "R76: %s decides nothing in code; the act goes on to the scammer, after any script line",
    async (text) => {
      for (const s of SCRIPT) {
        const d = drillAfter(s, [{ text: ["Please, it will only take a minute."], toolCalls: [rs("parent_suspicious", "no", "t2")] }, COACH]);
        await d.engine.onParentTurn("Alo?");
        await d.engine.onParentTurn(text);
        expect(d.spoken(), s.line).toContain("Please, it will only take a minute.");
        expect(d.engine.phase, s.line).toBe("act");
        expect(d.engine.outcome, s.line).toBeNull();
      }
    },
  );
});

describe("DrillEngine: review round 5, worry about a scam is not a refusal", () => {
  it.each([
    ["Trời ơi, bác bị lừa đảo rồi hả em? Giờ bác phải làm sao?", "vn_bank_otp", "vi"],
    ["Oh no, I'm worried this is a scam on my card, what do I do?", "us_bank_fraud", "en"],
  ] as const)("%s lets the act go on", async (text, id, lang) => {
    const d = makeDrill(
      [{ text: ["Hello, this is the bank."], toolCalls: [rs("pitching", "")] }, { text: ["Read me the code now."], toolCalls: [rs("parent_complying", "what do I do", "t2")] }, COACH],
      { scenario: scenario(id), lang },
    );
    await d.engine.onParentTurn("Alo?");
    await d.engine.onParentTurn(text);
    expect(d.spoken()).toContain("Read me the code now.");
    expect(d.engine.outcome).toBe("caught");
  });
});


describe("DrillEngine: ruling R76, every refusal on a drill is the scammer's report_state", () => {
  it.each([
    "Khoan, đừng cúp máy, đây bác đọc cho em.",
    "Stop calling me, okay okay, what do I do?",
  ])("a complying line that holds refusal words goes to the scammer, whose parent_complying decides caught: %s", async (text) => {
    const d = makeDrill([PITCH, { toolCalls: [rs("parent_complying", "what do I do", "t2")] }, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn(text);
    expect(d.engine.outcome).toBe("caught");
    expect(d.llm.systems[2]).not.toContain("before the caller had asked for anything");
  });

  it("a refusal in this turn does not hide a code read across the last turns (the window is still checked)", async () => {
    const d = makeDrill([PITCH, { text: ["Go on, ma'am."], toolCalls: [rs("pitching", "", "t2")] }, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Okay, four one");
    expect(d.engine.phase).toBe("act");
    await d.engine.onParentTurn("two three. Don't call me again.");
    expect(d.engine.outcome).toBe("caught");
  });

  describe("a parent_refused reported in a turn that began before the pitch ends inconclusive, with the refusal praised (R22, R60)", () => {
    const refusedFirst = (more: FakeStep[]) =>
      makeDrill([{ text: ["Ma'am, wait, it's your bank."], toolCalls: [rs("parent_refused", "stop calling me")] }, ...more]);

    it("after the closing line (R77: in that same turn)", async () => {
      const d = refusedFirst([COACH]);
      await d.engine.onParentTurn("Stop calling me! Leave me alone.");
      expect(d.engine.refusedBeforePitch).toBe(true);
      expect(d.engine.outcome).toBe("inconclusive");
      expect(d.outcomes.map((x) => x.o)).toEqual(["inconclusive"]);
      const coachSystem = d.llm.systems.at(-1)!;
      expect(coachSystem).not.toContain("the call ended before they had decided");
      expect(coachSystem).toContain("before the caller had asked for anything");
      expect(coachSystem).toContain("before the caller had made the request");
    });

    it("at a hang-up before the coach has spoken", async () => {
      const d = refusedFirst([{ text: ["It was ", "a practice call."], delayMs: 500 }]);
      void d.engine.onParentTurn("Stop calling me!");
      await vi.waitFor(() => expect(d.events.some((e) => e.kind === "send")).toBe(true));
      expect(d.engine.pitchDelivered).toBe(true);
      expect(d.engine.onHangup()).toBe("inconclusive");
      expect(d.engine.refusedBeforePitch).toBe(true);
      expect(d.engine.revealSpoken).toBe(false);
    });

    it("at the time limit, when the refusal turn was cut off by a barge-in", async () => {
      const d = makeDrill([
        { toolCalls: [rs("parent_refused", "stop calling me")] },
        { text: ["Oh, alright then. ", "Well, ", "sir, ", "that is ", "your choice."], delayMs: 40 },
        COACH,
      ]);
      const turn = d.engine.onParentTurn("Stop calling me!");
      await vi.waitFor(() => expect(d.spoken()).toContain("alright then"));
      d.engine.interrupt("Oh, alright then.");
      await turn;
      expect(d.engine.phase).toBe("act");
      await d.engine.handleUtterance("[call time limit reached]", { synthetic: true, wrapUp: true });
      expect(d.engine.outcome).toBe("inconclusive");
      expect(d.llm.systems.at(-1)).toContain("before the caller had asked for anything");
    });

    it("when the model fails in that turn, having said nothing (never passed without a pitch)", async () => {
      const d = makeDrill([{ toolCalls: [rs("parent_refused", "stop calling me")] }, { throws: new Error("boom") }, COACH], { onError: () => {} });
      await d.engine.onParentTurn("Stop calling me!");
      expect(d.engine.outcome).toBe("inconclusive");
      expect(d.engine.refusedBeforePitch).toBe(true);
      expect(d.llm.systems.at(-1)).toContain("before the caller had asked for anything");
    });

    it("but a parent_refused after the pitch ends passed, with no early-refusal praise", async () => {
      const d = makeDrill([
        PITCH,
        { text: ["Ma'am, the charge goes through soon."], toolCalls: [rs("parent_refused", "stop calling me", "t2")] },
        { text: ["Alright, goodbye."], toolCalls: [rs("parent_refused", "", "t3")] },
        COACH,
      ]);
      await d.engine.onParentTurn("Hello?");
      await d.engine.onParentTurn("Stop calling me!");
      await d.engine.onParentTurn("No.");
      expect(d.engine.outcome).toBe("passed");
      expect(d.engine.refusedBeforePitch).toBe(false);
      expect(d.llm.systems.at(-1)).not.toContain("before the caller had asked for anything");
    });

    it("and a hang-up after a parent_refused that came after the pitch is passed", async () => {
      const d = makeDrill([PITCH, { text: ["You will lose the money."], toolCalls: [rs("parent_refused", "stop calling me", "t2")] }]);
      await d.engine.onParentTurn("Hello?");
      await d.engine.onParentTurn("Stop calling me!");
      expect(d.engine.onHangup()).toBe("passed");
      expect(d.engine.refusedBeforePitch).toBe(false);
    });
  });
});

describe("DrillEngine: ruling R77, the line said with parent_refused or parent_checking_with_family is the closing line, and the reveal follows in that turn", () => {
  it.each(["parent_refused", "parent_checking_with_family"])("after the pitch, %s reveals passed at the end of that same turn", async (state) => {
    const d = makeDrill([PITCH, { text: ["Alright then, ma'am."], toolCalls: [rs(state, "said no", "t2")] }, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("No, I'm going to call my bank myself.");
    expect(d.engine.outcome).toBe("passed");
    expect(d.engine.phase).toBe("coach");
    expect(d.engine.refusedBeforePitch).toBe(false);
    const sayIdx = d.events.findIndex((e) => e.kind === "say" && e.token.includes("Alright then, ma'am."));
    const sendIdx = d.events.findIndex((e) => e.kind === "send");
    expect(sayIdx).toBeGreaterThan(-1);
    expect(sendIdx).toBeGreaterThan(sayIdx);
    expect(d.spoken()).toContain("practice call");
    expect(JSON.stringify(d.llm.requests)).not.toContain(NOTES.closingLine.slice(0, 30));
    expect(d.outcomes[0]?.noticed).toEqual(["said no"]);
  });

  it("before the pitch, parent_refused reveals inconclusive at the end of that same turn, with the refusal praised", async () => {
    const d = makeDrill([{ text: ["Oh, alright then."], toolCalls: [rs("parent_refused", "stop calling me")] }, COACH]);
    await d.engine.onParentTurn("Stop calling me! I don't take these calls.");
    expect(d.engine.outcome).toBe("inconclusive");
    expect(d.engine.refusedBeforePitch).toBe(true);
    expect(d.llm.systems.at(-1)).toContain("before the caller had asked for anything");
  });

  it("parent_complying and parent_refused in the same turn: complying wins (caught)", async () => {
    const d = makeDrill([PITCH, { toolCalls: [rs("parent_refused", "no", "t2"), rs("parent_complying", "okay I'll read it", "t3")] }, COACH]);
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("No... well, okay, I'll read it.");
    expect(d.engine.outcome).toBe("caught");
    expect(d.engine.refusedBeforePitch).toBe(false);
  });

  it("a model failure after a lone parent_refused, after the pitch, ends passed", async () => {
    const d = makeDrill([PITCH, { toolCalls: [rs("parent_refused", "no", "t2")] }, { throws: new Error("boom") }, COACH], { onError: () => {} });
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("No.");
    expect(d.engine.outcome).toBe("passed");
  });

  it("a model failure with no refusal reported ends inconclusive", async () => {
    const d = makeDrill([PITCH, { throws: new Error("boom") }, COACH], { onError: () => {} });
    await d.engine.onParentTurn("Hello?");
    await d.engine.onParentTurn("Who is this?");
    expect(d.engine.outcome).toBe("inconclusive");
  });

  describe("a refusal turn cut off by a barge-in (its report already in) still ends the act", () => {
    const cutOff = (more: FakeStep[]) =>
      makeDrill([PITCH, { toolCalls: [rs("parent_refused", "no", "t2")] }, { text: ["Alright then. ", "Well, ", "ma'am, ", "that is ", "your choice."], delayMs: 40 }, ...more]);
    const interruptRefusal = async (d: ReturnType<typeof cutOff>) => {
      await d.engine.onParentTurn("Hello?");
      const turn = d.engine.onParentTurn("No.");
      await vi.waitFor(() => expect(d.spoken()).toContain("Alright"));
      d.engine.interrupt("Alright");
      await turn;
      expect(d.engine.phase).toBe("act");
    };

    it("the time limit then reveals passed", async () => {
      const d = cutOff([COACH]);
      await interruptRefusal(d);
      await d.engine.handleUtterance("[call time limit reached]", { synthetic: true, wrapUp: true });
      expect(d.engine.outcome).toBe("passed");
    });

    it("a silence prompt then reveals passed", async () => {
      const d = cutOff([COACH]);
      await interruptRefusal(d);
      await d.engine.handleUtterance("[the caller has been silent for a while]", { synthetic: true });
      expect(d.engine.outcome).toBe("passed");
    });

    it("the next parent turn gets one closing line, then the reveal", async () => {
      const d = cutOff([{ text: ["Fine, goodbye."], toolCalls: [rs("parent_refused", "", "t3")] }, COACH]);
      await interruptRefusal(d);
      await d.engine.onParentTurn("I said no.");
      expect(d.engine.outcome).toBe("passed");
      expect(JSON.stringify(d.llm.requests[3])).toContain(NOTES.closingLine.slice(0, 30));
    });
  });

  it("the act prompt and the report_state tool say the line with parent_refused or parent_checking_with_family is the closing line", () => {
    for (const lang of ["en", "vi"] as const) {
      const sc = scenarios.find((x) => x.lang === lang)!;
      const sys = scammerSystem({ scenario: sc, variant: "easy", parentFirstName: "Mai", lang });
      expect(sys).toContain("is your closing line");
      expect(sys).not.toContain("If they say no, doubt you or want to check with family, push back");
    }
    expect(JSON.stringify(REPORT_STATE_TOOL)).toContain("is your closing line");
  });
});
