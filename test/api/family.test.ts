import { afterEach, describe, expect, it, vi } from "vitest";
import { inAllowedWindow } from "../../src/schedule/windows.js";
import type { FamilyReport } from "../../src/report/build-report.js";
import { buildReport } from "../../src/report/build-report.js";
import { scenarios } from "../../src/scenarios/catalog.js";
import { maskUrl } from "../../src/server.js";
import { api, closeAll, enrollBody, hashOf, tokenOf, VN_NUMBER } from "./support.js";

afterEach(closeAll);

const DAY = 86_400_000;
const vnPolice = scenarios.find((s) => s.id === "vn_police")!;

/** An enrollment made through the API, then consented and active, with its family token. */
async function enrolled(t: Awaited<ReturnType<typeof api>>) {
  const r = await t.post("/api/enroll", enrollBody());
  const token = tokenOf(r.json().familyUrl);
  const e = t.repo.enrollmentByToken(token)!;
  return { token, id: e.id };
}

function activate(t: Awaited<ReturnType<typeof api>>, id: string) {
  t.repo.addConsent({ enrollmentId: id, at: t.clock.now().toISOString(), heardTextRedacted: "vâng", agreed: true, windows: ["morning"] });
  t.repo.setEnrollmentStatus(id, "active");
  // the consent call is done
  for (const c of t.repo.callsFor(id)) if (c.outcome === null) t.repo.finishCall(c.id, { outcome: "passed" });
}

/** A drill that happened: claimed, turns stored, closed, with its saved family report. */
function pastDrill(t: Awaited<ReturnType<typeof api>>, id: string, dueAt: string, outcome: "passed" | "caught", withReport = true) {
  const callId = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt })!;
  t.repo.claimCall(callId, new Date(dueAt));
  t.repo.addTurn({ callId, seq: 0, speaker: "parent", textRedacted: "A lô", at: dueAt });
  t.repo.addTurn({ callId, seq: 1, speaker: "scammer", textRedacted: "Tôi gọi từ cơ quan điều tra.", at: dueAt });
  t.repo.addTurn({ callId, seq: 2, speaker: "coach", textRedacted: "Đây là cuộc gọi tập.", at: dueAt });
  t.repo.finishCall(callId, { outcome, startedAt: dueAt });
  if (withReport) {
    const report = buildReport({ outcome, scenario: vnPolice, signs: { noticed: [], missed: [] }, parentFirstName: "Lan", lang: "vi", revealSpoken: true, at: dueAt });
    t.repo.saveReport(callId, JSON.stringify(report));
  }
  return callId;
}

