import type { FastifyInstance } from "fastify";
import { refuse, type Refusal } from "../api/access.js";
import { createParentEnrollment, signupLimitRefusal } from "../api/enroll.js";
import { API_BODY_LIMIT } from "../api/register.js";
import { asObject, failedFields, RigEnrollBody } from "../api/schemas.js";
import { ownerRefusal } from "../calls/routes.js";
import type { CallStack } from "../calls/stack.js";
import type { Lang } from "../domain/types.js";
import type { LlmAdapter } from "../llm/types.js";
import { maskPhone } from "../observability/log.js";
import { RelaySession, type MiniLog, type SessionTiming } from "../relay/session.js";
import { PERSONA_IDS, personaById, type PersonaId } from "../sim/personas.js";
import { validateWsUpgrade } from "../telephony/signature.js";
import { buildRelayTwiml, hangupTwiml, rejectTwiml, type RelayVoice } from "../telephony/twiml.js";
import { twilioRequestOk } from "../telephony/verify.js";
import { RigParentEngine } from "./engine.js";
import { RIG_GREETING, RIG_VOICE } from "./prompts.js";
import type { RigRecorder } from "./recording.js";
import { callerIsNumber, sameSipAddress } from "./sip.js";
import { RigSettingsPatch, RigState, type RigSettings } from "./state.js";

/*
 * The test rig: an AI parent that answers our own second Twilio number (RIG_PARENT_NUMBER), so drills can be run end to end
 * over the phone network, and filmed, with nobody picking up. It answers only calls from the product's own number
 * (TWILIO_PHONE_NUMBER) to the rig number, or to the rig's SIP address (RIG_SIP_URI, src/rig/sip.ts). Registered only when
 * RIG_PARENT_NUMBER is set.
 */

export const RIG_RELAY_PATH = "/rig/relay";

/**
 * The product's scammer waits for answering-machine detection and its own model before its first line, so the rig waits longer
 * than the product before checking on a quiet line (and twice that before hanging up on it).
 */
export const RIG_TIMING: Partial<SessionTiming> = { silenceMs: 12_000, maxCallMs: 600_000 };

export interface RigDeps {
  llm: LlmAdapter;
  log: MiniLog;
  /** Twilio's Recordings API; used only when RIG_RECORD is on. */
  recorder?: RigRecorder | null;
  state?: RigState;
  timing?: Partial<SessionTiming>;
}

/** The rig's ConversationRelay voice: an older-sounding Google voice, Google speech recognition with partial prompts. */
export function rigVoice(lang: Lang): RelayVoice {
  const v = RIG_VOICE[lang];
  return {
    ttsProvider: "Google", voice: v.voice, language: v.code, transcriptionProvider: "Google", partialPrompts: true,
    speechTimeout: 1200, interruptible: "speech", welcomeGreetingInterruptible: "none", dtmfDetection: false,
  };
}

const NOT_RIG_NUMBER: Refusal = { status: 403, error: "not_rig_number", message: "This route only signs up the rig's own number (RIG_PARENT_NUMBER)." };

