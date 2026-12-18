import { DIGITS_TRIGGER_RUN, NUMBER_FILLERS, REDACTED } from "../safety/lexicon.js";
import { redact } from "../safety/redact.js";
import { findNumberRuns, type NumberRun } from "../safety/text.js";

/** How a key press is stored: never the digit, so a code typed one key per turn is not kept. */
export const KEY_LABEL = "[caller pressed a key]";

const DTMF = /^\[caller pressed ([0-9*#A-D])\]$/;
const FILLERS = new Set<string>(NUMBER_FILLERS);
/** Number words that are mostly ordinary words when said alone: "Không." is a no, "Oh." an exclamation. */
const WEAK_ALONE = new Set(["không", "khong", "oh", "o"]);

/** The digit of a key press as the session forwards it (`[caller pressed 4]`), else null. */
export function keyOf(text: string): string | null {
  return DTMF.exec(text.trim())?.[1] ?? null;
}

/**
 * Whether a turn is nothing but digits or number words (fillers and punctuation allowed): a code read one piece per
 * turn. `strong` is false for a lone "không" or "oh" (mostly a no or an exclamation): such a turn may be part of a run,
 * but a run needs at least one strong turn to count (ruling R9: "không, không, không, không" is an emphatic no).
 */
export function numberOnly(text: string): { numberOnly: boolean; strong: boolean } {
  const t = text.normalize("NFC");
  const runs = findNumberRuns(t);
  if (runs.length === 0) return { numberOnly: false, strong: false };
  let rest = "";
  let at = 0;
  for (const r of runs) {
    rest += ` ${t.slice(at, r.start)}`;
    at = r.end;
  }
  rest += ` ${t.slice(at)}`;
  const leftover = (rest.toLowerCase().match(/[\p{L}\p{M}\p{N}'’]+/gu) ?? []).filter((w) => !FILLERS.has(w));
  if (leftover.length > 0) return { numberOnly: false, strong: false };
  const tokens = runs.flatMap((r) => r.tokens);
  return { numberOnly: true, strong: !tokens.every((w) => WEAK_ALONE.has(w)) };
}

/**
 * The form of a caller's turn that may be stored or shown to a model: key presses become KEY_LABEL (except key 1 on
 * the consent call, which is the yes), a turn that is only a number (not a lone "không"/"oh") becomes "[removed]",
 * and everything else goes through redact.
 */
export function callerText(text: string, o: { keepKeyOne?: boolean } = {}): string {
  const t = text.trim();
  const key = keyOf(t);
  if (key !== null) return o.keepKeyOne && key === "1" ? "[caller pressed 1]" : KEY_LABEL;
  const n = numberOnly(t);
  if (n.numberOnly && n.strong) return REDACTED;
  return redact(t).trim();
}

const runKey = (r: NumberRun) => ` ${r.tokens.join(" ")} `;

/**
 * Whether the parent's turn only repeats a figure the caller just said (ruling R29): every number run long enough to
 * trip the guard appears, word for word, inside a number run of the caller's previous line. "Four thousand two hundred
 * eighteen dollars?" after the caller named that amount is an echo; a code the caller never said is not.
 */
export function echoesCaller(parentText: string, callerLine: string): boolean {
  const parent = findNumberRuns(parentText.normalize("NFC")).filter((r) => r.size >= DIGITS_TRIGGER_RUN);
  if (parent.length === 0 || !callerLine.trim()) return false;
  const caller = findNumberRuns(callerLine.normalize("NFC")).map(runKey);
  return parent.every((p) => caller.some((c) => c.includes(runKey(p))));
}
