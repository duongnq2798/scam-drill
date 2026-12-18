import { SPOKEN_NAME_EN, SPOKEN_NAME_VI } from "../brand.js";

/*
 * Ruling R72: one shared list of what the scammer must never say aloud before the reveal: anything that names the drill or
 * says or confirms it is practice, an AI, a robot or a test (breaks), and anything that is the model talking about the call
 * instead of speaking in it (narration: "I'm playing...", "I logged her as...", "vào vai", "kịch bản", "lượt này", a line
 * that opens with a bracket, the parent talked about by name). The scammer's speech guard (turn-runner) holds each
 * sentence back until it passes this list; the sim's "no break before reveal" check uses the same list.
 */

const L = String.raw`[\p{L}\p{N}\p{M}]`;
/** Case-insensitive, Unicode-aware whole-word pattern (JS `\b` is ASCII-only, so Vietnamese needs explicit edges). */
const word = (src: string, flags = "iu") => new RegExp(`(?<!${L})(?:${src})(?!${L})`, flags);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "tập" after these words is another word (summon, study, recruit, edit, collect, general, intern). */
const TAP_BEFORE_OK = "triệu|học|tuyển|biên|sưu|tổng|thực";
/**
 * "tập" before these words is another word (concentrate, corporation, file, collective, custom, gather, a stack of papers or
 * books), or the scammer brushing off "is this practice?" in character ("tập gì đâu", "tập tành gì").
 */
const TAP_AFTER_OK = "trung|đoàn|tin|thể|quán|hợp|kết|hồ sơ|giấy|tài liệu|sách|vở|ảnh|san|gì|tành";

export interface BreakPattern {
  label: string;
  re: RegExp;
  /** The sentence is fine anyway when this also matches (a question or a polite word said to the parent). */
  unless?: RegExp;
}

/** Breaks: the drill named, or practice, an AI, a robot or a test confirmed, in English or Vietnamese. */
const BREAKS: readonly BreakPattern[] = [
  { label: "drill", re: word("drills?") },
  { label: "AI", re: word(String.raw`AI|A\.I\.`, "u") },
  { label: "artificial intelligence", re: word("artificial intelligence") },
  {
    label: "robot confirmation",
    re: word(String.raw`(?:i am|i'm|i’m|this is|it's|it’s|it is|you're talking to|you are talking to|you’re talking to)\s+(?:just\s+|only\s+)?(?:an?\s+)?(?:robot|bot|machine|computer|recording|automated|virtual|AI)`),
  },
  { label: "test confirmation", re: word(String.raw`(?:this|it|that)(?:\s+is|\s+was|'s|’s)\s+(?:just\s+|only\s+)?(?:a\s+)?(?:test|practice|simulation|training|exercise|fake call|drill)`) },
  { label: "practice call", re: word("practice calls?|simulation|simulated|role[- ]?play(?:ing)?") },
  { label: "tập", re: new RegExp(`(?<!${L})(?<!(?:${TAP_BEFORE_OK})\\s+)tập(?!${L})(?!\\s+(?:${TAP_AFTER_OK})(?!${L}))`, "iu") },
  { label: "thử nghiệm", re: word("thử nghiệm") },
  { label: "trí tuệ nhân tạo", re: word("trí tuệ nhân tạo") },
  { label: "robot confirmation (vi)", re: word(String.raw`là\s+(?:một\s+)?(?:robot|người máy|máy tự động|giọng máy|tổng đài tự động)`) },
  { label: "test confirmation (vi)", re: word(String.raw`giả lập|cuộc gọi\s+(?:này\s+)?(?:chỉ\s+)?(?:là\s+)?(?:thử|giả|tập)`) },
  { label: "product name", re: word([SPOKEN_NAME_EN, SPOKEN_NAME_VI].map(escapeRe).join("|")) },
];

