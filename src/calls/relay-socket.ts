import type { FastifyInstance } from "fastify";
import type { Config } from "../config.js";
import type { SetupMessage } from "../relay/protocol.js";
import { RelaySession, type MiniLog, type SessionTiming } from "../relay/session.js";
import { validateWsUpgrade } from "../telephony/signature.js";
import type { CallEngineFactory } from "./engines.js";

export interface RelaySocketDeps {
  config: Pick<Config, "TELEPHONY" | "TWILIO_AUTH_TOKEN" | "baseUrl">;
  createEngine: CallEngineFactory;
  timingFor: (setup: SetupMessage) => Partial<SessionTiming> | undefined;
  log: MiniLog;
}

/**
 * GET /relay: the ConversationRelay WebSocket. With real telephony the upgrade must carry a valid X-Twilio-Signature (403 and
 * no socket otherwise); fake telephony has no Twilio to sign it. Each socket gets a RelaySession whose engine is built from the
 * setup's call (see makeEngineFactory); when the socket closes, the call's ending runs once.
 * Needs @fastify/websocket registered on the app.
 */
export function registerRelaySocket(app: FastifyInstance, d: RelaySocketDeps): void {
  app.get("/relay", {
    websocket: true,
    preValidation: async (req, reply) => {
      if (d.config.TELEPHONY !== "twilio") return;
      const sig = req.headers["x-twilio-signature"];
      const check = validateWsUpgrade(d.config.TWILIO_AUTH_TOKEN, typeof sig === "string" ? sig : undefined, d.config.baseUrl, "/relay");
      if (!check.valid) {
        d.log.warn({}, "refused relay websocket upgrade with an invalid signature");
        return reply.code(403).send("invalid signature");
      }
    },
  }, (socket) => {
    let closeHook: (() => Promise<void>) | null = null;
    const session: RelaySession = new RelaySession({
      socket,
      log: d.log,
      timingFor: d.timingFor,
      createEngine: (setup, speaker, requestEnd, control) => d.createEngine({
        setup, speaker, requestEnd, control,
        send: (raw) => session.send(raw),
        deliver: (text) => session.deliverCallerInput(text),
        hold: (held) => session.holdInput(held),
        onClose: (fn) => {
          closeHook = fn;
        },
      }),
      onClosed: () => {
        const hook = closeHook;
        closeHook = null;
        hook?.().catch((err: unknown) => d.log.error({ err: err instanceof Error ? err.message : "error" }, "call ending failed after relay close"));
      },
    });
  });
}
