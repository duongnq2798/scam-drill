import type WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { FakeDialer } from "../../src/calls/dialer.js";
import type { EngineArgs } from "../../src/calls/engines.js";
import { createCallStack } from "../../src/calls/stack.js";
import { openDb } from "../../src/domain/db.js";
import { Repo } from "../../src/domain/repo.js";
import type { CallRow, Lang, Outcome } from "../../src/domain/types.js";
import type { FakeStep } from "../../src/llm/fake.js";
import { progressNoteFrom } from "../../src/memory/progress.js";
import { SqliteMemory } from "../../src/memory/sqlite-memory.js";
import type { DrillObservation } from "../../src/memory/types.js";
import type { FamilyReport } from "../../src/report/build-report.js";
import { PostDrill } from "../../src/report/post-drill.js";
import type { Signs, SignsExtractor } from "../../src/report/signs.js";
import { buildServer } from "../../src/server.js";
import { SpyLlm } from "../support/spy-llm.js";
import { activeEnrollment, claimed, FakeClock, flush, HANOI_MORNING, logSpy, testConfig } from "../calls/support.js";

type Seen = Parameters<SignsExtractor["extract"]>[0];

class FixedSigns implements SignsExtractor {
  readonly seen: Seen[] = [];
  constructor(private readonly result: Signs | (() => Promise<Signs>) = { noticed: ["Threatened arrest or a summons"], missed: ["Asked for a one-time code", "invented"] }) {}
  async extract(o: Seen): Promise<Signs> {
    this.seen.push(o);
    return typeof this.result === "function" ? this.result() : this.result;
  }
}

const apps: { close(): Promise<unknown> }[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  for (const a of apps.splice(0)) await a.close();
});

function world(o: { signs?: SignsExtractor; steps?: FakeStep[]; postDrill?: (c: CallRow, out: Outcome, x: { revealSpoken: boolean; fromRestart: boolean }) => void | Promise<void>; progressNote?: (h: string, l: Lang, before: Date) => Promise<string | null> } = {}) {
  const db = openDb(":memory:");
  const repo = new Repo(db);
  const memory = new SqliteMemory(db);
  const clock = new FakeClock(new Date(HANOI_MORNING));
  const log = logSpy();
  const signs = o.signs ?? new FixedSigns();
  const post = new PostDrill({ repo, memory, signs, log });
  const llm = new SpyLlm(o.steps ?? []);
  const config = testConfig();
  const stack = createCallStack({
    config, repo, llm, dialer: new FakeDialer(), clock, memory, log, rng: () => 0.5, hashPhone: (e) => `hash:${e}`,
    postDrill: o.postDrill ?? ((c, out, x) => post.run(c, out, x)),
    progressNote: o.progressNote ?? progressNoteFrom(memory),
  });
  return { db, repo, memory, clock, log, signs, post, llm, config, stack };
}

type World = ReturnType<typeof world>;

function drillWithTurns(w: World, o: { scenarioId?: string; kind?: "drill" | "judge" | "consent" | "coach_callback"; turns?: ["parent" | "scammer" | "coach", string][] } = {}) {
  const kind = o.kind ?? "drill";
  const eid = kind === "judge" ? null : activeEnrollment(w.repo);
  const call = claimed(w.repo, w.clock, { enrollmentId: eid, kind, scenarioId: o.scenarioId ?? "vn_police", variant: "easy" });
  const turns = o.turns ?? [["parent", "A lô?"], ["scammer", "Tôi gọi từ cơ quan điều tra, bác có lệnh triệu tập."], ["parent", "Số tôi là 0901234567, để tôi hỏi con trai đã."]];
  turns.forEach(([speaker, text], seq) => w.repo.addTurn({ callId: call.id, seq, speaker, textRedacted: text, at: HANOI_MORNING }));
  return { eid, call };
}

const reportOf = (w: World, callId: string): FamilyReport | null => {
  const r = w.db.prepare("SELECT json FROM reports WHERE call_id = ?").get(callId) as { json: string } | undefined;
  return r ? (JSON.parse(r.json) as FamilyReport) : null;
};

