import { isDrillOutcome, type Region } from "../domain/types.js";
import type { DrillObservation } from "../memory/types.js";
import { scenarios, type ScenarioId, type Variant } from "./catalog.js";

const DAY_MS = 86_400_000;
/** A scenario the parent was caught by comes back only after this gap (spec §4.6). */
export const CAUGHT_REPEAT_AFTER_DAYS = 14;


function choose<T>(items: readonly T[], rng: () => number): T {
  const i = Math.min(items.length - 1, Math.max(0, Math.floor(rng() * items.length)));
  return items[i] as T;
}

/**
 * Chooses the next drill from the parent's memory. Rules, in order:
 * 1. an unseen scenario of the region (random among unseen), easy;
 * 2. the hard variant of a scenario passed on easy and not yet drilled on hard;
 * 3. a scenario whose last drill was `caught`, once that drill is at least 14 days old (same variant);
 * 4. a random hard variant, skipping the scenario drilled last and any caught under 14 days ago
 *    (the whole region if that leaves nothing).
 * `now` defaults to the wall clock; tests and the scheduler pass their own.
 */
export function pickNext(o: { region: Region; history: DrillObservation[]; rng: () => number; now?: Date }): {
  scenarioId: ScenarioId;
  variant: Variant;
} {
  const now = (o.now ?? new Date()).getTime();
  const regionIds = scenarios.filter((s) => s.region === o.region).map((s) => s.id);
  const faced = o.history
    .filter((h) => regionIds.includes(h.scenarioId) && isDrillOutcome(h.outcome)) // nobody faced the scammer otherwise
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const of = (id: ScenarioId) => faced.filter((h) => h.scenarioId === id);

  const unseen = regionIds.filter((id) => of(id).length === 0);
  if (unseen.length > 0) return { scenarioId: choose(unseen, o.rng), variant: "easy" };

  const readyForHard = regionIds.filter((id) => {
    const runs = of(id);
    return runs.some((h) => h.variant === "easy" && h.outcome === "passed") && !runs.some((h) => h.variant === "hard");
  });
  if (readyForHard.length > 0) return { scenarioId: choose(readyForHard, o.rng), variant: "hard" };

  const lastOf = (id: ScenarioId) => of(id).at(-1);
  const caughtRecently = (id: ScenarioId) => {
    const last = lastOf(id);
    return last !== undefined && last.outcome === "caught" && now - Date.parse(last.at) < CAUGHT_REPEAT_AFTER_DAYS * DAY_MS;
  };

  const caughtDue = regionIds
    .map(lastOf)
    .filter((last): last is DrillObservation => last !== undefined && last.outcome === "caught")
    .filter((last) => !caughtRecently(last.scenarioId));
  if (caughtDue.length > 0) {
    const last = choose(caughtDue, o.rng);
    return { scenarioId: last.scenarioId, variant: last.variant };
  }

  const drilledLast = faced.at(-1)?.scenarioId;
  const fresh = regionIds.filter((id) => id !== drilledLast && !caughtRecently(id));
  return { scenarioId: choose(fresh.length > 0 ? fresh : regionIds, o.rng), variant: "hard" };
}
