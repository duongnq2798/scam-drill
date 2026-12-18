export type Lang = "en" | "vi";
export type Region = "VN" | "US";
/** Parent local time: morning 08-12, afternoon 12-17, evening 17-21. */
export type Window = "morning" | "afternoon" | "evening";
/** Every stored call outcome: the one list the types, the memory schema and the drill/not-a-drill split are built from. */
export const OUTCOMES = ["passed", "caught", "stopped", "inconclusive", "no_answer", "voicemail", "skipped", "failed"] as const;
export type Outcome = (typeof OUTCOMES)[number];
/** The outcomes of a drill that reached the parent: only these get a memory observation and a family report. */
export type DrillOutcome = "passed" | "caught" | "stopped" | "inconclusive";
export const DRILL_OUTCOMES: readonly DrillOutcome[] = ["passed", "caught", "stopped", "inconclusive"];
export const isDrillOutcome = (o: Outcome | null): o is DrillOutcome => o !== null && (DRILL_OUTCOMES as readonly string[]).includes(o);
export type DrillKind = "consent" | "drill" | "coach_callback" | "judge";
export type EnrollmentStatus = "awaiting_consent" | "active" | "paused" | "declined" | "unreachable" | "stopped";
/** Ruling R66: why practice calls are paused until the family resumes them. */
export type PauseReason = "distress" | "budget" | "failures";
export type Speaker = "parent" | "scammer" | "coach" | "consent";

export type Enrollment = {
  id: string;
  phoneE164: string;
  phoneHash: string;
  parentFirstName: string;
  childFirstName: string;
  relationship: string;
  lang: Lang;
  region: Region;
  tz: string;
  windows: Window[];
  status: EnrollmentStatus;
  /** Set only while status is "paused" (ruling R66). */
  pauseReason: PauseReason | null;
  createdAt: string;
};

export type NewEnrollment = Omit<Enrollment, "id" | "status" | "pauseReason" | "createdAt"> & { createdAt?: string };

export type NewConsent = { enrollmentId: string; at: string; heardTextRedacted: string; agreed: boolean; windows: Window[] };

export type CallRow = {
  id: string;
  enrollmentId: string | null;
  kind: DrillKind;
  scenarioId: string | null;
  variant: string | null;
  dueAt: string;
  claimedAt: string | null;
  callSid: string | null;
  outcome: Outcome | null;
  startedAt: string | null;
  endedAt: string | null;
  durationSec: number | null;
  attempt: number;
  /** An `inconclusive` drill that ended on the parent's refusal before the pitch (R22, R76): the call-back praises the refusal. */
  refusedEarly: boolean;
};

export type NewCall = {
  enrollmentId: string | null;
  kind: DrillKind;
  scenarioId?: string | null;
  variant?: string | null;
  dueAt: string;
  attempt?: number;
};

export type CallFinish = {
  outcome: Outcome; callSid?: string | null; startedAt?: string | null; endedAt?: string | null; durationSec?: number | null; refusedEarly?: boolean;
};

export type Turn = { callId: string; seq: number; speaker: Speaker; textRedacted: string; at: string };

export type ReportRow = { callId: string; json: string };

/** A judge's run as stored: never the number itself (only whether it is still kept). */
export type JudgeRun = {
  id: string;
  phoneHash: string;
  callId: string;
  createdAt: string;
  erasedAt: string | null;
  /** True until the run's call closes and the number is erased. */
  hasNumber: boolean;
  /** The optional first name the judge gave ("" when none). */
  firstName: string;
  /** The cached report (FamilyReport JSON) once built, else null. */
  reportJson: string | null;
};