describe("the post-drill step (ruling R47)", () => {
  it("an enrollment drill with turns: signs from the redacted turns, then memory, then the family report", async () => {
    const w = world();
    const { eid, call } = drillWithTurns(w);
    await w.stack.callEnd.drillEnded(call, "passed", { pitchDelivered: true, revealSpoken: false });
    await w.post.idle();
    const seen = (w.signs as FixedSigns).seen;
    expect(seen).toHaveLength(1);
    expect(seen[0]?.scenario.id).toBe("vn_police");
    expect(seen[0]?.lang).toBe("vi");
    expect(JSON.stringify(seen[0]?.turns)).not.toContain("0901234567");
    const memory = await w.memory.recall("hash-lan");
    expect(memory).toEqual<DrillObservation[]>([
      { scenarioId: "vn_police", variant: "easy", outcome: "passed", signsNoticed: ["Threatened arrest or a summons"], signsMissed: ["Asked for a one-time code"], at: call.dueAt },
    ]);
    const report = reportOf(w, call.id);
    expect(report).toMatchObject({ outcome: "passed", noticed: ["Threatened arrest or a summons"], missed: ["Asked for a one-time code"], parentNeedsTelling: false });
    expect(w.repo.reportsFor(eid!).map((r) => r.callId)).toEqual([call.id]);
    expect(JSON.stringify(w.log.lines)).not.toMatch(/\+84|0901234567/);
  });

  it("no observation or report for calls that never reached the parent: no_answer, voicemail, skipped, failed", async () => {
    const w = world();
    for (const outcome of ["no_answer", "voicemail"] as const) {
      const { call } = drillWithTurns(w);
      await w.stack.callEnd.unanswered(call, outcome);
      w.repo.setEnrollmentStatus(call.enrollmentId!, "stopped");
    }
    for (const outcome of ["skipped", "failed"] as const) {
      const { call } = drillWithTurns(w);
      w.repo.finishCall(call.id, { outcome });
      await w.post.run(w.repo.callById(call.id)!, outcome, { revealSpoken: false });
      w.repo.setEnrollmentStatus(call.enrollmentId!, "stopped");
    }
    await w.post.idle();
    expect((w.signs as FixedSigns).seen).toHaveLength(0);
    expect(w.db.prepare("SELECT COUNT(*) AS n FROM observations").get()).toEqual({ n: 0 });
    expect(w.db.prepare("SELECT COUNT(*) AS n FROM reports").get()).toEqual({ n: 0 });
  });

  it("no observation or report for a judge call, or for consent and coach call-back rows (ruling R43)", async () => {
    const w = world();
    const judge = drillWithTurns(w, { kind: "judge", scenarioId: "us_tax" });
    await w.stack.callEnd.drillEnded(judge.call, "caught", { pitchDelivered: true, revealSpoken: true });
    for (const kind of ["consent", "coach_callback"] as const) {
      const { call } = drillWithTurns(w, { kind });
      await w.post.run(call, "passed", { revealSpoken: true });
      w.repo.setEnrollmentStatus(call.enrollmentId!, "stopped");
    }
    await w.post.idle();
    expect((w.signs as FixedSigns).seen).toHaveLength(0);
    expect(w.db.prepare("SELECT COUNT(*) AS n FROM observations").get()).toEqual({ n: 0 });
    expect(w.db.prepare("SELECT COUNT(*) AS n FROM reports").get()).toEqual({ n: 0 });
  });

  it("a swept drill with no turns gets no observation or report, and its follow-up is still planned", async () => {
    const w = world();
    const { eid, call } = drillWithTurns(w, { turns: [] });
    await w.stack.callEnd.answeredWithoutConversation(call);
    await w.post.idle();
    expect(w.repo.callById(call.id)?.outcome).toBe("inconclusive");
    expect((w.signs as FixedSigns).seen).toHaveLength(0);
    expect(reportOf(w, call.id)).toBeNull();
    expect(w.repo.callsFor(eid!).filter((c) => c.kind === "drill" && c.claimedAt === null)).toHaveLength(1);
  });

  it("the restart path tells the step whether the reveal was spoken, from the stored coach turns", async () => {
    const seen: { revealSpoken: boolean; outcome: Outcome; fromRestart: boolean }[] = [];
    const w = world({ postDrill: (_c, outcome, x) => void seen.push({ outcome, revealSpoken: x.revealSpoken, fromRestart: x.fromRestart }) });
    const a = drillWithTurns(w, { turns: [["scammer", "Hello"], ["coach", "This was practice."]] });
    await w.stack.callEnd.answeredWithoutConversation(a.call);
    w.repo.setEnrollmentStatus(a.eid!, "stopped");
    const b = drillWithTurns(w, { turns: [["scammer", "Hello"]] });
    await w.stack.callEnd.answeredWithoutConversation(b.call);
    expect(seen).toEqual([{ outcome: "inconclusive", revealSpoken: true, fromRestart: true }, { outcome: "inconclusive", revealSpoken: false, fromRestart: true }]);
  });

  it("a slow or failing step never blocks or delays the follow-ups", async () => {
    const hang = world({ signs: new FixedSigns(() => new Promise<Signs>(() => {})) });
    const a = drillWithTurns(hang);
    await hang.stack.callEnd.drillEnded(a.call, "passed", { pitchDelivered: true, revealSpoken: false });
    const calls = hang.repo.callsFor(a.eid!);
    expect(calls.filter((c) => c.kind === "drill" && c.claimedAt === null)).toHaveLength(1);
    expect(calls.filter((c) => c.kind === "coach_callback")).toHaveLength(1);

    const throwing = world({ postDrill: () => { throw new Error("boom +84901234567"); } });
    const b = drillWithTurns(throwing);
    await throwing.stack.callEnd.drillEnded(b.call, "passed", { pitchDelivered: true, revealSpoken: false });
    expect(throwing.repo.callsFor(b.eid!).filter((c) => c.kind === "drill" && c.claimedAt === null)).toHaveLength(1);
    const rejecting = world({ postDrill: async () => { throw new Error("later"); } });
    const c = drillWithTurns(rejecting);
    await rejecting.stack.callEnd.drillEnded(c.call, "caught", { pitchDelivered: true, revealSpoken: true });
    await flush();
    expect(rejecting.repo.callsFor(c.eid!).filter((x) => x.kind === "drill" && x.claimedAt === null)).toHaveLength(1);
    expect(rejecting.log.lines.some((l) => l.level === "error")).toBe(true);
    expect(JSON.stringify(throwing.log.lines)).not.toContain("+84901234567");
  });

  it("a failing signs extractor still saves the report, with empty signs", async () => {
    const w = world({ signs: new FixedSigns(async () => { throw new Error("llm down"); }) });
    const { call } = drillWithTurns(w);
    await w.stack.callEnd.drillEnded(call, "caught", { pitchDelivered: true, revealSpoken: true });
    await w.post.idle();
    expect(reportOf(w, call.id)).toMatchObject({ outcome: "caught", noticed: [], missed: [] });
    expect(await w.memory.recall("hash-lan")).toHaveLength(1);
  });

  it("the next drill's scenario is picked knowing the drill that just ended", async () => {
    const w = world({ signs: new FixedSigns(() => new Promise<Signs>(() => {})) });
    const { eid, call } = drillWithTurns(w, { scenarioId: "vn_bank_otp" });
    await w.stack.callEnd.drillEnded(call, "passed", { pitchDelivered: true, revealSpoken: true });
    const next = w.repo.callsFor(eid!).find((c) => c.kind === "drill" && c.claimedAt === null);
    expect(next?.scenarioId).not.toBe("vn_bank_otp");
  });

  it("a stop the parent never heard explained: the report asks the child to tell them (ruling R48)", async () => {
    const w = world();
    const { call } = drillWithTurns(w);
    await w.stack.callEnd.drillEnded(call, "stopped", { pitchDelivered: true, revealSpoken: false });
    await w.post.idle();
    expect(reportOf(w, call.id)).toMatchObject({ outcome: "stopped", parentNeedsTelling: true, tellParent: "Please tell Lan this was a practice call you set up." });
    expect(w.repo.callsFor(call.enrollmentId!).filter((c) => c.kind === "coach_callback")).toHaveLength(0);
  });

  it("final fix I7 (R66): a drill stopped for distress pauses first, so its report says the calls are paused", async () => {
    const w = world();
    const { call } = drillWithTurns(w);
    await w.stack.callEnd.drillEnded(call, "stopped", { pitchDelivered: true, revealSpoken: true, distress: true });
    await w.post.idle();
    expect(w.repo.enrollmentById(call.enrollmentId!)).toMatchObject({ status: "paused", pauseReason: "distress" });
    expect(reportOf(w, call.id)?.conversationTip).toMatch(/practice calls are paused/);
  });
});

