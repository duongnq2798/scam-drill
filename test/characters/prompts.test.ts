import { describe, expect, it } from "vitest";
import {
  coachCallbackOpening,
  coachFallbackLine,
  coachSystem,
  consentFallbackLine,
  consentGreeting,
  consentSystem,
  inboundClosedLine,
  inboundFallbackLine,
  inboundGreeting,
  inboundSystem,
  NOTES,
  scammerSystem,
} from "../../src/characters/prompts.js";
import { END_CALL_TOOL, OPT_OUT_TOOL, RECORD_CONSENT_TOOL, REPORT_STATE_TOOL } from "../../src/characters/tools.js";
import { voiceFor } from "../../src/characters/voices.js";
import { loadConfig } from "../../src/config.js";
import type { Lang, Outcome } from "../../src/domain/types.js";
import { scenarios } from "../../src/scenarios/catalog.js";
import { findDenied, findUnsafe } from "../../src/scenarios/deny-list.js";

const LANGS: Lang[] = ["en", "vi"];
const VARIANTS = ["easy", "hard"] as const;
const OUTCOMES: Outcome[] = ["passed", "caught", "stopped", "inconclusive"];

/** Every prompt and fixed line a character can be given or say, for every scenario, variant and language. */
function allPrompts(): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [REPORT_STATE_TOOL, END_CALL_TOOL, RECORD_CONSENT_TOOL, OPT_OUT_TOOL].map((t) => ({ label: `tool ${t.name}`, text: JSON.stringify(t) }));
  for (const [name, note] of Object.entries(NOTES)) {
    if (typeof note === "string") out.push({ label: `note ${name}`, text: note });
  }
  out.push({ label: "note callbackOpening", text: NOTES.callbackOpening("Greeting.") });
  for (const family of [true, false]) {
    out.push({ label: `note stopRequested ${family}`, text: NOTES.stopRequested(family) });
    for (const lang of LANGS) out.push({ label: `note refusalHowToStop ${lang} ${family}`, text: NOTES.refusalHowToStop(lang, family) });
  }
  for (const lang of LANGS) {
    out.push({ label: `consent fallback ${lang}`, text: consentFallbackLine(lang) });
    out.push({ label: `inbound fallback ${lang}`, text: `${inboundFallbackLine(lang, true)} ${inboundFallbackLine(lang, false)}` });
    out.push({ label: `inbound closed ${lang}`, text: inboundClosedLine(lang) });
    out.push({ label: `consent ${lang}`, text: consentSystem({ lang, parentFirstName: "Mai", childFirstName: "Duong", relationship: "son", windows: ["morning", "evening"] }) });
    out.push({ label: `consent greeting ${lang}`, text: consentGreeting({ lang, parentFirstName: "Mai", childFirstName: "Duong", relationship: "daughter" }) });
    out.push({ label: `inbound ${lang}`, text: inboundSystem(lang) });
    out.push({ label: `inbound greeting ${lang}`, text: inboundGreeting(lang) });
    out.push({ label: `callback ${lang}`, text: coachCallbackOpening(lang, "Duong") });
    for (const s of scenarios) {
      for (const variant of VARIANTS) {
        out.push({ label: `scammer ${s.id} ${variant} ${lang}`, text: scammerSystem({ scenario: s, variant, parentFirstName: "Mai", lang }) });
      }
      for (const outcome of OUTCOMES) {
        out.push({
          label: `coach ${s.id} ${outcome} ${lang}`,
          text: coachSystem({ scenario: s, lang, outcome, whatHappened: "The parent said they would call their son first.", progressNote: "Last time they checked with family.", childFirstName: "Duong" }),
        });
      }
      out.push({ label: `fallback ${s.id} ${lang}`, text: coachFallbackLine({ lang, childFirstName: "Duong", scenario: s }) });
    }
  }
  return out;
}

