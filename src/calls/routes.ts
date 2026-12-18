import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { coachCallbackOpening, consentGreeting, inboundClosedLine, inboundGreeting } from "../characters/prompts.js";
import { voiceFor, type VoiceRole } from "../characters/voices.js";
import type { Config } from "../config.js";
import type { DrillKind, Lang } from "../domain/types.js";
import { maskPhone } from "../observability/log.js";
import { checkPhone, codeMatches } from "../phone.js";
import { buildRelayTwiml, hangupTwiml, sayTwiml, type RelayVoice } from "../telephony/twiml.js";
import { twilioRequestOk } from "../telephony/verify.js";
import { contextFor, type CallContext } from "./call-context.js";
import { callInFor, callInGoodbye, callInWelcome, registerCallIn } from "./call-in.js";
import { inboundLangFor } from "./engines.js";
import { registerRelaySocket } from "./relay-socket.js";
import type { CallStack } from "./stack.js";

/** Older parents pause longer mid-sentence than a quick yes/no caller. */
const SPEECH_TIMEOUT_MS = 1200;
const VOICE_ROLE: Record<DrillKind, VoiceRole> = { consent: "consent", drill: "scammer", judge: "scammer", coach_callback: "coach" };

/**
 * ConversationRelay voice attributes: the language, TTS provider and voice from voiceFor (TTS_VOICE_* or the R3 defaults), the
 * speech recognition provider from config (R34). Interruptible by speech or keys; key presses reach the engine. An outbound
 * welcome greeting identifies the call and is never cut off; the long inbound explanation may be (a caller can say the stop phrase).
 * Google sometimes never finalizes a turn (Covered live runs 2026-12-15 and 12-17, vi-VN): every Google-transcribed call, in
 * either language, takes unfinalized prompts and the relay session settles the turn itself once the words stop changing.
 */
export function relayVoice(config: Config, role: VoiceRole, lang: Lang, greetingInterruptible: "any" | "none" = "none"): RelayVoice {
  const v = voiceFor(role, lang, config);
  const transcriptionProvider = lang === "vi" ? config.TRANSCRIPTION_PROVIDER_VI : config.TRANSCRIPTION_PROVIDER_EN;
  return {
    ttsProvider: v.ttsProvider, voice: v.voice, language: v.code, transcriptionProvider, partialPrompts: transcriptionProvider === "Google",
    speechTimeout: SPEECH_TIMEOUT_MS, interruptible: "any", welcomeGreetingInterruptible: greetingInterruptible, dtmfDetection: true,
  };
}

/** What Twilio speaks first: nothing for a drill (the scammer speaks after the parent's "A lô"/"Hello"); the identifying line otherwise. */
export function greetingFor(ctx: CallContext): string {
  switch (ctx.call.kind) {
    case "consent":
      return consentGreeting({ lang: ctx.lang, parentFirstName: ctx.parentFirstName, childFirstName: ctx.childFirstName, relationship: ctx.relationship });
    case "coach_callback":
      return coachCallbackOpening(ctx.lang, ctx.childFirstName);
    default:
      return "";
  }
}

/**
 * The owner routes' check: off (404) without OWNER_SECRET; 401 unless the X-Owner-Secret header matches it (constant time).
 * Null when the owner may go on.
 */
export function ownerRefusal(config: Pick<Config, "OWNER_SECRET">, headers: Record<string, string | string[] | undefined>): { status: 404 | 401; error: string } | null {
  const secret = config.OWNER_SECRET;
  if (!secret) return { status: 404, error: "not_found" };
  const given = headers["x-owner-secret"];
  if (typeof given !== "string" || !codeMatches(given, secret)) return { status: 401, error: "unauthorized" };
  return null;
}

const DrillNowBody = z.object({ enrollmentId: z.string().min(1).max(100) });
const OptInBody = z.object({ phone: z.string().min(2).max(32).startsWith("+") });

/**
 * Registers the Twilio-facing routes, the relay socket and the owner's drill-now on `app`, with the form and WebSocket plugins
 * (unless already there). The routes load in a plugin after them, so the WebSocket route sees the plugin's hooks.
 */
export function registerCalls(app: FastifyInstance, stack: CallStack): void {
  if (!app.hasContentTypeParser("application/x-www-form-urlencoded")) void app.register(formbody);
  if (!app.hasDecorator("websocketServer")) void app.register(websocket);
  void app.register(async (scope) => {
    registerCallRoutes(scope, stack);
    registerRelaySocket(scope, { config: stack.config, createEngine: stack.createEngine, timingFor: stack.timingFor, log: stack.log });
  });
}

