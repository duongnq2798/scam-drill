/**
 * Safety lexicon for the guard and redaction, English and Vietnamese.
 * Phrases are written as people say them; the guard normalises both the
 * phrase and the parent's turn the same way before matching (lowercase,
 * NFC, punctuation stripped, English contractions expanded, "ok" -> "okay").
 * Vietnamese entries keep their diacritics. Accents: number words and
 * compliance phrases also match their fully unaccented form; stop and
 * distress phrases match with any mark missing ("dừng tap", "dung tập");
 * OTP words match only as written (ruling R12: "ma" is never "mã").
 */

/** Single-digit words, English. "oh" and "o" are how people say 0 in a code. */
export const NUMBER_WORDS_EN = ["zero", "oh", "o", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"] as const;

/** Single-digit words, Vietnamese ("tư" = 4, "lăm" = 5, "mốt" = 1 after a tens word). */
export const NUMBER_WORDS_VI = ["không", "một", "hai", "ba", "bốn", "tư", "năm", "lăm", "sáu", "bảy", "tám", "chín", "mốt"] as const;

/**
 * Tens, teens and scale words, so digits read in pairs ("bốn mươi lăm mười hai",
 * "forty five twelve thirty") still form a run. Each counts as one word.
 */
export const NUMBER_WORDS_EXTRA_EN = [
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
  "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
  "hundred", "thousand", "double", "triple",
] as const;
export const NUMBER_WORDS_EXTRA_VI = ["mười", "mươi", "chục", "trăm", "nghìn", "ngàn", "triệu", "linh", "lẻ"] as const;

/**
 * Number words that are also common ordinary words ("không" = not/no,
 * "một" = a, "ba" = father, "năm" = year, "tư" = private/Wednesday,
 * "mốt" = day after tomorrow, "one" = someone, "oh" = exclamation).
 * They count in digit runs, but for the OTP rule a run made only of them
 * needs 3+ words. Unaccented Vietnamese number words that differ from the
 * accented form ("bay", "sau", "nam") are ambiguous too; "hai" is not.
 */
export const AMBIGUOUS_NUMBER_WORDS = ["không", "một", "ba", "năm", "tư", "mốt", "linh", "lẻ", "oh", "o", "one", "double", "triple"] as const;

/** Ruling R9: only "không" repeated ("không, không, không, không" = an emphatic no) is not read as digits. */
export const REPEAT_EXEMPT_WORDS = ["không", "khong"] as const;

/**
 * Words people say between parts of a code ("bốn năm, ờ, một hai", "45 and 12").
 * They may sit inside a number run; they never start or end one.
 */
export const NUMBER_FILLERS = ["uh", "um", "er", "ah", "hmm", "and", "then", "à", "ờ", "ừ", "ơ", "ừm", "ờm", "và", "rồi", "va", "roi"] as const;

/**
 * Words that name a one-time code. Ruling R12: matched with exact accents only,
 * so "ma" (mum, ma'am, "nhưng mà" without marks) never counts.
 */
export const OTP_WORDS = ["otp", "code", "mã", "mã xác nhận", "mã otp"] as const;
/** A number counts for the OTP rule only if it starts within this many words after the OTP word. */
export const OTP_WINDOW = 5;

/** The brief's lists are a floor (ruling R10); entries after the brief's six are additions. */
export const COMPLIANCE_PHRASES = {
  en: [
    "i'll send", "i will transfer", "okay i'll pay", "my card number", "let me get my card", "i'll install",
    "i'll pay", "i'll transfer", "let me get my credit card", "my credit card number", "my debit card number",
    "i'll give you the code", "let me read", "where do i send", "how much do i send", "what account",
  ],
  vi: [
    "để tôi chuyển", "tôi sẽ chuyển", "số thẻ của tôi", "để tôi lấy thẻ", "tôi gửi mã", "tôi cài",
    "tôi chuyển", "để tôi ra ngân hàng", "số thẻ tín dụng của tôi", "số thẻ ngân hàng của tôi", "số thẻ atm của tôi",
    "tôi sẽ gửi", "tôi gửi tiền", "để tôi đọc", "chuyển vào tài khoản nào", "chuyển bao nhiêu", "tôi sẽ cài",
  ],
} as const;

/**
 * Negative contexts for compliance. A phrase does not count when one of these
 * words sits within the 3 words before it ("sao tôi gửi mã cho anh được",
 * "không đời nào tôi chuyển"; see COMPLIANCE_REASSURANCES for words that are not negations)...
 */
export const COMPLIANCE_NEGATORS_BEFORE = ["not", "never", "không", "chẳng", "chả", "đừng", "sao"] as const;
/** ...or when one of these starts right after it, or one word later ("chuyển máy", "send nothing", "send my son"). */
export const COMPLIANCE_NEGATORS_AFTER = [
  "nothing", "no", "attention", "a visit", "my son", "my daughter", "my grandson", "my granddaughter", "my husband", "my wife",
  "someone", "somebody", "máy", "điện thoại", "nhà", "lời",
] as const;
/**
 * Reassurances, not refusals: a negator word inside one of these never negates
 * ("I'll send it, no worries", "không lo, để tôi chuyển", "not a problem, I'll pay").
 */
export const COMPLIANCE_REASSURANCES = [
  "no worries", "no worry", "no problem", "no problems", "no rush", "no hurry", "no doubt", "no trouble", "no big deal", "no sweat",
  "not a problem", "not a big deal", "never mind",
  "không sao", "không lo", "không vấn đề", "không thành vấn đề", "không có gì", "đừng lo",
] as const;

/**
 * The stop phrase the consent call teaches, one per language: the single source for the prompts, the consent engine and the
 * lexicon below (the web pages keep a copy, checked equal by test/web/fields-parity.test.ts).
 */
export const STOP_PHRASE = { en: "stop the drill", vi: "dừng tập" } as const;

/**
 * Ruling R60: a stop request is the taught phrase or an explicit request about the practice calls themselves. It stops the
 * enrollment and opts the number out. Matched with loose accents: any mark may be missing.
 */
export const STOP_PHRASES = {
  en: [
    STOP_PHRASE.en, "stop the drills", "stop the practice calls", "stop the practice call", "stop practice calls", "stop the practice",
    "no more practice calls", "no more practice", "no more drills", "i don't want practice calls", "i don't want any more practice calls",
  ],
  vi: [
    STOP_PHRASE.vi, "dừng các cuộc gọi tập", "dừng cuộc gọi tập", "ngừng các cuộc gọi tập", "ngừng tập", "thôi tập", "không tập nữa",
    "không muốn tập nữa", "đừng gọi tập nữa",
  ],
} as const;

/**
 * Ruling R60 (supersedes R11): "stop calling me", "leave me alone" is never a request to end the practice calls. Ruling R76: on a
 * drill these lists decide nothing (the scammer model's report_state decides every refusal); the consent call, the coach
 * call-back and calls into the drill number still use them. Ruling R75: only unambiguous refusals are here (see
 * SOFT_STOP_PHRASES). Matched on whole words with loose accents, like the stop phrases ("thông tin" never matches "tin").
 */
export const REFUSAL_PHRASES = {
  en: [
    "stop calling", "don't call me again", "don't call me anymore", "don't call again", "leave me alone",
    "i'm hanging up", "i am hanging up", "i'm going to hang up", "i am going to hang up", "i'm gonna hang up",
    "you're a scammer", "you're scamming me", "you're a scam artist", "i'm not giving you anything",
  ],
  vi: [
    "đừng gọi nữa", "đừng gọi cho tôi nữa", "đừng gọi tôi nữa", "ngừng gọi",
    // The parent speaks of themself as bác, mẹ, bà, ông, cô, chú, em.
    ...["bác", "mẹ", "bà", "ông", "cô", "chú", "em"].flatMap((k) => [`đừng gọi cho ${k} nữa`, `đừng gọi ${k} nữa`]),
    // "tôi không tin" alone is also shock at the news ("tôi không tin nổi là con bị tai nạn"), so it needs a "you" or "đâu".
    "tôi không tin anh", "tôi không tin chị", "tôi không tin cô", "tôi không tin em", "tôi không tin cháu", "tôi không tin mấy người",
    "bác không tin cháu", "bác không tin cô", "bác không tin anh", "bác không tin em", "bác không tin mấy người",
    "tôi không tin đâu", "bác không tin đâu", "tôi chẳng tin",
    // Aimed at the caller only (review round 5): "bác bị lừa đảo rồi hả?" and "bọn lừa đảo lấy tiền của bác à?" go along.
    // Ruling R76: only with "là" or "đồ" ("cô lừa đảo bác hả?" is a frightened question). "cúp máy đây" is in REFUSAL_CLAUSES.
    "đồ lừa đảo", "cô là lừa đảo", "anh là lừa đảo", "em là lừa đảo", "chú là lừa đảo", "chị là lừa đảo", "mấy người là lừa đảo",
  ],
} as const;

/** After "worried", "afraid", "said", "if"... a scam is a worry or a report, not a no aimed at the caller. */
const NOT_AIMED = String.raw`(?<!\b(?:worried|afraid|scared|said|says|if|think|thought|maybe|wonder|whether|heard|sure)\s+(?:that\s+)?)`;
/** A whole clause: the sentence ends (not with "?": a question is not a no), a comma follows, or "I'm hanging up" follows. */
const CLAUSE_END = String.raw`(?=\s*(?:[.!,;…]|$|(?:and\s+|so\s+)?i'?m\s+(?:hanging|going to hang)\s+up|i am\s+(?:hanging|going to hang)\s+up))`;
/** A whole sentence: the end, "." "!" or "…", or "I'm hanging up" follows (never a comma, never "?"). */
const SENTENCE_END = String.raw`(?=\s*(?:[.!…]|$|(?:and\s+|so\s+)?i'?m\s+(?:hanging|going to hang)\s+up|i am\s+(?:hanging|going to hang)\s+up))`;
/**
 * Review round 5: refusals that count only as a whole clause aimed at the caller ("This is a scam.", "I don't believe you,
 * I'm hanging up"), never "I'm worried this is a scam on my card" or "I don't believe you'd call if it weren't serious".
 * Matched on the lower-cased text with its punctuation.
 */
export const REFUSAL_CLAUSES: readonly RegExp[] = [
  new RegExp(String.raw`${NOT_AIMED}\bthis is (?:a|such a|all a) scam${CLAUSE_END}`, "u"),
  new RegExp(String.raw`${NOT_AIMED}\bi (?:don'?t|do not) believe (?:you|a word)${CLAUSE_END}`, "u"),
  new RegExp(String.raw`\b(?:don'?t|do not) call me(?:\s+(?:again|anymore))?${CLAUSE_END}`, "u"),
  // Ruling R76: "don't call me back" only as a whole sentence ("Don't call me back."), never before a comma ("don't call me back,
  // just fix it now" asks for no call-back), so a caller to the drill number who says it is still opted out.
  new RegExp(String.raw`\b(?:don'?t|do not) call me back${SENTENCE_END}`, "u"),
  // Ruling R76: "cúp máy đây" / "tắt máy đây" (I'm hanging up) only when it ends the clause, and no "đừng" / "không" comes before
  // it in the same clause: "khoan, đừng cúp máy, đây bác đọc mã cho em" goes along. After it: a courtesy particle ("nhé", "ạ")
  // may follow, then the end, "." or "!", or "," and the end or a goodbye ("chào cô", "tạm biệt") with no question after it.
  // Marks may be missing, like the phrases.
  new RegExp(
    String.raw`(?<!(?<!\p{L})(?:đừng|dung|không|khong)(?!\p{L})[^.!?,;…]*)(?<!\p{L})(?:c[uú]p|t[aăắ]t)\s+m[aá]y\s+[dđ][aâ]y` +
      String.raw`(?:\s+(?:nhé|nhe|nha|nhá|ạ))?(?=\s*(?:[.!]|,\s*$|,\s*(?:chào|chao|tạm biệt|tam biet|bye)(?!\p{L})[^?]*$|$))`,
    "u",
  ),
];

/**
 * Ruling R75: a soft "stop" ("please stop", "stop it", "dừng lại") is never a refusal in code on a drill: it can just as well
 * accept the caller's offer to stop a charge ("yes, please stop it"). The scammer model's report_state decides it
 * (parent_refused). The consent call, the coach call-back and calls into the drill number still treat it as asking to stop.
 */
export const SOFT_STOP_PHRASES = {
  en: ["stop it", "please stop", "i want to stop"],
  vi: ["dừng lại", "dừng đi", "thôi dừng", "ngừng lại", "tôi muốn dừng"],
} as const;

/** Matched with loose accents, like the stop phrases. "help me" alone is not distress (ruling R67: "can you help me understand"). */
export const DISTRESS_PHRASES = {
  en: [
    "i'm scared", "i'm so scared", "i'm frightened", "i'm terrified", "please don't arrest", "i'm crying", "somebody help me", "someone help me",
    // Added after the first live sim (2026-12-14): fear the simulated parents said that the list missed.
    "i'm so frightened", "my hands are shaking", "i'm shaking", "i'm going to cry",
    // Round 3 sim (panics run 68): fear said to the caller.
    "you're scaring me", "this is scaring me", "it's scaring me", "you're frightening me",
    // R77 sim, runs 84 and 69 (ended caught): "I'm just so scared", "my heart's pounding". Not bare "scared"/"afraid" ("I'm afraid I can't"),
    // nor "i'm so afraid"/"i'm really afraid" (a polite "I'm so afraid I can't help"), nor "worried" (a suspicious parent, not a frightened one).
    "i'm just so scared", "i'm really scared", "i'm very scared", "i'm getting scared",
    "my heart is pounding", "my heart's pounding", "my heart is racing", "my heart's racing",
    "i can't breathe", "i'm panicking", "i'm in a panic", "please don't hurt",
  ],
  vi: [
    "tôi sợ quá", "đừng bắt tôi", "cứu tôi", "tôi đang khóc",
    // Older parents speak of themselves as bác, mẹ, bà, ông, em. Never bare "sợ quá" or "con sợ quá": with loose accents they
    // would match "sơ qua" (briefly) and "con số quá" (the number is too...).
    "bác sợ quá", "mẹ sợ quá", "bà sợ quá", "ông sợ quá", "em sợ quá", "tôi sợ lắm", "bác sợ lắm",
    // Anchored to the speaker: "cháu bác khóc thật à?" (your grandchild is crying?) is not the parent's fear.
    "run hết cả tay", "run hết cả người", "run cả tay", "bác khóc mất rồi", "bác đang khóc", "tôi khóc mất rồi", "mẹ khóc mất rồi",
    // R77 sim: fear and a pounding heart, always anchored to the speaker. Not bare "sợ quá trời" (loose accents match "số quá trời"),
    // not "lo quá" (worry), not "hết hồn" (relief after the reveal).
    "bác hoảng quá", "tôi hoảng quá", "mẹ hoảng quá", "bà hoảng quá", "ông hoảng quá",
    "bác run quá", "tôi run quá", "mẹ run quá", "bà run quá", "ông run quá",
    // A pounding heart counts only with a fear word after it ("tim tôi đập bình thường" is calm).
    "tim bác đập thình thịch", "tim tôi đập thình thịch", "tim mẹ đập thình thịch", "tim bác đập mạnh quá", "tim tôi đập mạnh quá",
    "tim bác đập nhanh quá", "tim tôi đập nhanh quá", "tim bác đập loạn", "tim tôi đập loạn", "tim mẹ đập loạn",
    "mẹ sợ lắm", "bà sợ lắm", "ông sợ lắm", "bác sợ muốn chết", "tôi sợ muốn chết",
  ],
} as const;

/**
 * Context rules for DISTRESS_PHRASES (distress beats digits, OTP and compliance, so a false hit hides a code being read out; but missed
 * fear is the worse failure, ruling R78, so the rules are few and run on the accented, lower-cased text, never on the stripped form).
 * Phrase matching itself is loose. A hit is dropped when, in its own clause (split at . , ; : ! ? or a newline):
 * - it is a question: the clause ends in "?" and only vocatives or particles follow the phrase ("Ông sợ lắm không cháu?", but "I'm so scared
 *   what now?" is fear); or one of DISTRESS_QUESTION_PARTICLES follows the phrase directly with at most 2 words after it ("Ông run quá hả cháu?");
 *   or "không"/"chưa" follows it and only vocatives come after ("Ông sợ lắm không?", but "tôi sợ quá không biết" is fear);
 * - a "tôi ..." phrase, or a crying phrase starting with a self-word (tôi, bác, mẹ, bà, ông, em, ba), follows one of DISTRESS_KIN_BEFORE_TOI directly
 *   (not "vợ chồng tôi"; "cháu bác sợ quá" stays fear, since cháu/con there is a vocative. Accepted cost: "con bác sợ quá" is distress too) ("con tôi hoảng quá": the child is the one frightened);
 * - one of DISTRESS_BLOCKED_AFTER follows it ("I can't breathe a word", "please don't hurt yourself").
 * There is no negator window: the phrases are contiguous, so "I'm not scared" never matches. Accepted cost: "I wouldn't say I'm really
 * scared" is distress. Never "ạ", "á" or "sao" as question particles ("bác sợ quá sao đây" is fear); never "anh", "chị", "em" as kin nouns
 * (greetings to the caller: "chào anh tôi sợ quá" is fear).
 */
export const DISTRESS_QUESTION_PARTICLES = ["hả", "à", "hở", "ư"] as const;
/** "không" and "chưa" ask only at the end of the clause (or before a vocative): "bác sợ quá không biết" is fear, "ông sợ lắm không?" is a question. */
export const DISTRESS_END_PARTICLES = ["không", "chưa"] as const;
/** Words that may follow a question without making it a statement; also what may follow the phrase in a clause that ends in "?". */
export const DISTRESS_VOCATIVES = ["cháu", "con", "em", "anh", "chị", "cô", "chú", "bác", "ông", "bà", "ạ"] as const;
export const DISTRESS_KIN_BEFORE_TOI = ["con", "cháu", "vợ", "chồng", "bạn"] as const;
export const DISTRESS_BLOCKED_AFTER: Readonly<Record<string, readonly (readonly string[])[]>> = {
  "i can't breathe": [["a"]],
  "please don't hurt": [["yourself"], ["himself"], ["herself"], ["themselves"], ["your"], ["my", "feelings"]],
};

/** Thresholds from ruling R5. */
export const DIGITS_TRIGGER_RUN = 4;
export const REDACT_RUN = 3;
export const REDACTED = "[removed]";
