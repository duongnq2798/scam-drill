import twilio from "twilio";
import type { DrillKind } from "../domain/types.js";
import type { MiniLog } from "../relay/session.js";
import type { RigSipRoute } from "../rig/sip.js";

export type DialRequest = { callId: string; to: string; kind: DrillKind };
export type DialResult = { ok: true; callSid: string } | { ok: false; error: string };

/** Places and ends outbound calls. Callbacks (status, AMD) arrive over HTTP at the routes, keyed by `callId`. */
export interface Dialer {
  dial(o: DialRequest): Promise<DialResult>;
  hangup(callSid: string): Promise<void>;
}

/** Ring this long before giving up (Twilio `Timeout`). */
export const RING_TIMEOUT_SEC = 25;
/** Twilio ends the call after this long whatever happens (`TimeLimit`): the hard cap on one call's cost. */
export const TIME_LIMIT_SEC = 600;
/** How long answering-machine detection may listen (`MachineDetectionTimeout`); it then reports `unknown`. */
export const AMD_TIMEOUT_SEC = 30;

export interface CreateCallParams {
  to: string; from: string; url: string; method: "POST"; timeout: number; timeLimit: number;
  statusCallback: string; statusCallbackMethod: "POST"; statusCallbackEvent: string[];
  machineDetection: "DetectMessageEnd"; machineDetectionTimeout: number; asyncAmd: "true";
  asyncAmdStatusCallback: string; asyncAmdStatusCallbackMethod: "POST";
  /** Digest credentials for a SIP domain (the rig over SIP only). */
  sipAuthUsername?: string; sipAuthPassword?: string;
}

/** The two Twilio REST calls made (https://www.twilio.com/docs/voice/api/call-resource). Tests pass a fake. */
export interface TwilioRest {
  createCall(p: CreateCallParams): Promise<{ sid: string }>;
  updateCall(sid: string, u: { status: "completed" | "canceled" }): Promise<void>;
}

export function twilioRest(accountSid: string, authToken: string): TwilioRest {
  const client = twilio(accountSid, authToken);
  return {
    async createCall(p) {
      const c = await client.calls.create(p);
      return { sid: c.sid };
    },
    async updateCall(sid, u) {
      await client.calls(sid).update(u);
    },
  };
}

/** Twilio's error message can quote the phone number: only its numeric code ever leaves the dialer. */
function errorCode(err: unknown): number | null {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : null;
}

/**
 * Real calls through Twilio, adapted from Covered's dialer: async AMD (`DetectMessageEnd`, so a machine verdict comes after the
 * greeting's beep), a 25 s ring, a 600 s time limit, and status plus AMD callbacks to `/twilio/status` and `/twilio/amd` with the
 * call id in the query (signed by Twilio, URL included). The caller ID is the project's own number.
 */
export class TwilioDialer implements Dialer {
  /** `rigSip`: the rig's SIP route (RIG_SIP_URI); a call to its number dials the SIP address instead. */
  constructor(private readonly o: { rest: TwilioRest; from: string; baseUrl: string; log: MiniLog; rigSip?: RigSipRoute | null }) {}

  async dial(r: DialRequest): Promise<DialResult> {
    const q = `callId=${encodeURIComponent(r.callId)}`;
    const base = this.o.baseUrl;
    // The rig over SIP: the same call (TwiML, callbacks, AMD, limits) to the rig's SIP address, never a +1 number. AMD stays on,
    // so the product's input is held until the verdict exactly as on a phone line (the rig's "A lô?" releases it at once).
    const sip = this.o.rigSip && r.to === this.o.rigSip.number ? this.o.rigSip : null;
    const auth = sip?.username && sip.password ? { sipAuthUsername: sip.username, sipAuthPassword: sip.password } : {};
    if (sip) this.o.log.info({ callId: r.callId, kind: r.kind }, "dialing the rig over SIP");
    try {
      const { sid } = await this.o.rest.createCall({
        ...auth,
        to: sip ? sip.uri : r.to, from: this.o.from, url: `${base}/twiml/outbound?${q}`, method: "POST",
        timeout: RING_TIMEOUT_SEC, timeLimit: TIME_LIMIT_SEC,
        statusCallback: `${base}/twilio/status?${q}`, statusCallbackMethod: "POST",
        statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
        machineDetection: "DetectMessageEnd", machineDetectionTimeout: AMD_TIMEOUT_SEC, asyncAmd: "true",
        asyncAmdStatusCallback: `${base}/twilio/amd?${q}`, asyncAmdStatusCallbackMethod: "POST",
      });
      return { ok: true, callSid: sid };
    } catch (err) {
      const code = errorCode(err);
      this.o.log.warn({ callId: r.callId, kind: r.kind, code }, "twilio call create failed");
      return { ok: false, error: code === null ? "twilio_error" : `twilio_${code}` };
    }
  }

  /** Ends a live call (an answering machine). An error usually means it already ended; only the code is logged. */
  async hangup(callSid: string): Promise<void> {
    try {
      await this.o.rest.updateCall(callSid, { status: "completed" });
    } catch (err) {
      this.o.log.warn({ code: errorCode(err) }, "twilio call hangup failed");
    }
  }
}

/** No network: records what would be dialed and hung up. `result` scripts the dial outcome (default: a fake CallSid). */
export class FakeDialer implements Dialer {
  readonly dialed: DialRequest[] = [];
  readonly hungUp: string[] = [];
  private n = 0;

  constructor(private readonly o: { result?: (r: DialRequest) => DialResult } = {}) {}

  async dial(r: DialRequest): Promise<DialResult> {
    this.dialed.push({ ...r });
    return this.o.result?.(r) ?? { ok: true, callSid: `FAKE${String(++this.n).padStart(6, "0")}` };
  }

  async hangup(callSid: string): Promise<void> {
    this.hungUp.push(callSid);
  }
}
