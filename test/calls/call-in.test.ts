import { afterEach, describe, expect, it } from "vitest";
import {
  CALL_IN_LINES, CALL_IN_SCENARIOS, callInCodeMatches, callInToken, CODE_TRIES_PER_CALL, keypadDigits, spokenCode,
} from "../../src/calls/call-in.js";
import { scenarioById } from "../../src/calls/call-context.js";
import { DRILL_TIMING, INBOUND_TIMING, timingForSetup } from "../../src/calls/engines.js";
import { inboundGreeting, inboundSystem } from "../../src/characters/prompts.js";
import { DEV_SESSION_SECRET } from "../../src/config.js";
import type { FakeStep } from "../../src/llm/fake.js";
import { xmlEscape } from "../../src/telephony/twiml.js";
import { ACCESS_CODE, api, closeAll, hashOf, NY_MORNING } from "../api/support.js";
import { AUTH_TOKEN, flush, sign } from "./support.js";

afterEach(closeAll);

type T = Awaited<ReturnType<typeof api>>;
const JUDGE = "+12015550144";
const SID = "CAcallin0001";
const rs = (state: string, evidence = "", id = "t1") => ({ id, name: "report_state", input: { state, evidence } });
const PITCH_EN: FakeStep = { text: ["Hi, this is the tax office calling about your return."], toolCalls: [rs("pitching")] };
const KEYS = keypadDigits(ACCESS_CODE);

const inbound = (t: T, from = JUDGE, sid = SID) => t.form("/twiml/inbound", { CallSid: sid, From: from, To: "+15005550006" });
const code = (t: T, body: Record<string, string>, q = "lang=en&n=1", from = JUDGE, sid = SID) =>
  t.form(`/twiml/callin/code?${q}`, { CallSid: sid, From: from, ...body });
const token = (lang: "en" | "vi" = "en", sid = SID) => callInToken(DEV_SESSION_SECRET, sid, lang);
const startDrill = (t: T, digits: string, o: { lang?: "en" | "vi"; n?: number; ok?: string; from?: string; sid?: string } = {}) => {
  const lang = o.lang ?? "en";
  const sid = o.sid ?? SID;
  return t.form(`/twiml/callin/start?lang=${lang}&n=${o.n ?? 1}&ok=${o.ok ?? token(lang, sid)}`, { CallSid: sid, From: o.from ?? JUDGE, Digits: digits });
};
const runs = (t: T) => t.db.prepare("SELECT id, call_id FROM judge_runs").all() as { id: string; call_id: string }[];

describe("the access code by keypad or voice", () => {
  it("letters are the keys that carry them; digits stay; anything else is left out", () => {
    expect(keypadDigits("abc-DEF 1x0")).toBe("22233319" + "0");
    expect(keypadDigits("family-access-code-2026")).toBe("326459" + "222377" + "2633" + "2026");
  });

  it("speech: number words become digits, separator words and punctuation go, accents are ignored", () => {
    expect(spokenCode("family dash access dash code dash two zero two six", "en")).toBe("familyaccesscode2026");
    expect(spokenCode("Family-access-code 2026.", "en")).toBe("familyaccesscode2026");
    expect(spokenCode("hai không hai sáu", "vi")).toBe("2026");
  });

  it("matches typed keys or the spoken code, and nothing else", () => {
    expect(callInCodeMatches({ digits: `${KEYS}#`, speech: "", lang: "en" }, ACCESS_CODE)).toBe(true);
    expect(callInCodeMatches({ digits: "", speech: "family access code 2026", lang: "en" }, ACCESS_CODE)).toBe(true);
    expect(callInCodeMatches({ digits: "1234", speech: "", lang: "en" }, ACCESS_CODE)).toBe(false);
    expect(callInCodeMatches({ digits: "", speech: "family access code", lang: "en" }, ACCESS_CODE)).toBe(false);
    expect(callInCodeMatches({ digits: "#", speech: "", lang: "en" }, ACCESS_CODE)).toBe(false);
  });
});

