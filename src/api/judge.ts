import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { scenarioById, type JudgeTargets } from "../calls/call-context.js";
import type { Repo } from "../domain/repo.js";
import { isDrillOutcome, type CallRow, type JudgeRun, type Outcome } from "../domain/types.js";
import type { MiniLog } from "../relay/session.js";
import { buildReport, type FamilyReport } from "../report/build-report.js";
import { cleanSigns, noSigns, type SignsExtractor } from "../report/signs.js";
import { redact } from "../safety/redact.js";
import type { PlaceOutcome } from "../schedule/scheduler.js";
import type { Clock } from "../shared/clock.js";
import { checkJudgePhone, countryRefusal, judgeCountries, refuse, REFUSALS, utcDayStart, type Refusal } from "./access.js";
import type { ApiContext } from "./register.js";
import { asObject, failedFields, JUDGE_SCENARIOS, JudgeBody, RUN_ID } from "./schemas.js";

const CONFIRM: Refusal = { status: 400, error: "confirm", message: "Tick the box to confirm this is your phone and you want a practice scam call now." };
const BUSY: Refusal = { status: 409, error: "busy", message: "A practice call to this number is still going. Wait for it to end." };
const UNAVAILABLE: Refusal = { status: 503, error: "unavailable", message: "The practice call could not be placed right now. Try again later." };
const RUN_NOT_FOUND: Refusal = { status: 404, error: "not_found", message: "No run with this id." };
const numberLimit = (n: number): Refusal => ({ status: 429, error: "number_limit", message: `A number can get ${n} practice calls a day. Come back after midnight UTC.` });
const DAILY_LIMIT: Refusal = { status: 429, error: "daily_limit", message: "Today's practice calls are used up. Come back after midnight UTC." };

/**
 * GET /api/judge/:runId. `outcome` and `report` only once done; `report` only when the drill reached the judge (a drill outcome and
 * turns). `rule` (ruling R59), for drill outcomes: the scenario's own coach rule, the one rule the coach leaves, in English (judge scenarios are English).
 */
export type JudgeStatus =
  | { phase: "calling" | "in_call" }
  | { phase: "done"; outcome: Outcome; report?: FamilyReport; rule?: string };

/**
 * The seam Task 9 left (ruling R38) and the run's end. `judges.targetFor` gives the number and the optional first name of a judge
 * call's run while the run lasts (childFirstName is always "": nobody else set the call up, and the characters never get an invented
 * name). `onCallClosed` erases the number the moment CallEnd closes the judge call, by any path; the row keeps only the hash.
 */
export function judgeHooks(repo: Repo, clock: Pick<Clock, "now">, log?: MiniLog): { judges: JudgeTargets; onCallClosed: (call: CallRow) => void } {
  return {
    judges: {
      targetFor(callId) {
        const t = repo.judgeTargetForCall(callId);
        return t ? { phoneE164: t.phoneE164, parentFirstName: t.firstName, childFirstName: "" } : null;
      },
    },
    onCallClosed(call) {
      if (call.kind !== "judge") return;
      if (repo.eraseJudgeNumber(call.id, clock.now().toISOString())) log?.info({ callId: call.id }, "judge run ended; number erased");
    },
  };
}

/**
 * The judge's report (ruling R51): built once from the closed judge call and its redacted turns with buildReport and the signs
 * extractor, then cached on the run's row. Never a memory record and never a family report row. Concurrent requests share one build.
 */
export class JudgeReports {
  private readonly building = new Map<string, Promise<FamilyReport | null>>();

  constructor(private readonly d: { repo: Repo; signs: SignsExtractor; log: MiniLog }) {}

  async reportFor(run: JudgeRun, call: CallRow): Promise<FamilyReport | null> {
    if (run.reportJson) return JSON.parse(run.reportJson) as FamilyReport;
    const pending = this.building.get(run.id);
    if (pending) return pending;
    const p = this.build(run, call).finally(() => this.building.delete(run.id));
    this.building.set(run.id, p);
    return p;
  }

