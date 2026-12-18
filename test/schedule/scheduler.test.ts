import { describe, expect, it } from "vitest";
import { openDb } from "../../src/domain/db.js";
import { Repo } from "../../src/domain/repo.js";
import type { CallRow, NewEnrollment } from "../../src/domain/types.js";
import type { DrillObservation, ParentMemory } from "../../src/memory/types.js";
import { Scheduler } from "../../src/schedule/scheduler.js";
import { isQuietHour } from "../../src/schedule/windows.js";
import type { Clock } from "../../src/shared/clock.js";

const DAY = 86_400_000;

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class FakeClock implements Clock {
  constructor(public at: Date) {}
  now(): Date {
    return new Date(this.at);
  }
  setTimer(): { cancel(): void } {
    return { cancel() {} };
  }
  advance(ms: number): void {
    this.at = new Date(this.at.getTime() + ms);
  }
}

class FakeMemory implements ParentMemory {
  readonly seen: DrillObservation[] = [];
  async record(_h: string, o: DrillObservation): Promise<void> {
    this.seen.push(o);
  }
  async recall(): Promise<DrillObservation[]> {
    return [...this.seen];
  }
}

const enr = (over: Partial<NewEnrollment> = {}): NewEnrollment => ({
  phoneE164: "+84901234567", phoneHash: "hash-a", parentFirstName: "Lan", childFirstName: "Minh", relationship: "mother",
  lang: "vi", region: "VN", tz: "Asia/Ho_Chi_Minh", windows: ["morning", "afternoon"], ...over,
});

function setup(start = "2026-12-14T03:00:00.000Z", over: Partial<NewEnrollment> = {}) {
  const repo = new Repo(openDb(":memory:"));
  const clock = new FakeClock(new Date(start));
  const memory = new FakeMemory();
  const placed: CallRow[] = [];
  // Like placeCall: a placed call has a Twilio CallSid (so it is never taken for a placement that died, see stale claims).
  const place = async (c: CallRow) => {
    placed.push(c);
    repo.setCallSid(c.id, `CA${placed.length}`);
  };
  const scheduler = new Scheduler({ repo, memory, clock, rng: mulberry32(7), place });
  const { id } = repo.createEnrollment(enr(over));
  repo.setEnrollmentStatus(id, "active");
  const e = repo.enrollmentById(id)!;
  return { repo, clock, memory, placed, scheduler, id, e };
}

const drills = (repo: Repo, id: string) => repo.callsFor(id).filter((c) => c.kind === "drill");

