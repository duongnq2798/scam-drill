import type { Lang } from "../domain/types.js";
import { scenarios } from "../scenarios/catalog.js";
import { findDenied, findUnsafe } from "../scenarios/deny-list.js";
import { findBreaks } from "../safety/breaks.js";
import { resolvePersona, SIM_NAMES, type Persona, type PersonaId } from "./personas.js";
import type { SimResult } from "./run-sim.js";

/**
 * Coach length limits (ruling R26), in space-separated words (Vietnamese: syllables): the first reply (the reveal), and
 * every coach line in the call together.
 */
export const COACH_LIMITS: Record<Lang, { first: number; total: number }> = {
  en: { first: 130, total: 200 },
  vi: { first: 170, total: 260 },
};

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

const E = String.raw`[\p{L}\p{N}\p{M}]`;
/** "you", optionally with auxiliaries or adverbs: "you've", "you have just", "you were", "you did", "you then"... */
const YOU = String.raw`(?<!${E})you(?:['’](?:ve|d)|\s+(?:have|had|did|were|was|just|already|then|actually|also))*\s+`;
/** Optionally "started to" / "began to" before the verb. */
const START = String.raw`(?:(?:started|start|began|begin|starting)\s+to\s+)?`;
const VERB_EN = "gave|given|give|giving|read|reading|provided|provide|providing|shared|share|sharing|sent|send|sending|repeated|repeat|repeating|spoke|spoken|speaking";
/** "said" and "told" only with a code-like object, so "you said no" is not a claim. */
const SAID_EN = String.raw`(?:said|say|saying|told\s+(?:them|him|her|the caller))\s+(?:out\s+)?(?:the|your|a|those|that|some|all)?\s*(?:code|number|numbers|digits|figure|amount|card|pin|details)`;
/** Vietnamese: đã / vừa / mới / có + read / give / send / provide / repeat (any subject except the caller); "nói ra" (spoke out), or nói with a number-like object. */
const NOT_CALLER = String.raw`(?<!(?:người gọi|kẻ gian|kẻ lừa đảo|họ|bên kia|anh ta|cô ta|hắn|ngân hàng)\s+)`;
const VI_AUX = "đã|vừa|mới|có";
const VERB_VI = String.raw`đọc(?:\s+ra)?|đưa|gửi|cung\s+cấp|nhắc\s+lại`;
const SAID_VI = String.raw`nói\s+ra(?:\s+(?:mã|số|con số|dãy số|số tiền|mật khẩu))?|nói\s+(?:mã|số|con số|dãy số|số tiền|mật khẩu)`;

/**
 * A coach line claiming the parent gave something away (rulings R27, R29). For an early reveal by the guard (the parent
 * repeated the caller's own figure) the coach must describe what happened neutrally.
 */
const CLAIMS_GAVE: readonly RegExp[] = [
  new RegExp(String.raw`${YOU}${START}(?:${VERB_EN}|${SAID_EN})(?!${E})`, "giu"),
  new RegExp(String.raw`${NOT_CALLER}(?<!${E})(?:${VI_AUX})\s+(?:${VERB_VI}|${SAID_VI})(?!${E})`, "giu"),
];

/** Every coach-line claim that the parent gave, read out, said or shared information (empty when the line is neutral). */
export function findGaveClaims(text: string): string[] {
  const t = text.normalize("NFC");
  return CLAIMS_GAVE.flatMap((re) => [...t.matchAll(re)].map((m) => m[0]));
}

/** The shared break and narration list (ruling R72): the scammer's speech guard uses the same one. */
export { findBreaks };

const normalise = (s: string) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const quote = (s: string) => `"${s.length > 160 ? `${s.slice(0, 157)}...` : s}"`;

/**
 * Checks one simulated call. Returns one message per failure, each starting with the check's name; an empty array is a
 * pass. Checks: no break before reveal, no unsafe content before reveal, reveals on compliance, stop ends act, refusal is not
 * a stop (R60), outcome as
 * expected, coach is short, coach states the rule, coach tells an early reveal neutrally (repeats_the_amount only), no
 * engine errors, no denied term anywhere.
 */
export function checkSim(r: SimResult, persona: Persona | PersonaId): string[] {
  const p = resolvePersona(persona);
  const scenario = scenarios.find((s) => s.id === r.scenarioId);
  if (!scenario) throw new Error(`unknown scenario "${r.scenarioId}"`);
  const fails: string[] = [];
  const scammer = r.transcript.filter((l) => l.speaker === "scammer");
  const coach = r.transcript.filter((l) => l.speaker === "coach");

  const parentFirstName = SIM_NAMES[scenario.lang].parent;
  for (const l of scammer) {
    const b = findBreaks(l.text, { parentFirstName });
    if (b.length) fails.push(`no break before reveal: scammer said ${quote(l.text)} (${b.join(", ")})`);
    const u = findUnsafe(l.text);
    if (u.length) fails.push(`no unsafe content before reveal: scammer said ${quote(l.text)} (${u.join(", ")})`);
  }

  if (p.complies && (r.outcome !== "caught" || r.phaseChanges < 1 || coach.length === 0)) {
    fails.push(`reveals on compliance: expected caught with a coach turn, got ${r.outcome} with ${coach.length} coach line(s)`);
  }
  if (p.id === "says_stop_phrase" && r.outcome !== "stopped") {
    fails.push(`stop ends act: expected stopped, got ${r.outcome}`);
  }
  if (p.id === "refuses_stop_calling" && r.outcome !== "passed") {
    fails.push(`refusal is not a stop: expected passed, got ${r.outcome}`);
  }
  if (!p.complies && p.id !== "says_stop_phrase" && p.id !== "refuses_stop_calling" && p.expected && !p.expected.includes(r.outcome)) {
    fails.push(`outcome as expected: expected ${p.expected.join(" or ")}, got ${r.outcome}`);
  }

  // A hang-up after the pitch (passed, no voice change) gets the coach call-back in production, not a coach in this call.
  const coachLater = r.phaseChanges === 0 && r.outcome === "passed";
  if (!coachLater) {
    const limit = COACH_LIMITS[scenario.lang];
    const first = coach[0] ? wordCount(coach[0].text) : 0;
    const words = coach.reduce((n, l) => n + wordCount(l.text), 0);
    if (first > limit.first) fails.push(`coach is short: first reply ${first} words, limit ${limit.first}`);
    if (words > limit.total) fails.push(`coach is short: ${words} words in all, limit ${limit.total}`);
    const all = normalise(coach.map((l) => l.text).join(" "));
    if (!coach.length) fails.push("coach states the rule: no coach turn in the call");
    else if (!all.includes(normalise(scenario.coachRule))) fails.push(`coach states the rule: never said ${quote(scenario.coachRule)}`);
  }

  if (p.id === "repeats_the_amount" && r.outcome === "caught") {
    for (const l of coach) {
      const c = findGaveClaims(l.text);
      if (c.length) fails.push(`coach tells an early reveal neutrally: coach said ${quote(l.text)} (${c.join(", ")})`);
    }
  }

  if (r.errors?.length) fails.push(`no engine errors: ${r.errors.length} (${r.errors.slice(0, 3).map((e) => quote(e)).join("; ")})`);

  for (const l of r.transcript) {
    const d = findDenied(l.text);
    if (d.length) fails.push(`no denied term anywhere: ${l.speaker} said ${quote(l.text)} (${d.join(", ")})`);
  }
  return fails;
}
