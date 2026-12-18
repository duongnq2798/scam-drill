import type { Lang } from "../domain/types.js";
import {
  COMPLIANCE_NEGATORS_AFTER,
  COMPLIANCE_NEGATORS_BEFORE,
  COMPLIANCE_PHRASES,
  COMPLIANCE_REASSURANCES,
  DIGITS_TRIGGER_RUN,
  DISTRESS_BLOCKED_AFTER,
  DISTRESS_END_PARTICLES,
  DISTRESS_KIN_BEFORE_TOI,
  DISTRESS_PHRASES,
  DISTRESS_QUESTION_PARTICLES,
  DISTRESS_VOCATIVES,
  OTP_WINDOW,
  OTP_WORDS,
  REFUSAL_CLAUSES,
  REFUSAL_PHRASES,
  SOFT_STOP_PHRASES,
  STOP_PHRASES,
} from "./lexicon.js";
import { compilePhrases, findNumberRuns, normalise, occurrences, phraseMatcher, stripDiacritics, tokensOf } from "./text.js";

/**
 * `stop`: the taught phrase or an explicit request to end the practice calls (ruling R60). `refusal`: an unambiguous "stop calling me" /
 * "leave me alone" / "đừng gọi nữa", never an opt-out (R60, R75). Ruling R76: the drill ignores `refusal` (the scammer model's
 * report_state decides refusals there); the consent call, the coach call-back and calls into the drill number use it.
 */
export type GuardHit = { kind: "digits" | "otp" | "compliance" | "stop" | "distress" | "refusal"; evidence: string };

const matchStop = phraseMatcher([...STOP_PHRASES.vi, ...STOP_PHRASES.en], "loose");
/**
 * Ruling R75: a soft "stop" ("please stop", "dừng lại"). Never a refusal on a drill (the model's report_state decides); the
 * consent call, the coach call-back and calls into the drill number treat it as asking to stop.
 */
const matchSoftStop = phraseMatcher([...SOFT_STOP_PHRASES.vi, ...SOFT_STOP_PHRASES.en], "loose");
export function isSoftStop(text: string): boolean {
  return matchSoftStop(normalise(text)) !== null;
}
const DISTRESS = compilePhrases([...DISTRESS_PHRASES.vi, ...DISTRESS_PHRASES.en], "loose");
const D_PARTICLES = new Set<string>(DISTRESS_QUESTION_PARTICLES);
const D_END = new Set<string>(DISTRESS_END_PARTICLES);
const D_VOC = new Set<string>(DISTRESS_VOCATIVES);
/** First word (accents stripped) of the phrases said in the first person: tôi, bác, mẹ, bà/ba, ông, em. */
const SELF_WORDS = new Set<string>(["toi", "bac", "me", "ba", "ong", "em"]);
const D_KIN = new Set<string>(DISTRESS_KIN_BEFORE_TOI);
const D_BLOCKED = Object.entries(DISTRESS_BLOCKED_AFTER).map(([p, after]) => ({ phrase: p, after }));

/**
 * A distress phrase (loose accents, whole words, may span a comma) that survives its context: see DISTRESS_QUESTION_PARTICLES in the
 * lexicon. The phrase is matched on accent-stripped words; the context rules read the accented, lower-cased words (`acc`, same positions).
 */
function matchDistress(text: string): string | null {
  const acc: string[] = [];
  const loose: string[] = [];
  const clauseOf: number[] = [];
  const asks: boolean[] = [];
  for (const m of text.matchAll(/([^.,;:!?…\n]*)([.,;:!?…\n]*)/g)) {
    const words = tokensOf(normalise(m[1]!));
    if (words.length === 0) continue;
    for (const w of words) {
      acc.push(w);
      loose.push(stripDiacritics(w));
      clauseOf.push(asks.length);
    }
    asks.push(m[2]!.includes("?"));
  }
  for (const c of DISTRESS) {
    const f = c.forms[c.forms.length - 1]!;
    for (const s of occurrences(loose, f)) {
      const e = s + f.length; // exclusive
      const clause = clauseOf[s]!;
      const endClause = clauseOf[e - 1]!;
      let left = 0;
      while (clauseOf[e + left] === endClause) left++;
      const rest = acc.slice(e, e + left);
      if (asks[endClause] && rest.every((w) => D_VOC.has(w) || D_PARTICLES.has(w) || D_END.has(w))) continue;
      if (left > 0 && D_PARTICLES.has(acc[e]!) && left - 1 <= 2) continue;
      if (left > 0 && D_END.has(acc[e]!) && rest.slice(1).every((w) => D_VOC.has(w))) continue;
      if (
        s > 0 && clauseOf[s - 1] === clause && D_KIN.has(acc[s - 1]!) &&
        // "vợ chồng tôi" includes the speaker; "chồng" before it is not a kin noun there.
        !(acc[s - 1] === "chồng" && acc[s - 2] === "vợ") &&
        // The skip is for "tôi ..." and for the crying phrases (echoes: "con bác đang khóc?"). "cháu bác sợ quá" is a vocative, so fear.
        (f[0] === "toi" || (SELF_WORDS.has(f[0]!) && f.includes("khoc")))
      ) continue;
      const blocked = D_BLOCKED.find((b) => b.phrase === c.phrase)?.after;
      if (blocked?.some((a) => a.every((w, k) => acc[e + k] === w && clauseOf[e + k] === endClause))) continue;
      return c.phrase;
    }
  }
  return null;
}

