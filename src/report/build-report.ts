import type { DrillOutcome, Lang } from "../domain/types.js";
import type { Scenario, ScenarioId, Variant } from "../scenarios/catalog.js";
import { cleanSigns, type Signs } from "./signs.js";

/** One finished drill as the child's family page shows it (English). Contains no number and no transcript. */
export interface FamilyReport {
  outcome: DrillOutcome;
  scenarioId: ScenarioId;
  variant: Variant;
  scenarioTitle: string;
  noticed: string[];
  missed: string[];
  /** One suggestion for a conversation with the parent, chosen by outcome and scenario. */
  conversationTip: string;
  /**
   * Rulings R48, R63: the parent never heard the coach say it was practice and no call-back reached them; the child should tell
   * them. The value built here is a first guess (stopped, or the number stopped); the family page works it out again from the
   * calls when it is read (a call-back skipped in quiet hours, unanswered or answered), and that is what the page shows.
   */
  parentNeedsTelling: boolean;
  /** The line the page shows when parentNeedsTelling, else null. */
  tellParent: string | null;
  /** ISO 8601 time of the drill. */
  at: string;
}

/** What to agree on together, per scenario: the rule behind the drill, in words for the adult child. */
const AGREE_ON: Record<ScenarioId, string> = {
  vn_police: "real police never ask for money or a code over the phone, and never ask anyone to keep a case secret from family",
  vn_bank_otp: "nobody, not even someone who says they are the bank, ever needs the one-time code from a text message",
  vn_child_accident: "when a call says someone in the family is hurt, the first step is to hang up and call that person or the family directly",
  us_tax: "a tax office never demands payment over the phone or threatens arrest on a call",
  us_bank_fraud: "the bank never asks for a one-time code or the full card number on a call; hang up and call the number on the back of the card",
  us_grandchild_bail: "if a grandchild calls in trouble, hang up and call them or their parents on a number you already know, even if they begged for secrecy",
};

/**
 * Why a drill's act ended early: a `stopped` drill because the parent said they were scared or upset (calls paused, ruling R66)
 * or said the stop phrase (no more calls); an `inconclusive` drill because the parent told the caller to stop or go away before
 * the pitch (`refusal`).
 */
export type StopReason = "distress" | "stop_phrase" | "refusal";

function tipFor(outcome: DrillOutcome, scenario: Scenario, name: string, fromRestart: boolean, stopReason: StopReason | null): string {
  const agree = AGREE_ON[scenario.id];
  if (fromRestart) return `The practice call ended without a clear result. Mention it to ${name} and agree together that ${agree}.`;
  switch (outcome) {
    case "passed":
      return `${name} did not give the caller what they asked for. Tell them you are proud of how they handled it, ask how the call felt, and agree together that ${agree}.`;
    case "caught":
      return `This call fools many careful people, so keep the talk warm and free of blame. Ask ${name} how the call felt, then agree together that ${agree}.`;
    case "stopped":
      if (stopReason === "distress") {
        return `${name} said they were scared or upset, so the practice call stopped and practice calls are paused. Check gently how they feel first. If they want to keep practising, you can resume them on this page. When the time is right, agree together that ${agree}.`;
      }
      if (stopReason === "stop_phrase") {
        return `${name} said the stop phrase, so this number will not get practice calls again. Ask gently how the call felt. When the time is right, agree together that ${agree}.`;
      }
      return `The practice call was stopped. First check gently how ${name} feels, and ask whether they want to keep practising. When the time is right, agree together that ${agree}.`;
    case "inconclusive":
      if (stopReason === "refusal") {
        return `${name} told the caller to stop or go away before the caller had asked for anything. That is exactly right with an unexpected call, so tell them so, and agree together that ${agree}.`;
      }
      return `The call ended before ${name} decided anything. Mention the practice call and agree together that ${agree}.`;
  }
}

/** Ruling R48's fixed copy. */
export const tellParentLine = (parentFirstName: string): string => `Please tell ${parentFirstName} this was a practice call you set up.`;

/**
 * The family report for one drill. English whatever the parent's language (`lang` is the call's language; the copy does not
 * depend on it). Signs are kept only if they are the scenario's own. `revealSpoken`: whether the parent heard the coach say it
 * was practice (the engine's revealSpoken, or a stored coach turn after a restart). `fromRestart`: closed by the sweep or a
 * restart, so the outcome is a placeholder and the tip is neutral. `parentStopped`: the enrollment is stopped or the number opted
 * out, so no coach call-back will come. `stopReason`: why a stopped drill stopped, so its tip says what happens next (ruling R66).
 */
export function buildReport(o: {
  outcome: DrillOutcome;
  scenario: Scenario;
  variant?: Variant;
  signs: Signs;
  parentFirstName: string;
  lang: Lang;
  revealSpoken?: boolean;
  at?: string;
  fromRestart?: boolean;
  parentStopped?: boolean;
  stopReason?: StopReason | null;
}): FamilyReport {
  const signs = cleanSigns(o.signs, o.scenario);
  const name = o.parentFirstName.trim() || "your parent";
  const parentNeedsTelling = o.revealSpoken !== true && (o.outcome === "stopped" || o.parentStopped === true);
  return {
    outcome: o.outcome,
    scenarioId: o.scenario.id,
    variant: o.variant ?? "easy",
    scenarioTitle: o.scenario.title,
    noticed: signs.noticed,
    missed: signs.missed,
    conversationTip: tipFor(o.outcome, o.scenario, name, o.fromRestart === true, o.stopReason ?? null),
    parentNeedsTelling,
    tellParent: parentNeedsTelling ? tellParentLine(name) : null,
    at: o.at ?? new Date().toISOString(),
  };
}