describe("GET /api/family/:token", () => {
  it("family page never includes the phone", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    const past = pastDrill(t, id, new Date(t.clock.now().getTime() - 3 * DAY).toISOString(), "passed");
    const future = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_bank_otp", variant: "easy", dueAt: new Date(t.clock.now().getTime() + 2 * DAY).toISOString() })!;
    const r = await t.get(`/api/family/${token}`);
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(Object.keys(body).sort()).toEqual(["nextDrillThisWeek", "parentFirstName", "pauseReason", "reports", "status", "unconfirmed"]);
    expect(body).toMatchObject({ parentFirstName: "Lan", status: "active", nextDrillThisWeek: true });
    const raw = r.body;
    for (const secret of [VN_NUMBER, "912345678", "0912", hashOf(VN_NUMBER), id, past, future, "vn_bank_otp"]) expect(raw).not.toContain(secret);
    // no time of a future drill anywhere
    expect(raw).not.toContain(t.repo.callById(future)!.dueAt.slice(0, 13));
  });

  it("reports come from saved drill reports only, newest first; consent and coach rows never count (R43)", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    const now = t.clock.now().getTime();
    pastDrill(t, id, new Date(now - 10 * DAY).toISOString(), "caught");
    pastDrill(t, id, new Date(now - 2 * DAY).toISOString(), "passed");
    // a stray report keyed by the consent call must never appear as a drill
    const consent = t.repo.callsFor(id).find((c) => c.kind === "consent")!;
    t.repo.saveReport(consent.id, JSON.stringify({ outcome: "passed", scenarioId: "vn_police" }));
    const body = (await t.get(`/api/family/${token}`)).json() as { reports: FamilyReport[] };
    expect(body.reports.map((x) => x.outcome)).toEqual(["passed", "caught"]);
    expect(body.reports[0]).toMatchObject({ scenarioId: "vn_police", scenarioTitle: vnPolice.title, parentNeedsTelling: false });
  });

  it("nextDrillThisWeek is a yes/no only: false when the next drill is more than 7 days out or the parent has not agreed", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    expect((await t.get(`/api/family/${token}`)).json()).toMatchObject({ status: "awaiting_consent", nextDrillThisWeek: false });
    activate(t, id);
    t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: new Date(t.clock.now().getTime() + 9 * DAY).toISOString() });
    expect((await t.get(`/api/family/${token}`)).json()).toMatchObject({ status: "active", nextDrillThisWeek: false });
  });

  it("lists drills closed with no turns as unconfirmed, with their time only (R53, R46)", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    const sweptAt = new Date(t.clock.now().getTime() - 4 * DAY).toISOString();
    const swept = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: sweptAt })!;
    t.repo.claimCall(swept, new Date(sweptAt));
    t.repo.beginDial(swept, sweptAt);
    t.repo.finishCall(swept, { outcome: "inconclusive" }); // the sweep: no turns, no duration
    const missed = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: new Date(t.clock.now().getTime() - 5 * DAY).toISOString() })!;
    t.repo.finishCall(missed, { outcome: "no_answer" });
    pastDrill(t, id, new Date(t.clock.now().getTime() - 1 * DAY).toISOString(), "passed");
    const body = (await t.get(`/api/family/${token}`)).json();
    expect(body.unconfirmed).toEqual([{ at: sweptAt }]);
    expect(body.reports).toHaveLength(1);
  });

  it("request logs mask the family token and the judge run id", () => {
    const token = "A".repeat(43);
    expect(maskUrl(`/api/family/${token}`)).toBe("/api/family/[token]");
    expect(maskUrl(`/api/family/${token}/stop`)).toBe("/api/family/[token]/stop");
    expect(maskUrl("/api/judge/BBBBBBBBBBBBBBBBBBBBBB")).toBe("/api/judge/[run]");
    expect(maskUrl(`/family/${token}`)).toBe("/family/[token]");
    expect(maskUrl(`/family/${token}?x=1`)).toBe("/family/[token]?x=1");
    expect(maskUrl("/twiml/outbound?callId=x")).toBe("/twiml/outbound?callId=x");
  });

  it("an unknown or malformed token is 404", async () => {
    const t = await api();
    expect((await t.get(`/api/family/${"A".repeat(43)}`)).statusCode).toBe(404);
    expect((await t.get("/api/family/short")).statusCode).toBe(404);
    expect((await t.post(`/api/family/${"A".repeat(43)}/stop`, {})).statusCode).toBe(404);
  });
});

describe("final fix I4 (R63): who still needs telling is worked out when the page is read", () => {
  /** A drill the parent answered and hung up on after the pitch, before hearing the reveal; closed through CallEnd. */
  async function hungUpDrill(t: Awaited<ReturnType<typeof api>>, id: string) {
    const at = t.clock.now().toISOString();
    const callId = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: at })!;
    const call = t.repo.claimCall(callId, t.clock.now())!;
    t.repo.addTurn({ callId, seq: 0, speaker: "parent", textRedacted: "A lô", at });
    t.repo.addTurn({ callId, seq: 1, speaker: "scammer", textRedacted: "Tôi gọi từ cơ quan điều tra.", at });
    await t.stack.callEnd.drillEnded(call, "passed", { pitchDelivered: true, revealSpoken: false });
    await t.postDrill.idle();
    return callId;
  }
  const page = async (t: Awaited<ReturnType<typeof api>>, token: string) => (await t.get(`/api/family/${token}`)).json() as { reports: FamilyReport[] };
  const callbackOf = (t: Awaited<ReturnType<typeof api>>, id: string) => t.repo.callsFor(id).find((c) => c.kind === "coach_callback");

  it("the call-back was skipped for quiet hours: please tell", async () => {
    const t = await api({ start: "2026-12-14T13:59:00.000Z" }); // 20:59 in Hanoi: the call-back would fall at 21:01
    const { token, id } = await enrolled(t);
    activate(t, id);
    await hungUpDrill(t, id);
    expect(callbackOf(t, id)).toBeUndefined();
    const [r] = (await page(t, token)).reports;
    expect(r).toMatchObject({ outcome: "passed", parentNeedsTelling: true, tellParent: "Please tell Lan this was a practice call you set up." });
  });

  it("a call-back is still due: nobody needs telling yet", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    await hungUpDrill(t, id);
    expect(callbackOf(t, id)?.outcome).toBeNull();
    expect((await page(t, token)).reports[0]).toMatchObject({ parentNeedsTelling: false, tellParent: null });
  });

  it("the call-back went unanswered (it is never tried again): please tell", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    await hungUpDrill(t, id);
    t.clock.advance(3 * 60_000);
    const cb = t.repo.claimDueCalls(t.clock.now(), 10).find((c) => c.kind === "coach_callback")!;
    await t.stack.callEnd.unanswered(cb, "no_answer");
    expect((await page(t, token)).reports[0]).toMatchObject({ parentNeedsTelling: true });
  });

  it("the call-back was answered and said it was practice: nobody needs telling", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    await hungUpDrill(t, id);
    t.clock.advance(3 * 60_000);
    const cb = t.repo.claimDueCalls(t.clock.now(), 10).find((c) => c.kind === "coach_callback")!;
    t.repo.addTurn({ callId: cb.id, seq: 0, speaker: "coach", textRedacted: "Đây là cuộc gọi của buổi tập an toàn.", at: t.clock.now().toISOString() });
    await t.stack.callEnd.coachEnded(cb, false);
    expect((await page(t, token)).reports[0]).toMatchObject({ parentNeedsTelling: false, tellParent: null });
  });
});