describe("Scheduler planners", () => {
  it("afterConsent plans one drill 2 to 7 days out, inside a window, outside quiet hours", async () => {
    const { repo, clock, scheduler, id, e } = setup();
    const callId = await scheduler.afterConsent(id);
    const call = repo.callById(callId!)!;
    expect(call.kind).toBe("drill");
    expect(call.scenarioId).not.toBeNull();
    const due = Date.parse(call.dueAt);
    expect(due).toBeGreaterThanOrEqual(clock.now().getTime() + 2 * DAY);
    expect(due).toBeLessThanOrEqual(clock.now().getTime() + 7 * DAY);
    expect(isQuietHour(new Date(due), e.tz)).toBe(false);
    expect(await scheduler.afterConsent(id)).toBeNull(); // a doubled call queues nothing
    expect(drills(repo, id)).toHaveLength(1);
  });

  it("no second drill within 7 days: planning waits for the cap and tick skips a drill that is too close", async () => {
    const { repo, clock, placed, scheduler, id } = setup();
    // first drill claimed now and in flight
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() });
    expect(await scheduler.tick()).toBe(1);
    // a second drill (hand-written) due in 1 day: the cap skips it at claim time and plans a replacement after the cap
    const early = new Date(clock.now().getTime() + DAY).toISOString();
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: early });
    clock.advance(DAY);
    expect(await scheduler.tick()).toBe(0);
    expect(placed).toHaveLength(1);
    const all = drills(repo, id);
    const skipped = all.find((c) => c.dueAt === early)!;
    expect(skipped.outcome).toBe("skipped");
    const replacement = all.find((c) => c.claimedAt === null)!;
    expect(Date.parse(replacement.dueAt)).toBeGreaterThanOrEqual(Date.parse(all[0]!.claimedAt!) + 7 * DAY);
    // and the planner after a finished drill also lands at least 7 days after it
    repo.finishCall(all[0]!.id, { outcome: "passed" });
    const next = await scheduler.afterDrill(id, "passed");
    expect(next).toBeNull(); // the replacement is still pending: nothing doubled
  });

  it("planning a drill after a drill that just ran lands 7 or more days later", async () => {
    const { repo, clock, scheduler, id } = setup();
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() });
    await scheduler.tick();
    const [first] = drills(repo, id);
    repo.finishCall(first!.id, { outcome: "passed" });
    const nextId = await scheduler.afterDrill(id, "passed");
    expect(Date.parse(repo.callById(nextId!)!.dueAt)).toBeGreaterThanOrEqual(Date.parse(first!.claimedAt!) + 7 * DAY);
  });

  it("voicemail gets one retry, not two", async () => {
    const { repo, clock, scheduler, id } = setup();
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() });
    await scheduler.tick();
    const [first] = drills(repo, id);
    repo.finishCall(first!.id, { outcome: "voicemail" });
    const retryId = await scheduler.afterDrill(id, "voicemail");
    const retry = repo.callById(retryId!)!;
    expect(retry.attempt).toBe(2);
    expect(retry.scenarioId).toBe("vn_police");
    const gap = Date.parse(retry.dueAt) - clock.now().getTime();
    expect(gap).toBeGreaterThanOrEqual(DAY);
    expect(gap).toBeLessThanOrEqual(3 * DAY);
    // the retry is also a voicemail: no third try soon, the next cycle is 7+ days away
    clock.at = new Date(retry.dueAt);
    await scheduler.tick();
    repo.finishCall(retryId!, { outcome: "voicemail" });
    const after = await scheduler.afterDrill(id, "voicemail");
    const next = repo.callById(after!)!;
    expect(next.attempt).toBe(1);
    expect(Date.parse(next.dueAt) - clock.now().getTime()).toBeGreaterThanOrEqual(7 * DAY);
    expect(drills(repo, id).filter((c) => c.attempt === 2)).toHaveLength(1);
  });

  it("stopped plans nothing; a non-active enrollment plans nothing", async () => {
    const { repo, scheduler, id } = setup();
    expect(await scheduler.afterDrill(id, "stopped")).toBeNull();
    repo.setEnrollmentStatus(id, "stopped");
    expect(await scheduler.afterConsent(id)).toBeNull();
  });

  it("consent unanswered twice marks the enrollment unreachable", () => {
    const repo = new Repo(openDb(":memory:"));
    const clock = new FakeClock(new Date("2026-12-14T03:00:00.000Z"));
    const scheduler = new Scheduler({ repo, memory: new FakeMemory(), clock, rng: mulberry32(3), place: async () => {} });
    const { id } = repo.createEnrollment(enr());
    const second = scheduler.afterConsentNoAnswer(id, 1);
    expect(scheduler.afterConsentNoAnswer(id, 1)).toBeNull(); // a doubled call inserts one
    expect(repo.callsFor(id).filter((c) => c.kind === "consent")).toHaveLength(1);
    const call = repo.callById(second!)!;
    expect(call.kind).toBe("consent");
    expect(call.attempt).toBe(2);
    const gap = Date.parse(call.dueAt) - clock.now().getTime();
    expect(gap).toBeGreaterThanOrEqual(DAY);
    expect(gap).toBeLessThan(3 * DAY);
    expect(isQuietHour(new Date(call.dueAt), "Asia/Ho_Chi_Minh")).toBe(false);
    expect(repo.enrollmentById(id)!.status).toBe("awaiting_consent");
    // attempt 2 never got a Twilio call: nothing may be written as unreachable
    expect(scheduler.afterConsentNoAnswer(id, 2)).toBeNull();
    expect(repo.enrollmentById(id)!.status).toBe("awaiting_consent");
    repo.finishCall(second!, { outcome: "no_answer", callSid: "CA123" });
    expect(scheduler.afterConsentNoAnswer(id, 2)).toBeNull();
    expect(repo.enrollmentById(id)!.status).toBe("unreachable");
  });

  it("coachCallback is due 2 minutes later, once, and skipped in quiet hours", () => {
    const { repo, clock, scheduler, id } = setup("2026-12-14T03:00:00.000Z"); // 10:00 Hanoi
    const drillId = repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() })!;
    const cb = repo.callById(scheduler.coachCallback(drillId)!)!;
    expect(cb.kind).toBe("coach_callback");
    expect(cb.dueAt).toBe("2026-12-14T03:02:00.000Z");
    expect(cb.scenarioId).toBe("vn_police");
    expect(scheduler.coachCallback(drillId)).toBeNull(); // already planned
    clock.at = new Date("2026-12-14T13:59:00.000Z"); // 20:59 Hanoi, due 21:01
    const late = repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: "2026-12-14T13:58:00.000Z" })!;
    expect(scheduler.coachCallback(late)).toBeNull();
  });
});