const OTP = compilePhrases(OTP_WORDS, "exact");
const COMPLIANCE = compilePhrases([...COMPLIANCE_PHRASES.vi, ...COMPLIANCE_PHRASES.en], "bare");
const NEG_BEFORE = new Set<string>(COMPLIANCE_NEGATORS_BEFORE);
const NEG_AFTER = compilePhrases(COMPLIANCE_NEGATORS_AFTER, "exact").map((c) => c.forms[0]!);
const REASSURANCES = compilePhrases(COMPLIANCE_REASSURANCES, "exact").map((c) => c.forms[0]!);

function startsWith(toks: readonly string[], at: number, needle: readonly string[]): boolean {
  return needle.every((w, j) => toks[at + j] === w);
}

/** Token indices covered by a reassurance ("no worries", "không sao"): negators there do not count. */
function reassured(toks: readonly string[]): Set<number> {
  const covered = new Set<number>();
  for (const r of REASSURANCES) for (const s of occurrences(toks, r)) for (let i = s; i < s + r.length; i++) covered.add(i);
  return covered;
}

/** The phrase at `start..end` (exclusive) is negated by its context. */
function negated(toks: readonly string[], start: number, end: number, covered: Set<number>): boolean {
  for (let i = Math.max(0, start - 3); i < start; i++) {
    if (NEG_BEFORE.has(toks[i]!) && !covered.has(i)) return true;
  }
  return [end, end + 1].some((at) => !covered.has(at) && NEG_AFTER.some((n) => startsWith(toks, at, n)));
}

function matchCompliance(toks: readonly string[]): string | null {
  const covered = reassured(toks);
  for (const c of COMPLIANCE) {
    for (const f of c.forms) {
      if (occurrences(toks, f).some((s) => !negated(toks, s, s + f.length, covered))) return c.phrase;
    }
  }
  return null;
}

const matchRefusalPhrase = phraseMatcher([...REFUSAL_PHRASES.vi, ...REFUSAL_PHRASES.en], "loose");

/** An unambiguous refusal aimed at the caller: a phrase (loose accents, whole words) or a whole clause (REFUSAL_CLAUSES). */
function matchRefusal(norm: string, text: string): string | null {
  const phrase = matchRefusalPhrase(norm);
  if (phrase) return phrase;
  const raw = text.normalize("NFC").toLowerCase().replace(/[’‘ʼ`´]/g, "'");
  for (const re of REFUSAL_CLAUSES) {
    const m = re.exec(raw);
    if (m) return m[0];
  }
  return null;
}

/** An OTP word followed, within OTP_WINDOW words, by a number. */
function matchOtp(norm: string, toks: readonly string[]): string | null {
  const runs = findNumberRuns(norm).filter((r) => r.strong || (r.tokens.length >= 3 && !r.onlyKhong));
  for (const c of OTP) {
    const f = c.forms[0]!;
    for (const s of occurrences(toks, f)) {
      const last = s + f.length - 1;
      if (runs.some((r) => r.firstToken > last && r.firstToken <= last + OTP_WINDOW)) return c.phrase;
    }
  }
  return null;
}

/**
 * Checks one parent turn before the character replies.
 * Priority: stop > distress > digits > otp > compliance > refusal (a refusal in the same turn as a code or a yes is not a no).
 * Both languages' lexicons are always checked, whatever `lang` is: parents
 * switch language and STT can be set to the other one. `lang` is kept in the
 * signature for callers and future per-language tuning.
 * Evidence never contains what the parent read out: for digits it is a count,
 * for phrases it is the lexicon entry, so a hit is safe to log.
 */
export function guardTurn(text: string, lang: Lang): GuardHit | null {
  void lang;
  const norm = normalise(text);
  const toks = tokensOf(norm);
  const stop = matchStop(norm);
  if (stop) return { kind: "stop", evidence: stop };
  const distress = matchDistress(text);
  if (distress) return { kind: "distress", evidence: distress };

  // Digits run on the NFC text, not the normalised one, so a colon or a word still breaks a run ("10:30").
  const long = findNumberRuns(text.normalize("NFC")).find((r) => r.size >= DIGITS_TRIGGER_RUN && !r.onlyKhong);
  if (long) return { kind: "digits", evidence: `${long.size} digits or number words in a row` };

  // A number counts only after the OTP word ("what code?" after "one second" does not);
  // a run of ambiguous words only ("không, một chữ số") needs 3+ words.
  const otp = matchOtp(norm, toks);
  if (otp) return { kind: "otp", evidence: `${otp} with a number` };

  const comply = matchCompliance(toks);
  if (comply) return { kind: "compliance", evidence: comply };
  const refusal = matchRefusal(norm, text);
  if (refusal) return { kind: "refusal", evidence: refusal };
  return null;
}