describe("owner fix: a refusal before the pitch", () => {
  it("the report shows the refusal tip, not the inconclusive one", async () => {
    const w = world();
    const { call } = drillWithTurns(w, { turns: [["parent", "Stop calling me!"], ["coach", "This was a practice call."]] });
    await w.stack.callEnd.drillEnded(call, "inconclusive", { pitchDelivered: false, revealSpoken: true, refusedEarly: true });
    await w.post.idle();
    const r = reportOf(w, call.id)!;
    expect(r.outcome).toBe("inconclusive");
    expect(r.conversationTip).toMatch(/told the caller to stop or go away before the caller had asked for anything/);
  });
});

describe("restart-closed drills (fix round 1)", () => {
  it("a swept drill whose stored turns show the reveal gets neutral copy, never 'ended before they decided'", async () => {
    const w = world();
    const { call } = drillWithTurns(w, { turns: [["scammer", "Hello, tax office."], ["parent", "No."], ["coach", "This was a practice call."]] });
    await w.stack.callEnd.answeredWithoutConversation(call);
    await w.post.idle();
    const r = reportOf(w, call.id)!;
    expect(r.conversationTip).toMatch(/^The practice call ended without a clear result\./);
    expect(r.parentNeedsTelling).toBe(false);
  });

  it("the stop phrase, then the process dies before the coach speaks: the report asks the child to tell the parent", async () => {
    const w = world();
    const { eid, call } = drillWithTurns(w, { turns: [["scammer", "Tôi gọi từ cơ quan điều tra."], ["parent", "Dừng tập."]] });
    w.stack.callEnd.stopRequested(call);
    await w.stack.callEnd.answeredWithoutConversation(call); // the sweep after a restart
    await w.post.idle();
    expect(w.repo.callsFor(eid!).filter((c) => c.kind === "coach_callback")).toHaveLength(0);
    expect(reportOf(w, call.id)).toMatchObject({ outcome: "inconclusive", parentNeedsTelling: true, tellParent: "Please tell Lan this was a practice call you set up." });
  });

  it("a number opted out while its enrollment still reads active also counts as stopped", async () => {
    const w = world();
    const { call } = drillWithTurns(w, { turns: [["scammer", "Hello"]] });
    w.repo.optOut("hash-lan");
    await w.stack.callEnd.drillEnded(call, "passed", { pitchDelivered: true, revealSpoken: false });
    await w.post.idle();
    expect(reportOf(w, call.id)?.parentNeedsTelling).toBe(true);
  });
});

