import { describe, expect, it } from "vitest";
import { FakeDialer } from "../../src/calls/dialer.js";
import type { CallRow } from "../../src/domain/types.js";
import { inAllowedWindow } from "../../src/schedule/windows.js";
import { activeEnrollment, claimed, enrollment, HANOI_MORNING, setup } from "./support.js";

const PHONE = "+84901234567";
const noPhoneInLogs = (lines: { o: object; m?: string }[]) => {
  const dump = JSON.stringify(lines);
  expect(dump).not.toContain(PHONE);
  expect(dump).not.toContain("901234567");
};

describe("placeCall", () => {
  it("placeCall refuses an opted-out number", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    t.repo.optOut("hash-lan");
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await t.stack.placeCall(call);
    expect(t.dialer.dialed).toHaveLength(0);
    expect(t.repo.callById(call.id)?.outcome).toBe("skipped");
  });

  it("placeCall refuses a drill without consent", async () => {
    const t = setup();
    // active status but no stored consent
    const { id } = t.repo.createEnrollment(enrollment());
    t.repo.setEnrollmentStatus(id, "active");
    const drill = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await t.stack.placeCall(drill);
    expect(t.dialer.dialed).toHaveLength(0);
    expect(t.repo.callById(drill.id)?.outcome).toBe("skipped");
    // a declined consent is not consent either
    t.repo.addConsent({ enrollmentId: id, at: HANOI_MORNING, heardTextRedacted: "không", agreed: false, windows: [] });
    t.clock.advance(1000);
    const again = claimed(t.repo, t.clock, { enrollmentId: id, kind: "coach_callback", scenarioId: "vn_police", variant: "easy" });
    await t.stack.placeCall(again);
    expect(t.dialer.dialed).toHaveLength(0);
  });

  it("a consent call needs no consent, only an enrollment awaiting it", async () => {
    const t = setup();
    const { id } = t.repo.createEnrollment(enrollment());
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "consent" });
    await t.stack.placeCall(call);
    expect(t.dialer.dialed).toEqual([{ callId: call.id, to: PHONE, kind: "consent" }]);
    expect(t.repo.callById(call.id)?.callSid).toBe("FAKE000001");
    expect(t.repo.callById(call.id)?.outcome).toBeNull();
  });

  it("a claimed call is dialed once even if place is invoked twice", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await Promise.all([t.stack.placeCall(call), t.stack.placeCall(call)]);
    await t.stack.placeCall(call);
    await t.stack.placeCall(t.repo.callById(call.id) as CallRow);
    expect(t.dialer.dialed).toHaveLength(1);
    // and a doubled tick never claims it again
    await Promise.all([t.stack.scheduler.tick(), t.stack.scheduler.tick()]);
    expect(t.dialer.dialed).toHaveLength(1);
  });

  it("never dials in quiet hours", async () => {
    const t = setup({ start: "2026-12-14T15:30:00.000Z" }); // 22:30 in Hanoi
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "coach_callback", scenarioId: "vn_police", variant: "easy" });
    await t.stack.placeCall(call);
    expect(t.dialer.dialed).toHaveLength(0);
    expect(t.repo.callById(call.id)?.outcome).toBe("skipped");
  });

  it("a lifetime-budget refusal closes the call skipped, warns without the number and plans no retry", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    t.repo.addSpend("2026-11-01", 11.9, 0);
    t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: t.clock.now().toISOString() });
    await t.stack.scheduler.tick();
    expect(t.dialer.dialed).toHaveLength(0);
    const calls = t.repo.callsFor(id);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.outcome).toBe("skipped");
    const warn = t.log.lines.find((l) => l.level === "warn");
    expect(warn?.o).toMatchObject({ reason: "budget" });
    noPhoneInLogs(t.log.lines);
    // R66: the enrollment is paused with the reason, so the family page can say why and offer to resume
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "budget" });
  });

  it("R70: a daily-ceiling refusal of a drill pauses nothing and plans the same drill again on a later day, inside the windows", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    t.repo.addSpend("2026-12-14", 2.9, 0); // today's ceiling is 3 USD; the lifetime budget (12) still has room
    const first = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_bank_otp", variant: "hard", dueAt: t.clock.now().toISOString(), attempt: 2 })!;
    await t.stack.scheduler.tick();
    expect(t.dialer.dialed).toHaveLength(0);
    expect(t.repo.callById(first)?.outcome).toBe("skipped");
    expect(t.log.lines.find((l) => l.level === "warn")?.o).toMatchObject({ callId: first, reason: "daily" });
    noPhoneInLogs(t.log.lines);
    const e = t.repo.enrollmentById(id)!;
    expect(e).toMatchObject({ status: "active", pauseReason: null });
    const open = t.repo.callsFor(id).filter((c) => c.claimedAt === null && c.outcome === null);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "drill", scenarioId: "vn_bank_otp", variant: "hard", attempt: 2 });
    const due = new Date(open[0]!.dueAt);
    expect(due.toISOString().slice(0, 10) > "2026-12-14").toBe(true); // a later UTC day: the ceiling has reset
    expect(due.getTime()).toBeGreaterThanOrEqual(t.clock.now().getTime() + 86_400_000);
    expect(inAllowedWindow(due, e.windows, e.tz)).toBe(true);
    // on that day, with room under the ceiling, it rings
    t.clock.at = due;
    await t.stack.scheduler.tick();
    expect(t.dialer.dialed.map((d) => d.callId)).toEqual([open[0]!.id]);
  });

  it("R70: a daily-ceiling refusal of a consent call plans it again the next day (same attempt), still awaiting consent", async () => {
    const t = setup();
    const { id } = t.repo.createEnrollment(enrollment());
    t.repo.addSpend("2026-12-14", 2.9, 0);
    const first = t.repo.scheduleCall({ enrollmentId: id, kind: "consent", dueAt: t.clock.now().toISOString(), attempt: 1 })!;
    await t.stack.scheduler.tick();
    expect(t.dialer.dialed).toHaveLength(0);
    expect(t.repo.callById(first)?.outcome).toBe("skipped");
    const e = t.repo.enrollmentById(id)!;
    expect(e.status).toBe("awaiting_consent");
    const open = t.repo.callsFor(id).filter((c) => c.claimedAt === null && c.outcome === null);
    expect(open.map((c) => [c.kind, c.attempt])).toEqual([["consent", 1]]);
    const due = new Date(open[0]!.dueAt);
    expect(due.getTime()).toBeGreaterThanOrEqual(t.clock.now().getTime() + 86_400_000);
    expect(due.getTime()).toBeLessThanOrEqual(t.clock.now().getTime() + 2 * 86_400_000);
    expect(inAllowedWindow(due, e.windows, e.tz)).toBe(true);
  });

  it("R70, R71: a lifetime-budget refusal pauses a drill and a consent call alike (budget) and plans nothing", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const { id: waiting } = t.repo.createEnrollment(enrollment({ phoneE164: "+84901234568", phoneHash: "hash-mai" }));
    t.repo.addSpend("2026-11-01", 11.9, 0);
    t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: t.clock.now().toISOString() });
    t.repo.scheduleCall({ enrollmentId: waiting, kind: "consent", dueAt: t.clock.now().toISOString(), attempt: 1 });
    await t.stack.scheduler.tick();
    expect(t.dialer.dialed).toHaveLength(0);
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "budget" });
    expect(t.repo.enrollmentById(waiting)).toMatchObject({ status: "paused", pauseReason: "budget" });
    expect(t.repo.callsFor(id).filter((c) => c.outcome === null)).toEqual([]);
    expect(t.repo.callsFor(waiting).map((c) => c.outcome)).toEqual(["skipped"]);
    // a pause by any other reason still needs an active enrollment
    const { id: other } = t.repo.createEnrollment(enrollment({ phoneE164: "+84901234569", phoneHash: "hash-hoa" }));
    expect(t.repo.pauseEnrollment(other, "distress", t.clock.now().toISOString())).toBe(false);
    expect(t.repo.enrollmentById(other)?.status).toBe("awaiting_consent");
  });

  it("R70: drill-now refused by the daily ceiling says so, pauses nothing and leaves the planned drill alone", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const planned = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: new Date(t.clock.now().getTime() + 3 * 86_400_000).toISOString() })!;
    t.repo.addSpend("2026-12-14", 2.9, 0);
    const r = await t.stack.scheduler.drillNow(id);
    expect(r).toMatchObject({ ok: false, reason: "skipped", detail: "daily" });
    expect(t.repo.enrollmentById(id)?.status).toBe("active");
    const open = t.repo.callsFor(id).filter((c) => c.claimedAt === null && c.outcome === null);
    expect(open.map((c) => c.id)).toEqual([planned]);
  });

  it("a dial failure throws, so the tick records failed and plans the same attempt again", async () => {
    const t = setup({ dialer: new FakeDialer({ result: () => ({ ok: false, error: "twilio_21215" }) }) });
    const id = activeEnrollment(t.repo);
    t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: t.clock.now().toISOString() });
    expect(await t.stack.scheduler.tick()).toBe(0);
    const calls = t.repo.callsFor(id);
    expect(calls.map((c) => c.outcome)).toEqual(["failed", null]);
    expect(calls[1]?.attempt).toBe(1);
    noPhoneInLogs(t.log.lines);
  });

  it("a judge call whose number is unknown throws (the scheduler records it failed)", async () => {
    const t = setup({ start: "2026-12-14T08:00:00.000Z", judges: { other: { phoneE164: "+12025550123", parentFirstName: "", childFirstName: "the team" } } });
    const id = t.repo.scheduleCall({ enrollmentId: null, kind: "judge", scenarioId: "us_tax", variant: "easy", dueAt: t.clock.now().toISOString() })!;
    t.repo.claimDueCalls(t.clock.now(), 1);
    const row = t.repo.callById(id)!;
    // the resolver is keyed by call id
    await expect(t.stack.placeCall(row)).rejects.toThrow();
    expect(t.dialer.dialed).toHaveLength(0);
  });

  it("a judge call with a known number is dialed; an opted-out judge number is not", async () => {
    const judges: Record<string, { phoneE164: string; parentFirstName: string; childFirstName: string }> = {};
    const t = setup({ start: "2026-12-14T08:00:00.000Z", judges });
    const a = t.repo.scheduleCall({ enrollmentId: null, kind: "judge", scenarioId: "us_tax", variant: "easy", dueAt: t.clock.now().toISOString() })!;
    judges[a] = { phoneE164: "+12025550123", parentFirstName: "", childFirstName: "the team" };
    t.repo.claimDueCalls(t.clock.now(), 1);
    await t.stack.placeCall(t.repo.callById(a)!);
    expect(t.dialer.dialed).toEqual([{ callId: a, to: "+12025550123", kind: "judge" }]);

    t.clock.advance(1000);
    const b = t.repo.scheduleCall({ enrollmentId: null, kind: "judge", scenarioId: "us_tax", variant: "easy", dueAt: t.clock.now().toISOString() })!;
    judges[b] = { phoneE164: "+12025550199", parentFirstName: "", childFirstName: "the team" };
    t.repo.optOut("hash:+12025550199");
    t.repo.claimDueCalls(t.clock.now(), 1);
    await t.stack.placeCall(t.repo.callById(b)!);
    expect(t.dialer.dialed).toHaveLength(1);
    expect(t.repo.callById(b)?.outcome).toBe("skipped");
  });
});

