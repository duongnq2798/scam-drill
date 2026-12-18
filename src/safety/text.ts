import {
  AMBIGUOUS_NUMBER_WORDS,
  NUMBER_FILLERS,
  NUMBER_WORDS_EN,
  NUMBER_WORDS_EXTRA_EN,
  NUMBER_WORDS_EXTRA_VI,
  NUMBER_WORDS_VI,
  REPEAT_EXEMPT_WORDS,
} from "./lexicon.js";

/** Remove every Vietnamese mark ("dừng tập" -> "dung tap"). */
export function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").normalize("NFC");
}

/**
 * Phrase-matching form: NFC, lowercase, curly apostrophes made straight,
 * English contractions expanded, punctuation stripped, spaces collapsed,
 * "ok" made "okay". Diacritics are kept.
 */
export function normalise(text: string): string {
  const s = text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’‘ʼ`´]/g, "'")
    .replace(/n't\b/g, " not")
    .replace(/'ll\b/g, " will")
    .replace(/'m\b/g, " am")
    .replace(/'re\b/g, " are")
    .replace(/'ve\b/g, " have")
    .replace(/'d\b/g, " would")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ");
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => (t === "ok" ? "okay" : t))
    .join(" ");
}

/** Normalised text as tokens ("" gives []). */
export function tokensOf(normText: string): string[] {
  return normText === "" ? [] : normText.split(" ");
}

/**
 * How accents are compared:
 * - "exact": as written;
 * - "bare": as written, or the fully unaccented phrase against the input;
 * - "loose": both sides stripped, so any mark may be missing (stop and distress only).
 */
export type AccentMode = "exact" | "bare" | "loose";

export type CompiledPhrase = { phrase: string; forms: string[][] };

export function compilePhrases(phrases: readonly string[], mode: AccentMode): CompiledPhrase[] {
  return phrases.map((p) => {
    const n = normalise(p);
    const forms = mode === "exact" ? [n] : [...new Set([n, stripDiacritics(n)])];
    return { phrase: p, forms: forms.map(tokensOf) };
  });
}

/** Start index of every occurrence of `needle` in `hay`. */
export function occurrences(hay: readonly string[], needle: readonly string[]): number[] {
  const at: number[] = [];
  if (needle.length === 0) return at;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) { ok = false; break; }
    if (ok) at.push(i);
  }
  return at;
}

/** A word-bounded phrase matcher on normalised text; returns the lexicon entry. */
export function phraseMatcher(phrases: readonly string[], mode: AccentMode): (normText: string) => string | null {
  const compiled = compilePhrases(phrases, mode);
  return (normText) => {
    const toks = tokensOf(normText);
    const loose = mode === "loose" ? tokensOf(stripDiacritics(normText)) : toks;
    for (const c of compiled) if (c.forms.some((f) => occurrences(loose, f).length > 0)) return c.phrase;
    return null;
  };
}

const NUMBER_WORDS = new Set<string>([...NUMBER_WORDS_EN, ...NUMBER_WORDS_VI, ...NUMBER_WORDS_EXTRA_EN, ...NUMBER_WORDS_EXTRA_VI]);
const AMBIGUOUS = new Set<string>(AMBIGUOUS_NUMBER_WORDS);
for (const w of [...NUMBER_WORDS_VI, ...NUMBER_WORDS_EXTRA_VI]) {
  const bare = stripDiacritics(w);
  if (bare === w) continue; // "hai" stays a clear number word
  NUMBER_WORDS.add(bare);
  AMBIGUOUS.add(bare);
}
const FILLERS = new Set<string>(NUMBER_FILLERS);
const REPEAT_EXEMPT = new Set<string>(REPEAT_EXEMPT_WORDS);

export type NumberRun = {
  /** Offsets in the text the run was found in; end is exclusive. Fillers inside are covered, never at the ends. */
  start: number;
  end: number;
  /** Index of the run's first and last token among all word tokens of the text. */
  firstToken: number;
  lastToken: number;
  /** Digits plus number words in the run (a bare "4512" counts 4); fillers count 0. */
  size: number;
  /** Lowercased number tokens of the run, fillers left out. */
  tokens: string[];
  /** Holds a bare digit or a number word that is not also an ordinary word. */
  strong: boolean;
  /** Every token is "không" (ruling R9: an emphatic no, not digits). */
  onlyKhong: boolean;
};

const TOKEN = /[\p{L}\p{M}\p{N}'’]+/gu;
/** What may sit between two parts of one run, besides filler words: spaces, commas, dots, dashes, slashes. */
const GAP = /^[\s,.\-–—/]*$/u;

/**
 * Runs of consecutive digits and number words (English and Vietnamese, mixed),
 * with filler words allowed between parts. `text` must already be NFC.
 */
export function findNumberRuns(text: string): NumberRun[] {
  const runs: NumberRun[] = [];
  let cur: NumberRun | null = null;
  let reach = 0; // end of the last token joined to `cur` (a number or a filler)
  const close = () => {
    if (cur) runs.push({ ...cur, onlyKhong: cur.tokens.every((t) => REPEAT_EXEMPT.has(t)) });
    cur = null;
  };
  let index = -1;
  for (const m of text.matchAll(TOKEN)) {
    index++;
    const raw = m[0];
    const start = m.index;
    const end = start + raw.length;
    const tok = raw.toLowerCase().replace(/['’]/g, "");
    const joins = cur !== null && GAP.test(text.slice(reach, start));
    const digits = (tok.match(/\p{Nd}/gu) ?? []).length;
    if (digits === 0 && !NUMBER_WORDS.has(tok)) {
      if (joins && FILLERS.has(tok)) reach = end;
      else close();
      continue;
    }
    const strong = digits > 0 || !AMBIGUOUS.has(tok);
    const weight = digits > 0 ? digits : 1;
    if (joins && cur) {
      const c: NumberRun = cur;
      c.end = end;
      c.lastToken = index;
      c.size += weight;
      c.tokens.push(tok);
      c.strong ||= strong;
    } else {
      close();
      cur = { start, end, firstToken: index, lastToken: index, size: weight, tokens: [tok], strong, onlyKhong: false };
    }
    reach = end;
  }
  close();
  return runs;
}
