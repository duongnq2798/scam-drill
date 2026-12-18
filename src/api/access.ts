import { createHash } from "node:crypto";
import type { FastifyReply } from "fastify";
import type { Config } from "../config.js";
import type { Repo } from "../domain/repo.js";
import { checkPhone, codeMatches, type PhoneCheck } from "../phone.js";
import type { Clock } from "../shared/clock.js";

/** Every refusal the API sends: a stable `error` code for the web page and plain English words for people. */
export interface Refusal {
  status: 400 | 403 | 404 | 409 | 429 | 503;
  error: string;
  message: string;
}

export const refuse = (reply: FastifyReply, r: Refusal, extra: Record<string, unknown> = {}) =>
  reply.code(r.status).send({ error: r.error, message: r.message, ...extra });

export const REFUSALS = {
  closed: { status: 503, error: "closed", message: "Sign-up and the judge path are closed right now." },
  codeTries: { status: 429, error: "code_tries", message: "Too many wrong access codes today. Come back after midnight UTC." },
  badCode: { status: 403, error: "bad_code", message: "That access code isn't right." },
  invalid: { status: 400, error: "invalid", message: "Some fields are missing or not valid." },
  badNumber: { status: 400, error: "bad_number", message: "That number can't be called. Check it and try again." },
  notFound: { status: 404, error: "not_found", message: "This link is not valid." },
  notPaused: { status: 409, error: "not_paused", message: "Practice calls are not paused, so there is nothing to resume." },
  /** Ruling R71: the lifetime Twilio budget cannot admit one more call (sent with `reason: "budget"`). */
  budgetClosed: {
    status: 503, error: "closed",
    message: "Practice calls are closed: this service has spent its budget for calls, so it can't take new sign-ups.",
  },
  budgetSpent: {
    status: 409, error: "budget_spent", message: "This service's budget for practice calls is spent, so practice calls can't be resumed.",
  },
  notPlanned: {
    status: 503, error: "not_planned",
    message: "We could not plan the next practice call, so practice calls are still paused. Try again later.",
  },
  optedOut: { status: 409, error: "opted_out", message: "This number asked not to get practice calls." },
  recentlyDeclined: {
    status: 409, error: "recently_declined",
    message: "This number said no to practice calls recently. Talk with them first; you can sign them up again 30 days after they said no.",
  },
  signupIpLimit: { status: 429, error: "ip_limit", message: "You have signed up several numbers today. Come back after midnight UTC." },
  signupDailyLimit: { status: 429, error: "daily_limit", message: "Today's sign-ups are full. Come back after midnight UTC." },
} as const satisfies Record<string, Refusal>;

export const countryRefusal = (allowed: readonly string[]): Refusal => ({
  status: 400, error: "country", message: `This number must be in: ${allowed.join(", ")}.`,
});

/** A client address as stored: keyed by the session secret, never the address itself. */
export const ipHash = (secret: string, ip: string): string => createHash("sha256").update(`${secret}:ip:${ip}`).digest("base64url");

/** Midnight UTC at the start of `now`'s day, as ISO: daily limits restart then ("come back after midnight UTC" stays true). */
export const utcDayStart = (now: Date): string => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();

/**
 * The access code shared by sign-up and the judge path. Wrong codes are counted per hashed client address per UTC day in the
 * database (they survive a restart); once the limit is reached even the right code is refused until midnight UTC, so the code
 * cannot be guessed. The comparison is constant time.
 */
export class AccessGate {
  constructor(private readonly d: { repo: Repo; config: Config; clock: Pick<Clock, "now"> }) {}

  /** Null when the code is right; otherwise the refusal (a wrong code is recorded). */
  check(ip: string, given: unknown): Refusal | null {
    const { config, repo } = this.d;
    const code = config.ACCESS_CODE;
    if (!code) return REFUSALS.closed;
    const now = this.d.clock.now();
    const key = ipHash(config.sessionSecret, ip);
    if (repo.countCodeRefusalsSince(key, utcDayStart(now)) >= config.CODE_TRIES_PER_IP_PER_DAY) return REFUSALS.codeTries;
    if (typeof given !== "string" || given.length > 200 || !codeMatches(given, code)) {
      repo.recordCodeRefusal(key, now.toISOString());
      return REFUSALS.badCode;
    }
    return null;
  }
}

/** Numbers the service must never ring: its own. */
const refusedNumbers = (config: Config): string[] => (config.TWILIO_PHONE_NUMBER ? [config.TWILIO_PHONE_NUMBER] : []);

/** The countries a parent's number may be in: Vietnam only for region VN, the US and Canada (+1) only for region US. */
export const parentCountries = (region: "VN" | "US"): readonly string[] => (region === "VN" ? ["VN"] : ["US", "CA"]);

export function checkParentPhone(config: Config, number: string, region: "VN" | "US"): PhoneCheck {
  const allowed = parentCountries(region);
  return checkPhone({ number, country: allowed[0] as string, allowed, refused: refusedNumbers(config) });
}

export const judgeCountries = (config: Config): string[] =>
  config.JUDGE_COUNTRIES.split(",").map((c) => c.trim().toUpperCase()).filter((c) => c.length > 0);

/** A judge's number: one of JUDGE_COUNTRIES; a number typed without a country code is read as the first of them. */
export function checkJudgePhone(config: Config, number: string): PhoneCheck {
  const allowed = judgeCountries(config);
  return checkPhone({ number, country: allowed[0] ?? "US", allowed, refused: refusedNumbers(config) });
}