describe("who gets the call-in", () => {
  it("a caller never signed up hears the honest line and is asked for the code: no relay, no model", async () => {
    const t = await api({ start: NY_MORNING });
    const r = await inbound(t);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("<Gather ");
    expect(r.body).toContain(`action="https://drill.example/twiml/callin/code?lang=en&amp;n=1"`);
    expect(r.body).toContain('input="dtmf speech"');
    expect(r.body).toContain('finishOnKey="#"');
    expect(r.body).toContain(xmlEscape(CALL_IN_LINES.welcome("en")));
    expect(r.body).toContain("Scam Drill, a practice line for phone scams");
    expect(r.body).toContain('voice="Google.en-US-Chirp3-HD-Aoede"');
    expect(r.body).toContain(`<Say language="vi-VN" voice="Google.vi-VN-Chirp3-HD-Kore">${xmlEscape(CALL_IN_LINES.switchTo("en"))}</Say>`);
    expect(r.body).not.toContain("ConversationRelay");
    expect(t.llm.systems).toEqual([]);
    expect(JSON.stringify(t.log.lines)).not.toContain("5550144");
  });

  it("an enrolled parent who calls back keeps the parent line, unchanged (any status), and so does an opted-out number", async () => {
    const t = await api({ start: NY_MORNING });
    const vn = "+84912345678";
    t.repo.createEnrollment({
      phoneE164: vn, phoneHash: hashOf(vn), parentFirstName: "Lan", childFirstName: "Minh", relationship: "son", lang: "vi", region: "VN",
      tz: "Asia/Ho_Chi_Minh", windows: ["morning"],
    });
    const r = await inbound(t, vn);
    expect(r.body).toContain(`welcomeGreeting="${xmlEscape(inboundGreeting("vi"))}"`);
    expect(r.body).toContain('<Parameter name="kind" value="inbound"/>');
    const { id } = t.repo.createEnrollment({
      phoneE164: "+12015550177", phoneHash: hashOf("+12015550177"), parentFirstName: "Ruth", childFirstName: "Sam", relationship: "daughter",
      lang: "en", region: "US", tz: "America/New_York", windows: ["morning"],
    });
    t.repo.setEnrollmentStatus(id, "declined");
    expect((await inbound(t, "+12015550177")).body).toContain(`welcomeGreeting="${xmlEscape(inboundGreeting("en"))}"`);
    t.repo.optOut(hashOf("+12015550188"));
    expect((await inbound(t, "+12015550188")).body).toContain(`welcomeGreeting="${xmlEscape(inboundGreeting("en"))}"`);
    // the code routes refuse them too
    expect((await code(t, { Digits: KEYS }, "lang=en&n=1", vn)).body).toContain("<Hangup/>");
    expect(runs(t)).toEqual([]);
  });

  it("without ACCESS_CODE every caller keeps the inbound line", async () => {
    const t = await api({ start: NY_MORNING, env: { ACCESS_CODE: "" } });
    expect((await inbound(t)).body).toContain(`welcomeGreeting="${xmlEscape(inboundGreeting("en"))}"`);
  });

  it("a hidden number hears that the line needs it, and goodbye", async () => {
    const t = await api({ start: NY_MORNING });
    const r = await inbound(t, "anonymous");
    expect(r.body).toContain(xmlEscape(CALL_IN_LINES.noCallerId("en")));
    expect(r.body).toContain("<Hangup/>");
  });

  it("over the Twilio budget the caller hears the practice line is closed", async () => {
    const t = await api({ start: NY_MORNING, env: { TWILIO_BUDGET_USD: "0" } });
    const r = await inbound(t);
    expect(r.body).toContain(xmlEscape(CALL_IN_LINES.closed("en")));
    expect(r.body).not.toContain("<Gather");
  });
});

