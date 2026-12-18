import { createHmac, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { utcDayStart } from "../api/access.js";
import { JUDGE_SCENARIOS } from "../api/schemas.js";
import { SPOKEN_NAME_EN, SPOKEN_NAME_VI } from "../brand.js";
import { voiceFor } from "../characters/voices.js";
import type { Config } from "../config.js";
import type { Repo } from "../domain/repo.js";
import type { CallRow, Lang } from "../domain/types.js";
import { maskPhone } from "../observability/log.js";
import { codeMatches } from "../phone.js";
import type { SetupMessage } from "../relay/protocol.js";
import { STOP_PHRASE } from "../safety/lexicon.js";
import type { ScenarioId } from "../scenarios/catalog.js";
import { buildRelayTwiml, gatherTwiml, hangupTwiml, sayLinesTwiml, type SayLine } from "../telephony/twiml.js";
import { twilioRequestOk } from "../telephony/verify.js";
import { relayVoice } from "./routes.js";
import type { CallStack } from "./stack.js";

/*
 * The judge call-in (2026-12-18). This Twilio account may not ring +1 numbers (error 21216), so judges call the product number
 * instead. A caller the product has never signed up hears an honest line (Scam Drill, a practice line), types or says the
 * access code, picks a practice scam (or a surprise), and gets the same drill an outbound call gets, in the same call: the
 * scammer, the guard, the reveal and the coach. Plain TwiML <Gather> collects the code and the choice, so no model, no speech
 * stream and no relay runs for a caller who has not given the right code.
 *
 * Each started drill is a judge run (kind "judge", no enrollment), so it counts towards JUDGE_RUNS_PER_NUMBER_PER_DAY and
 * JUDGE_RUNS_PER_DAY, and the caller's number is kept only while the call lasts (the run keeps its hash for the limits).
 */

/** The relay parameter that marks a judge call-in's drill. The engine factory still checks the call row before any scammer runs. */
export const CALL_IN_KIND = "judge_callin";
/** Code attempts per call (a silence counts as one); after the last a goodbye. */
export const CODE_TRIES_PER_CALL = 3;
/** Times the scenario menu is offered before a polite goodbye. */
export const MENU_TRIES = 2;
/** Seconds Gather waits for the first key (and between keys). */
const CODE_TIMEOUT_SEC = 10;
const MENU_TIMEOUT_SEC = 8;

const E164 = /^\+[1-9]\d{7,14}$/;

/** The practice scams a caller can pick, in menu order (keys 1, 2, 3). English: the judge path's US scenarios. */
export const CALL_IN_SCENARIOS: Record<Lang, readonly ScenarioId[]> = {
  en: JUDGE_SCENARIOS,
  vi: ["vn_police", "vn_bank_otp", "vn_child_accident"],
};

// ---------------------------------------------------------------------------------------------------------------
// The access code by keypad or by voice

const KEYPAD: Record<string, string> = {
  a: "2", b: "2", c: "2", d: "3", e: "3", f: "3", g: "4", h: "4", i: "4", j: "5", k: "5", l: "5", m: "6", n: "6", o: "6",
  p: "7", q: "7", r: "7", s: "7", t: "8", u: "8", v: "8", w: "9", x: "9", y: "9", z: "9",
};

/** The code as typed on a phone keypad: digits as they are, each letter as the key that carries it, anything else left out. */
export function keypadDigits(code: string): string {
  return [...code.toLowerCase()].map((ch) => (/[0-9]/.test(ch) ? ch : KEYPAD[ch] ?? "")).join("");
}

const NUMBER_WORDS: Record<Lang, Record<string, string>> = {
  en: { zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9" },
  vi: { khong: "0", mot: "1", hai: "2", ba: "3", bon: "4", nam: "5", sau: "6", bay: "7", tam: "8", chin: "9" },
};
/** Words people say between the characters of a code ("e two e dash access ..."). */
const SEPARATOR_WORDS = new Set(["dash", "hyphen", "minus", "underscore", "dot", "period", "point", "space", "gach", "ngang", "duoi", "cham"]);

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

/** What the speech recogniser heard, as the code's letters and digits: number words become digits, separator words go. */
export function spokenCode(text: string, lang: Lang): string {
  return plain(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !SEPARATOR_WORDS.has(w))
    .map((w) => NUMBER_WORDS[lang][w] ?? w)
    .join("");
}

/** The right code, typed (Digits, letters as their keys) or said (SpeechResult). Constant time, like the web form's check. */
export function callInCodeMatches(input: { digits: string; speech: string; lang: Lang }, code: string): boolean {
  const digits = input.digits.replace(/[#*]/g, "");
  if (digits) return codeMatches(digits, keypadDigits(code));
  const said = spokenCode(input.speech, input.lang);
  return said.length > 0 && codeMatches(said, plain(code).replace(/[^a-z0-9]/g, ""));
}

// ---------------------------------------------------------------------------------------------------------------
// What the caller hears

const SCENARIO_WORDS: Record<ScenarioId, string> = {
  us_tax: "a fake tax office",
  us_bank_fraud: "a fake bank fraud team",
  us_grandchild_bail: "a grandchild in jail",
  vn_police: "công an giả",
  vn_bank_otp: "ngân hàng giả hỏi mã OTP",
  vn_child_accident: "tin con gặp tai nạn",
};

function menuChoices(lang: Lang): string {
  const ids = CALL_IN_SCENARIOS[lang];
  if (lang === "vi") return `${ids.map((id, i) => `bấm ${i + 1} cho ${SCENARIO_WORDS[id]}`).join(", ")}. Hoặc bấm 0 để chọn ngẫu nhiên.`;
  const parts = ids.map((id, i) => `${i + 1} for ${SCENARIO_WORDS[id]}`);
  return `press ${parts.slice(0, -1).join(", ")}, or ${parts.at(-1)}. Or press 0 for a surprise.`;
}

export const CALL_IN_LINES = {
  welcome: (lang: Lang) =>
    lang === "vi"
      ? `Xin chào, đây là ${SPOKEN_NAME_VI}, đường dây tập nhận biết cuộc gọi lừa đảo. Mọi thứ trong cuộc gọi này chỉ là tập, và cuộc gọi không được ghi âm. Nếu anh chị có mã truy cập, hãy bấm mã trên bàn phím rồi bấm phím thăng, hoặc đọc mã ngay bây giờ. Với chữ cái, bấm phím có chữ cái đó.`
      : `Hello, this is ${SPOKEN_NAME_EN}, a practice line for phone scams. Nothing on this call is real, and it is not recorded. If you have the access code, type it on the keypad and press the pound key, or say it now. For a letter, press the key that has that letter on it.`,
  /** Said in the other language at the end of the welcome: how to switch. */
  switchTo: (lang: Lang) => (lang === "vi" ? "For English, press star." : "Để nghe tiếng Việt, bấm phím sao."),
  noInput: (lang: Lang) => (lang === "vi" ? "Tôi chưa nhận được mã." : "I didn't get a code."),
  wrongCode: (lang: Lang) => (lang === "vi" ? "Mã này chưa đúng." : "That code isn't right."),
  again: (lang: Lang) => (lang === "vi" ? "Anh chị bấm mã truy cập rồi bấm phím thăng, hoặc đọc mã." : "Type the access code and press pound, or say it."),
  outOfTries: (lang: Lang) =>
    lang === "vi"
      ? "Đã hết số lần thử cho cuộc gọi này. Anh chị hãy xin mã truy cập rồi gọi lại. Chào anh chị."
      : "That was the last try for this call. Please get the access code and call again. Goodbye.",
  tooManyToday: (lang: Lang) =>
    lang === "vi"
      ? "Hôm nay số này đã nhập sai mã quá nhiều lần. Anh chị gọi lại vào ngày mai nhé. Chào anh chị."
      : "Too many wrong codes from this number today. Please call again tomorrow. Goodbye.",
  noCallerId: (lang: Lang) =>
    lang === "vi"
      ? `Xin chào, đây là ${SPOKEN_NAME_VI}, đường dây tập nhận biết cuộc gọi lừa đảo. Đường dây này cần thấy số của anh chị để giữ giới hạn mỗi ngày. Anh chị hãy gọi lại mà không ẩn số. Chào anh chị.`
      : `Hello, this is ${SPOKEN_NAME_EN}, a practice line for phone scams. This line needs to see your number to keep its daily limits. Please call again without hiding your number. Goodbye.`,
  busy: (lang: Lang) =>
    lang === "vi" ? "Một cuộc gọi tập từ số này vẫn đang diễn ra. Chào anh chị." : "A practice call from this number is still going. Goodbye.",
  numberLimit: (lang: Lang) =>
    lang === "vi"
      ? "Hôm nay số này đã dùng hết lượt gọi tập. Anh chị gọi lại vào ngày mai nhé. Chào anh chị."
      : "This number has had its practice calls for today. Please call again tomorrow. Goodbye.",
  dailyLimit: (lang: Lang) =>
    lang === "vi" ? "Hôm nay đã hết lượt gọi tập. Anh chị gọi lại vào ngày mai nhé. Chào anh chị." : "Today's practice calls are used up. Please call again tomorrow. Goodbye.",
  closed: (lang: Lang) =>
    lang === "vi" ? "Xin lỗi, đường dây tập hiện không nhận thêm cuộc gọi. Chào anh chị." : "Sorry, the practice line can't take more calls right now. Goodbye.",
  menu: (lang: Lang) =>
    lang === "vi"
      ? `Cảm ơn anh chị, mã đã đúng. Trong giây lát, một kẻ lừa đảo giả sẽ nói chuyện với anh chị ngay trong cuộc gọi này. Đó là trí tuệ nhân tạo, và mọi cái tên nó dùng đều là bịa. Anh chị cứ trả lời như với một cuộc gọi thật: làm theo, hoặc từ chối. Nếu anh chị bắt đầu làm theo, người hướng dẫn sẽ vào và giải thích dấu hiệu lừa đảo. Nói "${STOP_PHRASE.vi}" bất cứ lúc nào để kết thúc. Để bắt đầu, anh chị chọn một tình huống: ${menuChoices("vi")}`
      : `Thank you, that code is right. In a moment a practice scammer will talk to you on this call. It is an AI, and every name it uses is made up. Answer the way you would answer a real call: go along with it, or refuse. If you start to go along, a coach takes over and explains what gave it away. Say "${STOP_PHRASE.en}" at any time to end it. To start, choose a practice scam: ${menuChoices("en")}`,
  menuAgain: (lang: Lang) => (lang === "vi" ? `Anh chị ${menuChoices("vi")}` : `To start, ${menuChoices("en")}`),
  noChoice: (lang: Lang) => (lang === "vi" ? "Lần này không có cuộc gọi tập. Chào anh chị." : "No practice call this time. Goodbye."),
  starting: (lang: Lang) => (lang === "vi" ? "Bắt đầu nhé. Anh chị trả lời như khi nghe điện thoại." : "Here it comes. Answer the way you answer your phone."),
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Who gets the call-in, and its limits

const otherLang = (lang: Lang): Lang => (lang === "vi" ? "en" : "vi");
const langOf = (v: string | undefined): Lang => (v === "vi" ? "vi" : "en");
const VIETNAMESE = /vietnam|ti[eế]ng vi[eệ]t/i;

/**
 * Whether a call into the product number gets the judge call-in. Never for a number that was ever signed up or asked to stop:
 * those keep the parent line (the explanation and the opt-out), whatever they type. Off without ACCESS_CODE.
 * "no_caller_id": the call-in is on but the caller's number is hidden, so the per-number limits could not hold.
 */
export function callInFor(s: Pick<CallStack, "config" | "repo" | "hashPhone">, from: string): "callin" | "no_caller_id" | null {
  if (!s.config.ACCESS_CODE) return null;
  const e164 = from.trim();
  if (!E164.test(e164)) return "no_caller_id";
  const hash = s.hashPhone(e164);
  if (s.repo.hasEnrollmentForPhoneHash(hash) || s.repo.isOptedOut(hash)) return null;
  return "callin";
}

/** Why a run cannot start for this caller now (the judge limits and the Twilio budget), or null. */
function startRefusal(s: CallStack, hash: string): keyof typeof CALL_IN_LINES | null {
  const { repo, config } = s;
  if (repo.hasLiveJudgeRun(hash)) return "busy";
  const since = utcDayStart(s.clock.now());
  if (repo.countJudgeRunsSince(since, hash) >= config.JUDGE_RUNS_PER_NUMBER_PER_DAY) return "numberLimit";
  if (repo.countJudgeRunsSince(since) >= config.JUDGE_RUNS_PER_DAY) return "dailyLimit";
  if (!s.spend.admit({ to: config.TWILIO_PHONE_NUMBER || "+1" }).ok) return "closed";
  return null;
}

/** Ties the scenario menu to the Twilio call whose code was right: the start route refuses any other call. */
export const callInToken = (secret: string, callSid: string, lang: Lang): string =>
  createHmac("sha256", secret).update(`callin:${callSid}:${lang}`).digest("base64url").slice(0, 22);

/**
 * The call row of a judge call-in's relay session, or null. Only an open judge call (no enrollment) whose stored CallSid is this
 * very Twilio call: it was created by the start route after the right code, for this call. Anything else on an inbound call
 * gets the inbound engine, never a scammer.
 */
export function callInCall(repo: Pick<Repo, "callById">, setup: SetupMessage): CallRow | null {
  const cp = setup.customParameters ?? {};
  if (cp.kind !== CALL_IN_KIND || !cp.callId || !setup.callSid) return null;
  const call = repo.callById(cp.callId);
  if (!call || call.kind !== "judge" || call.enrollmentId !== null || call.outcome !== null || call.callSid !== setup.callSid) return null;
  return call;
}

// ---------------------------------------------------------------------------------------------------------------
// TwiML

/** A line in the coach's voice when it is a Google voice (<Say> takes "Google.<name>"), else the language's default voice. */
function line(config: Config, lang: Lang, text: string): SayLine {
  const v = voiceFor("consent", lang, config);
  return { text, language: v.code, ...(v.ttsProvider === "Google" ? { voice: `Google.${v.voice}` } : {}) };
}

function codeUrl(config: Config, lang: Lang, n: number): string {
  return `${config.baseUrl}/twiml/callin/code?lang=${lang}&n=${n}`;
}

function codeGather(config: Config, lang: Lang, n: number, lines: SayLine[]): string {
  return gatherTwiml({ action: codeUrl(config, lang, n), input: "dtmf speech", language: lang === "vi" ? "vi-VN" : "en-US", lines, timeout: CODE_TIMEOUT_SEC, finishOnKey: "#" });
}

/** The first thing a call-in caller hears: what this line is, and the access code. English, with the way to Vietnamese. */
export function callInWelcome(config: Config, lang: Lang = "en"): string {
  return codeGather(config, lang, 1, [line(config, lang, CALL_IN_LINES.welcome(lang)), line(config, otherLang(lang), CALL_IN_LINES.switchTo(lang))]);
}

export function callInGoodbye(config: Config, lang: Lang, key: keyof typeof CALL_IN_LINES): string {
  return sayLinesTwiml([line(config, lang, (CALL_IN_LINES[key] as (l: Lang) => string)(lang))]);
}

function menuGather(config: Config, callSid: string, lang: Lang, n: number, text: string): string {
  const action = `${config.baseUrl}/twiml/callin/start?lang=${lang}&n=${n}&ok=${callInToken(config.sessionSecret, callSid, lang)}`;
  return gatherTwiml({ action, input: "dtmf", language: lang === "vi" ? "vi-VN" : "en-US", lines: [line(config, lang, text)], timeout: MENU_TIMEOUT_SEC, numDigits: 1 });
}

// ---------------------------------------------------------------------------------------------------------------
// Routes

type Reply = { type(t: string): { send(b: string): unknown } };

/**
 * POST /twiml/callin/code: the access code (Digits or SpeechResult), CODE_TRIES_PER_CALL tries per call, wrong codes counted per
 * caller per UTC day with CODE_TRIES_PER_IP_PER_DAY (the web form's limit, keyed by the number's hash). Star switches language.
 * POST /twiml/callin/start: the scenario key; it starts the judge run and connects the drill in the same call.
 */
export function registerCallIn(app: FastifyInstance, s: CallStack): void {
  const { config, repo } = s;
  const xml = (reply: Reply, body: string) => reply.type("text/xml").send(body);
  const form = (body: unknown) => (body ?? {}) as Record<string, string | undefined>;
  const query = (q: unknown) => (q ?? {}) as Record<string, string | undefined>;
  const triesKey = (hash: string) => `tel:${hash}`;

  app.post("/twiml/callin/code", async (req, reply) => {
    if (!twilioRequestOk(config, req)) return reply.code(403).send("invalid signature");
    const p = form(req.body);
    const q = query(req.query);
    const lang = langOf(q.lang);
    const n = Math.max(1, Number.parseInt(q.n ?? "1", 10) || 1);
    const from = (p.From ?? "").trim();
    const code = config.ACCESS_CODE;
    if (!code || !E164.test(from) || callInFor(s, from) !== "callin") return xml(reply, hangupTwiml());
    const digits = (p.Digits ?? "").trim();
    const speech = (p.SpeechResult ?? "").trim();

    // Star alone, or asking for Vietnamese / English by voice: the same step in the other language (not a try).
    if (digits === "*" || (!digits && lang === "en" && VIETNAMESE.test(speech)) || (!digits && lang === "vi" && /english|tiếng anh/i.test(speech))) {
      const to = otherLang(lang);
      return xml(reply, codeGather(config, to, n, [line(config, to, CALL_IN_LINES.welcome(to)), line(config, lang, CALL_IN_LINES.switchTo(to))]));
    }

    const hash = s.hashPhone(from);
    const now = s.clock.now();
    if (repo.countCodeRefusalsSince(triesKey(hash), utcDayStart(now)) >= config.CODE_TRIES_PER_IP_PER_DAY) {
      s.log.info({ from: maskPhone(from) }, "call-in: too many wrong codes today");
      return xml(reply, callInGoodbye(config, lang, "tooManyToday"));
    }
    if (!digits.replace(/[#*]/g, "") && !speech) {
      if (n >= CODE_TRIES_PER_CALL) return xml(reply, callInGoodbye(config, lang, "outOfTries"));
      return xml(reply, codeGather(config, lang, n + 1, [line(config, lang, `${CALL_IN_LINES.noInput(lang)} ${CALL_IN_LINES.again(lang)}`)]));
    }
    if (!callInCodeMatches({ digits, speech, lang }, code)) {
      repo.recordCodeRefusal(triesKey(hash), now.toISOString());
      s.log.info({ from: maskPhone(from), try: n }, "call-in: wrong access code");
      if (n >= CODE_TRIES_PER_CALL || repo.countCodeRefusalsSince(triesKey(hash), utcDayStart(now)) >= config.CODE_TRIES_PER_IP_PER_DAY) {
        return xml(reply, callInGoodbye(config, lang, "outOfTries"));
      }
      return xml(reply, codeGather(config, lang, n + 1, [line(config, lang, `${CALL_IN_LINES.wrongCode(lang)} ${CALL_IN_LINES.again(lang)}`)]));
    }
    const refused = startRefusal(s, hash);
    if (refused) {
      s.log.info({ from: maskPhone(from), reason: refused }, "call-in: right code, but no run now");
      return xml(reply, callInGoodbye(config, lang, refused));
    }
    s.log.info({ from: maskPhone(from), lang }, "call-in: access code accepted");
    return xml(reply, menuGather(config, p.CallSid ?? "", lang, 1, CALL_IN_LINES.menu(lang)));
  });

  app.post("/twiml/callin/start", async (req, reply) => {
    if (!twilioRequestOk(config, req)) return reply.code(403).send("invalid signature");
    const p = form(req.body);
    const q = query(req.query);
    const lang = langOf(q.lang);
    const n = Math.max(1, Number.parseInt(q.n ?? "1", 10) || 1);
    const from = (p.From ?? "").trim();
    const callSid = p.CallSid ?? "";
    // Only the Twilio call whose code was right reaches the menu's action (the token is bound to its CallSid and language).
    if (!callSid || !q.ok || !codeMatches(q.ok, callInToken(config.sessionSecret, callSid, lang)) || !E164.test(from) || callInFor(s, from) !== "callin") {
      return xml(reply, hangupTwiml());
    }
    const key = (p.Digits ?? "").trim().slice(0, 1);
    const ids = CALL_IN_SCENARIOS[lang];
    const index = /^[1-9]$/.test(key) ? Number(key) - 1 : -1;
    let scenarioId: ScenarioId;
    if (key === "0") {
      scenarioId = ids[Math.min(ids.length - 1, Math.floor(s.rng() * ids.length))] as ScenarioId;
    } else if (index >= 0 && index < ids.length) {
      scenarioId = ids[index] as ScenarioId;
    } else {
      if (n >= MENU_TRIES) return xml(reply, callInGoodbye(config, lang, "noChoice"));
      return xml(reply, menuGather(config, callSid, lang, n + 1, CALL_IN_LINES.menuAgain(lang)));
    }

    const hash = s.hashPhone(from);
    const now = s.clock.now();
    // Synchronous from the limit checks to the claim: two calls from one number can never both start a run.
    const call = repo.tx(() => {
      if (startRefusal(s, hash)) return null;
      const id = repo.scheduleCall({ enrollmentId: null, kind: "judge", scenarioId, variant: "easy", dueAt: now.toISOString(), attempt: 1 });
      if (!id) return null;
      const claimed = repo.claimCall(id, now);
      repo.createJudgeRun({ id: randomBytes(16).toString("base64url"), phoneHash: hash, phoneE164: from, firstName: "", callId: id, createdAt: now.toISOString() });
      // The caller's own call is the drill's call: no dial. Its CallSid binds the relay session to this run.
      repo.beginDial(id, now.toISOString());
      repo.setCallSid(id, callSid);
      return claimed;
    });
    if (!call) {
      const refused = startRefusal(s, hash) ?? "closed";
      return xml(reply, callInGoodbye(config, lang, refused));
    }
    s.log.info({ callId: call.id, scenarioId, lang }, "call-in: judge run started");
    return xml(reply, buildRelayTwiml({
      wsUrl: config.wsUrl, actionUrl: `${config.baseUrl}/twiml/ended?callId=${encodeURIComponent(call.id)}`, greeting: "",
      parameters: { callId: call.id, kind: CALL_IN_KIND }, voice: relayVoice(config, "scammer", lang),
      before: [line(config, lang, CALL_IN_LINES.starting(lang))],
    }));
  });
}