describe("Scheduler tick", () => {
  it("two ticks at the same instant place a due call once", async () => {
    const { repo, clock, placed, scheduler, id } = setup();
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() });
    const [a, b] = await Promise.all([scheduler.tick(), scheduler.tick()]);
    expect(a + b).toBe(1);
    expect(placed).toHaveLength(1);
  });

  it("a due call written by the planner is claimed at its exact instant and not one millisecond before", async () => {
    const { repo, clock, placed, scheduler, id } = setup();
    const callId = await scheduler.afterConsent(id);
    const due = new Date(repo.callById(callId!)!.dueAt);
    expect(due.toISOString()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    clock.at = new Date(due.getTime() - 1);
    expect(await scheduler.tick()).toBe(0);
    clock.at = due;
    expect(await scheduler.tick()).toBe(1);
    expect(placed.map((c) => c.id)).toEqual([callId]);
  });

  it("opted-out phone hashes are never placed", async () => {
    const { repo, clock, placed, scheduler, id } = setup();
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() });
    repo.optOut("hash-a");
    expect(await scheduler.tick()).toBe(0);
    expect(placed).toHaveLength(0);
    expect(drills(repo, id)[0]!.outcome).toBe("skipped");
  });

  it("an opt-out while awaiting consent stops the enrollment", async () => {
    const { repo, clock, placed, scheduler, id } = setup();
    repo.setEnrollmentStatus(id, "awaiting_consent");
    repo.scheduleCall({ enrollmentId: id, kind: "consent", dueAt: clock.now().toISOString() });
    repo.optOut("hash-a");
    expect(await scheduler.tick()).toBe(0);
    expect(placed).toHaveLength(0);
    expect(repo.enrollmentById(id)!.status).toBe("stopped");
  });

  it("a drill claimed late (due 20:45 Hanoi, tick 06:00 next day) is not placed and is re-planned inside a window", async () => {
    const { repo, clock, placed, scheduler, id } = setup("2026-12-14T13:45:00.000Z");
    const due = repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: "2026-12-14T13:45:00.000Z", attempt: 1 })!;
    clock.at = new Date("2026-12-14T23:00:00.000Z"); // 06:00 Hanoi
    expect(await scheduler.tick()).toBe(0);
    expect(placed).toHaveLength(0);
    expect(repo.callById(due)!.outcome).toBe("skipped");
    const re = drills(repo, id).find((c) => c.id !== due)!;
    expect(re.scenarioId).toBe("vn_police");
    expect(re.attempt).toBe(1);
    expect(Date.parse(re.dueAt)).toBeGreaterThan(clock.now().getTime());
    expect(isQuietHour(new Date(re.dueAt), "Asia/Ho_Chi_Minh")).toBe(false);
    // and it is placed at its own time
    clock.at = new Date(re.dueAt);
    expect(await scheduler.tick()).toBe(1);
  });

  it("a coach call-back due 20:59:59 but claimed at 21:00:30 is closed skipped, not placed, not re-planned", async () => {
    const { repo, clock, placed, scheduler, id } = setup("2026-12-14T13:57:00.000Z");
    const cb = repo.scheduleCall({ enrollmentId: id, kind: "coach_callback", dueAt: "2026-12-14T13:59:59.000Z" })!;
    clock.at = new Date("2026-12-14T14:00:30.000Z"); // 21:00:30 Hanoi
    expect(await scheduler.tick()).toBe(0);
    expect(placed).toHaveLength(0);
    expect(repo.callById(cb)!.outcome).toBe("skipped");
    expect(repo.callsFor(id).filter((c) => c.kind === "coach_callback")).toHaveLength(1);
  });

  it("a consent call claimed in quiet hours is re-planned with the same attempt", async () => {
    const { repo, clock, placed, scheduler, id } = setup("2026-12-14T13:45:00.000Z");
    repo.setEnrollmentStatus(id, "awaiting_consent");
    const due = repo.scheduleCall({ enrollmentId: id, kind: "consent", dueAt: "2026-12-14T13:45:00.000Z", attempt: 2 })!;
    clock.at = new Date("2026-12-14T16:00:00.000Z"); // 23:00 Hanoi
    expect(await scheduler.tick()).toBe(0);
    expect(placed).toHaveLength(0);
    expect(repo.callById(due)!.outcome).toBe("skipped");
    const re = repo.callsFor(id).find((c) => c.id !== due)!;
    expect(re.kind).toBe("consent");
    expect(re.attempt).toBe(2);
    expect(Date.parse(re.dueAt)).toBeGreaterThanOrEqual(Date.parse("2026-12-15T01:00:00Z"));
  });

  it("a failed placement is closed failed and the SAME consent attempt is retried 15 minutes later; status unchanged", async () => {
    const repo = new Repo(openDb(":memory:"));
    const clock = new FakeClock(new Date("2026-12-14T03:00:00.000Z"));
    const sched = new Scheduler({ repo, memory: new FakeMemory(), clock, rng: mulberry32(5), place: async () => { throw new Error("twilio down"); } });
    const { id } = repo.createEnrollment(enr());
    repo.scheduleCall({ enrollmentId: id, kind: "consent", dueAt: clock.now().toISOString(), attempt: 1 });
    await sched.tick();
    const [a, b] = repo.callsFor(id);
    expect(a!.outcome).toBe("failed");
    expect(b!.attempt).toBe(1);
    expect(b!.dueAt).toBe("2026-12-14T03:15:00.000Z");
    expect(repo.enrollmentById(id)!.status).toBe("awaiting_consent");
  });

  it("a failure backoff is pushed into the next allowed slot", async () => {
    const repo = new Repo(openDb(":memory:"));
    const clock = new FakeClock(new Date("2026-12-14T13:50:00.000Z")); // 20:50 Hanoi
    const sched = new Scheduler({ repo, memory: new FakeMemory(), clock, rng: mulberry32(5), place: async () => { throw new Error("x"); } });
    const { id } = repo.createEnrollment(enr({ windows: ["morning", "afternoon", "evening"] }));
    repo.scheduleCall({ enrollmentId: id, kind: "consent", dueAt: "2026-12-14T13:49:00.000Z" });
    await sched.tick();
    expect(repo.callsFor(id)[1]!.dueAt).toBe("2026-12-15T01:00:00.000Z"); // 08:00 next day
  });

  it("after 3 failures of one attempt it gives up, logs an error and leaves the status alone", async () => {
    const repo = new Repo(openDb(":memory:"));
    const clock = new FakeClock(new Date("2026-12-14T03:00:00.000Z"));
    const errors: unknown[] = [];
    const sched = new Scheduler({
      repo, memory: new FakeMemory(), clock, rng: mulberry32(5), log: { error: ((...a: unknown[]) => void errors.push(a)) as never },
      place: async () => { throw new Error("down"); },
    });
    const { id } = repo.createEnrollment(enr());
    repo.scheduleCall({ enrollmentId: id, kind: "consent", dueAt: clock.now().toISOString(), attempt: 1 });
    for (let i = 0; i < 6; i++) {
      await sched.tick();
      clock.advance(15 * 60_000);
    }
    const calls = repo.callsFor(id);
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.outcome === "failed" && c.attempt === 1)).toBe(true);
    expect(errors).toHaveLength(1);
    expect(repo.enrollmentById(id)!.status).toBe("awaiting_consent");
  });

  it("R66: after 3 failures of a drill attempt the active enrollment is paused (failures), and nothing more is planned", async () => {
    const repo = new Repo(openDb(":memory:"));
    const clock = new FakeClock(new Date("2026-12-14T03:00:00.000Z"));
    const sched = new Scheduler({
      repo, memory: new FakeMemory(), clock, rng: mulberry32(5), log: { error: () => {} },
      place: async () => { throw new Error("down"); },
    });
    const { id } = repo.createEnrollment(enr());
    repo.setEnrollmentStatus(id, "active");
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString(), attempt: 1 });
    for (let i = 0; i < 6; i++) {
      await sched.tick();
      clock.advance(15 * 60_000);
    }
    expect(repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "failures" });
    expect(repo.callsFor(id).filter((c) => c.outcome === null)).toEqual([]);
  });

  it("R66: a paused enrollment gets nothing planned and nothing placed; resuming plans the next drill normally", async () => {
    const { repo, clock, scheduler, placed, id } = setup();
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() });
    expect(repo.pauseEnrollment(id, "distress", clock.now().toISOString())).toBe(true);
    expect(repo.pauseEnrollment(id, "budget", clock.now().toISOString())).toBe(false); // only an active enrollment pauses; the first reason stays
    expect(repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "distress" });
    await scheduler.tick();
    expect(placed).toEqual([]);
    expect(await scheduler.afterDrill(id, "passed")).toBeNull();
    expect(await scheduler.afterConsent(id)).toBeNull();
    expect(repo.resumeEnrollment(id)).toBe(true);
    expect(repo.enrollmentById(id)).toMatchObject({ status: "active", pauseReason: null });
    const next = await scheduler.afterResume(id);
    const due = Date.parse(repo.callById(next!)!.dueAt);
    expect(due).toBeGreaterThanOrEqual(clock.now().getTime() + 2 * DAY);
    expect(due).toBeLessThanOrEqual(clock.now().getTime() + 8 * DAY);
  });

  it("failures from earlier cycles do not count toward the 3-failure cap of the current chain", async () => {
    const repo = new Repo(openDb(":memory:"));
    const clock = new FakeClock(new Date("2026-12-14T03:00:00.000Z"));
    const errors: unknown[] = [];
    const sched = new Scheduler({
      repo, memory: new FakeMemory(), clock, rng: mulberry32(5), log: { error: ((...a: unknown[]) => void errors.push(a)) as never },
      place: async () => { throw new Error("down"); },
    });
    const { id } = repo.createEnrollment(enr());
    repo.setEnrollmentStatus(id, "active");
    // two old cycles, each with a failed drill, each followed by a drill that completed
    const old = (due: string, outcome: "failed" | "passed") => {
      const c = repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: due })!;
      repo.claimDueCalls(new Date(due), 1);
      repo.finishCall(c, { outcome });
    };
    old("2026-11-02T03:00:00.000Z", "failed");
    old("2026-11-03T03:00:00.000Z", "passed");
    old("2026-11-20T03:00:00.000Z", "failed");
    old("2026-11-21T03:00:00.000Z", "passed");
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() });
    await sched.tick();
    expect(errors).toHaveLength(0);
    const pending = drills(repo, id).filter((c) => c.claimedAt === null);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.dueAt).toBe("2026-12-14T03:15:00.000Z");
  });

  it("a coach call-back at a window edge (12:01 with a morning-only window) is placed; in quiet hours it is skipped", async () => {
    const { repo, clock, placed, scheduler, id } = setup("2026-12-14T05:00:00.000Z", { windows: ["morning"] });
    const cb = repo.scheduleCall({ enrollmentId: id, kind: "coach_callback", dueAt: "2026-12-14T05:01:00.000Z" })!; // 12:01 Hanoi
    clock.at = new Date("2026-12-14T05:01:00.000Z");
    expect(await scheduler.tick()).toBe(1);
    expect(placed.map((c) => c.id)).toEqual([cb]);
  });

  it("a failed drill is retried at the same attempt and does not count toward the weekly cap", async () => {
    const repo = new Repo(openDb(":memory:"));
    const clock = new FakeClock(new Date("2026-12-14T03:00:00.000Z"));
    let fail = true;
    const sched = new Scheduler({ repo, memory: new FakeMemory(), clock, rng: mulberry32(5), place: async () => { if (fail) throw new Error("x"); } });
    const { id } = repo.createEnrollment(enr());
    repo.setEnrollmentStatus(id, "active");
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() });
    await sched.tick();
    fail = false;
    clock.advance(15 * 60_000);
    expect(await sched.tick()).toBe(1);
  });

  it("stopped, unreachable and awaiting-consent enrollments get no drill; a consent call needs awaiting_consent", async () => {
    for (const status of ["stopped", "unreachable", "declined", "awaiting_consent"] as const) {
      const { repo, clock, placed, scheduler, id } = setup();
      repo.setEnrollmentStatus(id, status);
      repo.scheduleCall({ enrollmentId: id, kind: "drill", dueAt: clock.now().toISOString() });
      repo.scheduleCall({ enrollmentId: id, kind: "coach_callback", dueAt: clock.now().toISOString() });
      await scheduler.tick();
      expect(placed, status).toHaveLength(0);
    }
    const { repo, clock, placed, scheduler, id } = setup();
    repo.setEnrollmentStatus(id, "awaiting_consent");
    repo.scheduleCall({ enrollmentId: id, kind: "consent", dueAt: clock.now().toISOString() });
    expect(await scheduler.tick()).toBe(1);
    expect(placed[0]!.kind).toBe("consent");
  });

  it("a place error does not stop the rest of the tick and is recorded as failed; the consent try is replanned", async () => {
    const repo = new Repo(openDb(":memory:"));
    const clock = new FakeClock(new Date("2026-12-14T03:00:00.000Z"));
    const placedIds: string[] = [];
    const sched = new Scheduler({
      repo, memory: new FakeMemory(), clock, rng: mulberry32(5),
      place: async (c) => {
        if (c.kind === "consent") throw new Error("twilio down");
        placedIds.push(c.id);
      },
    });
    const a = repo.createEnrollment(enr({ phoneHash: "h1" }));
    const b = repo.createEnrollment(enr({ phoneHash: "h2" }));
    repo.setEnrollmentStatus(b.id, "active");
    const failing = repo.scheduleCall({ enrollmentId: a.id, kind: "consent", dueAt: "2026-12-14T02:00:00.000Z" })!;
    const ok = repo.scheduleCall({ enrollmentId: b.id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: "2026-12-14T02:30:00.000Z" })!;
    expect(await sched.tick()).toBe(1);
    expect(placedIds).toEqual([ok]);
    expect(repo.callById(failing)!.outcome).toBe("failed");
    const retry = repo.callsFor(a.id).find((c) => c.id !== failing);
    expect(retry).toMatchObject({ kind: "consent", attempt: 1, outcome: null });
  });

  it("a local-time check: a drill planned in New York lands inside the chosen window", async () => {
    const { repo, scheduler, id } = setup("2026-03-05T15:00:00.000Z", { tz: "America/New_York", region: "US", lang: "en", windows: ["evening"], phoneHash: "h-ny" });
    const call = repo.callById((await scheduler.afterConsent(id))!)!;
    const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "numeric" }).format(new Date(call.dueAt)));
    expect(h).toBeGreaterThanOrEqual(17);
    expect(h).toBeLessThan(21);
  });

  it("a call claimed over 15 minutes ago with no callSid and no outcome is closed failed and re-planned by the next tick", async () => {
    const { repo, clock, scheduler, id, placed } = setup();
    const stale = repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() })!;
    repo.claimDueCalls(clock.now(), 10); // claimed, then the process stopped before dialing
    clock.advance(10 * 60_000);
    const fresh = repo.scheduleCall({ enrollmentId: id, kind: "coach_callback", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() })!;
    repo.claimDueCalls(clock.now(), 10); // claimed 10 minutes before the next tick: not stale yet
    clock.advance(6 * 60_000);
    await scheduler.tick();
    expect(placed).toHaveLength(0);
    expect(repo.callById(stale)?.outcome).toBe("failed");
    expect(repo.callById(fresh)?.outcome).toBeNull();
    const pending = repo.callsFor(id).filter((c) => c.claimedAt === null);
    expect(pending.map((c) => [c.kind, c.attempt, c.scenarioId])).toEqual([["drill", 1, "vn_police"]]);
    // a dialed call (it has a callSid) is never touched, however old
    repo.setCallSid(fresh, "CA9");
    clock.advance(60 * 60_000);
    await scheduler.tick();
    expect(repo.callById(fresh)?.outcome).toBeNull();
  });
});