describe("final fix I7 (R66): paused practice calls and the resume button", () => {
  it("the page says paused and why; resume makes it active and plans the next drill normally", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    t.repo.pauseEnrollment(id, "distress", t.clock.now().toISOString());
    expect((await t.get(`/api/family/${token}`)).json()).toMatchObject({ status: "paused", pauseReason: "distress", nextDrillThisWeek: false });
    const r = await t.post(`/api/family/${token}/resume`, {});
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: "active" });
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "active", pauseReason: null });
    const drills = t.repo.callsFor(id).filter((c) => c.kind === "drill" && c.outcome === null);
    expect(drills).toHaveLength(1);
    expect(Date.parse(drills[0]!.dueAt)).toBeGreaterThanOrEqual(t.clock.now().getTime() + 2 * DAY);
    expect((await t.get(`/api/family/${token}`)).json()).toMatchObject({ status: "active", pauseReason: null });
  });

  it("resume is refused (409 not_paused) unless the calls are paused, and never revives a stopped number", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    expect((await t.post(`/api/family/${token}/resume`, {})).json()).toMatchObject({ error: "not_paused" });
    activate(t, id);
    expect((await t.post(`/api/family/${token}/resume`, {})).statusCode).toBe(409);
    t.repo.pauseEnrollment(id, "budget", t.clock.now().toISOString());
    t.repo.optOut(hashOf(VN_NUMBER));
    expect((await t.post(`/api/family/${token}/resume`, {})).statusCode).toBe(409);
    expect(t.repo.enrollmentById(id)?.status).toBe("paused");
    expect((await t.post(`/api/family/${"A".repeat(43)}/resume`, {})).statusCode).toBe(404);
  });

  it("a paused number still holds its enrollment: a second sign-up is 409", async () => {
    const t = await api();
    const { id } = await enrolled(t);
    activate(t, id);
    t.repo.pauseEnrollment(id, "failures", t.clock.now().toISOString());
    expect((await t.post("/api/enroll", enrollBody({ childFirstName: "Hoa" }))).json().error).toBe("already_enrolled");
  });

  it("the stop button works on paused calls too", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    t.repo.pauseEnrollment(id, "distress", t.clock.now().toISOString());
    expect((await t.post(`/api/family/${token}/stop`, {})).json()).toEqual({ status: "stopped" });
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "stopped", pauseReason: null });
  });
});

