import type { FastifyInstance, FastifyRequest } from "fastify";
import { drillBefore } from "../calls/call-end.js";
import type { Repo } from "../domain/repo.js";
import type { CallRow, Enrollment, EnrollmentStatus, PauseReason } from "../domain/types.js";
import { tellParentLine, type FamilyReport } from "../report/build-report.js";
import { refuse, REFUSALS } from "./access.js";
import type { ApiContext } from "./register.js";
import { FAMILY_TOKEN } from "./schemas.js";

const WEEK_MS = 7 * 86_400_000;

/** GET /api/family/:token. Never the number, its hash, a call id, or when a future drill is due. */
export interface FamilyPage {
  parentFirstName: string;
  status: EnrollmentStatus;
  /** Why practice calls are paused (ruling R66), when status is "paused"; else null. */
  pauseReason: PauseReason | null;
  /** True when a drill is planned within the next 7 days (a yes/no only: never its time). */
  nextDrillThisWeek: boolean;
  /** Saved reports of drills, newest first. */
  reports: FamilyReport[];
  /** Drills closed with nothing said (ruling R46: we could not confirm the call was answered), newest first. */
  unconfirmed: { at: string }[];
}

const REPORT_KEYS = ["outcome", "scenarioId", "variant", "scenarioTitle", "noticed", "missed", "conversationTip", "parentNeedsTelling", "tellParent", "at"] as const;

/**
 * A stored report, with only the FamilyReport fields (nothing else stored alongside can leak), and the stored revealSpoken
 * (PostDrill saves it beside the report; never sent); null when unreadable.
 */
function readReport(json: string): { report: FamilyReport; revealSpoken: boolean | null } | null {
  try {
    const r = JSON.parse(json) as Record<string, unknown>;
    if (typeof r !== "object" || r === null || typeof r.outcome !== "string" || typeof r.scenarioId !== "string") return null;
    const report = Object.fromEntries(REPORT_KEYS.map((k) => [k, r[k] ?? null])) as unknown as FamilyReport;
    return { report, revealSpoken: typeof r.revealSpoken === "boolean" ? r.revealSpoken : null };
  } catch {
    return null;
  }
}

/** A coach call-back that reached the parent and spoke its opening (which says the drill was practice). */
const callbackHeard = (repo: Repo, cb: CallRow): boolean =>
  (cb.outcome === "passed" || cb.outcome === "stopped") && repo.turnsFor(cb.id).some((t) => t.speaker === "coach");

/**
 * Ruling R63, decided when the page is read (a call-back skipped in quiet hours, unanswered, or answered all change it after the
 * report was saved): the parent must be told when they answered this drill, did not hear its reveal, and no call-back for it
 * reached them. A call-back still due means not yet; an unanswered call-back is never tried again (spec §4.4).
 */
function needsTelling(repo: Repo, drill: CallRow, storedRevealSpoken: boolean | null): boolean {
  const revealSpoken = storedRevealSpoken ?? repo.turnsFor(drill.id).some((t) => t.speaker === "coach");
  if (revealSpoken || drill.enrollmentId === null) return false;
  const callbacks = repo.callsFor(drill.enrollmentId).filter((c) => c.kind === "coach_callback" && c.dueAt >= drill.dueAt && drillBefore(repo, c)?.id === drill.id);
  if (callbacks.some((c) => c.outcome === null)) return false;
  return !callbacks.some((c) => callbackHeard(repo, c));
}

/**
 * The child's private family page and its stop button (spec §4.4). The token in the path is the only key: unknown and malformed
 * tokens answer the same 404. Reports come from saved drill reports only (ruling R43).
 */
