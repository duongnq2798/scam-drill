import { inboundLang } from "../characters/inbound-engine.js";
import type { Repo } from "../domain/repo.js";
import type { CallRow, Enrollment, Lang } from "../domain/types.js";
import { scenarios, type Scenario, type Variant } from "../scenarios/catalog.js";

/** A judge's run (Task 12 owns it): the number to ring and the names the characters use. Held only until the run ends. */
export interface JudgeTarget {
  phoneE164: string;
  parentFirstName: string;
  childFirstName: string;
}

/** Looks up the judge's number for a judge call; null when unknown (erased, or never registered). */
export interface JudgeTargets {
  targetFor(callId: string): JudgeTarget | null;
}

/** Everything the TwiML route, the engine factory and placeCall need to know about one outbound call. */
export interface CallContext {
  call: CallRow;
  /** Null for a judge call. */
  enrollment: Enrollment | null;
  /** The number to ring: the enrollment's, or the judge's. Used only to dial and to price; never logged. */
  to: string;
  lang: Lang;
  /** The drill's scenario (drill, judge, coach call-back); null for a consent call. */
  scenario: Scenario | null;
  variant: Variant;
  parentFirstName: string;
  childFirstName: string;
  relationship: string;
}

export const scenarioById = (id: string | null): Scenario | null => (id ? scenarios.find((s) => s.id === id) ?? null : null);

/**
 * The context of an outbound call, or null when it cannot be placed or answered (no enrollment, no judge number, or a drill
 * without a known scenario). Language: the enrollment's; for a judge call the scenario's (judges get English US scenarios),
 * else by the destination prefix like inbound calls.
 */
export function contextFor(call: CallRow, d: { repo: Repo; judges: JudgeTargets }): CallContext | null {
  const scenario = scenarioById(call.scenarioId);
  if (call.kind !== "consent" && !scenario) return null;
  const variant: Variant = call.variant === "hard" ? "hard" : "easy";
  if (call.enrollmentId === null) {
    if (call.kind !== "judge") return null;
    const judge = d.judges.targetFor(call.id);
    if (!judge) return null;
    return {
      call, enrollment: null, to: judge.phoneE164, lang: scenario?.lang ?? inboundLang(judge.phoneE164), scenario, variant,
      parentFirstName: judge.parentFirstName, childFirstName: judge.childFirstName, relationship: "",
    };
  }
  const e = d.repo.enrollmentById(call.enrollmentId);
  if (!e) return null;
  return {
    call, enrollment: e, to: e.phoneE164, lang: e.lang, scenario, variant,
    parentFirstName: e.parentFirstName, childFirstName: e.childFirstName, relationship: e.relationship,
  };
}
