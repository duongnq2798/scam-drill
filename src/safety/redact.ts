import { REDACTED, REDACT_RUN } from "./lexicon.js";
import { findNumberRuns } from "./text.js";

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/gu;

/** Spoken emails as STT writes them: "john dot smith at gmail dot com", "john at gmail.com", "an a còng gmail chấm com". */
const W = String.raw`[\p{L}\p{N}_-]+`;
const SEP = String.raw`(?:\s+(?:dot|chấm|cham)\s+|\.)`;
const PROVIDER = String.raw`(?:gmail|googlemail|yahoo|hotmail|outlook|icloud|aol|live|msn|proton|protonmail)`;
const TLD = String.raw`(?:com|net|org|edu|gov|io|co|us|uk|vn)`;
const SPOKEN_EMAIL = new RegExp(
  String.raw`${W}(?:${SEP}${W})*\s+(?:at|a còng|a cong)\s+(?:${PROVIDER}(?:${SEP}${W})*|${W}(?:${SEP}${W})*?${SEP}${TLD})(?![\p{L}\p{N}])`,
  "giu",
);

/**
 * Removes what a parent may have read out before text is stored or sent anywhere:
 * every email-like string (written, or spoken with a provider or a known
 * domain ending), and every run of 3+ digits or number words (English or
 * Vietnamese, mixed; spaces, commas, dots, dashes, slashes and fillers such as
 * "uh", "ờ", "and", "rồi" allowed inside). Each removed item becomes one
 * "[removed]". Other text is kept as written (NFC). Errs toward removal:
 * a repeated "không, không, không" is removed too.
 */
export function redact(text: string): string {
  const s = text.normalize("NFC").replace(EMAIL, REDACTED).replace(SPOKEN_EMAIL, REDACTED);
  const runs = findNumberRuns(s).filter((r) => r.size >= REDACT_RUN);
  let out = "";
  let at = 0;
  for (const r of runs) {
    out += s.slice(at, r.start) + REDACTED;
    at = r.end;
  }
  return out + s.slice(at);
}