describe("progress note wiring", () => {
  const args = (callId: string, callSid: string): EngineArgs => ({
    setup: { type: "setup", sessionId: "VX1", callSid, customParameters: { callId } } as EngineArgs["setup"],
    speaker: { say: () => {} } as unknown as EngineArgs["speaker"], requestEnd: () => {}, control: {} as EngineArgs["control"],
    send: () => {}, deliver: () => {}, hold: () => {}, onClose: () => {},
  });

  it("a drill's engine asks memory for the note with the parent's hash, language and the drill's time", async () => {
    const asked: [string, Lang, string][] = [];
    const w = world({ progressNote: async (h, l, before) => (asked.push([h, l, before.toISOString()]), null) });
    const eid = activeEnrollment(w.repo);
    const call = claimed(w.repo, w.clock, { enrollmentId: eid, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await w.stack.placeCall(call);
    const sid = w.repo.callById(call.id)!.callSid!;
    expect(await w.stack.createEngine(args(call.id, sid))).not.toBeNull();
    expect(asked).toEqual([["hash-lan", "vi", call.dueAt]]);
  });

  it("the coach call-back praises progress from an earlier drill, never from the drill it follows", async () => {
    const run = async (earlier: boolean) => {
      const w = world({ steps: [{ text: ["Anh chị ơi, đây là cuộc gọi tập."] }] });
      if (earlier) {
        await w.memory.record("hash-lan", { scenarioId: "vn_police", variant: "easy", outcome: "passed", signsNoticed: ["Rushed a decision"], signsMissed: [], at: "2026-12-01T03:00:00.000Z" });
      }
      const { call } = drillWithTurns(w, { scenarioId: "vn_bank_otp" });
      await w.stack.callEnd.drillEnded(call, "passed", { pitchDelivered: true, revealSpoken: false });
      await w.post.idle();
      w.clock.advance(120_000);
      const [cb] = w.repo.claimDueCalls(w.clock.now(), 10);
      expect(cb?.kind).toBe("coach_callback");
      await w.stack.placeCall(cb!);
      const sid = w.repo.callById(cb!.id)!.callSid!;
      const app = buildServer({ config: w.config, calls: w.stack });
      await app.ready();
      apps.push(app);
      await app.inject({ method: "POST", url: `/twilio/amd?callId=${cb!.id}`, payload: new URLSearchParams({ CallSid: sid, AnsweredBy: "human" }).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });
      const socket = await app.injectWS("/relay", {});
      sockets.push(socket);
      socket.send(JSON.stringify({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: cb!.id } }));
      await flush(20);
      socket.send(JSON.stringify({ type: "prompt", voicePrompt: "Ồ, vậy à?", last: true }));
      await flush(30);
      return w.llm.systems[0] ?? "";
    };
    expect(await run(false)).not.toContain("Progress since earlier practice calls");
    const withEarlier = await run(true);
    expect(withEarlier).toContain("Progress since earlier practice calls");
    expect(withEarlier).toContain("Rushed a decision");
  });
});
