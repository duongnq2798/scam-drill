import type { Config } from "../config.js";
import type { Lang } from "../domain/types.js";

export type VoiceRole = "scammer" | "coach" | "consent";

/** A ConversationRelay voice: TwiML `language`/`ttsProvider`/`voice`, or a `config` message (configVoiceMessage) mid-call. */
export interface VoiceRef {
  code: "en-US" | "vi-VN";
  ttsProvider: "ElevenLabs" | "Google";
  voice: string;
}

type VoiceKeys = "TTS_VOICE_SCAMMER_EN" | "TTS_VOICE_SCAMMER_VI" | "TTS_VOICE_COACH_EN" | "TTS_VOICE_COACH_VI";

/**
 * Defaults when no TTS_VOICE_* is set (ruling R3): Google Chirp 3 HD, which covers en-US and vi-VN with the same voice
 * names. Scammer brisk (Charon), coach warm (Aoede in English). The consent call uses the coach's voice.
 * Vietnamese coach: Kore, picked by the owner by ear in the voice spike (2026-12-14), who found Aoede scam-like in
 * Vietnamese (docs/spike-2026-12-vietnamese-voice.md).
 */
const DEFAULT_VOICE: Record<VoiceRole, Record<Lang, string>> = {
  scammer: { en: "Chirp3-HD-Charon", vi: "Chirp3-HD-Charon" },
  coach: { en: "Chirp3-HD-Aoede", vi: "Chirp3-HD-Kore" },
  consent: { en: "Chirp3-HD-Aoede", vi: "Chirp3-HD-Kore" },
};

const CONFIG_KEY: Record<VoiceRole, Record<Lang, VoiceKeys>> = {
  scammer: { en: "TTS_VOICE_SCAMMER_EN", vi: "TTS_VOICE_SCAMMER_VI" },
  coach: { en: "TTS_VOICE_COACH_EN", vi: "TTS_VOICE_COACH_VI" },
  consent: { en: "TTS_VOICE_COACH_EN", vi: "TTS_VOICE_COACH_VI" },
};

/** A Google voice name starts with its locale ("vi-VN-Chirp3-HD-Aoede"); anything else is an ElevenLabs voice string. */
const GOOGLE_NAME = /^[a-z]{2,3}-[A-Z]{2}-/;

/** The voice for a character in a language: the configured TTS_VOICE_* value if set, else the documented default. */
export function voiceFor(role: VoiceRole, lang: Lang, c: Pick<Config, VoiceKeys>): VoiceRef {
  const code = lang === "vi" ? "vi-VN" : "en-US";
  const configured = c[CONFIG_KEY[role][lang]]?.trim();
  if (configured) return { code, ttsProvider: GOOGLE_NAME.test(configured) ? "Google" : "ElevenLabs", voice: configured };
  return { code, ttsProvider: "Google", voice: `${code}-${DEFAULT_VOICE[role][lang]}` };
}
