import { z } from "zod";
import { SIP_URI } from "./rig/sip.js";

/** Local development only: a fixed secret so tools agree without setup. Production refuses it. */
export const DEV_SESSION_SECRET = "scamdrill-dev-session-secret-not-for-production";

export const DEFAULT_BASE_URL = "http://localhost:8080";

const Env = z.object({
  NODE_ENV: z.string().optional(),
  PORT: z.coerce.number().int().positive().default(8080),
  /** The listen address. 0.0.0.0 inside a container (the proxy reaches it over the container network); 127.0.0.1 on a bare host. */
  HOST: z.string().default("0.0.0.0"),
  /**
   * The proxies whose X-Forwarded-For is believed, comma-separated addresses or CIDRs (Caddy's address). Any other peer's
   * header is ignored, so a client reaching PORT directly cannot choose the address the per-address limits count.
   */
  TRUST_PROXY: z.string().default("127.0.0.1,::1"),
  PUBLIC_BASE_URL: z.url().default(DEFAULT_BASE_URL),
  DB_PATH: z.string().default("./data/scamdrill.db"),
  /** The built web app (npm run web:build). The server runs without it, with no pages. */
  WEB_DIR: z.string().default("./dist/web"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  TWILIO_ACCOUNT_SID: z.string().default(""),
  TWILIO_AUTH_TOKEN: z.string().default(""),
  TWILIO_PHONE_NUMBER: z.string().default(""),
  /** twilio: real calls (paid, an explicit opt-in); fake: no network telephony. */
  TELEPHONY: z.enum(["twilio", "fake"]).default("fake"),
  ANTHROPIC_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().default("claude-haiku-5-5"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters").optional(),
  /** Sign-up and the judge path are off without it. */
  ACCESS_CODE: z.string().min(12, "ACCESS_CODE must be at least 12 characters").optional(),
  /** Owner routes are off without it. */
  OWNER_SECRET: z.string().min(24, "OWNER_SECRET must be at least 24 characters").optional(),
  JUDGE_COUNTRIES: z.string().default("US,CA"),
  /** Wrong access codes allowed per client address per UTC day (sign-up and the judge path together). */
  CODE_TRIES_PER_IP_PER_DAY: z.coerce.number().int().min(1).default(5),
  JUDGE_RUNS_PER_NUMBER_PER_DAY: z.coerce.number().int().min(1).default(2),
  JUDGE_RUNS_PER_DAY: z.coerce.number().int().min(1).default(10),
  ENROLLS_PER_IP_PER_DAY: z.coerce.number().int().min(1).default(5),
  ENROLLS_PER_DAY: z.coerce.number().int().min(1).default(20),
  TWILIO_PRICE_PER_MIN_US_USD: z.coerce.number().min(0).default(0.084),
  TWILIO_PRICE_PER_MIN_VN_USD: z.coerce.number().min(0).default(0.265),
  TWILIO_AMD_PRICE_USD: z.coerce.number().min(0).default(0.0075),
  /** Lifetime ceiling for Twilio spend, enforced in code. */
  TWILIO_BUDGET_USD: z.coerce.number().min(0).default(12),
  DAILY_SPEND_CEILING_USD: z.coerce.number().min(0).default(3),
  MEMORY_BACKEND: z.enum(["sqlite", "twilio"]).default("sqlite"),
  SIGNS_BACKEND: z.enum(["llm", "twilio"]).default("llm"),
  /** ConversationRelay speech recognition per call language (ruling R34: Google until the voice spike decides). */
  TRANSCRIPTION_PROVIDER_EN: z.enum(["Google", "Deepgram"]).default("Google"),
  TRANSCRIPTION_PROVIDER_VI: z.enum(["Google", "Deepgram"]).default("Google"),
  // Either a Google voice name with its locale prefix (e.g. vi-VN-Chirp3-HD-Aoede), or an ElevenLabs voice in the form
  // VOICEID-MODEL-SPEED_STABILITY_SIMILARITY (src/characters/voices.ts tells them apart by the prefix). Unset: Google Chirp 3 HD.
  TTS_VOICE_SCAMMER_EN: z.string().optional(),
  TTS_VOICE_COACH_EN: z.string().optional(),
  TTS_VOICE_SCAMMER_VI: z.string().optional(),
  TTS_VOICE_COACH_VI: z.string().optional(),
  /**
   * The test rig (src/rig/): our own second Twilio number, answered by an AI parent so drills can be run end to end over the
   * phone network with nobody picking up. Unset: no rig routes at all.
   */
  RIG_PARENT_NUMBER: z.string().regex(/^\+[1-9]\d{7,14}$/, "RIG_PARENT_NUMBER must be an E.164 number (+15551234567)").optional(),
  /**
   * The rig over SIP (deploy/rig-sip-setup.md): when set, a call to the enrolled number RIG_PARENT_NUMBER dials this SIP address
   * instead (e.g. sip:parent@scamdrill-rig.sip.twilio.com), because this account may not ring +1 numbers. Needs RIG_PARENT_NUMBER.
   */
  RIG_SIP_URI: z.string().regex(SIP_URI, "RIG_SIP_URI must be a SIP address (sip:user@host)").optional(),
  /** Digest credentials for the SIP domain's credential list (Twilio's SipAuthUsername/SipAuthPassword); both or neither. */
  RIG_SIP_USERNAME: z.string().max(128).optional(),
  RIG_SIP_PASSWORD: z.string().max(128).optional(),
  /** The rig records its own call leg (dual channel) for the demo video. Never the product: it records nothing. */
  RIG_RECORD: z.stringbool().default(false),
});

export type Config = z.infer<typeof Env> & { wsUrl: string; baseUrl: string; sessionSecret: string };

/** Hosts Twilio can never reach: loopback and *.localhost. */
const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$|\.localhost$/i;

/**
 * Ruling R67: with real telephony Twilio fetches TwiML from PUBLIC_BASE_URL, opens the relay socket on it and signs its webhooks
 * for it, so it must be a public https address; the localhost default would place calls that can never connect.
 */
function assertPublicHttps(baseUrl: string): void {
  const u = new URL(baseUrl);
  if (u.protocol !== "https:" || LOCAL_HOST.test(u.hostname)) {
    throw new Error(`TELEPHONY=twilio needs PUBLIC_BASE_URL to be a public https address (got ${u.protocol}//${u.hostname}).`);
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ""));
  const parsed = Env.parse(cleaned);
  if (parsed.TELEPHONY === "twilio") {
    const missing = (["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PHONE_NUMBER"] as const).filter((k) => !parsed[k]);
    if (missing.length) throw new Error(`TELEPHONY=twilio needs ${missing.join(", ")} (set in .env)`);
  }
  if (parsed.NODE_ENV === "production" && (!parsed.SESSION_SECRET || parsed.SESSION_SECRET === DEV_SESSION_SECRET)) {
    throw new Error("SESSION_SECRET is required in production: a random value of at least 32 characters.");
  }
  if (parsed.RIG_PARENT_NUMBER && parsed.RIG_PARENT_NUMBER === parsed.TWILIO_PHONE_NUMBER) {
    throw new Error("RIG_PARENT_NUMBER must be the rig's own number, never TWILIO_PHONE_NUMBER (the number drills are placed from).");
  }
  if (parsed.RIG_SIP_URI && !parsed.RIG_PARENT_NUMBER) throw new Error("RIG_SIP_URI needs RIG_PARENT_NUMBER (the enrolled number it stands in for).");
  if (Boolean(parsed.RIG_SIP_USERNAME) !== Boolean(parsed.RIG_SIP_PASSWORD)) throw new Error("RIG_SIP_USERNAME and RIG_SIP_PASSWORD go together: set both or neither.");
  if (parsed.RIG_SIP_USERNAME && !parsed.RIG_SIP_URI) throw new Error("RIG_SIP_USERNAME and RIG_SIP_PASSWORD need RIG_SIP_URI.");
  const baseUrl = parsed.PUBLIC_BASE_URL.replace(/\/+$/, "");
  if (parsed.TELEPHONY === "twilio") assertPublicHttps(baseUrl);
  const wsUrl = baseUrl.replace(/^http/, "ws") + "/relay";
  return { ...parsed, baseUrl, wsUrl, sessionSecret: parsed.SESSION_SECRET ?? DEV_SESSION_SECRET };
}