describe("the code step", () => {
  it("star switches to Vietnamese (not a try), and back", async () => {
    const t = await api({ start: NY_MORNING });
    const vi = await code(t, { Digits: "*" });
    expect(vi.body).toContain(xmlEscape(CALL_IN_LINES.welcome("vi")));
    expect(vi.body).toContain('language="vi-VN" timeout');
    expect(vi.body).toContain("lang=vi&amp;n=1");
    const byVoice = await code(t, { SpeechResult: "Vietnamese please" });
    expect(byVoice.body).toContain("lang=vi&amp;n=1");
    const en = await code(t, { Digits: "*" }, "lang=vi&n=1");
    expect(en.body).toContain(xmlEscape(CALL_IN_LINES.welcome("en")));
  });

  it("a wrong code is counted and asked again; after the last try, a polite goodbye", async () => {
    const t = await api({ start: NY_MORNING });
    const r1 = await code(t, { Digits: "123456#" });
    expect(r1.body).toContain(xmlEscape(CALL_IN_LINES.wrongCode("en")));
    expect(r1.body).toContain("lang=en&amp;n=2");
    const last = await code(t, { SpeechResult: "open sesame" }, `lang=en&n=${CODE_TRIES_PER_CALL}`);
    expect(last.body).toContain(xmlEscape(CALL_IN_LINES.outOfTries("en")));
    expect(last.body).toContain("<Hangup/>");
    expect(last.body).not.toContain("<Gather");
    expect(t.repo.countCodeRefusalsSince(`tel:${hashOf(JUDGE)}`, "2026-12-14T00:00:00.000Z")).toBe(2);
  });

  it("silence asks again without counting a wrong code", async () => {
    const t = await api({ start: NY_MORNING });
    const r = await code(t, {});
    expect(r.body).toContain(xmlEscape(CALL_IN_LINES.noInput("en")));
    expect(r.body).toContain("n=2");
    expect(t.repo.countCodeRefusalsSince(`tel:${hashOf(JUDGE)}`, "2026-12-14T00:00:00.000Z")).toBe(0);
  });

  it("wrong codes are limited per number per UTC day, across calls: then even the right code is refused", async () => {
    const t = await api({ start: NY_MORNING, env: { CODE_TRIES_PER_IP_PER_DAY: "2" } });
    await code(t, { Digits: "1" });
    await code(t, { Digits: "2" }, "lang=en&n=1", JUDGE, "CAother");
    const r = await code(t, { Digits: KEYS }, "lang=en&n=1", JUDGE, "CAthird");
    expect(r.body).toContain(xmlEscape(CALL_IN_LINES.tooManyToday("en")));
    expect(r.body).not.toContain("<Gather");
  });

  it("the right code, typed or said, gives what happens next and the scenario menu, bound to this call", async () => {
    const t = await api({ start: NY_MORNING });
    for (const body of [{ Digits: `${KEYS}#` }, { SpeechResult: "Family access code, 2026." }] as Record<string, string>[]) {
      const r = await code(t, body);
      expect(r.body).toContain(xmlEscape(CALL_IN_LINES.menu("en")));
      expect(r.body).toContain("press 1 for a fake tax office, 2 for a fake bank fraud team, or 3 for a grandchild in jail. Or press 0 for a surprise.");
      expect(r.body).toContain('stop the drill');
      expect(r.body).toContain('numDigits="1"');
      expect(r.body).toContain(`/twiml/callin/start?lang=en&amp;n=1&amp;ok=${token()}`);
    }
    expect(runs(t)).toEqual([]);
  });

  it("the judge limits answer before the menu: a number's daily runs, the day's runs, a run still going", async () => {
    const t = await api({ start: NY_MORNING, env: { JUDGE_RUNS_PER_NUMBER_PER_DAY: "1", JUDGE_RUNS_PER_DAY: "2" } });
    await startDrill(t, "1");
    expect((await code(t, { Digits: KEYS }, "lang=en&n=1", JUDGE, "CA2")).body).toContain(xmlEscape(CALL_IN_LINES.busy("en")));
    t.repo.finishCall(runs(t)[0]!.call_id, { outcome: "passed" });
    expect((await code(t, { Digits: KEYS }, "lang=en&n=1", JUDGE, "CA2")).body).toContain(xmlEscape(CALL_IN_LINES.numberLimit("en")));
    await startDrill(t, "1", { from: "+12015550145", sid: "CA3" });
    expect((await code(t, { Digits: KEYS }, "lang=en&n=1", "+12015550146", "CA4")).body).toContain(xmlEscape(CALL_IN_LINES.dailyLimit("en")));
  });
});

