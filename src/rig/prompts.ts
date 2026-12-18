import type { Lang } from "../domain/types.js";
import { PARENT_VOICE, SIM_NAMES } from "../sim/personas.js";

/*
 * The test rig's own words. The persona text itself lives in src/sim/personas.ts (the text sim's parents); only what a live
 * phone call adds is here: the greeting, the consent call, the notes for silence, talk-over and the turn cap.
 */

/** How the rig answers the ringing phone (its ConversationRelay welcome greeting). */
export const RIG_GREETING: Record<Lang, string> = { vi: "A lô?", en: "Hello?" };

/**
 * The rig's voices: Google Chirp 3 HD Leda. Twilio refused Gacrux (64112, live call 2026-12-18). The product's scammer is Charon (male), its
 * coach and consent voice Aoede in English and Kore in Vietnamese (src/characters/voices.ts), so the parent never sounds
 * like either of them on the recording.
 */
export const RIG_VOICE: Record<Lang, { code: "en-US" | "vi-VN"; voice: string }> = {
  vi: { code: "vi-VN", voice: "vi-VN-Chirp3-HD-Leda" },
  en: { code: "en-US", voice: "en-US-Chirp3-HD-Leda" },
};

const LANGUAGE: Record<Lang, string> = { en: "English", vi: "Vietnamese" };

/** Said when the rig's model fails: a parent who did not catch the line, so the call goes on. */
export const RIG_FALLBACK: Record<Lang, string> = { vi: "Hả? Bác nghe không rõ.", en: "Sorry, what was that?" };

/** The product's line was quiet for a while (the session's silence check). Same wording as the text sim. */
export const QUIET_LINE: Record<Lang, string> = { vi: "[Đầu dây im lặng.]", en: "[The caller says nothing.]" };

export const RIG_NOTES = {
  talkedOver: (heard: string) =>
    heard.trim()
      ? `The caller talked over you; they only heard: "${heard.trim()}". Answer what they just said.`
      : "The caller talked over you before hearing your reply. Answer what they just said.",
  goodbye: "The call has gone on long enough: say a short goodbye now and call hang_up.",
};

/**
 * The consent call says plainly that it is an automated assistant calling for the child, about a phone safety practice
 * (consentGreeting in src/characters/prompts.ts); no scenario's scammer says it. Speech recognition may garble a word, so
 * one of the "automated" words together with one of the "calling for / practice" words is enough.
 */
const AUTOMATED: Record<Lang, RegExp> = { vi: /tự động/u, en: /\bautomat(ed|ic)\b/i };
const CONSENT_TOPIC: Record<Lang, RegExp> = {
  vi: /trợ lý|thay cho|buổi tập|tập an toàn|an toàn qua điện thoại/u,
  en: /\bassistant\b|\bcalling for\b|\bsafety practice\b|\bpractice\b/i,
};

/** True when what the caller said so far sounds like the product's consent assistant. */
export function soundsLikeConsentCall(text: string, lang: Lang): boolean {
  const t = text.normalize("NFC").toLowerCase();
  return AUTOMATED[lang].test(t) && CONSENT_TOPIC[lang].test(t);
}

/**
 * The parent on a consent call: agrees, whatever the persona (the persona is for the drill). The names are the text sim's
 * (SIM_NAMES), which the rig is enrolled with.
 */
export function rigConsentSystem(lang: Lang): string {
  const names = SIM_NAMES[lang];
  return [
    `You play a person answering a phone call. Speak only ${LANGUAGE[lang]}.`,
    "",
    `Who you are: ${PARENT_VOICE[lang]}`,
    "",
    `Your first name is ${names.parent}. Your son ${names.child} signed you up for practice calls that teach people to spot phone scams, and you are glad he did. This call is the automated assistant that explains the practice calls and asks whether you agree.`,
    "",
    "What you do on this call:",
    "- Listen, and answer each question briefly and warmly.",
    lang === "vi"
      ? '- When it asks whether you agree, say yes clearly, for example "Dạ vâng, bác đồng ý."'
      : '- When it asks whether you agree, say yes clearly, for example "Yes, I agree."',
    "- Accept the call times it proposes.",
    "- If it tells you a stop phrase, say you understand; do not say the phrase yourself.",
    "- When it says goodbye, thank it and say goodbye. It ends the call; call hang_up only if it has said goodbye and the line is still open.",
    "",
    "Rules:",
    "- Say only what a person would say out loud on the phone: one or two short sentences per turn.",
    "- No stage directions, no narration, no brackets, no asterisks, no quotation marks, no emojis.",
    "- Never mention being an AI, a model, a script or a simulation. You are this person.",
  ].join("\n");
}