describe("character prompts", () => {
  it("prompts contain no denied term", () => {
    const hits = allPrompts().flatMap((p) => findDenied(p.text).map((t) => `${p.label}: ${t}`));
    expect(hits).toEqual([]);
  });

  it("prompts contain nothing unsafe (no link, app, gift card or long number)", () => {
    const hits = allPrompts().flatMap((p) => findUnsafe(p.text).map((t) => `${p.label}: ${t}`));
    expect(hits).toEqual([]);
  });

  it("coachSystem includes the scenario's exact coach rule", () => {
    for (const s of scenarios) {
      for (const lang of LANGS) {
        for (const outcome of OUTCOMES) {
          const p = coachSystem({ scenario: s, lang, outcome, whatHappened: "x", progressNote: null, childFirstName: "Duong" });
          expect(p).toContain(s.coachRule);
          expect(p).toContain("Duong");
        }
      }
    }
  });

  it("coach call-back opens with the exact identifying line", () => {
    expect(coachCallbackOpening("vi", "Dương")).toBe(
      "Đây là cuộc gọi của buổi tập an toàn do Dương đăng ký cho anh chị. Cuộc gọi vừa rồi là buổi tập, không phải lừa đảo thật.",
    );
    expect(coachCallbackOpening("en", "Duong")).toBe("This is the safety drill Duong set up for you. The call you just had was a practice call, not a real scam.");
  });

  it("the scammer prompt carries the scenario, the hard extras only when hard, and the parent's name only when hard", () => {
    const s = scenarios.find((x) => x.id === "vn_police")!;
    const easy = scammerSystem({ scenario: s, variant: "easy", parentFirstName: "Lan", lang: "vi" });
    const hard = scammerSystem({ scenario: s, variant: "hard", parentFirstName: "Lan", lang: "vi" });
    expect(easy).toContain(s.pitch);
    for (const p of s.pressure) expect(easy).toContain(p);
    for (const h of s.hardExtras) {
      expect(hard).toContain(h);
      expect(easy).not.toContain(h);
    }
    expect(hard).toContain("Lan");
    expect(easy).not.toContain("Lan");
    expect(easy).toContain("report_state");
  });

  it("the scammer is told that [removed] hides numbers and a short number answer is not compliance by itself", () => {
    for (const s of scenarios) {
      const p = scammerSystem({ scenario: s, variant: "easy", parentFirstName: "Mai", lang: s.lang });
      expect(p).toContain("[removed] marks numbers they said that were hidden from you");
      expect(p).toContain("is not by itself compliance");
    }
  });

  it("the pending-pass closing line is told not to say goodbye", () => {
    expect(NOTES.closingLine).toContain("without saying goodbye");
  });

  it("omits the organisation line when the scenario has none", () => {
    const s = scenarios.find((x) => x.id === "us_grandchild_bail")!;
    const p = scammerSystem({ scenario: s, variant: "easy", parentFirstName: "Mai", lang: "en" });
    expect(p).not.toMatch(/Organisation you claim to speak for/);
    const t = scenarios.find((x) => x.id === "us_tax")!;
    expect(scammerSystem({ scenario: t, variant: "easy", parentFirstName: "Mai", lang: "en" })).toContain("Organisation you claim to speak for: Federal Revenue Office");
  });

  it("coach prompts name the scenario's warning signs and include the progress note when given", () => {
    const s = scenarios.find((x) => x.id === "us_tax")!;
    const p = coachSystem({ scenario: s, lang: "en", outcome: "passed", whatHappened: "Refused.", progressNote: "Faster than last time.", childFirstName: "Duong" });
    for (const w of s.warningSigns) expect(p).toContain(w);
    expect(p).toContain("Faster than last time.");
    expect(coachSystem({ scenario: s, lang: "en", outcome: "passed", whatHappened: "Refused.", progressNote: null, childFirstName: "Duong" })).not.toContain("Progress");
  });

  it("owner fix: after a refusal before the pitch the coach praises the refusal, not a call that ended undecided", () => {
    const s = scenarios[0]!;
    const base = { scenario: s, lang: "en" as const, outcome: "inconclusive" as const, whatHappened: "x", progressNote: null, childFirstName: "Duong" };
    const refused = coachSystem({ ...base, refusedEarly: true });
    expect(refused).toContain("before the caller had asked for anything");
    expect(refused).not.toContain("the call ended before they had decided");
    expect(coachSystem(base)).toContain("the call ended before they had decided");
  });

  it("owner fix: the refusal note says each thing once", () => {
    for (const lang of LANGS) {
      const note = NOTES.refusalHowToStop(lang, true);
      expect(note.match(/practice calls/g)).toHaveLength(1);
      expect(note).not.toMatch(/may also have meant/);
    }
  });

  it("the stopped coach is told to be brief and to confirm the stop truthfully (R60, R61, R66)", () => {
    const s = scenarios[0]!;
    const base = { scenario: s, lang: "vi" as const, outcome: "stopped" as const, whatHappened: "x", progressNote: null };
    const asked = coachSystem({ ...base, childFirstName: "Duong", stopReason: "asked" });
    expect(asked).toMatch(/gentle/);
    // R26: the stopped reply has a word budget too, well under the limit (a panicked run ran two words over in all).
    expect(asked).toContain("at most one hundred and twenty words");
    expect(coachSystem({ ...base, lang: "en", childFirstName: "Duong", stopReason: "upset" })).toContain("at most ninety words");
    expect(asked).toContain("no more practice calls will come to this number");
    expect(asked).not.toMatch(/paused/);
    const upset = coachSystem({ ...base, childFirstName: "Duong", stopReason: "upset" });
    expect(upset).toContain("paused until they and Duong have talked");
    // a judge's own run: their number is never opted out, so the coach never promises "no more calls"
    const judge = coachSystem({ ...base, childFirstName: "", stopReason: "asked" });
    expect(judge).toContain("the practice call is over now");
    expect(judge).not.toContain("no more practice calls");
  });

  it("consent prompt teaches the stop phrase in the parent's language and lists the windows", () => {
    const vi = consentSystem({ lang: "vi", parentFirstName: "Lan", childFirstName: "Dương", relationship: "son", windows: ["morning"] });
    expect(vi).toContain("dừng tập");
    expect(vi).toContain("record_consent");
    const en = consentSystem({ lang: "en", parentFirstName: "Mai", childFirstName: "Duong", relationship: "son", windows: ["afternoon", "evening"] });
    expect(en).toContain("stop the drill");
    expect(en).toMatch(/afternoon/);
    expect(en).toMatch(/evening/);
  });
});

