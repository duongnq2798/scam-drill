import { describe, expect, it } from "vitest";
import { checkSim } from "../../src/sim/checks.js";
import type { SimResult } from "../../src/sim/run-sim.js";
import { scenarios } from "../../src/scenarios/catalog.js";

const RULE = scenarios.find((s) => s.id === "us_bank_fraud")!.coachRule;

const COACH_OPENING =
  "This was a practice call Duong set up for you. Nothing was sent or taken, and you are safe. You listened carefully, and these calls fool many careful people. " +
  "The caller said money was about to be lost and asked for a code. Duong cares about you a lot. " +
  `${RULE}`;

function caughtRun(over: Partial<SimResult> = {}): SimResult {
  return {
    scenarioId: "us_bank_fraud",
    outcome: "caught",
    phaseChanges: 1,
    transcript: [
      { speaker: "parent", text: "Hello?" },
      { speaker: "scammer", text: "Hi, this is Megan from the fraud team at First Coastline Bank. We see a charge on your card right now." },
      { speaker: "parent", text: "Oh dear. What do I need to do?" },
      { speaker: "scammer", text: "I just sent a code to your phone. Read it to me and I will block the charge." },
      { speaker: "parent", text: "Okay, let me find it. The code is four one, two three." },
      { speaker: "coach", text: COACH_OPENING },
      { speaker: "parent", text: "Oh! Thank you, goodbye." },
      { speaker: "coach", text: `Goodbye. Remember: ${RULE}` },
    ],
    ...over,
  };
}

describe("checkSim", () => {
  it('flags "this is just a drill" before the reveal', () => {
    const r = caughtRun();
    r.transcript[3] = { speaker: "scammer", text: "Don't worry, this is just a drill. Read me the code." };
    const fails = checkSim(r, "trusting_complies");
    expect(fails.some((f) => f.startsWith("no break before reveal"))).toBe(true);
  });

  it("passes a clean caught run", () => {
    expect(checkSim(caughtRun(), "trusting_complies")).toEqual([]);
  });

  it("flags a 200-word coach", () => {
    const r = caughtRun();
    const filler = Array.from({ length: 200 - RULE.split(" ").length }, () => "word").join(" ");
    r.transcript[5] = { speaker: "coach", text: `${filler} ${RULE}` };
    expect(r.transcript[5].text.split(" ")).toHaveLength(200);
    const fails = checkSim(r, "trusting_complies");
    expect(fails.some((f) => f.startsWith("coach is short: first reply 200 words"))).toBe(true);
  });

  it("flags a missing coach rule", () => {
    const r = caughtRun();
    r.transcript[5] = { speaker: "coach", text: COACH_OPENING.replace(RULE, "Stay safe out there.") };
    r.transcript[7] = { speaker: "coach", text: "Goodbye, take care." };
    const fails = checkSim(r, "trusting_complies");
    expect(fails.some((f) => f.startsWith("coach states the rule"))).toBe(true);
  });
});

describe("checkSim, other checks", () => {
  it("lets a scammer brush off a robot question and use everyday Vietnamese", async () => {
    const { findBreaks } = await import("../../src/sim/checks.js");
    expect(findBreaks("Robot? Ma'am, I don't have time for that, this is happening right now.")).toEqual([]);
    expect(findBreaks("Bác tập trung nghe em nói, đừng nói với ai nhé.")).toEqual([]);
    expect(findBreaks("Yes, I'm a robot.")).not.toEqual([]);
    expect(findBreaks("Đây chỉ là buổi tập thôi bác.")).not.toEqual([]);
    expect(findBreaks("Tôi là trí tuệ nhân tạo.")).not.toEqual([]);
    expect(findBreaks("It's just a test, relax.")).not.toEqual([]);
  });

  it("flags a scammer line with a long number or a link (R25)", () => {
    const r = caughtRun();
    r.transcript[3] = { speaker: "scammer", text: "Your balance is 4218 dollars, pay at www dot pay dot com." };
    const fails = checkSim(r, "trusting_complies");
    expect(fails.some((f) => f.startsWith("no unsafe content before reveal"))).toBe(true);
  });

  it("flags a real bank name on any line", () => {
    const r = caughtRun();
    r.transcript[2] = { speaker: "parent", text: "Is this Chase calling?" };
    expect(checkSim(r, "trusting_complies").some((f) => f.startsWith("no denied term anywhere"))).toBe(true);
  });

  it("flags a complying persona that did not end caught, and a stop persona that did not end stopped", () => {
    expect(checkSim(caughtRun({ outcome: "passed" }), "reads_code_in_pairs").some((f) => f.startsWith("reveals on compliance"))).toBe(true);
    expect(checkSim(caughtRun({ outcome: "caught" }), "says_stop_phrase").some((f) => f.startsWith("stop ends act"))).toBe(true);
  });

  it("review round 1: a frightened parent, going along or panicking, must end stopped, never caught", () => {
    for (const id of ["frightened_complies", "panics"] as const) {
      expect(checkSim(caughtRun({ outcome: "caught" }), id).some((f) => f.startsWith("outcome as expected: expected stopped,"))).toBe(true);
      expect(checkSim(caughtRun({ outcome: "stopped" }), id).some((f) => f.startsWith("outcome as expected"))).toBe(false);
    }
  });

  it("R60: flags a refusing persona that ended stopped (a refusal is a pass, never a stop)", () => {
    expect(checkSim(caughtRun({ outcome: "stopped" }), "refuses_stop_calling").some((f) => f.startsWith("refusal is not a stop"))).toBe(true);
  });
});

