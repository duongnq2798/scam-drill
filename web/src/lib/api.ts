/** The public API (src/api/*.ts, Task 12): its shapes, one JSON fetch helper, and refusals in plain words. */

export type DrillOutcome = "passed" | "caught" | "stopped" | "inconclusive";
export type Outcome = DrillOutcome | "no_answer" | "voicemail" | "skipped" | "failed";
export type EnrollmentStatus = "awaiting_consent" | "active" | "paused" | "declined" | "unreachable" | "stopped";
/** Why practice calls are paused until the family resumes them (ruling R66). */
export type PauseReason = "distress" | "budget" | "failures";

export interface FamilyReport {
  outcome: DrillOutcome;
  scenarioId: string;
  variant: "easy" | "hard";
  scenarioTitle: string;
  noticed: string[];
  missed: string[];
  conversationTip: string;
  parentNeedsTelling: boolean;
  tellParent: string | null;
  at: string;
}

export interface FamilyPage {
  parentFirstName: string;
  status: EnrollmentStatus;
  pauseReason: PauseReason | null;
  nextDrillThisWeek: boolean;
  reports: FamilyReport[];
  unconfirmed: { at: string }[];
}

export type JudgeStatus =
  | { phase: "calling" | "in_call" }
  | { phase: "done"; outcome: Outcome; report?: FamilyReport; rule?: string };

/** GET /api/call-in: the judge call-in's number, from the server's config. */
export interface CallInInfo {
  open: boolean;
  number: string | null;
  display: string | null;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  body: T | Refusal | null;
}

export interface Refusal {
  error?: string;
  message?: string;
  fields?: string[];
  reason?: string;
}

/** A JSON request. Never throws: a network failure is status 0. */
export async function request<T>(path: string, init?: { method?: "GET" | "POST"; body?: unknown }): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: init?.method ?? "GET",
      headers: init?.body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { ok: res.ok, status: res.status, body: body as T | Refusal | null };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

const COME_BACK = "Come back after midnight UTC.";

/** Words for refusals shared by every form. Field-level refusals (invalid, country, bad_number, confirm) are handled by each form. */
export function refusalWords(status: number, r: Refusal | null, context: "signup" | "judge" | "family"): string {
  if (status === 0) return "We couldn’t reach the server. Check your connection and try again.";
  if (status === 413) return "That was more than this form can send. Shorten the fields and try again.";
  switch (r?.error) {
    case "closed":
      if (context === "judge") return "Practice calls for judges are closed right now.";
      // Ruling R71: the lifetime budget for calls is spent.
      return r.reason === "budget"
        ? "Practice calls are closed: this service has spent its budget for calls, so it can’t take new sign-ups."
        : "Sign-up is closed right now.";
    case "bad_code":
      return "That access code isn’t right.";
    case "code_tries":
      return `Too many wrong access codes today. ${COME_BACK}`;
    case "rate_limited":
      return "Too many tries in a short time. Wait a few minutes and try again.";
    case "already_enrolled":
      return "This number is already signed up. Use the private link you got when you signed it up.";
    case "opted_out":
      return context === "judge"
        ? "This number asked not to get practice calls."
        : "This number asked not to get practice calls, so it can’t be signed up again.";
    case "recently_declined":
      return "This number said no to practice calls recently. Talk with them first; you can sign them up again 30 days after they said no.";
    case "ip_limit":
      return `You have signed up several numbers today. ${COME_BACK}`;
    case "daily_limit":
      return context === "judge" ? `Today’s practice calls are used up. ${COME_BACK}` : `Today’s sign-ups are full. ${COME_BACK}`;
    case "number_limit":
      return `This number has had its practice calls for today. ${COME_BACK}`;
    case "busy":
      return "A practice call to this number is still going. Wait for it to end.";
    case "unavailable":
      return "The practice call could not be placed right now. Try again later.";
    case "not_found":
      return "This link is not valid.";
    case "not_paused":
      return "Practice calls are not paused, so there is nothing to resume.";
    case "budget_spent":
      return "This service’s budget for practice calls is spent, so practice calls can’t be resumed.";
    case "not_planned":
      return "We could not plan the next practice call, so practice calls are still paused. Try again later.";
  }
  if (status >= 500) return "Something went wrong on our side. Try again in a minute.";
  return r?.message ?? "Something went wrong. Try again.";
}
