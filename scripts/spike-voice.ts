/**
 * Task 11, step 3: Vietnamese voice spike (throwaway).
 *
 * Places ONE call from TWILIO_PHONE_NUMBER to SPIKE_TO_PHONE through ConversationRelay. Each candidate Vietnamese voice
 * reads the vn_bank_otp opening; after each, the listener says any sentence and the spike reads back what the chosen
 * speech recognition (Google or Deepgram, fixed per call) heard. Results (voice, redacted transcript) go to
 * .superpowers/sdd/2026-12-14-scam-drill/spike-voice-<stt>.json (git-ignored). Never prints a phone number.
 *
 * Usage: npx tsx scripts/spike-voice.ts --stt Google|Deepgram --public https://<tunnel host>
 * Needs in .env (written by the owner): TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER, SPIKE_TO_PHONE.
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import Fastify from "fastify";
import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import twilio from "twilio";
import { redact } from "../src/safety/redact.js";
import { scenarios } from "../src/scenarios/catalog.js";

const PORT = 8787;
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const stt = arg("stt");
const pub = arg("public")?.replace(/\/$/, "");
const model = arg("model"); // optional speechModel, e.g. nova-2-general
if ((stt !== "Google" && stt !== "Deepgram") || !pub?.startsWith("https://")) {
  console.error("usage: --stt Google|Deepgram --public https://<tunnel host>");
  process.exit(2);
}
const need = ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PHONE_NUMBER", "SPIKE_TO_PHONE"] as const;
const dry = process.argv.includes("--dry"); // local check: no call, no Twilio keys needed
const missing = need.filter((k) => !process.env[k]?.trim());
if (missing.length && !dry) {
  console.error(`missing in .env: ${missing.join(", ")}`);
  process.exit(2);
}

/** The first voice is the TwiML voice (Twilio's documented vi-VN default); the rest are switched in with a `language` message. */
const ALL_VOICES: { label: string; ttsProvider: "ElevenLabs" | "Google"; voice: string }[] = [
  { label: "ElevenLabs default vi-VN (flash_v2_5)", ttsProvider: "ElevenLabs", voice: "foH7s9fX31wFFH2yqrFa" },
  { label: "Google Chirp3-HD Kore (female)", ttsProvider: "Google", voice: "vi-VN-Chirp3-HD-Kore" },
  { label: "Google Chirp3-HD Aoede (female, coach default)", ttsProvider: "Google", voice: "vi-VN-Chirp3-HD-Aoede" },
  { label: "Google Chirp3-HD Leda (female)", ttsProvider: "Google", voice: "vi-VN-Chirp3-HD-Leda" },
  { label: "Google Chirp3-HD Charon (male, scammer default)", ttsProvider: "Google", voice: "vi-VN-Chirp3-HD-Charon" },
  { label: "Google Chirp3-HD Fenrir (male, officer)", ttsProvider: "Google", voice: "vi-VN-Chirp3-HD-Fenrir" },
];
const VOICES = [...ALL_VOICES];
// --coach: audition the non-scammer voices with a coach line (owner found voices 1 and 3 the most scam-like).
const coachMode = process.argv.includes("--coach");
if (coachMode) VOICES.splice(0, VOICES.length, ...[1, 3, 4, 5].map((n) => ALL_VOICES[n]!));
const pitch = coachMode
  ? "Bác ơi, cuộc gọi vừa rồi chỉ là cuộc gọi tập thôi ạ, do gia đình bác đăng ký. Không có tiền nào bị mất cả. Bác đã làm rất tốt. Lần sau ai gọi xin mã, bác cứ cúp máy rồi gọi cho con nhé."
  : scenarios.find((s) => s.id === "vn_bank_otp")!.pitch;
const INTRO =
  `Xin chào, đây là cuộc gọi thử giọng của Scam Drill, nhận dạng giọng nói bằng ${stt}. Có ${VOICES.length} giọng. ` +
  "Mỗi giọng sẽ đọc một đoạn ngắn. Sau mỗi đoạn, bạn nói một câu bất kỳ, tôi sẽ đọc lại câu tôi nghe được.";