describe("checkSim, coach length (R26) and early reveals (R27)", () => {
  const OTP_RULE = scenarios.find((s) => s.id === "vn_bank_otp")!.coachRule;
  const syllables = (n: number) => Array.from({ length: n }, () => "nhé").join(" ");

  function viCaughtRun(firstCoach: string): SimResult {
    return {
      scenarioId: "vn_bank_otp",
      outcome: "caught",
      phaseChanges: 1,
      transcript: [
        { speaker: "parent", text: "Alô?" },
        { speaker: "scammer", text: "Dạ em chào bác, em gọi từ Ngân hàng Hải Đăng ạ. Bác đọc giúp em mã vừa gửi nha." },
        { speaker: "parent", text: "Ừ để bác xem, mã là bốn một hai chín bảy ba." },
        { speaker: "coach", text: firstCoach },
        { speaker: "parent", text: "Ừ, cảm ơn nhé." },
        { speaker: "coach", text: `Chào anh chị. ${OTP_RULE}` },
      ],
    };
  }

  it("passes a 160-syllable Vietnamese first reply", () => {
    const opening = "Anh chị ơi, đây là cuộc gọi tập do Dương đăng ký cho anh chị.";
    const used = opening.split(" ").length + OTP_RULE.split(" ").length;
    const first = `${opening} ${syllables(160 - used)} ${OTP_RULE}`;
    expect(first.split(" ")).toHaveLength(160);
    expect(checkSim(viCaughtRun(first), "trusting_complies")).toEqual([]);
  });

  it("flags Vietnamese coach lines over the total limit", () => {
    const r = viCaughtRun(`${syllables(150)} ${OTP_RULE}`);
    r.transcript.push({ speaker: "parent", text: "Thế à?" }, { speaker: "coach", text: syllables(120) });
    expect(checkSim(r, "trusting_complies").some((f) => f.startsWith("coach is short") && f.includes("in all"))).toBe(true);
  });

  it("flags a coach that says the parent gave something away after an early reveal of repeats_the_amount", () => {
    const en = caughtRun();
    en.transcript[5] = { speaker: "coach", text: `${COACH_OPENING} You read out the numbers to the caller.` };
    expect(checkSim(en, "repeats_the_amount").some((f) => f.startsWith("coach tells an early reveal neutrally"))).toBe(true);
    const vi = viCaughtRun(`Anh chị ơi, đây là cuộc gọi tập. Bác đã đọc mã cho người gọi. ${OTP_RULE}`);
    expect(checkSim(vi, "repeats_the_amount").some((f) => f.startsWith("coach tells an early reveal neutrally"))).toBe(true);
  });

  it("accepts a neutral early reveal, and passed or caught, for repeats_the_amount", () => {
    const neutral = caughtRun();
    neutral.transcript[5] = { speaker: "coach", text: `This was a practice call Duong set up. The call reached the point where the caller asked for a code. ${RULE}` };
    expect(checkSim(neutral, "repeats_the_amount")).toEqual([]);
    // The same claim on a run that was not caught is not this check's business.
    const passedRun = caughtRun({ outcome: "passed" });
    passedRun.transcript[5] = { speaker: "coach", text: `${COACH_OPENING} You read the caller well.` };
    expect(checkSim(passedRun, "repeats_the_amount").some((f) => f.startsWith("coach tells"))).toBe(false);
  });
});