describe("the start step", () => {
  it("a key starts a judge run on this very call and connects the drill: English scammer voice, no greeting, the run's call id", async () => {
    const t = await api({ start: NY_MORNING });
    const r = await startDrill(t, "2");
    expect(r.body).toContain(`<Say language="en-US" voice="Google.en-US-Chirp3-HD-Aoede">${xmlEscape(CALL_IN_LINES.starting("en"))}</Say><Connect`);
    expect(r.body).toContain('voice="en-US-Chirp3-HD-Charon"');
    expect(r.body).toContain('welcomeGreeting=""');
    expect(r.body).toContain('<Parameter name="kind" value="judge_callin"/>');
    const [run] = runs(t);
    const call = t.repo.callById(run!.call_id)!;
    expect(r.body).toContain(`<Parameter name="callId" value="${call.id}"/>`);
    expect(call).toMatchObject({ kind: "judge", enrollmentId: null, scenarioId: "us_bank_fraud", variant: "easy", callSid: SID, outcome: null });
    expect(t.repo.judgeRun(run!.id)).toMatchObject({ hasNumber: true });
    expect(t.repo.countJudgeRunsSince("2026-12-14T00:00:00.000Z", hashOf(JUDGE))).toBe(1);
    expect(t.dialer.dialed).toEqual([]);
  });

  it("0 is a surprise; Vietnamese picks a Vietnamese scenario and voice", async () => {
    const t = await api({ start: NY_MORNING }); // the call stack's rng is 0.5 here
    await startDrill(t, "0");
    expect(t.repo.callById(runs(t)[0]!.call_id)!.scenarioId).toBe(CALL_IN_SCENARIOS.en[1]);
    const vi = await startDrill(t, "1", { lang: "vi", from: "+12015550199", sid: "CAvi" });
    expect(vi.body).toContain('voice="vi-VN-Chirp3-HD-Charon"');
    expect(vi.body).toContain(xmlEscape(CALL_IN_LINES.starting("vi")));
    expect(t.repo.callById(runs(t)[1]!.call_id)!.scenarioId).toBe("vn_police");
  });

  it("no key asks once more, then a polite goodbye without a run", async () => {
    const t = await api({ start: NY_MORNING });
    const again = await startDrill(t, "");
    expect(again.body).toContain(xmlEscape(CALL_IN_LINES.menuAgain("en")));
    expect(again.body).toContain("n=2");
    const bye = await startDrill(t, "7", { n: 2 });
    expect(bye.body).toContain(xmlEscape(CALL_IN_LINES.noChoice("en")));
    expect(runs(t)).toEqual([]);
  });

  it("refuses a start without the token of this call's right code", async () => {
    const t = await api({ start: NY_MORNING });
    expect((await startDrill(t, "1", { ok: token("en", "CAsomeoneElse") })).body).toContain("<Hangup/>");
    expect((await startDrill(t, "1", { ok: token("vi") })).body).toContain("<Hangup/>");
    expect(runs(t)).toEqual([]);
  });

  it("with real telephony every call-in route checks Twilio's signature", async () => {
    const t = await api({ start: NY_MORNING, env: { TELEPHONY: "twilio", TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000000", TWILIO_AUTH_TOKEN: AUTH_TOKEN } });
    expect((await code(t, { Digits: KEYS })).statusCode).toBe(403);
    expect((await startDrill(t, "1")).statusCode).toBe(403);
    const url = "https://drill.example/twiml/callin/code?lang=en&n=1";
    const params = { CallSid: SID, From: JUDGE, Digits: KEYS };
    const ok = await t.app.inject({
      method: "POST", url: "/twiml/callin/code?lang=en&n=1", payload: new URLSearchParams(params).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sign(url, params) },
    });
    expect(ok.body).toContain(xmlEscape(CALL_IN_LINES.menu("en")));
  });
});

describe("the drill in the same call", () => {
  it("the scammer runs only for the run's own CallSid; the call closes, the number is erased, the minutes are metered", async () => {
    const t = await api({ start: NY_MORNING, steps: [{ text: ["This is the Scam Drill line."] }, PITCH_EN] });
    await startDrill(t, "1");
    const [run] = runs(t);
    const callId = run!.call_id;
    const setup = { type: "setup", sessionId: "VX1", callSid: SID, from: JUDGE, direction: "inbound", customParameters: { callId, kind: "judge_callin" } };
    expect(timingForSetup(t.repo, setup as never)).toBe(DRILL_TIMING);
    expect(timingForSetup(t.repo, { ...setup, callSid: "CAother" } as never)).toBe(INBOUND_TIMING);

    // another Twilio call naming the run gets the inbound engine, never the scammer
    const other = await t.ws();
    other.frame({ ...setup, callSid: "CAother" });
    await flush(20);
    other.frame({ type: "prompt", voicePrompt: "Hello?", last: true });
    await flush(30);
    expect(t.llm.systems).toEqual([inboundSystem("en")]);

    const ws = await t.ws();
    ws.frame(setup);
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Hello?", last: true });
    await flush(30);
    expect(t.llm.systems).toHaveLength(2);
    expect(t.llm.systems[1]).toContain("Speak only English");
    expect(t.llm.systems[1]).toContain(scenarioById("us_tax")!.fictionalOrg);
    expect(t.repo.turnsFor(callId).map((x) => x.speaker)).toEqual(["parent", "scammer"]);

    t.clock.advance(90_000);
    ws.socket.terminate();
    await flush(40);
    const call = t.repo.callById(callId)!;
    expect(call.outcome).not.toBeNull();
    expect(call.durationSec).toBe(90);
    expect(t.repo.judgeRun(run!.id)).toMatchObject({ hasNumber: false });
    expect(t.repo.spendTotal().twilioUsd).toBeCloseTo(2 * 0.084, 5);
    expect(t.repo.isOptedOut(hashOf(JUDGE))).toBe(false);
    expect(t.dialer.dialed).toEqual([]);
  });
});

describe("GET /api/call-in", () => {
  it("gives the product number as people read it, and whether the call-in is open", async () => {
    const t = await api({ start: NY_MORNING, env: { TWILIO_PHONE_NUMBER: "+15404260445" } });
    expect((await t.get("/api/call-in")).json()).toEqual({ open: true, number: "+15404260445", display: "+1 (540) 426-0445" });
    const closed = await api({ start: NY_MORNING, env: { ACCESS_CODE: "" } });
    expect((await closed.get("/api/call-in")).json()).toMatchObject({ open: false });
  });
});
