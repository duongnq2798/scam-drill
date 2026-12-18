import type { Lang } from "../domain/types.js";
import type { Scenario } from "../scenarios/catalog.js";

/** Warning-sign labels (from the scenario's `warningSigns`) the parent noticed and missed. */
export interface Signs {
  noticed: string[];
  missed: string[];
}

export interface SignsExtractor {
  /** Turns are already redacted. Never throws in practice; an implementation that cannot tell returns empty signs. */
  extract(o: { turns: { speaker: string; text: string }[]; scenario: Scenario; lang: Lang }): Promise<Signs>;
}

export const noSigns = (): Signs => ({ noticed: [], missed: [] });

/** Used when no model is configured (development without ANTHROPIC_API_KEY): reports still save, with no signs. */
export class EmptySigns implements SignsExtractor {
  async extract(): Promise<Signs> {
    return noSigns();
  }
}

/**
 * Keeps only labels of the scenario's own `warningSigns`, matched without regard to case or outer spaces and written as the
 * catalog writes them; drops anything else, and duplicates. A sign both noticed and missed counts as noticed.
 */
export function cleanSigns(raw: { noticed?: readonly unknown[]; missed?: readonly unknown[] }, scenario: Scenario): Signs {
  const byKey = new Map(scenario.warningSigns.map((s) => [s.trim().toLowerCase(), s]));
  const pick = (list: readonly unknown[] | undefined, skip: Set<string>): string[] => {
    const out: string[] = [];
    for (const v of list ?? []) {
      if (typeof v !== "string") continue;
      const label = byKey.get(v.trim().toLowerCase());
      if (label && !skip.has(label) && !out.includes(label)) out.push(label);
    }
    return out;
  };
  const noticed = pick(raw.noticed, new Set());
  return { noticed, missed: pick(raw.missed, new Set(noticed)) };
}