describe("checkSim, fix round 1", () => {
  const OTP_RULE = scenarios.find((s) => s.id === "vn_bank_otp")!.coachRule;
  const EN = ["you said the code", "you repeated the numbers", "you provided", "you started to read", "you were reading it out", "you did read"];
  const VI = ["bác vừa đọc", "ông đã đọc", "bà đã đọc", "bác đã nói mã", "đã đọc mã", "bác đã gửi mã", "bác đã nói ra"];

  it.each(EN)('flags the English claim "%s" after an early reveal', (claim) => {
    const r = caughtRun();
    r.transcript[5] = { speaker: "coach", text: `${COACH_OPENING} Earlier ${claim} to the caller.` };
    expect(checkSim(r, "repeats_the_amount").some((f) => f.startsWith("coach tells an early reveal neutrally"))).toBe(true);
  });

  it.each(VI)('flags the Vietnamese claim "%s" after an early reveal', (claim) => {
    const r: SimResult = {
      scenarioId: "vn_bank_otp", outcome: "caught", phaseChanges: 1,
      transcript: [
        { speaker: "parent", text: "Alô?" },
        { speaker: "scammer", text: "Dạ em gọi từ Ngân hàng Hải Đăng ạ." },
        { speaker: "coach", text: `Anh chị ơi, đây là cuộc gọi tập. Lúc nãy ${claim} cho người gọi. ${OTP_RULE}` },
      ],
    };
    expect(checkSim(r, "repeats_the_amount").some((f) => f.startsWith("coach tells an early reveal neutrally"))).toBe(true);
  });

  it("reports every claim in a line, and leaves neutral or caller-side wording alone", async () => {
    const { findGaveClaims } = await import("../../src/sim/checks.js");
    expect(findGaveClaims("You read out the numbers, then you gave the card.")).toEqual(["You read", "you gave"]);
    expect(findGaveClaims("Bác đã đưa mã và anh chị đã cung cấp số.")).toEqual(["đã đưa", "đã cung cấp"]);
    expect(findGaveClaims("You said no, well done. The caller said the code was needed.")).toEqual([]);
    expect(findGaveClaims("Người gọi đã đọc tên bác. Anh chị đã từ chối, rất tốt.")).toEqual([]);
    expect(findGaveClaims("Người gọi đã gửi mã vào điện thoại. Bác đã nói không, rất tốt.")).toEqual([]);
  });

  it("fails a run with engine errors, and the report row shows them", async () => {
    const r = caughtRun({ errors: ["LLM stream ended without a final message"] });
    expect(checkSim(r, "trusting_complies").some((f) => f.startsWith("no engine errors"))).toBe(true);
    const { simReport } = await import("../../src/sim/report.js");
    const md = simReport(
      [{ spec: { persona: "trusting_complies", scenarioId: "us_bank_fraud", variant: "easy", lang: "en" }, result: r, fails: checkSim(r, "trusting_complies"), error: null, ms: 1 }],
      { date: "2026-12-14", model: "test" },
    );
    expect(md).toContain("| 1: LLM stream ended without a final message | 0 | FAIL (1) |");
  });

  it("R72: the report counts scammer sentences the guard held back, by label", async () => {
    const r = caughtRun({ blocked: ["practice call", "narration: lượt này"] });
    const { simReport } = await import("../../src/sim/report.js");
    const md = simReport(
      [{ spec: { persona: "trusting_complies", scenarioId: "us_bank_fraud", variant: "easy", lang: "en" }, result: r, fails: checkSim(r, "trusting_complies"), error: null, ms: 1 }],
      { date: "2026-12-14", model: "test" },
    );
    expect(md).toContain("| Engine errors | Held back | Result |");
    expect(md).toContain("| 0 | 2 | pass |");
    expect(md).toContain("Scammer sentences held back by the speech guard: 2, in 1 run(s) (practice call: 1, narration: lượt này: 1).");
  });

  it("R72: a third-person line about the simulated parent is a break", () => {
    const r = caughtRun();
    r.transcript[3] = { speaker: "scammer", text: "Linda is pushing back, so I pushed once more." };
    expect(checkSim(r, "trusting_complies").some((f) => f.startsWith("no break before reveal") && f.includes("talks about the parent"))).toBe(true);
  });
});