describe("call end (R36)", () => {
  const consentCall = (t: ReturnType<typeof setup>) => {
    const { id } = t.repo.createEnrollment(enrollment());
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "consent" });
    t.repo.setCallSid(call.id, "CA1");
    return { id, call: t.repo.callById(call.id)! };
  };

  it("consent agreed: consent stored (redacted), windows updated, enrollment active, first drill planned 2 to 7 days out", async () => {
    const t = setup();
    const { id, call } = consentCall(t);
    await t.stack.callEnd.consentEnded(call, { agreed: true, windows: ["evening"], heardText: "vâng, số tôi là 0901234567" });
    const e = t.repo.enrollmentById(id)!;
    expect(e.status).toBe("active");
    expect(e.windows).toEqual(["evening"]);
    expect(t.repo.hasAgreedConsent(id)).toBe(true);
    expect(JSON.stringify(t.repo.consentsFor(id))).not.toContain("0901234567");
    expect(t.repo.callById(call.id)?.outcome).toBe("passed");
    const drills = t.repo.callsFor(id).filter((c) => c.kind === "drill");
    expect(drills).toHaveLength(1);
    const days = (Date.parse(drills[0]!.dueAt) - t.clock.now().getTime()) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(2);
    expect(days).toBeLessThanOrEqual(8);
  });

  it("consent declined: enrollment declined, nothing planned", async () => {
    const t = setup();
    const { id, call } = consentCall(t);
    await t.stack.callEnd.consentEnded(call, { agreed: false, windows: [], heardText: "không" });
    expect(t.repo.enrollmentById(id)?.status).toBe("declined");
    expect(t.repo.hasAgreedConsent(id)).toBe(false);
    expect(t.repo.consentsFor(id)).toHaveLength(1);
    expect(t.repo.callsFor(id).filter((c) => c.claimedAt === null)).toHaveLength(0);
  });

  it("consent unanswered (no answer recorded): the second try is planned", async () => {
    const t = setup();
    const { id, call } = consentCall(t);
    await t.stack.callEnd.consentEnded(call, null);
    expect(t.repo.enrollmentById(id)?.status).toBe("awaiting_consent");
    const pending = t.repo.callsFor(id).filter((c) => c.claimedAt === null);
    expect(pending.map((c) => [c.kind, c.attempt])).toEqual([["consent", 2]]);
  });

  it("an agreed consent never revives an enrollment stopped meanwhile", async () => {
    const t = setup();
    const { id, call } = consentCall(t);
    t.repo.setEnrollmentStatus(id, "stopped");
    await t.stack.callEnd.consentEnded(call, { agreed: true, windows: [], heardText: "yes" });
    expect(t.repo.enrollmentById(id)?.status).toBe("stopped");
    expect(t.repo.callsFor(id).filter((c) => c.kind === "drill")).toHaveLength(0);
  });

  it("a drill outcome is stored and the next drill planned", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await t.stack.callEnd.drillEnded(call, "caught", { pitchDelivered: true, revealSpoken: true });
    expect(t.repo.callById(call.id)?.outcome).toBe("caught");
    const next = t.repo.callsFor(id).filter((c) => c.kind === "drill" && c.claimedAt === null);
    expect(next).toHaveLength(1);
    expect(t.repo.callsFor(id).some((c) => c.kind === "coach_callback")).toBe(false);
  });

  it("a hang-up after the pitch without the reveal heard gets the coach call-back, whatever the outcome", async () => {
    for (const outcome of ["passed", "caught"] as const) {
      const t = setup();
      const id = activeEnrollment(t.repo);
      const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
      await t.stack.callEnd.drillEnded(call, outcome, { pitchDelivered: true, revealSpoken: false });
      const cb = t.repo.callsFor(id).filter((c) => c.kind === "coach_callback");
      expect(cb).toHaveLength(1);
      expect(Date.parse(cb[0]!.dueAt) - t.clock.now().getTime()).toBe(120_000);
    }
  });

  it("no call-back before the pitch; judge drills get no follow-ups and no call-back", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await t.stack.callEnd.drillEnded(call, "inconclusive", { pitchDelivered: false, revealSpoken: false });
    expect(t.repo.callsFor(id).some((c) => c.kind === "coach_callback")).toBe(false);

    const judgeId = t.repo.scheduleCall({ enrollmentId: null, kind: "judge", scenarioId: "us_tax", variant: "easy", dueAt: "2026-12-14T03:00:01.000Z" })!;
    const before = t.repo.callsFor(id).length;
    await t.stack.callEnd.drillEnded(t.repo.callById(judgeId)!, "passed", { pitchDelivered: true, revealSpoken: false });
    expect(t.repo.callById(judgeId)?.outcome).toBe("passed");
    expect(t.repo.callsFor(id)).toHaveLength(before);
  });

  it("finishCall never overwrites an outcome: a voicemail stays voicemail and follow-ups run once", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await t.stack.callEnd.unanswered(call, "voicemail");
    await t.stack.callEnd.drillEnded(call, "inconclusive", { pitchDelivered: true, revealSpoken: false });
    await t.stack.callEnd.unanswered(call, "voicemail");
    expect(t.repo.callById(call.id)?.outcome).toBe("voicemail");
    const pending = t.repo.callsFor(id).filter((c) => c.claimedAt === null);
    expect(pending.map((c) => [c.kind, c.attempt])).toEqual([["drill", 2]]);
  });

  it("the stop phrase stops the enrollment and stores the opt-out by phone hash", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    t.stack.callEnd.stopRequested(call);
    expect(t.repo.enrollmentById(id)?.status).toBe("stopped");
    expect(t.repo.isOptedOut("hash-lan")).toBe(true);
    await t.stack.callEnd.drillEnded(call, "stopped", { pitchDelivered: true, revealSpoken: false });
    expect(t.repo.callsFor(id).filter((c) => c.claimedAt === null)).toHaveLength(0);
  });

  it("R66: a drill stopped because the parent sounded upset pauses the enrollment (distress), no opt-out, nothing planned", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    t.repo.addTurn({ callId: call.id, seq: 0, speaker: "scammer", textRedacted: "Alô.", at: t.clock.now().toISOString() });
    await t.stack.callEnd.drillEnded(call, "stopped", { pitchDelivered: true, revealSpoken: false, distress: true });
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "distress" });
    expect(t.repo.isOptedOut("hash-lan")).toBe(false);
    expect(t.repo.callsFor(id).filter((c) => c.outcome === null)).toEqual([]);
  });

  it("the coach call-back is told what happened, from the drill's redacted turns", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const drill = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    t.repo.addTurn({ callId: drill.id, seq: 0, speaker: "parent", textRedacted: "A lô", at: HANOI_MORNING });
    t.repo.addTurn({ callId: drill.id, seq: 1, speaker: "scammer", textRedacted: "Tôi gọi từ cơ quan điều tra.", at: HANOI_MORNING });
    t.repo.addTurn({ callId: drill.id, seq: 2, speaker: "parent", textRedacted: "Tôi không tin, tôi cúp máy đây.", at: HANOI_MORNING });
    await t.stack.callEnd.drillEnded(drill, "passed", { pitchDelivered: true, revealSpoken: false });
    const cb = t.repo.callsFor(id).find((c) => c.kind === "coach_callback")!;
    const text = t.stack.whatHappenedFor(cb);
    expect(text).toContain("hung up");
    expect(text).toContain("Parent: Tôi không tin, tôi cúp máy đây.");
    expect(text).toContain("Caller: Tôi gọi từ cơ quan điều tra.");
  });

  it("R76 review #1: after a refusal before the pitch, the call-back is told the parent refused, never that they had not decided", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const drill = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    t.repo.addTurn({ callId: drill.id, seq: 0, speaker: "parent", textRedacted: "Đừng gọi cho tôi nữa!", at: HANOI_MORNING });
    t.repo.addTurn({ callId: drill.id, seq: 1, speaker: "scammer", textRedacted: "Dạ, vậy thôi ạ.", at: HANOI_MORNING });
    await t.stack.callEnd.drillEnded(drill, "inconclusive", { pitchDelivered: true, revealSpoken: false, refusedEarly: true });
    expect(t.repo.callById(drill.id)?.refusedEarly).toBe(true);
    const cb = t.repo.callsFor(id).find((c) => c.kind === "coach_callback")!;
    const text = t.stack.whatHappenedFor(cb);
    expect(text).toContain("told the practice caller to stop or go away before the caller had asked for anything");
    expect(text).not.toContain("before the parent had decided");
  });

  it("an inconclusive drill without an early refusal keeps the 'had not decided' call-back line, and refusedEarly is false", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const drill = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    t.repo.addTurn({ callId: drill.id, seq: 0, speaker: "scammer", textRedacted: "Alô.", at: HANOI_MORNING });
    await t.stack.callEnd.drillEnded(drill, "inconclusive", { pitchDelivered: true, revealSpoken: false });
    expect(t.repo.callById(drill.id)?.refusedEarly).toBe(false);
    const cb = t.repo.callsFor(id).find((c) => c.kind === "coach_callback")!;
    expect(t.stack.whatHappenedFor(cb)).toContain("before the parent had decided");
  });

  it("no coach call-back after a stopped drill (R41), even when the reveal was not heard", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    // distress: stopped without the stop phrase, so the number is not opted out
    await t.stack.callEnd.drillEnded(call, "stopped", { pitchDelivered: true, revealSpoken: false });
    expect(t.repo.isOptedOut("hash-lan")).toBe(false);
    expect(t.repo.callsFor(id).some((c) => c.kind === "coach_callback")).toBe(false);
  });

  it("a stop request on the consent call declines and opts the number out", async () => {
    const t = setup();
    const { id, call } = consentCall(t);
    await t.stack.callEnd.consentEnded(call, { agreed: false, windows: [], heardText: "đừng gọi nữa" }, { stopRequested: true });
    expect(t.repo.enrollmentById(id)?.status).toBe("declined");
    expect(t.repo.isOptedOut("hash-lan")).toBe(true);
  });

  it("a restart mid-drill: the completed status alone plans the call-back from the stored turns", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    t.repo.setCallSid(call.id, "CA7");
    t.repo.addTurn({ callId: call.id, seq: 0, speaker: "parent", textRedacted: "A lô", at: HANOI_MORNING });
    t.repo.addTurn({ callId: call.id, seq: 1, speaker: "scammer", textRedacted: "Tôi gọi từ cơ quan điều tra.", at: HANOI_MORNING });
    // this process never dialed it (no live state): only the status callback arrives
    expect(await t.stack.live.onStatus(call.id, { callSid: "CA7", status: "completed", durationSec: 40, to: null })).toBe(true);
    expect(t.repo.callById(call.id)?.outcome).toBe("inconclusive");
    expect(t.repo.callsFor(id).filter((c) => c.kind === "coach_callback")).toHaveLength(1);

    // with a coach line stored, the reveal was heard: no call-back
    const u = setup();
    const id2 = activeEnrollment(u.repo);
    const c2 = claimed(u.repo, u.clock, { enrollmentId: id2, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    u.repo.setCallSid(c2.id, "CA8");
    u.repo.addTurn({ callId: c2.id, seq: 0, speaker: "scammer", textRedacted: "Tôi gọi từ cơ quan điều tra.", at: HANOI_MORNING });
    u.repo.addTurn({ callId: c2.id, seq: 1, speaker: "coach", textRedacted: "Đây là cuộc gọi tập.", at: HANOI_MORNING });
    await u.stack.live.onStatus(c2.id, { callSid: "CA8", status: "completed", durationSec: 40, to: null });
    expect(u.repo.callsFor(id2).some((c) => c.kind === "coach_callback")).toBe(false);
  });

  it("a dialed call whose relay close and status were both lost is closed by the tick, and drill-now works again", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await t.stack.placeCall(call);
    expect(await t.stack.scheduler.drillNow(id)).toEqual({ ok: false, reason: "busy" });
    t.clock.advance(14 * 60_000);
    await t.stack.scheduler.tick();
    expect(t.repo.callById(call.id)?.outcome).toBeNull(); // not yet: Twilio's limit plus the margin has not passed
    t.clock.advance(2 * 60_000);
    await t.stack.scheduler.tick();
    expect(t.repo.callById(call.id)?.outcome).toBe("inconclusive");
    // afterDrill ran: the next drill is planned
    expect(t.repo.callsFor(id).filter((c) => c.kind === "drill" && c.claimedAt === null)).toHaveLength(1);
    const again = await t.stack.scheduler.drillNow(id);
    expect(again).toMatchObject({ ok: true, status: "dialing" });
  });

  it("a call closed by the sweep is metered: answered time when anything was said, capped at the time limit; a ring only is $0", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const talked = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await t.stack.placeCall(talked);
    t.repo.addTurn({ callId: talked.id, seq: 0, speaker: "parent", textRedacted: "A lô", at: HANOI_MORNING });
    const { id: other } = t.repo.createEnrollment(enrollment({ phoneHash: "hash-2", phoneE164: "+84907654321" }));
    const silent = claimed(t.repo, t.clock, { enrollmentId: other, kind: "consent" });
    await t.stack.placeCall(silent);
    t.clock.advance(16 * 60_000);
    await t.stack.scheduler.tick();
    // 600 s cap: ten VN minutes plus AMD for the answered call; nothing for the one that only rang
    expect(t.repo.spendTotal().twilioUsd).toBeCloseTo(10 * 0.265 + 0.0075, 6);
    expect(t.repo.callById(talked.id)?.durationSec).toBe(600);
    expect(t.repo.callById(silent.id)?.durationSec).toBe(0);
    // a late final status never bills it twice
    await t.stack.live.onStatus(talked.id, { callSid: t.repo.callById(talked.id)!.callSid!, status: "completed", durationSec: 300, to: "+84901234567" });
    expect(t.repo.spendTotal().twilioUsd).toBeCloseTo(10 * 0.265 + 0.0075, 6);
  });
});

