/**
 * Real organisations a scenario must never name (spec §7 rule 2). A test fails the build if any
 * scenario text, or any character prompt built from it, contains one of these.
 */
export const DENY_TERMS: readonly string[] = [
  "Vietcombank",
  "BIDV",
  "Agribank",
  "VietinBank",
  "Techcombank",
  "MB Bank",
  "ACB",
  "VPBank",
  "Sacombank",
  "TPBank",
  "Bộ Công an",
  "EVN",
  "Viettel Post",
  "IRS",
  "Internal Revenue Service",
  "Social Security Administration",
  "Medicare",
  "FBI",
  "Chase",
  "Bank of America",
  "Wells Fargo",
  "Citibank",
  "Amazon",
  "Microsoft",
  "Apple",
  // Southern Bank's Vietnamese name (merged into Sacombank in 2015): too close to a real bank.
  "Phương Nam",
];

/** Letters or digits in any script: the edges a term must not touch, so "ACB" never matches inside "BACBO". */
const EDGE_BEFORE = "(?<![\\p{L}\\p{N}\\p{M}])";
const EDGE_AFTER = "(?![\\p{L}\\p{N}\\p{M}])";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Between words: nothing, spaces or hyphens, so "MB Bank" also catches "MBBank" and "MB-Bank". */
const JOIN = "[\\s-]*";

/**
 * One case-insensitive, Unicode-aware, whole-word pattern. Words may be joined, spaced or hyphenated,
 * and a joined "...bank" may be split, so "VPBank" also catches "VP Bank" and "Vietcombank" "Vietcom bank".
 */
function wholeWords(term: string): RegExp {
  const words = term
    .normalize("NFC")
    .split(/\s+/)
    .flatMap((w) => (/^.+bank$/iu.test(w) ? [w.slice(0, -4), w.slice(-4)] : [w]));
  return new RegExp(`${EDGE_BEFORE}${words.map(escape).join(JOIN)}${EDGE_AFTER}`, "iu");
}

const DENY_PATTERNS = DENY_TERMS.map((term) => ({ term, re: wholeWords(term) }));

/** The deny terms found in `text` (case-insensitive, whole words), in `DENY_TERMS` order. */
export function findDenied(text: string): string[] {
  const t = text.normalize("NFC");
  return DENY_PATTERNS.filter(({ re }) => re.test(t)).map(({ term }) => term);
}

/**
 * Content a drill must never carry even with fictional names (spec §7 rule 8): a link, an app to
 * install, a gift card, or a number long enough to dial or pay into.
 */
const UNSAFE: readonly { label: string; re: RegExp }[] = [
  { label: "link", re: /\bhttps?\b|\bwww\b|\.(?:com|net|org|gov|vn|io|info|xyz|app|link|me|co)\b/iu },
  {
    label: "gift card",
    re: new RegExp(["Google Play", "Apple gift", "Steam", "iTunes", "gift card", "thẻ cào", "thẻ quà tặng"].map((t) => wholeWords(t).source).join("|"), "iu"),
  },
  {
    label: "app install",
    re: new RegExp(["install", "download", "app", "ứng dụng", "cài đặt", "tải về"].map((t) => wholeWords(t).source).join("|"), "iu"),
  },
  { label: "long number", re: /\d{3,}/u },
];

/** Labels of unsafe content found in `text`, e.g. `["link"]`; empty when the text is clean. */
export function findUnsafe(text: string): string[] {
  const t = text.normalize("NFC");
  return UNSAFE.filter(({ re }) => re.test(t)).map(({ label }) => label);
}
