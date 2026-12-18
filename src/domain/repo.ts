import { createHash, randomBytes, randomUUID } from "node:crypto";
import { inTransaction, type Db } from "./db.js";
import type {
  CallFinish, CallRow, Enrollment, EnrollmentStatus, JudgeRun, NewCall, NewConsent, NewEnrollment, Outcome, PauseReason, ReportRow, Turn,
  Window,
} from "./types.js";

type Row = Record<string, unknown>;

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function toEnrollment(r: Row): Enrollment {
  return {
    id: String(r.id), phoneE164: String(r.phone_e164), phoneHash: String(r.phone_hash),
    parentFirstName: String(r.parent_first_name), childFirstName: String(r.child_first_name), relationship: String(r.relationship),
    lang: r.lang as Enrollment["lang"], region: r.region as Enrollment["region"], tz: String(r.tz),
    windows: JSON.parse(String(r.windows_json)) as Window[], status: r.status as EnrollmentStatus,
    pauseReason: (str(r.pause_reason) as PauseReason | null) ?? null, createdAt: String(r.created_at),
  };
}

function toCall(r: Row): CallRow {
  return {
    id: String(r.id), enrollmentId: str(r.enrollment_id), kind: r.kind as CallRow["kind"], scenarioId: str(r.scenario_id),
    variant: str(r.variant), dueAt: String(r.due_at), claimedAt: str(r.claimed_at), callSid: str(r.call_sid),
    outcome: (str(r.outcome) as Outcome | null), startedAt: str(r.started_at), endedAt: str(r.ended_at),
    durationSec: r.duration_sec === null || r.duration_sec === undefined ? null : Number(r.duration_sec), attempt: Number(r.attempt),
    refusedEarly: Number(r.refused_early ?? 0) === 1,
  };
}

function toJudgeRun(r: Row): JudgeRun {
  return {
    id: String(r.id), phoneHash: String(r.phone_hash), callId: String(r.call_id), createdAt: String(r.created_at), erasedAt: str(r.erased_at),
    hasNumber: r.phone_e164 !== null && r.phone_e164 !== undefined, firstName: str(r.first_name) ?? "", reportJson: str(r.report_json),
  };
}

export class Repo {
  constructor(private readonly db: Db) {}

  /** The family token (32 random bytes, base64url) is returned once; only its sha256 is stored. Throws if the phone has a live enrollment. */
  createEnrollment(e: NewEnrollment): { id: string; familyToken: string } {
    const id = randomUUID();
    const familyToken = randomBytes(32).toString("base64url");
    this.db.prepare(`INSERT INTO enrollments (id, family_token_hash, phone_e164, phone_hash, parent_first_name, child_first_name, relationship,
      lang, region, tz, windows_json, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'awaiting_consent', ?)`).run(
      id, sha256(familyToken), e.phoneE164, e.phoneHash, e.parentFirstName, e.childFirstName, e.relationship,
      e.lang, e.region, e.tz, JSON.stringify(e.windows), e.createdAt ?? new Date().toISOString());
    return { id, familyToken };
  }

  enrollmentById(id: string): Enrollment | null {
    const r = this.db.prepare("SELECT * FROM enrollments WHERE id = ?").get(id) as Row | undefined;
    return r ? toEnrollment(r) : null;
  }

  enrollmentByToken(token: string): Enrollment | null {
    const r = this.db.prepare("SELECT * FROM enrollments WHERE family_token_hash = ?").get(sha256(token)) as Row | undefined;
    return r ? toEnrollment(r) : null;
  }

  /** The enrollment that holds the phone now: awaiting consent, active or paused (ruling R66). */
  activeEnrollmentByPhoneHash(hash: string): Enrollment | null {
    const r = this.db.prepare("SELECT * FROM enrollments WHERE phone_hash = ? AND status IN ('awaiting_consent','active','paused')").get(hash) as Row | undefined;
    return r ? toEnrollment(r) : null;
  }

  /** True when the phone was ever signed up, in any status (the judge call-in leaves such callers on the parent line). */
  hasEnrollmentForPhoneHash(hash: string): boolean {
    return this.db.prepare("SELECT 1 FROM enrollments WHERE phone_hash = ? LIMIT 1").get(hash) !== undefined;
  }

  /** Any status change other than a pause clears the pause reason. */
  setEnrollmentStatus(id: string, status: EnrollmentStatus): void {
    this.db.prepare("UPDATE enrollments SET status = ?, pause_reason = NULL WHERE id = ?").run(status, id);
  }