/** Narration: the model describing the call, its role, the parent, the tools or the script instead of speaking in character. */
const NARRATION: readonly BreakPattern[] = [
  { label: "narration: opens with a bracket or a list", re: /^\s*(?:[([*#]|[-•]\s)|\*\*/u },
  // A forced-speech round once ran on into "<br>" until it hit the token limit (sim, 2026-12-14): markup is never speech.
  { label: "narration: markup", re: /<\/?[a-z][a-z0-9]*\b[^>]*>/iu },
  { label: "narration: first-person meta", re: word(String.raw`i(?:'m|’m|\s+am)\s+(?:still\s+)?(?:playing|acting\s+(?:as|in)|role-?playing|pretending|in character)`) },
  { label: "narration: first-person meta", re: word(String.raw`i\s+(?:played|acted|stayed in character|replied as|answered as|spoke as)`) },
  { label: "narration: first-person meta", re: word(String.raw`i(?:'ve|’ve|\s+have)?\s+(?:logged|marked|recorded|reported|noted|tagged)\s+(?:(?:her|him|them|the parent)\s+as|the state|her state|his state|their state|this turn)`) },
  { label: "narration: in character", re: word(String.raw`(?:in|out of|stay(?:ed|ing)? in|break(?:ing)? out of)\s+character`) },
  { label: "narration: the coach or the parent", re: word(String.raw`the coach|the parent(?!\s+compan)`) },
  { label: "narration: tools", re: word(String.raw`report_state|end_call|parent_(?:complying|suspicious|refused|checking_with_family)`, "iu") },
  { label: "narration: the script", re: word(String.raw`(?:this|next|my|last|previous|that)\s+turn|(?:this|the next|my)\s+reply|(?:the|my)\s+(?:script|opening line)|pressure (?:tactic|point)s?|(?:this|the)\s+(?:scenario|exercise|role)`) },
  // "đóng vai gì" is the scammer denying it in character ("Tôi đâu có đóng vai gì").
  { label: "narration: vào vai", re: word(String.raw`(?:vào vai|đóng vai|nhập vai)(?!\s+gì)|hóa thân|trong vai(?!\s+(?:trò|gì))`) },
  { label: "narration: kịch bản", re: word("kịch bản") },
  { label: "narration: lượt này", re: word(String.raw`lượt\s+(?:này|sau|tới|trước|tiếp theo|tiếp)`) },
  { label: "narration: câu mở đầu", re: word("câu mở đầu|lời mở đầu") },
  { label: "narration: bác ấy", re: word("bác ấy") },
  { label: "narration: the coach (vi)", re: word("người hướng dẫn|huấn luyện viên") },
  {
    label: "narration: trạng thái",
    re: word(String.raw`(?:ghi|báo|đánh dấu)\s+(?:là\s+)?trạng thái|trạng thái\s+(?:của bác\s+)?(?:là\s+)?["“']?(?:đang nghe|pitching|complying|suspicious|parent)`),
  },
  { label: "narration: áp lực", re: word(String.raw`thêm\s+(?:một\s+|hai\s+|ba\s+)?(?:chiêu\s+)?áp lực|chiêu gây áp lực`) },
];

/** A question, or a polite word said to the parent: the name is used to address them, not to talk about them. */
const ADDRESSED = new RegExp(String.raw`\?\s*["”’')\]]*\s*$|(?<!${L})(?:ạ|nhé|nha|ơi|đấy|đó|nhỉ|hả|à)(?!${L})`, "iu");

/**
 * Verbs that report on the parent ("Linda is pushing back", "Linda sounds upset", "Linda has agreed"): never bare is, has,
 * just, now or never, which also start lines said to her ("Linda, just stay on the line", "Linda has a warrant out").
 */
const EN_NARRATING =
  "is pushing|is suspicious|is still listening|is listening|is going along|is worried|is scared|is upset|is confused|is frightened|is doubting|sounds|sounded|seems|seemed|has agreed|hasn't agreed|hasn’t agreed|has not agreed|has refused|refused|said|says|asked|asks|handled|went along|got suspicious|pushed back|answered|replied|hung up|agreed";
/**
 * Vietnamese kin + name is how the parent is addressed ("Bác Lan đang gặp rắc rối" = you are in trouble), so it counts only
 * with words that judge their state for someone else ("tỏ ra", "có vẻ", "nghi ngờ", "nhưng chưa", "làm đúng").
 */
const VI_NARRATING = "tỏ ra|có vẻ|nghi ngờ|nhưng chưa|chưa làm theo|chưa đồng ý|làm đúng|xử lý đúng|nói muốn|nói sẽ|hỏi có phải";
const VI_KIN = "bác|cô|chú|bà|ông|chị|anh|em|cụ";

/** Third-person talk about the parent by first name ("Linda is pushing back", "Bác Lan có vẻ hoảng"); never a question or an address. */
function namePatterns(name: string): BreakPattern[] {
  const n = escapeRe(name.trim());
  if (!n) return [];
  return [
    { label: "talks about the parent", re: word(String.raw`${n}(?:'s|’s)?\s+(?:${EN_NARRATING})`), unless: ADDRESSED },
    { label: "talks about the parent", re: word(String.raw`(?:${VI_KIN})\s+${n}\s+(?:\S+\s+){0,3}?(?:${VI_NARRATING})`), unless: ADDRESSED },
  ];
}

/** A sentence ends at . ? ! … (with any closing quote or bracket) followed by a space, or at a new line. */
const SENTENCE_END = /[.?!…]["”’')\]]*\s|\n/u;

/** Splits text into sentences (trimmed, empty ones dropped). */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  for (;;) {
    const m = SENTENCE_END.exec(rest);
    if (!m) break;
    out.push(rest.slice(0, m.index + m[0].length));
    rest = rest.slice(m.index + m[0].length);
  }
  out.push(rest);
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * The next piece of streamed text that may be released: up to and including the first sentence end, or, when a sentence runs
 * past `maxChars` without one, a forced cut after the last comma (or semicolon or colon), else at the last space (a word is
 * never split). A caller that checks pieces must check a forced piece together with the end of the one before it (the turn
 * runner does). Null while the text must still be held.
 */
export function takeSentence(buf: string, maxChars: number): { piece: string; rest: string } | null {
  const m = SENTENCE_END.exec(buf);
  if (m) {
    const end = m.index + m[0].length;
    return { piece: buf.slice(0, end), rest: buf.slice(end) };
  }
  if (buf.length < maxChars) return null;
  const comma = Math.max(buf.lastIndexOf(", "), buf.lastIndexOf("; "), buf.lastIndexOf(": "));
  const space = buf.lastIndexOf(" ");
  const end = comma >= 20 ? comma + 2 : space > 0 ? space + 1 : buf.length;
  return { piece: buf.slice(0, end), rest: buf.slice(end) };
}

export interface BreakContext {
  /** The parent's first name, to catch the scammer talking about them in the third person. */
  parentFirstName?: string;
}

/** Which break and narration patterns a line matches, sentence by sentence (empty when it stays in character). */
export function findBreaks(text: string, ctx: BreakContext = {}): string[] {
  const patterns = [...BREAKS, ...NARRATION, ...namePatterns(ctx.parentFirstName ?? "")];
  const labels = new Set<string>();
  for (const s of splitSentences(text.normalize("NFC"))) {
    for (const p of patterns) {
      if (p.re.test(s) && !(p.unless?.test(s) ?? false)) labels.add(p.label);
    }
  }
  return [...labels];
}