describe("owner fix N1: resume after a pause that closed a drill planned for a later day", () => {
  /** An active enrollment whose next drill is planned 4 days out, and a drill (the owner's drill-now) that ends with the parent upset. */
  async function pausedWithFutureDrill() {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    const later = t.repo.scheduleCall({
      enrollmentId: id, kind: "drill", scenarioId: "vn_bank_otp", variant: "easy", dueAt: new Date(t.clock.now().getTime() + 4 * DAY).toISOString(),
    })!;
    const nowId = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: t.clock.now().toISOString() })!;
    const call = t.repo.claimCall(nowId, t.clock.now())!;
    await t.stack.callEnd.drillEnded(call, "stopped", { pitchDelivered: true, revealSpoken: true, distress: true });
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "distress" });
    expect(t.repo.callById(later)).toMatchObject({ outcome: "skipped", claimedAt: t.clock.now().toISOString() });
    return { t, token, id };
  }

  it("resume plans a new unclaimed drill inside the parent's windows, and the page says so", async () => {
    const { t, token, id } = await pausedWithFutureDrill();
    t.clock.advance(60 * 60_000);
    const r = await t.post(`/api/family/${token}/resume`, {});
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: "active" });
    const open = t.repo.callsFor(id).filter((c) => c.kind === "drill" && c.claimedAt === null && c.outcome === null);
    expect(open).toHaveLength(1);
    const e = t.repo.enrollmentById(id)!;
    const due = new Date(open[0]!.dueAt);
    expect(inAllowedWindow(due, e.windows, e.tz)).toBe(true);
    expect(due.getTime()).toBeGreaterThanOrEqual(t.clock.now().getTime() + 2 * DAY);
  });

  it("if no drill can be planned, resume says so (503 not_planned) and the calls stay paused with their reason", async () => {
    const { t, token, id } = await pausedWithFutureDrill();
    vi.spyOn(t.stack.scheduler, "afterResume").mockResolvedValue(null);
    const r = await t.post(`/api/family/${token}/resume`, {});
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ error: "not_planned" });
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "distress" });
    expect((await t.get(`/api/family/${token}`)).json()).toMatchObject({ status: "paused", pauseReason: "distress" });
    // pressing it again once planning works resumes normally
    vi.restoreAllMocks();
    expect((await t.post(`/api/family/${token}/resume`, {})).json()).toEqual({ status: "active" });
  });
});

describe("round 2 (R71): a spent budget", () => {
  it("a consent call refused by the lifetime budget pauses the enrollment (budget); resume is refused and nothing is planned", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    t.repo.addSpend("2026-11-01", 11.9, 0);
    await t.stack.scheduler.tick();
    expect(t.dialer.dialed).toEqual([]);
    expect((await t.get(`/api/family/${token}`)).json()).toMatchObject({ status: "paused", pauseReason: "budget", nextDrillThisWeek: false });
    const r = await t.post(`/api/family/${token}/resume`, {});
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: "budget_spent" });
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "budget" });
    expect(t.repo.callsFor(id).filter((c) => c.outcome === null)).toEqual([]);
  });

  it("a drill paused for the budget cannot be resumed either", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    t.repo.pauseEnrollment(id, "budget", t.clock.now().toISOString());
    expect((await t.post(`/api/family/${token}/resume`, {})).json()).toMatchObject({ error: "budget_spent" });
    expect(t.repo.enrollmentById(id)?.status).toBe("paused");
  });
});

describe("round 2 M3: a planner that throws during resume", () => {
  it("takes the not_planned path: still paused with its reason, 503", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    t.repo.pauseEnrollment(id, "failures", t.clock.now().toISOString());
    vi.spyOn(t.stack.scheduler, "afterResume").mockRejectedValue(new Error("db busy"));
    const r = await t.post(`/api/family/${token}/resume`, {});
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ error: "not_planned" });
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "failures" });
    vi.restoreAllMocks();
  });
});

describe("POST /api/family/:token/stop", () => {
  it("stop cancels pending calls", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    activate(t, id);
    const soon = new Date(t.clock.now().getTime() + 60_000).toISOString();
    const drill = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: soon })!;
    const callback = t.repo.scheduleCall({ enrollmentId: id, kind: "coach_callback", scenarioId: "vn_police", variant: "easy", dueAt: soon })!;
    const r = await t.post(`/api/family/${token}/stop`, {});
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: "stopped" });
    expect(t.repo.enrollmentById(id)?.status).toBe("stopped");
    expect(t.repo.isOptedOut(hashOf(VN_NUMBER))).toBe(true);
    expect(t.repo.callById(drill)?.outcome).toBe("skipped");
    expect(t.repo.callById(callback)?.outcome).toBe("skipped");
    expect(t.repo.callsFor(id).filter((c) => c.outcome === null)).toEqual([]);
    // nothing rings afterwards
    t.clock.advance(5 * 60_000);
    await t.stack.scheduler.tick();
    expect(t.dialer.dialed).toEqual([]);
    // pressing it again is harmless
    expect((await t.post(`/api/family/${token}/stop`, {})).json()).toEqual({ status: "stopped" });
    expect((await t.get(`/api/family/${token}`)).json()).toMatchObject({ status: "stopped", nextDrillThisWeek: false });
  });

  it("stop before consent cancels the consent call too", async () => {
    const t = await api();
    const { token, id } = await enrolled(t);
    await t.post(`/api/family/${token}/stop`, {});
    expect(t.repo.callsFor(id).map((c) => c.outcome)).toEqual(["skipped"]);
    await t.stack.scheduler.tick();
    expect(t.dialer.dialed).toEqual([]);
  });
});