export function registerFamily(app: FastifyInstance, c: ApiContext): void {
  const { repo } = c.stack;
  const enrollmentOf = (req: FastifyRequest): Enrollment | null => {
    const token = (req.params as { token?: string }).token;
    return typeof token === "string" && FAMILY_TOKEN.test(token) ? repo.enrollmentByToken(token) : null;
  };

  app.get("/api/family/:token", async (req, reply) => {
    const e = enrollmentOf(req);
    if (!e) return refuse(reply, REFUSALS.notFound);
    const until = c.clock.now().getTime() + WEEK_MS;
    const nextDrillThisWeek = e.status === "active"
      && repo.callsFor(e.id).some((x) => x.kind === "drill" && x.outcome === null && Date.parse(x.dueAt) <= until);
    const page: FamilyPage = {
      parentFirstName: e.parentFirstName,
      status: e.status,
      pauseReason: e.status === "paused" ? e.pauseReason : null,
      nextDrillThisWeek,
      reports: repo.reportsFor(e.id).flatMap((row) => {
        const read = readReport(row.json);
        const drill = read ? repo.callById(row.callId) : null;
        if (!read || !drill) return [];
        const tell = needsTelling(repo, drill, read.revealSpoken);
        return [{ ...read.report, parentNeedsTelling: tell, tellParent: tell ? tellParentLine(e.parentFirstName) : null }];
      }).reverse(),
      unconfirmed: repo.drillsWithoutTurns(e.id).map((x) => ({ at: x.startedAt ?? x.dueAt })).reverse(),
    };
    return page;
  });

  // Stop (ruling R53): the enrollment is stopped, the number's hash opted out (no call of any kind reaches it again, a new
  // sign-up included), and every call not yet claimed is closed `skipped`. A call already being placed meets the opt-out in placeCall.
  app.post("/api/family/:token/stop", async (req, reply) => {
    const e = enrollmentOf(req);
    if (!e) return refuse(reply, REFUSALS.notFound);
    const at = c.clock.now().toISOString();
    const skipped = repo.tx(() => {
      repo.setEnrollmentStatus(e.id, "stopped");
      repo.optOut(e.phoneHash, at);
      return repo.skipUnclaimedCalls(e.id, at);
    });
    c.log.info({ enrollment: e.id, skipped }, "family stopped the practice calls");
    return { status: "stopped" as const };
  });

  // Resume (ruling R66): only paused calls, only while the number is not opted out and the parent's yes is stored. The next drill
  // is planned like a first one (at least 2 days out, never within 7 days of the last drill that rang, inside the parent's windows).
  // Owner fix N1: "active" is only said when a drill is really waiting. If none could be planned, the calls go back to paused with
  // their reason (nothing else would ever plan one) and the page is told plainly (503 not_planned), so the family can try again.
  app.post("/api/family/:token/resume", async (req, reply) => {
    const e = enrollmentOf(req);
    if (!e) return refuse(reply, REFUSALS.notFound);
    // Ruling R71: a spent budget is not something the family can resume (the next call would only be refused again).
    if (e.status === "paused" && e.pauseReason === "budget") return refuse(reply, REFUSALS.budgetSpent);
    if (e.status !== "paused" || repo.isOptedOut(e.phoneHash) || !repo.hasAgreedConsent(e.id) || !repo.resumeEnrollment(e.id)) {
      return refuse(reply, REFUSALS.notPaused);
    }
    let planned = false;
    try {
      await c.stack.scheduler.afterResume(e.id);
      planned = repo.callsFor(e.id).some((x) => x.kind === "drill" && x.claimedAt === null && x.outcome === null);
    } catch (err) {
      c.log.error({ enrollment: e.id, err: err instanceof Error ? err.name : "error" }, "planning after a resume failed");
    }
    if (!planned) {
      repo.pauseEnrollment(e.id, e.pauseReason ?? "failures", c.clock.now().toISOString());
      c.log.warn({ enrollment: e.id }, "resume could not plan a practice call; still paused");
      return refuse(reply, REFUSALS.notPlanned);
    }
    c.log.info({ enrollment: e.id }, "family resumed the practice calls");
    return { status: "active" as const };
  });
}
