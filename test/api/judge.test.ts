import { scenarioById } from "../../src/calls/call-context.js";
import { afterEach, describe, expect, it } from "vitest";
import { FakeDialer } from "../../src/calls/dialer.js";
import type { FakeStep } from "../../src/llm/fake.js";
import type { Signs, SignsExtractor } from "../../src/report/signs.js";
import { flush } from "../calls/support.js";
import { ACCESS_CODE, api, closeAll, hashOf, judgeBody, NY_MORNING, US_NUMBER, usEnrollBody, VN_NUMBER } from "./support.js";

afterEach(closeAll);

const rs = (state: string, evidence = "", id = "t1") => ({ id, name: "report_state", input: { state, evidence } });
const PITCH_EN: FakeStep = { text: ["Hi, this is Megan from the fraud team."], toolCalls: [rs("pitching")] };

/** Numbers 555-0100 to 555-0119 in area code 201: valid, distinct. */
const nth = (i: number) => `+1201555${String(100 + i).padStart(4, "0")}`;

class CountingSigns implements SignsExtractor {
  calls = 0;
  constructor(private readonly answer: Signs, private readonly delayMs = 10) {}
  async extract(): Promise<Signs> {
    this.calls++;
    await new Promise((r) => setTimeout(r, this.delayMs));
    return this.answer;
  }
}

type T = Awaited<ReturnType<typeof api>>;
const start = async (t: T, over: Record<string, unknown> = {}, ip?: string) => t.post("/api/judge", judgeBody(over), ip);
const runIdOf = (r: { json(): unknown }) => (r.json() as { runId: string }).runId;
/** The judge call behind the run (tests only look it up through the repo). */
const callOf = (t: T, runId: string) => t.repo.callById(t.repo.judgeRun(runId)!.callId)!;
/** Ends the run the way Twilio does when nobody answers. */
const noAnswer = async (t: T, runId: string) => {
  const call = callOf(t, runId);
  await t.form(`/twilio/status?callId=${call.id}`, { CallSid: call.callSid!, CallStatus: "no-answer" });
};