  private async build(run: JudgeRun, call: CallRow): Promise<FamilyReport | null> {
    const { repo, log } = this.d;
    if (!isDrillOutcome(call.outcome)) return null;
    const turns = repo.turnsFor(call.id);
    const scenario = scenarioById(call.scenarioId);
    if (turns.length === 0 || !scenario) return null;
    let signs = noSigns();
    try {
      signs = cleanSigns(await this.d.signs.extract({ turns: turns.map((t) => ({ speaker: t.speaker, text: redact(t.textRedacted) })), scenario, lang: scenario.lang }), scenario);
    } catch (err) {
      log.warn({ callId: call.id, err: err instanceof Error ? err.name : "error" }, "judge report signs failed; report without signs");
    }
    // A report that cannot be built or saved never turns the status into a 500: done without the report (built again next time).
    try {
      const report = buildReport({
        outcome: call.outcome, scenario, variant: call.variant === "hard" ? "hard" : "easy", signs, parentFirstName: run.firstName, lang: scenario.lang,
        revealSpoken: turns.some((t) => t.speaker === "coach"), at: call.startedAt ?? call.dueAt,
      });
      repo.saveJudgeReport(run.id, JSON.stringify(report));
      return report;
    } catch (err) {
      log.error({ callId: call.id, err: err instanceof Error ? err.name : "error" }, "judge report could not be built or saved");
      return null;
    }
  }
}

/** GET /api/call-in: what the home page shows for the judge call-in (src/calls/call-in.ts). */
export interface CallInInfo {
  /** The call-in runs (ACCESS_CODE and the product number are set). */
  open: boolean;
  /** E.164, for a tel: link; null without a product number. */
  number: string | null;
  /** As people read it: "+1 (540) 426-0445". */
  display: string | null;
}

/** The product number as people read it: +1 and the national form for North America, else the international form. */
export function displayNumber(e164: string): string {
  const p = parsePhoneNumberFromString(e164);
  if (!p) return e164;
  return p.countryCallingCode === "1" ? `+1 ${p.formatNational()}` : p.formatInternational();
}

export function callInInfo(config: Pick<ApiContext["stack"]["config"], "ACCESS_CODE" | "TWILIO_PHONE_NUMBER">): CallInInfo {
  const number = config.TWILIO_PHONE_NUMBER || null;
  return { open: Boolean(config.ACCESS_CODE && number), number, display: number ? displayNumber(number) : null };
}

/**
 * The judge path (spec §6). Since 2026-12-18 judges call in (src/calls/call-in.ts): this account may not ring +1 numbers
 * (Twilio error 21216), so the web page no longer offers the form below. The API stays for numbers the account can ring.
 * POST /api/judge: the tick of `confirm` is the judge's consent, so the drill is placed at once, in
 * English (a US scenario; the judge's choice or one at random), without quiet hours (ruling R42), with no follow-ups and no memory
 * (ruling R51). Limits per UTC day: JUDGE_RUNS_PER_NUMBER_PER_DAY per number, JUDGE_RUNS_PER_DAY in total; a run whose call was
 * never placed (budget, failed dial) does not count. The run id is 16 random bytes, unrelated to the call id.
 * GET /api/judge/:runId: calling, in_call (something was said), done (with the report once built).
 */