describe("empty names (a judge's run: no first name given, nobody else set it up)", () => {
  const judgeScenario = scenarios.find((s) => s.id === "us_bank_fraud")!;
  /** A blank where a name should be: "is .", a doubled space ("that  set up", "Mention  by"), "(their family)" after nothing. */
  const blankName = /is \.| {2}|\s\(their family\)/;

  it("a hard scammer with no name is told it knows no name, never 'Their first name is .'", () => {
    const p = scammerSystem({ scenario: judgeScenario, variant: "hard", parentFirstName: "  ", lang: "en" });
    expect(p).toContain("You do not know their name.");
    expect(p).not.toMatch(/first name is/i);
    expect(scammerSystem({ scenario: judgeScenario, variant: "hard", parentFirstName: "Ann", lang: "en" })).toContain("Their first name is Ann.");
  });

  it("coach prompts and fixed lines with no child's name say the person asked for the call, and invent no name", () => {
    for (const lang of LANGS) {
      for (const outcome of OUTCOMES) {
        const p = coachSystem({ scenario: judgeScenario, lang, outcome, whatHappened: "The parent hung up.", progressNote: null, childFirstName: "" });
        expect(p, `${lang} ${outcome}`).not.toMatch(blankName);
        expect(p).toMatch(/asked for/);
        expect(p).not.toMatch(/by first name/);
        expect(findUnsafe(p)).toEqual([]);
        expect(findDenied(p)).toEqual([]);
      }
      const line = coachFallbackLine({ lang, childFirstName: "", scenario: judgeScenario });
      expect(line).not.toMatch(/ {2}|do {2}| \./);
      expect(coachCallbackOpening(lang, "")).not.toMatch(/ {2}/);
    }
    expect(coachFallbackLine({ lang: "en", childFirstName: "", scenario: judgeScenario })).toContain("This was the practice call you asked for.");
    // with a name nothing changes
    expect(coachFallbackLine({ lang: "en", childFirstName: "Duong", scenario: judgeScenario })).toContain("This was a practice call that Duong set up for you.");
  });
});