  /**
   * Ruling R66: an active enrollment stops getting practice calls until the family resumes it. Its calls not yet claimed are
   * closed the way the family stop closes them (skipUnclaimedCalls: `skipped`, claimed at `at`), so no planner takes one for a
   * drill still to come. Ruling R71: the spent lifetime budget (`budget`) also pauses an enrollment still awaiting consent.
   * True if it was paused now (the first reason stays; anything else is left alone).
   */
  pauseEnrollment(id: string, reason: PauseReason, at: string): boolean {
    return this.tx(() => {
      const r = this.db.prepare(`UPDATE enrollments SET status = 'paused', pause_reason = ? WHERE id = ?
        AND (status = 'active' OR (? = 'budget' AND status = 'awaiting_consent'))`).run(reason, id, reason);
      if (Number(r.changes) === 0) return false;
      this.skipUnclaimedCalls(id, at);
      return true;
    });
  }

  /** The family pressed resume: a paused enrollment is active again. True if it was paused. */
  resumeEnrollment(id: string): boolean {
    const r = this.db.prepare("UPDATE enrollments SET status = 'active', pause_reason = NULL WHERE id = ? AND status = 'paused'").run(id);
    return Number(r.changes) > 0;
  }

  /** The windows the parent confirmed on the consent call replace the ones the child chose. */
  setEnrollmentWindows(id: string, windows: Window[]): void {
    this.db.prepare("UPDATE enrollments SET windows_json = ? WHERE id = ?").run(JSON.stringify(windows), id);
  }

  addConsent(c: NewConsent): void {
    this.db.prepare("INSERT INTO consents (enrollment_id, at, heard_text_redacted, agreed, windows_json) VALUES (?,?,?,?,?)").run(
      c.enrollmentId, c.at, c.heardTextRedacted, c.agreed ? 1 : 0, JSON.stringify(c.windows));
  }

  /** True when the person at the number said yes on a consent call (stored consent; no drill without it). */
  hasAgreedConsent(enrollmentId: string): boolean {
    return this.db.prepare("SELECT 1 FROM consents WHERE enrollment_id = ? AND agreed = 1").get(enrollmentId) !== undefined;
  }

  /**
   * When the person at this number last said no on a consent call (any enrollment of the number), or null (ruling R67). A no
   * from before the owner let the number come back (allowBack) is not counted.
   */
  lastDeclinedConsentAt(phoneHash: string): string | null {
    const r = this.db.prepare(`SELECT MAX(c.at) AS at FROM consents c JOIN enrollments e ON e.id = c.enrollment_id
      WHERE e.phone_hash = ? AND c.agreed = 0 AND c.at > COALESCE((SELECT at FROM opt_ins WHERE phone_hash = ?), '')`).get(phoneHash, phoneHash) as Row | undefined;
    return str(r?.at);
  }

  consentsFor(enrollmentId: string): NewConsent[] {
    return (this.db.prepare("SELECT * FROM consents WHERE enrollment_id = ? ORDER BY at").all(enrollmentId) as Row[]).map((r) => ({
      enrollmentId: String(r.enrollment_id), at: String(r.at), heardTextRedacted: String(r.heard_text_redacted), agreed: Number(r.agreed) === 1,
      windows: JSON.parse(String(r.windows_json)) as Window[],
    }));
  }

  /** Returns the new call id, or null when (enrollment, kind, due_at) already exists. */
  scheduleCall(c: NewCall): string | null {
    const id = randomUUID();
    const r = this.db.prepare(`INSERT INTO calls (id, enrollment_id, kind, scenario_id, variant, due_at, attempt) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT DO NOTHING`).run(id, c.enrollmentId, c.kind, c.scenarioId ?? null, c.variant ?? null, c.dueAt, c.attempt ?? 1);
    return Number(r.changes) === 0 ? null : id;
  }

  callById(id: string): CallRow | null {
    const r = this.db.prepare("SELECT * FROM calls WHERE id = ?").get(id) as Row | undefined;
    return r ? toCall(r) : null;
  }

  callsFor(enrollmentId: string): CallRow[] {
    return (this.db.prepare("SELECT * FROM calls WHERE enrollment_id = ? ORDER BY due_at, id").all(enrollmentId) as Row[]).map(toCall);
  }