export function registerJudge(app: FastifyInstance, c: ApiContext): void {
  const { repo, config } = c.stack;
  const nowIso = () => c.clock.now().toISOString();

  app.get("/api/call-in", async () => callInInfo(config));

  app.post("/api/judge", async (req, reply) => {
    const raw = asObject(req.body);
    const denied = c.gate.check(req.ip, raw.accessCode);
    if (denied) return refuse(reply, denied);
    if (raw.confirm !== true) return refuse(reply, CONFIRM);
    const parsed = JudgeBody.safeParse(raw);
    if (!parsed.success) return refuse(reply, REFUSALS.invalid, { fields: failedFields(parsed.error) });
    const b = parsed.data;
    const phone = checkJudgePhone(config, b.phone);
    if (!phone.ok) return refuse(reply, phone.reason === "country" ? countryRefusal(judgeCountries(config)) : REFUSALS.badNumber);
    const hash = c.stack.hashPhone(phone.e164);
    if (repo.isOptedOut(hash)) return refuse(reply, REFUSALS.optedOut);
    if (repo.hasLiveJudgeRun(hash)) return refuse(reply, BUSY);
    const now = c.clock.now();
    const since = utcDayStart(now);
    if (repo.countJudgeRunsSince(since, hash) >= config.JUDGE_RUNS_PER_NUMBER_PER_DAY) return refuse(reply, numberLimit(config.JUDGE_RUNS_PER_NUMBER_PER_DAY));
    if (repo.countJudgeRunsSince(since) >= config.JUDGE_RUNS_PER_DAY) return refuse(reply, DAILY_LIMIT);

    const scenarioId = b.scenarioId ?? JUDGE_SCENARIOS[Math.min(JUDGE_SCENARIOS.length - 1, Math.max(0, Math.floor(c.rng() * JUDGE_SCENARIOS.length)))];
    // The hard variant is the one where the caller uses the first name: only when the judge gave one.
    const variant = b.firstName ? "hard" : "easy";
    const runId = randomBytes(16).toString("base64url");
    // Synchronous from the checks above to here: two starts can never both pass the limits. Scheduled and claimed at once, so no tick places it too.
    const call = repo.tx(() => {
      const id = repo.scheduleCall({ enrollmentId: null, kind: "judge", scenarioId, variant, dueAt: now.toISOString(), attempt: 1 });
      if (!id) return null;
      const claimed = repo.claimCall(id, now);
      repo.createJudgeRun({ id: runId, phoneHash: hash, phoneE164: phone.e164, firstName: b.firstName, callId: id, createdAt: now.toISOString() });
      return claimed;
    });
    if (!call) return refuse(reply, UNAVAILABLE);

    let placed: PlaceOutcome;
    try {
      placed = await c.stack.placeCall(call);
    } catch (err) {
      repo.finishCall(call.id, { outcome: "failed" });
      repo.eraseJudgeNumber(call.id, nowIso());
      c.log.warn({ callId: call.id, err: err instanceof Error ? err.message : "error" }, "judge call could not be placed");
      return refuse(reply, UNAVAILABLE, { reason: "failed" });
    }
    if (!placed.placed) {
      repo.finishCall(call.id, { outcome: "skipped" });
      repo.eraseJudgeNumber(call.id, nowIso());
      return refuse(reply, UNAVAILABLE, { reason: placed.reason });
    }
    c.log.info({ callId: call.id, scenarioId, variant }, "judge run started");
    return reply.code(202).send({ runId });
  });

  app.get("/api/judge/:runId", async (req, reply): Promise<JudgeStatus | typeof reply> => {
    const id = (req.params as { runId?: string }).runId;
    const run = typeof id === "string" && RUN_ID.test(id) ? repo.judgeRun(id) : null;
    const call = run ? repo.callById(run.callId) : null;
    if (!run || !call) return refuse(reply, RUN_NOT_FOUND);
    // Any run whose call was closed outside CallEnd (a skipped or failed placement, a restart) loses its number here too.
    repo.eraseEndedJudgeNumbers(nowIso());
    if (call.outcome === null) return { phase: repo.turnsFor(call.id).length > 0 ? "in_call" : "calling" };
    const report = await c.judgeReports.reportFor(run, call);
    const scenario = scenarioById(call.scenarioId);
    // Only for a drill the judge took part in: a no-answer or voicemail run had no coach.
    const rule = scenario && scenario.lang === "en" && isDrillOutcome(call.outcome) ? { rule: scenario.coachRule } : {};
    return report ? { phase: "done", outcome: call.outcome, report, ...rule } : { phase: "done", outcome: call.outcome, ...rule };
  });
}
