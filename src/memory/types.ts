import type { Outcome } from "../domain/types.js";
import type { ScenarioId, Variant } from "../scenarios/catalog.js";

/** What one drill taught us about a parent: written after the drill, recalled before choosing the next one. */
export interface DrillObservation {
  scenarioId: ScenarioId;
  variant: Variant;
  outcome: Outcome;
  /** Warning-sign labels (from the scenario's `warningSigns`) the parent noticed. */
  signsNoticed: string[];
  /** Warning-sign labels the parent missed. */
  signsMissed: string[];
  /** ISO 8601 time of the drill. */
  at: string;
}

/** A parent's drill memory, keyed by the HMAC phone hash (never the number itself). */
export interface ParentMemory {
  /** `callId`: the drill it came from; a second record for the same call replaces the first. */
  record(phoneHash: string, o: DrillObservation, callId?: string): Promise<void>;
  recall(phoneHash: string): Promise<DrillObservation[]>;
}