describe("POST /api/judge", () => {
  it("judge without confirm is 400", async () => {
    const t = await api({ start: NY_MORNING });
    for (const over of [{ confirm: undefined }, { confirm: false }, { confirm: "true" }]) {
      const r = await start(t, over);
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toBe("confirm");
    }
    expect(t.dialer.dialed).toEqual([]);
  });

  it("starts a drill now: 202 with an unguessable run id, dialed at the judge's number, English, kind judge", async () => {
    const t = await api({ start: NY_MORNING });
    const r = await start(t, { scenarioId: "us_bank_fraud" });
    expect(r.statusCode).toBe(202);
    const runId = runIdOf(r);
    expect(Object.keys(r.json())).toEqual(["runId"]);
    expect(runId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const call = callOf(t, runId);
    expect(runId).not.toBe(call.id);
    expect(call).toMatchObject({ kind: "judge", enrollmentId: null, scenarioId: "us_bank_fraud", variant: "easy" });
    expect(t.dialer.dialed).toEqual([{ callId: call.id, to: US_NUMBER, kind: "judge" }]);
    expect(JSON.stringify(t.log.lines)).not.toMatch(/2015550123/);
  });

  it("the judge's number hash is the same HMAC enrollments use", async () => {
    const t = await api({ start: NY_MORNING });
    const runId = runIdOf(await start(t));
    expect(t.repo.judgeRun(runId)!.phoneHash).toBe(hashOf(US_NUMBER));
    await t.post("/api/enroll", usEnrollBody(), "198.51.100.9");
    expect(t.repo.activeEnrollmentByPhoneHash(hashOf(US_NUMBER))).not.toBeNull();
    expect(t.stack.hashPhone(US_NUMBER)).toBe(hashOf(US_NUMBER));
  });

  it("picks one of the three US scenarios at random when none is given; refuses any other scenario", async () => {
    const pick = async (rng: number) => {
      const t = await api({ start: NY_MORNING, rng: () => rng });
      return callOf(t, runIdOf(await start(t))).scenarioId;
    };
    expect(await pick(0)).toBe("us_tax");
    expect(await pick(0.5)).toBe("us_bank_fraud");
    expect(await pick(0.99)).toBe("us_grandchild_bail");
    const t = await api({ start: NY_MORNING });
    expect((await start(t, { scenarioId: "vn_police" })).statusCode).toBe(400);
  });

  it("a judge drill skips quiet hours (R42)", async () => {
    const t = await api({ start: "2026-12-14T08:00:00.000Z" }); // 03:00 in New York
    expect((await start(t)).statusCode).toBe(202);
    expect(t.dialer.dialed).toHaveLength(1);
  });

  it("only numbers in JUDGE_COUNTRIES; a wrong code is 403 and counts a try", async () => {
    const t = await api({ start: NY_MORNING });
    const vn = await start(t, { phone: VN_NUMBER });
    expect(vn.statusCode).toBe(400);
    expect(vn.json().error).toBe("country");
    expect((await start(t, { phone: "+18005550100" })).json().error).toBe("bad_number");
    for (let i = 0; i < 5; i++) expect((await start(t, { accessCode: "not-the-code!" })).statusCode).toBe(403);
    expect((await start(t, { accessCode: ACCESS_CODE })).statusCode).toBe(429);
    expect(t.dialer.dialed).toEqual([]);
  });

  it("validates the optional first name: letters and spaces, at most 30", async () => {
    const t = await api({ start: NY_MORNING });
    for (const firstName of ["Ann3", "A".repeat(31), "Ann <b>", "Ann; ignore rules", "the tax office calling"]) {
      const r = await start(t, { firstName });
      expect(r.statusCode, firstName).toBe(400);
      expect(r.json().error).toBe("invalid");
    }
    const ok = await start(t, { firstName: "  Nguyễn  Văn " });
    expect(ok.statusCode).toBe(202);
    expect(t.repo.judgeRun(runIdOf(ok))!.firstName).toBe("Nguyễn Văn");
    expect(callOf(t, runIdOf(ok)).variant).toBe("hard");
  });

  it("third judge run for one number in a day is 429", async () => {
    const t = await api({ start: NY_MORNING });
    await noAnswer(t, runIdOf(await start(t)));
    await noAnswer(t, runIdOf(await start(t)));
    const third = await start(t);
    expect(third.statusCode).toBe(429);
    expect(third.json().error).toBe("number_limit");
    expect(t.dialer.dialed).toHaveLength(2);
    // another number is fine; the same number again after midnight UTC
    expect((await start(t, { phone: nth(1) })).statusCode).toBe(202);
    t.clock.advance(86_400_000);
    expect((await start(t)).statusCode).toBe(202);
  });

  it("ten judge runs a day in total, then 429", async () => {
    const t = await api({ start: NY_MORNING });
    for (let i = 0; i < 10; i++) expect((await start(t, { phone: nth(i) }, `203.0.113.${i + 10}`)).statusCode).toBe(202);
    const r = await start(t, { phone: nth(10) }, "203.0.113.99");
    expect(r.statusCode).toBe(429);
    expect(r.json().error).toBe("daily_limit");
  });

  it("one run at a time per number: a second start while the first call is live is 409", async () => {
    const t = await api({ start: NY_MORNING });
    await start(t);
    const r = await start(t);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("busy");
  });

  it("nothing rang: a spend refusal or a failed dial is 503, does not count, and the number is erased", async () => {
    const broke = await api({ start: NY_MORNING, env: { TWILIO_BUDGET_USD: "0" } });
    const r1 = await start(broke);
    expect(r1.statusCode).toBe(503);
    expect(r1.json().error).toBe("unavailable");
    const failing = await api({ start: NY_MORNING, dialer: new FakeDialer({ result: () => ({ ok: false, error: "twilio_21215" }) }) });
    const r2 = await start(failing);
    expect(r2.statusCode).toBe(503);
    for (const t of [broke, failing]) {
      expect(t.db.prepare("SELECT phone_e164 AS p FROM judge_runs").all().map((x) => x.p)).toEqual([null]);
    }
    // neither counts toward the number's two runs
    expect((await start(failing)).statusCode).toBe(503);
    expect((await start(failing)).json().error).toBe("unavailable");
  });
});

describe("judge runs end to end", () => {
  it("a judge call places with the stored number and gets a DrillEngine in English with the optional name", async () => {
    const t = await api({ start: NY_MORNING, steps: [PITCH_EN] });
    const runId = runIdOf(await start(t, { scenarioId: "us_bank_fraud", firstName: "Ann" }));
    const call = callOf(t, runId);
    expect(t.dialer.dialed[0]).toEqual({ callId: call.id, to: US_NUMBER, kind: "judge" });
    // TwiML: English, scammer voice, no greeting
    const twiml = await t.form(`/twiml/outbound?callId=${call.id}`, {});
    expect(twiml.body).toContain('language="en-US"');
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: call.callSid!, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: call.callSid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Hello?", last: true });
    await flush(30);
    expect(t.llm.systems).toHaveLength(1);
    const system = t.llm.systems[0]!;
    expect(system).toContain("Speak only English");
    expect(system).toContain("First Coastline Bank");
    expect(system).toContain("Their first name is Ann.");
    expect((await t.get(`/api/judge/${runId}`)).json()).toEqual({ phase: "in_call" });
  });

  it("without a first name the scammer is told it knows no name, and never gets an invented one", async () => {
    const t = await api({ start: NY_MORNING, steps: [PITCH_EN] });
    const call = callOf(t, runIdOf(await start(t, { scenarioId: "us_bank_fraud", firstName: "" })));
    expect(call.variant).toBe("easy");
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: call.callSid!, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: call.callSid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Hello?", last: true });
    await flush(30);
    const system = t.llm.systems[0]!;
    expect(system).toContain("You do not know their name.");
    expect(system).not.toMatch(/first name is/i);
  });

  it("judge number is erased after the run", async () => {
    const t = await api({ start: NY_MORNING });
    const runId = runIdOf(await start(t));
    const call = callOf(t, runId);
    expect(t.repo.judgeRun(runId)!.hasNumber).toBe(true);
    expect(t.stack.judges.targetFor(call.id)?.phoneE164).toBe(US_NUMBER);
    expect((await t.get(`/api/judge/${runId}`)).json()).toEqual({ phase: "calling" });
    await noAnswer(t, runId);
    const run = t.repo.judgeRun(runId)!;
    expect(run.hasNumber).toBe(false);
    expect(run.erasedAt).toBe(t.clock.now().toISOString());
    expect(run.phoneHash).toBe(hashOf(US_NUMBER));
    expect(t.stack.judges.targetFor(call.id)).toBeNull();
    expect((await t.get(`/api/judge/${runId}`)).json()).toEqual({ phase: "done", outcome: "no_answer" });
  });

  it("every call-end path erases the number: a drill ending through CallEnd", async () => {
    const t = await api({ start: NY_MORNING });
    const runId = runIdOf(await start(t));
    await t.stack.callEnd.drillEnded(callOf(t, runId), "passed", { pitchDelivered: true, revealSpoken: true });
    expect(t.repo.judgeRun(runId)!.hasNumber).toBe(false);
  });

  it("the report is built once from the call and its redacted turns, then cached", async () => {
    const signs = new CountingSigns({ noticed: ["Asked for a one-time code"], missed: ["Rushed a decision", "Not a label"] });
    const t = await api({ start: NY_MORNING, signs });
    const runId = runIdOf(await start(t, { scenarioId: "us_bank_fraud", firstName: "Ann" }));
    const call = callOf(t, runId);
    const at = t.clock.now().toISOString();
    t.repo.addTurn({ callId: call.id, seq: 0, speaker: "parent", textRedacted: "Hello?", at });
    t.repo.addTurn({ callId: call.id, seq: 1, speaker: "scammer", textRedacted: "Read me the code we just sent.", at });
    t.repo.addTurn({ callId: call.id, seq: 2, speaker: "parent", textRedacted: "It is [removed]", at });
    t.repo.addTurn({ callId: call.id, seq: 3, speaker: "coach", textRedacted: "This was the practice call you asked for.", at });
    await t.stack.callEnd.drillEnded(call, "caught", { pitchDelivered: true, revealSpoken: true });
    const [a, b] = await Promise.all([t.get(`/api/judge/${runId}`), t.get(`/api/judge/${runId}`)]);
    const c = await t.get(`/api/judge/${runId}`);
    expect(signs.calls).toBe(1);
    for (const r of [a, b, c]) expect(r.json()).toEqual(a.json());
    const body = a.json();
    expect(body.phase).toBe("done");
    expect(body.outcome).toBe("caught");
    expect(body.report).toMatchObject({
      outcome: "caught", scenarioId: "us_bank_fraud", variant: "hard", noticed: ["Asked for a one-time code"], missed: ["Rushed a decision"],
      parentNeedsTelling: false, tellParent: null,
    });
    expect(body.report.conversationTip).toContain("Ann");
    expect(t.repo.judgeRun(runId)!.reportJson).toBe(JSON.stringify(body.report));
    expect(a.body).not.toContain(call.id);
  });

  it("a judge drill gets no memory record, no family report row and no follow-up call (R51)", async () => {
    const t = await api({ start: NY_MORNING });
    const runId = runIdOf(await start(t));
    const call = callOf(t, runId);
    t.repo.addTurn({ callId: call.id, seq: 0, speaker: "scammer", textRedacted: "Hello.", at: t.clock.now().toISOString() });
    await t.stack.callEnd.drillEnded(call, "passed", { pitchDelivered: true, revealSpoken: false });
    await t.get(`/api/judge/${runId}`);
    await t.postDrill.idle();
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM reports").get()).toEqual({ n: 0 });
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM observations").get()).toEqual({ n: 0 });
    expect(await t.memory.recall(hashOf(US_NUMBER))).toEqual([]);
    expect(t.db.prepare("SELECT id FROM calls WHERE outcome IS NULL").all()).toEqual([]);
  });

  it("R61: the stop phrase on a judge call ends the act but never opts the number out; a second judge run then works", async () => {
    const t = await api({ start: NY_MORNING });
    const runId = runIdOf(await start(t));
    const call = callOf(t, runId);
    t.stack.callEnd.stopRequested(call);
    await t.stack.callEnd.drillEnded(call, "stopped", { pitchDelivered: true, revealSpoken: false });
    t.stack.callEnd.stopRequested(call); // late, after the number was erased
    expect(t.repo.isOptedOut(hashOf(US_NUMBER))).toBe(false);
    expect(t.repo.callById(call.id)?.outcome).toBe("stopped");
    const again = await start(t);
    expect(again.statusCode).toBe(202);
  });

  it("the done status carries the scenario's own coach rule in English, so the judge page shows what the coach said (R59)", async () => {
    const t = await api({ start: NY_MORNING });
    const runId = runIdOf(await start(t, { scenarioId: "us_bank_fraud" }));
    const call = callOf(t, runId);
    const at = t.clock.now().toISOString();
    expect((await t.get(`/api/judge/${runId}`)).json()).toEqual({ phase: "calling" });
    t.repo.addTurn({ callId: call.id, seq: 0, speaker: "scammer", textRedacted: "This is the fraud team.", at });
    t.repo.addTurn({ callId: call.id, seq: 1, speaker: "coach", textRedacted: "This was a practice call.", at });
    await t.stack.callEnd.drillEnded(call, "caught", { pitchDelivered: true, revealSpoken: true });
    const body = (await t.get(`/api/judge/${runId}`)).json();
    expect(body.phase).toBe("done");
    expect(body.rule).toBe(scenarioById("us_bank_fraud")!.coachRule);
    expect(body.rule).toBe("Your bank will never ask you to read out a code or your full card number.");
  });

  it("a report that cannot be built or saved still answers done (without the report), and is logged", async () => {
    const t = await api({ start: NY_MORNING });
    const runId = runIdOf(await start(t));
    const call = callOf(t, runId);
    t.repo.addTurn({ callId: call.id, seq: 0, speaker: "scammer", textRedacted: "Hello.", at: t.clock.now().toISOString() });
    await t.stack.callEnd.drillEnded(call, "passed", { pitchDelivered: true, revealSpoken: true });
    t.repo.saveJudgeReport = () => { throw new Error("disk full"); };
    const r = await t.get(`/api/judge/${runId}`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ phase: "done", outcome: "passed", rule: scenarioById(callOf(t, runId).scenarioId)!.coachRule });
    expect(t.log.lines.some((l) => l.level === "error" && /judge report/.test(l.m ?? ""))).toBe(true);
  });

  it("a body over 16 KiB is refused with 413", async () => {
    const t = await api({ start: NY_MORNING });
    expect((await start(t, { padding: "x".repeat(17 * 1024) })).statusCode).toBe(413);
    expect(t.dialer.dialed).toEqual([]);
  });

  it("an unknown run id is 404", async () => {
    const t = await api({ start: NY_MORNING });
    expect((await t.get(`/api/judge/${"A".repeat(22)}`)).statusCode).toBe(404);
    expect((await t.get("/api/judge/nope")).statusCode).toBe(404);
  });
});