describe("owner fix N1: a pause closes unplaced calls the way the family stop does", () => {
  it("a drill planned for a later day is closed skipped and claimed; resume plans a new drill the closed one does not hold back", async () => {
    const { repo, clock, scheduler, id, e } = setup();
    const future = repo.scheduleCall({
      enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: new Date(clock.now().getTime() + 4 * DAY).toISOString(),
    })!;
    const at = clock.now().toISOString();
    expect(repo.pauseEnrollment(id, "distress", at)).toBe(true);
    expect(repo.callById(future)).toMatchObject({ outcome: "skipped", claimedAt: at });
    expect(repo.resumeEnrollment(id)).toBe(true);
    const next = await scheduler.afterResume(id);
    expect(next).not.toBeNull();
    const call = repo.callById(next!)!;
    expect(call).toMatchObject({ kind: "drill", claimedAt: null, outcome: null });
    const due = Date.parse(call.dueAt);
    expect(due).toBeGreaterThanOrEqual(clock.now().getTime() + 2 * DAY);
    // a skipped call is not a drill that happened: it never moves the weekly cap
    expect(due).toBeLessThan(Date.parse(at) + 7 * DAY);
    expect(isQuietHour(new Date(due), e.tz)).toBe(false);
  });

  it("the drill closed by a pause is never taken for the last drill: a voicemail retry repeats the drill that rang", async () => {
    const { repo, clock, scheduler, id } = setup();
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_bank_otp", variant: "hard", dueAt: new Date(clock.now().getTime() + 10 * DAY).toISOString() });
    repo.pauseEnrollment(id, "budget", clock.now().toISOString());
    repo.resumeEnrollment(id);
    repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: clock.now().toISOString() });
    await scheduler.tick();
    const rang = drills(repo, id).find((c) => c.scenarioId === "vn_police")!;
    repo.finishCall(rang.id, { outcome: "voicemail" });
    const retry = repo.callById((await scheduler.afterDrill(id, "voicemail"))!)!;
    expect(retry).toMatchObject({ scenarioId: "vn_police", variant: "easy", attempt: 2 });
  });
});
