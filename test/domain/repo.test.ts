import { describe, expect, it } from "vitest";
import { openDb } from "../../src/domain/db.js";
import { Repo } from "../../src/domain/repo.js";
import type { NewEnrollment } from "../../src/domain/types.js";

const enr = (over: Partial<NewEnrollment> = {}): NewEnrollment => ({
  phoneE164: "+84901234567", phoneHash: "hash-a", parentFirstName: "Lan", childFirstName: "Minh", relationship: "mother",
  lang: "vi", region: "VN", tz: "Asia/Ho_Chi_Minh", windows: ["morning"], ...over,
});
const fresh = () => new Repo(openDb(":memory:"));

describe("repo", () => {
  it("a second active enrollment for the same phone hash is refused", () => {
    const repo = fresh();
    const first = repo.createEnrollment(enr());
    expect(() => repo.createEnrollment(enr())).toThrow();
    repo.setEnrollmentStatus(first.id, "declined");
    expect(() => repo.createEnrollment(enr())).not.toThrow();
  });

  it("claimDueCalls never returns the same call twice across two claims", () => {
    const repo = fresh();
    const { id } = repo.createEnrollment(enr());
    for (let i = 0; i < 3; i++) repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: `2026-12-1${i}T10:00:00.000Z` });
    repo.scheduleCall({ enrollmentId: id, kind: "consent", dueAt: "2027-01-01T00:00:00.000Z" });
    const now = new Date("2026-12-20T00:00:00.000Z");
    const a = repo.claimDueCalls(now, 2);
    const b = repo.claimDueCalls(now, 10);
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(1);
    expect(new Set([...a, ...b].map((c) => c.id)).size).toBe(3);
    expect(a[0]!.claimedAt).not.toBeNull();
    expect(repo.claimDueCalls(now, 10)).toHaveLength(0);
  });

  it("scheduleCall returns null for a duplicate (enrollment, kind, due_at)", () => {
    const repo = fresh();
    const { id } = repo.createEnrollment(enr());
    const c = { enrollmentId: id, kind: "drill" as const, dueAt: "2026-12-20T10:00:00.000Z" };
    expect(repo.scheduleCall(c)).toEqual(expect.any(String));
    expect(repo.scheduleCall(c)).toBeNull();
  });

  it("enrollmentByToken finds by token and never stores the raw token", () => {
    const db = openDb(":memory:");
    const repo = new Repo(db);
    const { id, familyToken } = repo.createEnrollment(enr());
    expect(repo.enrollmentByToken(familyToken)?.id).toBe(id);
    expect(repo.enrollmentByToken("nope")).toBeNull();
    const dump = JSON.stringify(db.prepare("SELECT * FROM enrollments").all());
    expect(dump).not.toContain(familyToken);
    expect(familyToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("finishCall records the outcome and keeps fields it is not given", () => {
    const repo = fresh();
    const { id } = repo.createEnrollment(enr());
    const callId = repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: "2026-12-20T10:00:00.000Z", scenarioId: "s1" })!;
    expect(repo.beginDial(callId, "2026-12-20T10:00:01.000Z")).toBe(true);
    repo.setCallSid(callId, "CA1");
    expect(repo.finishCall(callId, { outcome: "passed", endedAt: "2026-12-20T10:03:00.000Z", durationSec: 179 })).toBe(true);
    expect(repo.callById(callId)).toMatchObject({
      outcome: "passed", callSid: "CA1", startedAt: "2026-12-20T10:00:01.000Z", endedAt: "2026-12-20T10:03:00.000Z", durationSec: 179, scenarioId: "s1", attempt: 1,
    });
    expect(repo.callsFor(id)).toHaveLength(1);
    expect(repo.callById("missing")).toBeNull();
  });

  it("finishCall never overwrites an outcome", () => {
    const repo = fresh();
    const { id } = repo.createEnrollment(enr());
    const callId = repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: "2026-12-20T10:00:00.000Z" })!;
    expect(repo.finishCall(callId, { outcome: "voicemail", callSid: "CA1" })).toBe(true);
    expect(repo.finishCall(callId, { outcome: "passed", callSid: "CA2", durationSec: 5 })).toBe(false);
    expect(repo.callById(callId)).toMatchObject({ outcome: "voicemail", callSid: "CA1", durationSec: null });
  });

  it("beginDial lets one caller dial a call, once; recordEnd stores the end once", () => {
    const repo = fresh();
    const { id } = repo.createEnrollment(enr());
    const callId = repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: "2026-12-20T10:00:00.000Z" })!;
    expect(repo.beginDial(callId, "2026-12-20T10:00:00.000Z")).toBe(true);
    expect(repo.beginDial(callId, "2026-12-20T10:00:00.000Z")).toBe(false);
    expect(repo.recordEnd(callId, { durationSec: 61, endedAt: "2026-12-20T10:01:01.000Z" })).toBe(true);
    expect(repo.recordEnd(callId, { durationSec: 99, endedAt: "2026-12-20T10:02:00.000Z" })).toBe(false);
    expect(repo.callById(callId)).toMatchObject({ durationSec: 61, endedAt: "2026-12-20T10:01:01.000Z" });
    const done = repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: "2026-12-21T10:00:00.000Z" })!;
    repo.finishCall(done, { outcome: "skipped" });
    expect(repo.beginDial(done, "2026-12-21T10:00:00.000Z")).toBe(false);
  });

  it("consents: hasAgreedConsent needs an agreed row; windows can be updated", () => {
    const repo = fresh();
    const { id } = repo.createEnrollment(enr());
    expect(repo.hasAgreedConsent(id)).toBe(false);
    repo.addConsent({ enrollmentId: id, at: "2026-12-14T03:00:00.000Z", heardTextRedacted: "không", agreed: false, windows: [] });
    expect(repo.hasAgreedConsent(id)).toBe(false);
    repo.addConsent({ enrollmentId: id, at: "2026-12-15T03:00:00.000Z", heardTextRedacted: "vâng", agreed: true, windows: ["evening"] });
    expect(repo.hasAgreedConsent(id)).toBe(true);
    expect(repo.consentsFor(id).map((c) => c.agreed)).toEqual([false, true]);
    repo.setEnrollmentWindows(id, ["evening"]);
    expect(repo.enrollmentById(id)?.windows).toEqual(["evening"]);
  });

  it("claimCall claims one unclaimed call; staleClaims finds claimed calls with no sid and no outcome", () => {
    const repo = fresh();
    const { id } = repo.createEnrollment(enr());
    const a = repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: "2026-12-20T10:00:00.000Z" })!;
    const b = repo.scheduleCall({ enrollmentId: id, kind: "consent", dueAt: "2026-12-20T10:00:00.000Z" })!;
    const c = repo.scheduleCall({ enrollmentId: id, kind: "coach_callback", dueAt: "2026-12-20T10:00:00.000Z" })!;
    expect(repo.claimCall(a, new Date("2026-12-20T10:00:00.000Z"))?.claimedAt).toBe("2026-12-20T10:00:00.000Z");
    expect(repo.claimCall(a, new Date("2026-12-20T10:05:00.000Z"))).toBeNull();
    repo.claimCall(b, new Date("2026-12-20T10:00:00.000Z"));
    repo.setCallSid(b, "CA1");
    repo.claimCall(c, new Date("2026-12-20T10:20:00.000Z"));
    expect(repo.staleClaims(new Date("2026-12-20T10:15:00.000Z")).map((x) => x.id)).toEqual([a]);
  });

  it("addTurn and turnsFor return turns in order and refuse a repeated seq", () => {
    const repo = fresh();
    const { id } = repo.createEnrollment(enr());
    const callId = repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: "2026-12-20T10:00:00.000Z" })!;
    repo.addTurn({ callId, seq: 2, speaker: "parent", textRedacted: "no", at: "2026-12-20T10:00:03.000Z" });
    repo.addTurn({ callId, seq: 1, speaker: "scammer", textRedacted: "hello", at: "2026-12-20T10:00:02.000Z" });
    expect(repo.turnsFor(callId).map((t) => [t.seq, t.speaker, t.textRedacted])).toEqual([[1, "scammer", "hello"], [2, "parent", "no"]]);
    expect(() => repo.addTurn({ callId, seq: 1, speaker: "coach", textRedacted: "x", at: "t" })).toThrow();
    expect(repo.turnsFor("other")).toEqual([]);
  });

  it("optOut stores by hash, is idempotent and isOptedOut reads it", () => {
    const repo = fresh();
    expect(repo.isOptedOut("h1")).toBe(false);
    repo.optOut("h1");
    repo.optOut("h1");
    expect(repo.isOptedOut("h1")).toBe(true);
    expect(repo.isOptedOut("h2")).toBe(false);
  });

  it("saveReport overwrites and reportsFor lists an enrollment's reports in call order", () => {
    const repo = fresh();
    const a = repo.createEnrollment(enr());
    const b = repo.createEnrollment(enr({ phoneHash: "hash-b" }));
    const c2 = repo.scheduleCall({ enrollmentId: a.id, kind: "drill", dueAt: "2026-12-22T10:00:00.000Z" })!;
    const c1 = repo.scheduleCall({ enrollmentId: a.id, kind: "drill", dueAt: "2026-12-21T10:00:00.000Z" })!;
    const cb = repo.scheduleCall({ enrollmentId: b.id, kind: "drill", dueAt: "2026-12-21T10:00:00.000Z" })!;
    repo.saveReport(c2, '{"v":2}');
    repo.saveReport(c1, '{"v":1}');
    repo.saveReport(cb, '{"v":9}');
    repo.saveReport(c1, '{"v":1,"again":true}');
    expect(repo.reportsFor(a.id)).toEqual([{ callId: c1, json: '{"v":1,"again":true}' }, { callId: c2, json: '{"v":2}' }]);
    expect(repo.reportsFor("none")).toEqual([]);
  });

  it("addConsent stores the answer and rejects an unknown enrollment", () => {
    const db = openDb(":memory:");
    const repo = new Repo(db);
    const { id } = repo.createEnrollment(enr());
    repo.addConsent({ enrollmentId: id, at: "2026-12-14T10:00:00.000Z", heardTextRedacted: "yes", agreed: true, windows: ["morning", "evening"] });
    repo.addConsent({ enrollmentId: id, at: "2026-12-15T10:00:00.000Z", heardTextRedacted: "no", agreed: false, windows: [] });
    const rows = db.prepare("SELECT agreed, heard_text_redacted AS h, windows_json AS w FROM consents ORDER BY at").all() as { agreed: number; h: string; w: string }[];
    expect(rows.map((r) => [r.agreed, r.h, r.w])).toEqual([[1, "yes", '["morning","evening"]'], [0, "no", "[]"]]);
    expect(() => repo.addConsent({ enrollmentId: "ghost", at: "t", heardTextRedacted: "", agreed: true, windows: [] })).toThrow();
  });

  it("tx commits together and rolls back together", () => {
    const repo = fresh();
    const { id } = repo.createEnrollment(enr());
    expect(() => repo.tx(() => { repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: "2026-12-20T10:00:00.000Z" }); throw new Error("x"); })).toThrow("x");
    expect(repo.callsFor(id)).toHaveLength(0);
    repo.tx(() => repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: "2026-12-20T10:00:00.000Z" }));
    expect(repo.callsFor(id)).toHaveLength(1);
  });

  it("spendTotal sums all days", () => {
    const repo = fresh();
    repo.addSpend("2026-12-14", 1.5, 0.25);
    repo.addSpend("2026-12-14", 0.5, 0);
    repo.addSpend("2026-12-15", 2, 1);
    expect(repo.spendForDay("2026-12-14")).toEqual({ twilioUsd: 2, llmUsd: 0.25 });
    expect(repo.spendForDay("2030-01-01")).toEqual({ twilioUsd: 0, llmUsd: 0 });
    expect(repo.spendTotal()).toEqual({ twilioUsd: 4, llmUsd: 1.25 });
  });

  it("addSpend rejects negative and non-finite amounts", () => {
    const repo = fresh();
    expect(() => repo.addSpend("2026-12-14", -1, 0)).toThrow();
    expect(() => repo.addSpend("2026-12-14", 0, -0.5)).toThrow();
    expect(() => repo.addSpend("2026-12-14", Number.NaN, 0)).toThrow();
    expect(() => repo.addSpend("2026-12-14", 0, Number.POSITIVE_INFINITY)).toThrow();
    expect(repo.spendTotal()).toEqual({ twilioUsd: 0, llmUsd: 0 });
  });
});

describe("final fix (R67): one list of outcomes", () => {
  it("the drill outcomes are exactly the outcomes that reached the parent; every outcome is stored and remembered", async () => {
    const { DRILL_OUTCOMES, OUTCOMES, isDrillOutcome } = await import("../../src/domain/types.js");
    const { SqliteMemory } = await import("../../src/memory/sqlite-memory.js");
    expect(OUTCOMES.filter(isDrillOutcome)).toEqual([...DRILL_OUTCOMES]);
    expect(OUTCOMES.filter((o) => !isDrillOutcome(o))).toEqual(["no_answer", "voicemail", "skipped", "failed"]);
    expect(isDrillOutcome(null)).toBe(false);
    const db = openDb(":memory:");
    const memory = new SqliteMemory(db);
    for (const [i, outcome] of OUTCOMES.entries()) {
      await memory.record("hash-a", { scenarioId: "vn_police", variant: "easy", outcome, signsNoticed: [], signsMissed: [], at: `2026-12-0${i + 1}T00:00:00.000Z` }, `call-${i}`);
    }
    expect((await memory.recall("hash-a")).map((o) => o.outcome).sort()).toEqual([...OUTCOMES].sort());
  });
});