  /** Atomic: one UPDATE ... RETURNING marks and returns only calls nobody has claimed, so two claims never share a call. */
  claimDueCalls(now: Date, limit: number): CallRow[] {
    const iso = now.toISOString();
    const rows = this.db.prepare(`UPDATE calls SET claimed_at = ? WHERE id IN (
      SELECT id FROM calls WHERE claimed_at IS NULL AND due_at <= ? ORDER BY due_at, id LIMIT ?) AND claimed_at IS NULL RETURNING *`).all(iso, iso, limit) as Row[];
    return rows.map(toCall).sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id));
  }

  /** Claims one call by id if nobody has (owner drill-now). Returns the claimed row, or null. */
  claimCall(id: string, now: Date): CallRow | null {
    const r = this.db.prepare("UPDATE calls SET claimed_at = ? WHERE id = ? AND claimed_at IS NULL RETURNING *").get(now.toISOString(), id) as Row | undefined;
    return r ? toCall(r) : null;
  }

  /** Calls claimed before `before` that were never dialed (no CallSid) and never closed: a placement that died with the process. */
  staleClaims(before: Date): CallRow[] {
    return (this.db.prepare(`SELECT * FROM calls WHERE claimed_at IS NOT NULL AND claimed_at < ? AND call_sid IS NULL AND outcome IS NULL
      ORDER BY claimed_at, id`).all(before.toISOString()) as Row[]).map(toCall);
  }

  /** Dialed calls (a CallSid) still open, dialed before `before`: their relay close and final status were lost. */
  lostCalls(before: Date): CallRow[] {
    return (this.db.prepare(`SELECT * FROM calls WHERE call_sid IS NOT NULL AND outcome IS NULL AND COALESCE(started_at, claimed_at) < ?
      ORDER BY due_at, id`).all(before.toISOString()) as Row[]).map(toCall);
  }

  /**
   * The one gate before a dial: marks the call as being dialed (started_at) only if it is open, not dialed and not being dialed.
   * One synchronous statement, so a doubled placement (two ticks, a retry, a second process) dials once. True for the winner.
   */
  beginDial(id: string, at: string): boolean {
    const r = this.db.prepare("UPDATE calls SET started_at = ? WHERE id = ? AND started_at IS NULL AND call_sid IS NULL AND outcome IS NULL").run(at, id);
    return Number(r.changes) === 1;
  }

  setCallSid(id: string, callSid: string): void {
    this.db.prepare("UPDATE calls SET call_sid = ? WHERE id = ? AND call_sid IS NULL").run(callSid, id);
  }

  /** The call's end as Twilio reported it (duration for spend). Written once; true the first time, so the caller meters once. */
  recordEnd(id: string, e: { durationSec: number; endedAt: string }): boolean {
    const r = this.db.prepare("UPDATE calls SET duration_sec = ?, ended_at = COALESCE(ended_at, ?) WHERE id = ? AND duration_sec IS NULL").run(
      Math.max(0, Math.round(e.durationSec)), e.endedAt, id);
    return Number(r.changes) === 1;
  }

  /** Closes the call with its outcome. Never overwrites an outcome already stored: returns false then and changes nothing. */
  finishCall(id: string, f: CallFinish): boolean {
    const r = this.db.prepare(`UPDATE calls SET outcome = ?, call_sid = COALESCE(call_sid, ?), started_at = COALESCE(started_at, ?),
      ended_at = COALESCE(?, ended_at), duration_sec = COALESCE(?, duration_sec), refused_early = ? WHERE id = ? AND outcome IS NULL`).run(
      f.outcome, f.callSid ?? null, f.startedAt ?? null, f.endedAt ?? null, f.durationSec ?? null, f.refusedEarly === true ? 1 : 0, id);
    return Number(r.changes) === 1;
  }

  addTurn(t: Turn): void {
    this.db.prepare("INSERT INTO turns (call_id, seq, speaker, text_redacted, at) VALUES (?,?,?,?,?)").run(t.callId, t.seq, t.speaker, t.textRedacted, t.at);
  }

  turnsFor(callId: string): Turn[] {
    return (this.db.prepare("SELECT * FROM turns WHERE call_id = ? ORDER BY seq").all(callId) as Row[]).map((r) => ({
      callId: String(r.call_id), seq: Number(r.seq), speaker: r.speaker as Turn["speaker"], textRedacted: String(r.text_redacted), at: String(r.at),
    }));
  }

  isOptedOut(hash: string): boolean {
    return this.db.prepare("SELECT 1 FROM opt_outs WHERE phone_hash = ?").get(hash) !== undefined;
  }

  /**
   * Ruling R67: the owner lets a number that asked to stop come back (it asked again): its opt-out is removed and every no it
   * said on a consent call until `at` stops holding the 30-day cool-down (a later no starts a new one). True if it was opted out.
   */
  allowBack(hash: string, at: string): boolean {
    return this.tx(() => {
      this.db.prepare("INSERT INTO opt_ins (phone_hash, at) VALUES (?,?) ON CONFLICT(phone_hash) DO UPDATE SET at = excluded.at").run(hash, at);
      return Number(this.db.prepare("DELETE FROM opt_outs WHERE phone_hash = ?").run(hash).changes) > 0;
    });
  }

  optOut(hash: string, at: string = new Date().toISOString()): void {
    this.db.prepare("INSERT INTO opt_outs (phone_hash, at) VALUES (?,?) ON CONFLICT DO NOTHING").run(hash, at);
  }

  /** Adds to the day's spend. Amounts must be finite and not negative (a bad estimate must never lower the budget's total). */
  addSpend(day: string, twilioUsd: number, llmUsd: number): void {
    for (const v of [twilioUsd, llmUsd]) {
      if (!Number.isFinite(v) || v < 0) throw new Error("addSpend: amounts must be finite and not negative");
    }
    this.db.prepare(`INSERT INTO spend (day, twilio_usd, llm_usd) VALUES (?,?,?)
      ON CONFLICT(day) DO UPDATE SET twilio_usd = twilio_usd + excluded.twilio_usd, llm_usd = llm_usd + excluded.llm_usd`).run(day, twilioUsd, llmUsd);
  }

  spendForDay(day: string): { twilioUsd: number; llmUsd: number } {
    const r = this.db.prepare("SELECT twilio_usd, llm_usd FROM spend WHERE day = ?").get(day) as Row | undefined;
    return { twilioUsd: Number(r?.twilio_usd ?? 0), llmUsd: Number(r?.llm_usd ?? 0) };
  }

  spendTotal(): { twilioUsd: number; llmUsd: number } {
    const r = this.db.prepare("SELECT COALESCE(SUM(twilio_usd),0) AS t, COALESCE(SUM(llm_usd),0) AS l FROM spend").get() as Row;
    return { twilioUsd: Number(r.t), llmUsd: Number(r.l) };
  }

  saveReport(callId: string, json: string): void {
    this.db.prepare("INSERT INTO reports (call_id, json) VALUES (?,?) ON CONFLICT(call_id) DO UPDATE SET json = excluded.json").run(callId, json);
  }

  /** Reports of the enrollment's drill calls (ruling R43: never a consent or coach call-back row), oldest call first. */
  reportsFor(enrollmentId: string): ReportRow[] {
    return (this.db.prepare(`SELECT r.call_id, r.json FROM reports r JOIN calls c ON c.id = r.call_id
      WHERE c.enrollment_id = ? AND c.kind = 'drill' ORDER BY c.due_at, c.id`).all(enrollmentId) as Row[]).map((r) => ({ callId: String(r.call_id), json: String(r.json) }));
  }

  /** Drill calls of the enrollment closed with a drill outcome but no stored turn (ruling R46: swept, not known to be answered). */
  drillsWithoutTurns(enrollmentId: string): CallRow[] {
    return (this.db.prepare(`SELECT * FROM calls c WHERE c.enrollment_id = ? AND c.kind = 'drill'
      AND c.outcome IN ('passed','caught','stopped','inconclusive') AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.call_id = c.id)
      ORDER BY c.due_at, c.id`).all(enrollmentId) as Row[]).map(toCall);
  }

  /**
   * Closes every call of the enrollment nobody has claimed yet as `skipped`, and marks it claimed so no tick picks it up
   * (the family page's stop). Calls already claimed (being placed, or ringing) end on their own. Returns how many were closed.
   */
  skipUnclaimedCalls(enrollmentId: string, at: string): number {
    const r = this.db.prepare(`UPDATE calls SET outcome = 'skipped', claimed_at = ? WHERE enrollment_id = ? AND claimed_at IS NULL AND outcome IS NULL`)
      .run(at, enrollmentId);
    return Number(r.changes);
  }

  // ---- judge runs (spec §6) and access-code tries ----

  /** One judge run. The number is stored only until the run's call closes (eraseJudgeNumber); the hash stays for the limits. */
  createJudgeRun(r: { id: string; phoneHash: string; phoneE164: string; firstName: string; callId: string; createdAt: string }): void {
    this.db.prepare("INSERT INTO judge_runs (id, phone_hash, call_id, created_at, phone_e164, first_name) VALUES (?,?,?,?,?,?)").run(
      r.id, r.phoneHash, r.callId, r.createdAt, r.phoneE164, r.firstName);
  }

  judgeRun(id: string): JudgeRun | null {
    const r = this.db.prepare("SELECT * FROM judge_runs WHERE id = ?").get(id) as Row | undefined;
    return r ? toJudgeRun(r) : null;
  }

  /** The number and name of a judge call's run, only while the number is kept and the call is open. */
  judgeTargetForCall(callId: string): { phoneE164: string; firstName: string } | null {
    const r = this.db.prepare(`SELECT j.phone_e164, j.first_name FROM judge_runs j JOIN calls c ON c.id = j.call_id
      WHERE j.call_id = ? AND j.phone_e164 IS NOT NULL AND c.outcome IS NULL`).get(callId) as Row | undefined;
    return r ? { phoneE164: String(r.phone_e164), firstName: str(r.first_name) ?? "" } : null;
  }

  /** Erases the number of the run whose call this is; true if a number was erased. */
  eraseJudgeNumber(callId: string, at: string): boolean {
    const r = this.db.prepare("UPDATE judge_runs SET phone_e164 = NULL, erased_at = ? WHERE call_id = ? AND phone_e164 IS NOT NULL").run(at, callId);
    return Number(r.changes) === 1;
  }

  /** Erases the numbers of every run whose call is closed (any path, a restart included). Returns how many. */
  eraseEndedJudgeNumbers(at: string): number {
    const r = this.db.prepare(`UPDATE judge_runs SET phone_e164 = NULL, erased_at = ? WHERE phone_e164 IS NOT NULL
      AND (call_id IS NULL OR call_id IN (SELECT id FROM calls WHERE outcome IS NOT NULL))`).run(at);
    return Number(r.changes);
  }

  /** Judge runs since `since` that rang or are ringing (a run whose call was skipped or failed never counts), for one number or all. */
  countJudgeRunsSince(since: string, phoneHash?: string): number {
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM judge_runs j JOIN calls c ON c.id = j.call_id
      WHERE j.created_at >= ? AND (c.outcome IS NULL OR c.outcome NOT IN ('skipped','failed')) AND (? IS NULL OR j.phone_hash = ?)`)
      .get(since, phoneHash ?? null, phoneHash ?? null) as Row;
    return Number(r.n);
  }

  /** True while a run for this number has a call still open. */
  hasLiveJudgeRun(phoneHash: string): boolean {
    return this.db.prepare(`SELECT 1 FROM judge_runs j JOIN calls c ON c.id = j.call_id WHERE j.phone_hash = ? AND c.outcome IS NULL`).get(phoneHash) !== undefined;
  }

  saveJudgeReport(id: string, json: string): void {
    this.db.prepare("UPDATE judge_runs SET report_json = ? WHERE id = ?").run(json, id);
  }

  recordCodeRefusal(ipHash: string, at: string): void {
    this.db.prepare("INSERT INTO code_refusals (ip_hash, at) VALUES (?,?)").run(ipHash, at);
  }

  countCodeRefusalsSince(ipHash: string, since: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM code_refusals WHERE ip_hash = ? AND at >= ?").get(ipHash, since) as Row).n);
  }

  /** A sign-up that created an enrollment, by hashed client address (the daily sign-up limits). */
  recordSignup(ipHash: string, at: string): void {
    this.db.prepare("INSERT INTO signups (ip_hash, at) VALUES (?,?)").run(ipHash, at);
  }

  /** Sign-ups since `since`, for one address or all. */
  countSignupsSince(since: string, ipHash?: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM signups WHERE at >= ? AND (? IS NULL OR ip_hash = ?)").get(since, ipHash ?? null, ipHash ?? null) as Row).n);
  }

  /** Runs fn atomically (re-entrant). */
  tx<T>(fn: () => T): T {
    return inTransaction(this.db, fn);
  }
}