/** Registers the rig's routes. Needs the call routes' form and WebSocket plugins (registerCalls), registered before it. */
export function registerRig(app: FastifyInstance, stack: CallStack, d: RigDeps): RigState {
  const { config } = stack;
  const rigNumber = config.RIG_PARENT_NUMBER;
  const state = d.state ?? new RigState();
  if (!rigNumber) return state;
  const log = d.log;
  const wsUrl = config.baseUrl.replace(/^http/, "ws") + RIG_RELAY_PATH;
  const xml = (reply: { type(t: string): { send(b: string): unknown } }, body: string) => reply.type("text/xml").send(body);
  /** The rig's number, or its SIP address when RIG_SIP_URI is set. */
  const isRigDestination = (to: string | undefined) => to === rigNumber || (Boolean(config.RIG_SIP_URI) && sameSipAddress(to, config.RIG_SIP_URI));

  void app.register(async (scope) => {
    scope.addHook("onRoute", (route) => {
      route.bodyLimit = Math.min(route.bodyLimit ?? API_BODY_LIMIT, API_BODY_LIMIT);
    });

    // Twilio fetches this when the rig number rings (its voice webhook).
    scope.post("/rig/parent/twiml", async (req, reply) => {
      if (!twilioRequestOk(config, req)) return reply.code(403).send("invalid signature");
      const p = (req.body ?? {}) as Record<string, string | undefined>;
      // Over the phone network: To is the rig number and From the product's. Over SIP (RIG_SIP_URI): To is the rig's SIP
      // address and From the product's number or a sip: address whose user is that number.
      if (!isRigDestination(p.To) || !callerIsNumber(p.From, config.TWILIO_PHONE_NUMBER)) {
        log.warn({ to: maskPhone(p.To ?? ""), from: maskPhone(p.From ?? "") }, "rig refused a call that is not ours");
        return xml(reply, rejectTwiml());
      }
      const s = state.get();
      log.info({ persona: s.persona, lang: s.lang, consent: s.consent }, "rig parent answering");
      return xml(reply, buildRelayTwiml({
        wsUrl, actionUrl: `${config.baseUrl}/rig/parent/ended`, greeting: RIG_GREETING[s.lang],
        parameters: { rig: "parent", persona: s.persona, lang: s.lang, consent: s.consent }, voice: rigVoice(s.lang),
      }));
    });

    scope.post("/rig/parent/ended", async (req, reply) => {
      if (!twilioRequestOk(config, req)) return reply.code(403).send("invalid signature");
      return xml(reply, hangupTwiml());
    });

    scope.get(RIG_RELAY_PATH, {
      websocket: true,
      preValidation: async (req, reply) => {
        if (config.TELEPHONY !== "twilio") return;
        const sig = req.headers["x-twilio-signature"];
        if (!validateWsUpgrade(config.TWILIO_AUTH_TOKEN, typeof sig === "string" ? sig : undefined, config.baseUrl, RIG_RELAY_PATH).valid) {
          log.warn({}, "refused rig websocket upgrade with an invalid signature");
          return reply.code(403).send("invalid signature");
        }
      },
    }, (socket) => {
      new RelaySession({
        socket, log, timing: { ...RIG_TIMING, ...d.timing },
        createEngine: async (setup, speaker, requestEnd) => {
          const cp = setup.customParameters ?? {};
          if (cp.rig !== "parent" || (setup.to && !isRigDestination(setup.to))) return null;
          const persona = personaById((PERSONA_IDS as readonly string[]).includes(cp.persona ?? "") ? (cp.persona as PersonaId) : state.get().persona);
          const lang: Lang = cp.lang === "en" ? "en" : "vi";
          const consent = cp.consent === "always" ? "always" : "auto";
          // The rig records its own call leg, for the demo video, only when RIG_RECORD is on. The product never records.
          if (config.RIG_RECORD && d.recorder) {
            d.recorder.start(setup.callSid).then(
              (recordingSid) => log.info({ recordingSid }, "rig recording started"),
              (err: unknown) => log.warn({ code: (err as { code?: unknown } | null)?.code ?? null }, "rig recording did not start"),
            );
          }
          return new RigParentEngine({
            llm: d.llm, speaker, persona, lang, consent, requestEnd,
            onConsentMode: () => log.info({}, "rig parent: consent call recognised; agreeing"),
            onError: (err) => log.warn({ err: err instanceof Error ? err.message : "error" }, "rig parent turn failed"),
          });
        },
        onClosed: (reason) => log.info({ reason }, "rig call ended"),
      });
    });

    // The owner sets the persona and language for the next calls into the rig (until changed again).
    scope.get("/rig/parent/next", async (req, reply) => {
      const denied = ownerRefusal(config, req.headers);
      if (denied) return reply.code(denied.status).send({ error: denied.error });
      return state.get();
    });
    scope.post("/rig/parent/next", async (req, reply) => {
      const denied = ownerRefusal(config, req.headers);
      if (denied) return reply.code(denied.status).send({ error: denied.error });
      const patch = RigSettingsPatch.safeParse(req.body ?? {});
      if (!patch.success) return reply.code(400).send({ error: "bad_request", fields: failedFields(patch.error), personas: PERSONA_IDS });
      const next: RigSettings = state.set(patch.data);
      log.info({ ...next }, "rig settings changed");
      return next;
    });

    // The owner signs the rig's number up as a parent. The only rule skipped is the one that ties the number's country to the
    // region (the rig is our own number in any country, playing a parent in Vietnam or the US); it takes RIG_PARENT_NUMBER and
    // nothing else, so no real person's number can come through here. Everything after sign-up is the product's own path: the
    // consent call first, quiet hours in the parent's time zone, the spend limits, the guard and redaction.
    scope.post("/rig/parent/enroll", async (req, reply) => {
      const denied = ownerRefusal(config, req.headers);
      if (denied) return reply.code(denied.status).send({ error: denied.error });
      const raw = asObject(req.body);
      if (typeof raw.parentPhone !== "string" || raw.parentPhone.trim() !== rigNumber) return refuse(reply, NOT_RIG_NUMBER);
      const ctx = { stack, clock: stack.clock, log };
      const limited = signupLimitRefusal(ctx, req.ip);
      if (limited) return refuse(reply, limited);
      const parsed = RigEnrollBody.safeParse(raw);
      if (!parsed.success) return refuse(reply, { status: 400, error: "invalid", message: "Some fields are missing or not valid." }, { fields: failedFields(parsed.error) });
      const r = createParentEnrollment(ctx, parsed.data, rigNumber, req.ip, "rig");
      if (!r.ok) return refuse(reply, r.refusal, r.extra);
      return reply.code(201).send({ enrollmentId: r.id, familyUrl: r.familyUrl });
    });
  });
  return state;
}