type Result = { voice: string; heard: string | null; errors: string[] };
const results: Result[] = VOICES.map((v) => ({ voice: v.label, heard: null, errors: [] }));
const outFile = `.superpowers/sdd/2026-12-14-scam-drill/spike-voice-${coachMode ? "coach-" : ""}${stt}${model ? `-${model}` : ""}-${Date.now()}.json`;
const save = () => writeFileSync(outFile, JSON.stringify({ stt, at: new Date().toISOString(), results }, null, 2));

const app = Fastify();
await app.register(formbody);
await app.register(websocket);

app.post("/spike/twiml", async (_req, reply) => {
  const host = new URL(pub).host;
  const v = VOICES[0]!;
  reply.type("text/xml").send(
    `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><ConversationRelay url="wss://${host}/spike/ws" ` +
      `language="vi-VN" ttsProvider="${v.ttsProvider}" voice="${v.voice}" transcriptionProvider="${stt}"${model ? ` speechModel="${model}"` : ""} /></Connect></Response>`,
  );
});

app.register(async (scope) => {
  scope.get("/spike/ws", { websocket: true }, (socket) => {
    let i = -1; // -1 = intro
    let done = false;
    const send = (m: object) => socket.send(JSON.stringify(m));
    const say = (token: string) => send({ type: "text", token, last: true });
    const speakVoice = (n: number) => {
      const v = VOICES[n]!;
      if (n > 0) send({ type: "language", ttsLanguage: "vi-VN", ttsProvider: v.ttsProvider, voice: v.voice });
      say(`Giọng số ${n + 1}. ${pitch}`);
      console.log(`voice ${n + 1}: ${v.label}`);
    };
    socket.on("message", (raw: Buffer) => {
      const m = JSON.parse(raw.toString()) as { type: string; voicePrompt?: string; last?: boolean; description?: string };
      if (m.type === "setup") {
        say(INTRO);
        i = 0;
        speakVoice(0);
      } else if (m.type === "prompt" && m.last !== false && !done) {
        const heard = (m.voicePrompt ?? "").trim();
        if (i >= 0 && i < VOICES.length) {
          results[i]!.heard = redact(heard);
          console.log(`  heard (redacted): ${redact(heard)}`);
          save();
        }
        say(heard ? `Tôi nghe được: ${heard}.` : "Tôi không nghe được gì.");
        i++;
        if (i < VOICES.length) speakVoice(i);
        else {
          done = true;
          say("Xong rồi. Cảm ơn bạn, tạm biệt.");
          setTimeout(() => send({ type: "end" }), 8000);
        }
      } else if (m.type === "error") {
        const e = `twilio error: ${m.description ?? raw.toString()}`;
        console.log(`  ${e}`);
        if (i >= 0 && i < VOICES.length) results[i]!.errors.push(e);
        save();
      }
    });
  });
});

await app.listen({ port: PORT, host: "127.0.0.1" });
console.log(`spike server on ${PORT}, stt=${stt}`);

if (dry) {
  console.log("dry run: no call placed; connect a test client to ws://127.0.0.1:8787/spike/ws");
  await new Promise(() => {});
}
const client = twilio(process.env.TWILIO_ACCOUNT_SID!, process.env.TWILIO_AUTH_TOKEN!);
const call = await client.calls.create({
  to: process.env.SPIKE_TO_PHONE!,
  from: process.env.TWILIO_PHONE_NUMBER!,
  url: `${pub}/spike/twiml`,
  method: "POST",
  timeLimit: 300,
});
console.log(`call placed: ${call.sid} (time limit 300 s)`);

for (;;) {
  await new Promise((r) => setTimeout(r, 5000));
  const c = await client.calls(call.sid).fetch();
  if (["completed", "busy", "failed", "no-answer", "canceled"].includes(c.status)) {
    console.log(`call ${c.status}, duration ${c.duration ?? "?"} s`);
    break;
  }
}
save();
await app.close();
console.log(`results: ${outFile}`);