export function registerCallRoutes(app: FastifyInstance, s: CallStack): void {
  const { config, repo } = s;
  const xml = (reply: { type(t: string): { send(b: string): unknown } }, body: string) => reply.type("text/xml").send(body);
  const form = (body: unknown) => (body ?? {}) as Record<string, string | undefined>;
  const query = (q: unknown) => (q ?? {}) as Record<string, string | undefined>;
  const endedUrl = (callId?: string) => `${config.baseUrl}/twiml/ended${callId ? `?callId=${encodeURIComponent(callId)}` : ""}`;

  // Twilio fetches this when the parent (or a machine) answers a call placeCall dialed.
  app.post("/twiml/outbound", async (req, reply) => {
    if (!twilioRequestOk(config, req)) return reply.code(403).send("invalid signature");
    const callId = query(req.query).callId;
    const call = callId ? repo.callById(callId) : null;
    const ctx = call && call.outcome === null ? contextFor(call, { repo, judges: s.judges }) : null;
    if (!call || !ctx) return xml(reply, hangupTwiml());
    return xml(reply, buildRelayTwiml({
      wsUrl: config.wsUrl, actionUrl: endedUrl(call.id), greeting: greetingFor(ctx),
      parameters: { callId: call.id }, voice: relayVoice(config, VOICE_ROLE[call.kind], ctx.lang),
    }));
  });

  // Someone calls the drill number: a plain explanation of the service and how to stop. Never a call id, never a scammer.
  // A caller never signed up, with ACCESS_CODE set, gets the judge call-in instead (a scammer only after the right code).
  // Ruling R64: the call goes through the Twilio budget like any other; refused, a short goodbye and a hang-up.
  app.post("/twiml/inbound", async (req, reply) => {
    if (!twilioRequestOk(config, req)) return reply.code(403).send("invalid signature");
    const from = form(req.body).From ?? "";
    const lang = inboundLangFor(from, { repo, hashPhone: s.hashPhone });
    // The judge call-in (src/calls/call-in.ts): a caller never signed up, with ACCESS_CODE set. Enrolled and opted-out numbers
    // keep the parent line below, unchanged.
    const callIn = callInFor(s, from);
    const admission = s.spend.admit({ to: config.TWILIO_PHONE_NUMBER || "+1" });
    if (!admission.ok) {
      s.log.warn({ from: maskPhone(from), reason: admission.reason }, "Twilio spend limit reached; inbound call not answered");
      if (callIn === "callin") return xml(reply, callInGoodbye(config, "en", "closed"));
      return xml(reply, sayTwiml(inboundClosedLine(lang), relayVoice(config, "consent", lang)));
    }
    if (callIn === "no_caller_id") return xml(reply, callInGoodbye(config, "en", "noCallerId"));
    if (callIn === "callin") {
      s.log.info({ from: maskPhone(from) }, "inbound call to the drill number: judge call-in");
      return xml(reply, callInWelcome(config));
    }
    s.log.info({ from: maskPhone(from), lang }, "inbound call to the drill number");
    return xml(reply, buildRelayTwiml({
      wsUrl: config.wsUrl, actionUrl: endedUrl(), greeting: inboundGreeting(lang), parameters: { kind: "inbound" }, voice: relayVoice(config, "consent", lang, "any"),
    }));
  });

  registerCallIn(app, s);

  // The <Connect> action: the relay session is over, so is the call.
  app.post("/twiml/ended", async (req, reply) => {
    if (!twilioRequestOk(config, req)) return reply.code(403).send("invalid signature");
    return xml(reply, hangupTwiml());
  });

  app.post("/twilio/status", async (req, reply) => {
    if (!twilioRequestOk(config, req)) return reply.code(403).send("invalid signature");
    const callId = query(req.query).callId;
    const p = form(req.body);
    if (!callId || !p.CallSid || !p.CallStatus) return reply.code(400).send("missing fields");
    const durationSec = Number(p.CallDuration ?? 0);
    const known = await s.live.onStatus(callId, { callSid: p.CallSid, status: p.CallStatus, durationSec: Number.isFinite(durationSec) ? durationSec : 0, to: p.To ?? null });
    return known ? reply.code(204).send() : reply.code(404).send("unknown call");
  });

  app.post("/twilio/amd", async (req, reply) => {
    if (!twilioRequestOk(config, req)) return reply.code(403).send("invalid signature");
    const callId = query(req.query).callId;
    const p = form(req.body);
    if (!callId || !p.CallSid || !p.AnsweredBy) return reply.code(400).send("missing fields");
    const known = await s.live.onAmd(callId, { callSid: p.CallSid, answeredBy: p.AnsweredBy });
    return known ? reply.code(204).send() : reply.code(404).send("unknown call");
  });

  // The owner's "drill now" (spec 7a): off without OWNER_SECRET; the secret is compared in constant time.
  app.post("/api/owner/drill-now", async (req, reply) => {
    const denied = ownerRefusal(config, req.headers);
    if (denied) return reply.code(denied.status).send({ error: denied.error });
    const body = DrillNowBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad_request" });
    const r = await s.scheduler.drillNow(body.data.enrollmentId);
    if (r.ok) return reply.code(202).send({ callId: r.callId, status: r.status });
    if (r.reason === "not_found") return reply.code(404).send({ error: "not_found" });
    // Nothing rang: said plainly, never a 202.
    if (r.reason === "failed") return reply.code(503).send({ error: "failed", callId: r.callId });
    if (r.reason === "skipped") return reply.code(409).send({ error: "skipped", reason: r.detail, callId: r.callId });
    return reply.code(409).send({ error: r.reason });
  });

  // Ruling R67: the owner removes an opt-out when the person asks to get practice calls again, and lifts the 30-day cool-down of
  // any no they said before (owner fix). Off without OWNER_SECRET; the number (E.164, Vietnam, the US/Canada or a judge country)
  // is only hashed, never stored or logged.
  app.post("/api/owner/opt-in", async (req, reply) => {
    const denied = ownerRefusal(config, req.headers);
    if (denied) return reply.code(denied.status).send({ error: denied.error });
    const body = OptInBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad_request" });
    const allowed = [...new Set(["VN", "US", "CA", ...config.JUDGE_COUNTRIES.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean)])];
    // The test rig's own number may be in any country the account can ring (src/rig): it is opted in like any other.
    const rig = config.RIG_PARENT_NUMBER && body.data.phone === config.RIG_PARENT_NUMBER ? config.RIG_PARENT_NUMBER : null;
    const phone = rig ? ({ ok: true, e164: rig } as const) : checkPhone({ number: body.data.phone, country: "US", allowed: ["US", ...allowed], refused: [] });
    if (!phone.ok) return reply.code(400).send({ error: phone.reason });
    const removed = repo.allowBack(s.hashPhone(phone.e164), s.clock.now().toISOString());
    s.log.info({ removed }, "owner removed an opt-out");
    return { removed };
  });
}
