import type { FastifyInstance } from "fastify";
import { inAllowedWindow, nextAllowedSlot } from "../schedule/windows.js";
import { checkParentPhone, countryRefusal, ipHash, parentCountries, refuse, REFUSALS, utcDayStart, type Refusal } from "./access.js";
import type { ApiContext } from "./register.js";
import { asObject, EnrollBody, failedFields, type EnrollInput } from "./schemas.js";

/** Ruling R67: after a declined consent, no new sign-up (so no new consent call) for this long. */
export const DECLINE_COOL_DOWN_MS = 30 * 86_400_000;

const ALREADY_ENROLLED: Refusal = { status: 409, error: "already_enrolled", message: "This number is already signed up." };

/** True for SQLite's unique-index refusal: a second live enrollment for the phone won a race with our own check. */
const isUniqueViolation = (err: unknown): boolean => err instanceof Error && /UNIQUE constraint failed/i.test(err.message);

/** What a sign-up needs from the app: the call stack, the clock and the log (ApiContext has them; so does the test rig). */
export type EnrollContext = Pick<ApiContext, "stack" | "clock" | "log">;

/** The sign-up fields once checked, with the number already in E.164 (the access code is not part of it). */
export type CheckedEnrollment = Omit<EnrollInput, "accessCode" | "parentPhone">;

/**
 * Today's sign-up limits (ENROLLS_PER_IP_PER_DAY, ENROLLS_PER_DAY): sign-ups that created an enrollment, per address and in
 * total, since midnight UTC (refused attempts never count). Null when there is room.
 */
export function signupLimitRefusal(c: EnrollContext, ip: string): Refusal | null {
  const { repo, config } = c.stack;
  const since = utcDayStart(c.clock.now());
  if (repo.countSignupsSince(since, ipHash(config.sessionSecret, ip)) >= config.ENROLLS_PER_IP_PER_DAY) return REFUSALS.signupIpLimit;
  if (repo.countSignupsSince(since) >= config.ENROLLS_PER_DAY) return REFUSALS.signupDailyLimit;
  return null;
}

/**
 * Everything after the number is checked: the lifetime budget, opt-out, a "no" less than 30 days ago (ruling R67), one live
 * enrollment per number; then the enrollment and its first consent call in one transaction. The consent call is due now when
 * now is inside the parent's windows (never in quiet hours), otherwise at the next allowed slot (ruling R52); the tick places it.
 * The number is never logged.
 */
export function createParentEnrollment(
  c: EnrollContext, b: CheckedEnrollment, e164: string, ip: string, via: "signup" | "rig" = "signup",
): { ok: true; id: string; familyUrl: string } | { ok: false; refusal: Refusal; extra?: Record<string, unknown> } {
  const { repo, config } = c.stack;
  // Ruling R71: once the lifetime budget cannot admit one call to this number, no consent call could ever ring. Today's ceiling
  // never closes sign-up (a call it refuses is planned again on a later day).
  const admission = c.stack.spend.admit({ to: e164 });
  if (!admission.ok && admission.reason === "budget") return { ok: false, refusal: REFUSALS.budgetClosed, extra: { reason: "budget" } };
  const hash = c.stack.hashPhone(e164);
  if (repo.isOptedOut(hash)) return { ok: false, refusal: REFUSALS.optedOut };
  const now = c.clock.now();
  // Ruling R67: a number whose person said no gets no new consent call for 30 days.
  const declinedAt = repo.lastDeclinedConsentAt(hash);
  if (declinedAt && now.getTime() - Date.parse(declinedAt) < DECLINE_COOL_DOWN_MS) return { ok: false, refusal: REFUSALS.recentlyDeclined };

  const due = inAllowedWindow(now, b.windows, b.tz) ? now : nextAllowedSlot(now, b.windows, b.tz);
  const ipKey = ipHash(config.sessionSecret, ip);
  let created: { id: string; familyToken: string } | null;
  try {
    created = repo.tx(() => {
      if (repo.activeEnrollmentByPhoneHash(hash)) return null;
      const e = repo.createEnrollment({
        phoneE164: e164, phoneHash: hash, parentFirstName: b.parentFirstName, childFirstName: b.childFirstName, relationship: b.relationship,
        lang: b.lang, region: b.region, tz: b.tz, windows: b.windows, createdAt: now.toISOString(),
      });
      repo.scheduleCall({ enrollmentId: e.id, kind: "consent", dueAt: due.toISOString(), attempt: 1 });
      repo.recordSignup(ipKey, now.toISOString());
      return e;
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    created = null;
  }
  if (!created) return { ok: false, refusal: ALREADY_ENROLLED };
  c.log.info({ enrollment: created.id, region: b.region, lang: b.lang, consentNow: due === now, via }, "enrollment created; consent call planned");
  return { ok: true, id: created.id, familyUrl: `${config.baseUrl}/family/${created.familyToken}` };
}

/**
 * POST /api/enroll (spec §4.1): an adult child signs a parent up. The order: the access code (counted per address), the daily
 * sign-up limits, the fields, the number (Vietnam only with region VN, US/Canada only with region US), then
 * createParentEnrollment. The call language follows the region (ruling R65).
 * The number is never logged and never returned; the response is only the private family URL.
 */
export function registerEnroll(app: FastifyInstance, c: ApiContext): void {
  const { config } = c.stack;

  app.post("/api/enroll", async (req, reply) => {
    const raw = asObject(req.body);
    const denied = c.gate.check(req.ip, raw.accessCode);
    if (denied) return refuse(reply, denied);
    const limited = signupLimitRefusal(c, req.ip);
    if (limited) return refuse(reply, limited);
    const parsed = EnrollBody.safeParse(raw);
    if (!parsed.success) return refuse(reply, REFUSALS.invalid, { fields: failedFields(parsed.error) });
    const b = parsed.data;
    const phone = checkParentPhone(config, b.parentPhone, b.region);
    if (!phone.ok) return refuse(reply, phone.reason === "country" ? countryRefusal(parentCountries(b.region)) : REFUSALS.badNumber);
    const r = createParentEnrollment(c, b, phone.e164, req.ip);
    if (!r.ok) return refuse(reply, r.refusal, r.extra);
    return reply.code(201).send({ familyUrl: r.familyUrl });
  });
}