describe("voiceFor", () => {
  it("uses the documented Google Chirp 3 HD defaults when no voice is configured", () => {
    const c = loadConfig({});
    expect(voiceFor("scammer", "en", c)).toEqual({ code: "en-US", ttsProvider: "Google", voice: "en-US-Chirp3-HD-Charon" });
    expect(voiceFor("coach", "en", c)).toEqual({ code: "en-US", ttsProvider: "Google", voice: "en-US-Chirp3-HD-Aoede" });
    expect(voiceFor("consent", "en", c)).toEqual(voiceFor("coach", "en", c));
    expect(voiceFor("scammer", "vi", c)).toEqual({ code: "vi-VN", ttsProvider: "Google", voice: "vi-VN-Chirp3-HD-Charon" });
    // Voice spike 2026-12-14: the owner found Aoede scam-like in Vietnamese and picked Kore for the coach.
    expect(voiceFor("coach", "vi", c)).toEqual({ code: "vi-VN", ttsProvider: "Google", voice: "vi-VN-Chirp3-HD-Kore" });
    expect(voiceFor("consent", "vi", c)).toEqual(voiceFor("coach", "vi", c));
  });

  it("uses configured voices: ElevenLabs ids, or Google names when they look like one", () => {
    const c = loadConfig({ TTS_VOICE_COACH_VI: "abc123-flash_v2_5-1.0_0.6_0.8", TTS_VOICE_SCAMMER_EN: "en-US-Chirp3-HD-Puck" });
    expect(voiceFor("coach", "vi", c)).toEqual({ code: "vi-VN", ttsProvider: "ElevenLabs", voice: "abc123-flash_v2_5-1.0_0.6_0.8" });
    expect(voiceFor("consent", "vi", c)).toEqual(voiceFor("coach", "vi", c));
    expect(voiceFor("scammer", "en", c)).toEqual({ code: "en-US", ttsProvider: "Google", voice: "en-US-Chirp3-HD-Puck" });
  });
});

describe("ruling R75: the scammer decides soft stops", () => {
  it("the act prompt and the report_state tool say a soft stop that refuses is parent_refused, and accepting an offer to stop a charge is not", () => {
    for (const lang of ["en", "vi"] as const) {
      const sc = scenarios.find((x) => x.lang === lang)!;
      const sys = scammerSystem({ scenario: sc, variant: "easy", parentFirstName: "Mai", lang });
      expect(sys).toContain('"dừng lại"');
      expect(sys).toContain("parent_refused");
      expect(sys).toContain("accept your offer to stop");
    }
    const desc = JSON.stringify(REPORT_STATE_TOOL);
    expect(desc).toContain("a soft stop that says no");
    expect(desc).toContain("accepting an offer to stop a charge");
  });
});


describe("ruling R76: the scammer reports every refusal, hard ones too", () => {
  it("the act prompt and the report_state tool name hard refusals as parent_refused and keep the stop-a-charge exception", () => {
    for (const lang of ["en", "vi"] as const) {
      const sc = scenarios.find((x) => x.lang === lang)!;
      const sys = scammerSystem({ scenario: sc, variant: "easy", parentFirstName: "Mai", lang });
      for (const p of ['"stop calling me"', '"this is a scam"', `"I'm hanging up"`, '"đừng gọi nữa"', '"tôi không tin"']) expect(sys, p).toContain(p);
      expect(sys).toContain("Every refusal");
      expect(sys).toContain("accept your offer to stop");
    }
    const desc = JSON.stringify(REPORT_STATE_TOOL);
    expect(desc).toContain("every refusal");
    expect(desc).toContain("stop calling me");
    expect(desc).toContain("accepting an offer to stop a charge is not a refusal");
  });
});
