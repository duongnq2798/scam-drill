import { isDrillOutcome, type Lang } from "../domain/types.js";
import type { DrillObservation, ParentMemory } from "./types.js";

const EXAMPLE: Record<Lang, string> = {
  en: `"Last time you didn't fall for it either, and today you did it again."`,
  vi: `"Lần trước anh chị đã không mắc bẫy, hôm nay anh chị lại làm rất tốt."`,
};

/**
 * The coach's note about earlier drills (a line in the coach's system prompt), or null. Only drills that reached the parent
 * count. When the last one passed, the coach may praise the progress in one sentence; otherwise (and on the first drill) null.
 */
export function progressNote(history: DrillObservation[], lang: Lang): string | null {
  const drills = history.filter((h) => isDrillOutcome(h.outcome)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = drills.at(-1);
  if (!last || last.outcome !== "passed") return null;
  const noticed = last.signsNoticed.length ? ` Back then they noticed: ${last.signsNoticed.join("; ")}.` : "";
  return `On their last practice call they did not fall for it.${noticed} If they did well again today, mention the progress in one short, warm sentence, for example: ${EXAMPLE[lang]} If they did not, do not mention earlier calls.`;
}

/**
 * The engines' `progressNote` from a memory: observations at or after `before` are left out, so the coach of a call-back never
 * reads the drill it follows as an "earlier" one.
 */
export function progressNoteFrom(memory: ParentMemory): (phoneHash: string, lang: Lang, before: Date) => Promise<string | null> {
  return async (phoneHash, lang, before) => {
    const history = (await memory.recall(phoneHash)).filter((o) => Date.parse(o.at) < before.getTime());
    return progressNote(history, lang);
  };
}