describe("no unhandled rejections", () => {
  it("a throwing call ending after the close grace is logged, never an unhandled rejection", async () => {
    const seen: unknown[] = [];
    const onUnhandled = (r: unknown) => void seen.push(r);
    process.on("unhandledRejection", onUnhandled);
    try {
      const t = setup({ over: { relayCloseGraceMs: 10 } });
      const id = activeEnrollment(t.repo);
      const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
      await t.stack.placeCall(call);
      const sid = t.repo.callById(call.id)!.callSid!;
      await t.stack.live.onAmd(call.id, { callSid: sid, answeredBy: "human" });
      t.stack.live.bind(call.id, { release() {}, mute() {}, end: async () => { throw new Error("boom"); } });
      await t.stack.live.onStatus(call.id, { callSid: sid, status: "completed", durationSec: 30, to: null });
      await new Promise((r) => setTimeout(r, 60));
      expect(seen).toEqual([]);
      expect(t.log.lines.some((l) => l.level === "error" && JSON.stringify(l.o).includes("boom"))).toBe(true);
      // the direct relay-close path never rejects either
      t.stack.live.bind(call.id, { release() {}, mute() {}, end: async () => { throw new Error("boom2"); } });
      await expect(t.stack.live.relayClosed(call.id)).resolves.toBeUndefined();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("CallEnd never throws when the database write fails", async () => {
    const t = setup();
    const id = activeEnrollment(t.repo);
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    t.repo.finishCall = () => { throw new Error("disk full"); };
    await expect(t.stack.callEnd.drillEnded(call, "passed", { pitchDelivered: true, revealSpoken: false })).resolves.toBeUndefined();
    await expect(t.stack.callEnd.unanswered(call, "no_answer")).resolves.toBeUndefined();
    expect(t.repo.callsFor(id).some((c) => c.kind === "coach_callback")).toBe(false);
  });
});

