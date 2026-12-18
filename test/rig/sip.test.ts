import type { FastifyInstance } from "fastify";
import type WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { TwilioDialer, type CreateCallParams, type TwilioRest } from "../../src/calls/dialer.js";
import { loadConfig, type Config } from "../../src/config.js";
import { EmptySigns } from "../../src/report/signs.js";
import { callerIsNumber, rigSipRoute, sameSipAddress, sipParts } from "../../src/rig/sip.js";
import { buildServer } from "../../src/server.js";
import { BASE, logSpy, setup, sign, signedConfig } from "../calls/support.js";
import { SpyLlm } from "../support/spy-llm.js";

const RIG = "+12015550150";
const PRODUCT = "+15005550006"; // testConfig's TWILIO_PHONE_NUMBER
const SIP = "sip:parent@scamdrill-rig.sip.twilio.com";

let apps: FastifyInstance[] = [];
let sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets = [];
  for (const a of apps) await a.close();
  apps = [];
});

describe("SIP addresses", () => {
  it("reads user and host, ignoring brackets, port, parameters and the host's case", () => {
    expect(sipParts(SIP)).toEqual({ user: "parent", host: "scamdrill-rig.sip.twilio.com" });
    expect(sipParts("<sip:parent@ScamDrill-Rig.sip.twilio.com:5060;transport=tls>")).toEqual({ user: "parent", host: "scamdrill-rig.sip.twilio.com" });
    expect(sipParts("sip:%2B15005550006@54.172.60.0")).toEqual({ user: "+15005550006", host: "54.172.60.0" });
    expect(sipParts("+12015550150")).toBeNull();
    expect(sipParts("sip:nohost")).toBeNull();
  });

  it("the same endpoint means the same user and host", () => {
    expect(sameSipAddress(`${SIP};transport=udp`, SIP)).toBe(true);
    expect(sameSipAddress("sip:someoneelse@scamdrill-rig.sip.twilio.com", SIP)).toBe(false);
    expect(sameSipAddress("sip:parent@other.sip.twilio.com", SIP)).toBe(false);
    expect(sameSipAddress(RIG, SIP)).toBe(false);
  });

  it("the caller is the product's number as a number, or as a SIP user with or without the plus", () => {
    expect(callerIsNumber(PRODUCT, PRODUCT)).toBe(true);
    expect(callerIsNumber(`sip:${PRODUCT}@54.172.60.0`, PRODUCT)).toBe(true);
    expect(callerIsNumber("sip:15005550006@54.172.60.0;user=phone", PRODUCT)).toBe(true);
    expect(callerIsNumber("sip:+84912345678@54.172.60.0", PRODUCT)).toBe(false);
    expect(callerIsNumber("", PRODUCT)).toBe(false);
    expect(callerIsNumber(PRODUCT, "")).toBe(false);
  });
});

describe("config", () => {
  it("RIG_SIP_URI is optional, a SIP address, and needs RIG_PARENT_NUMBER; credentials come in pairs", () => {
    expect(loadConfig({}).RIG_SIP_URI).toBeUndefined();
    expect(loadConfig({ RIG_PARENT_NUMBER: RIG, RIG_SIP_URI: SIP }).RIG_SIP_URI).toBe(SIP);
    expect(() => loadConfig({ RIG_PARENT_NUMBER: RIG, RIG_SIP_URI: "+12015550150" })).toThrow(/SIP address/);
    expect(() => loadConfig({ RIG_SIP_URI: SIP })).toThrow(/needs RIG_PARENT_NUMBER/);
    expect(() => loadConfig({ RIG_PARENT_NUMBER: RIG, RIG_SIP_URI: SIP, RIG_SIP_USERNAME: "rig" })).toThrow(/both or neither/);
    expect(() => loadConfig({ RIG_PARENT_NUMBER: RIG, RIG_SIP_USERNAME: "rig", RIG_SIP_PASSWORD: "Secret-pass-123" })).toThrow(/need RIG_SIP_URI/);
    const c = loadConfig({ RIG_PARENT_NUMBER: RIG, RIG_SIP_URI: SIP, RIG_SIP_USERNAME: "rig", RIG_SIP_PASSWORD: "Secret-pass-123" });
    expect(rigSipRoute(c)).toEqual({ number: RIG, uri: SIP, username: "rig", password: "Secret-pass-123" });
    expect(rigSipRoute(loadConfig({ RIG_PARENT_NUMBER: RIG }))).toBeNull();
  });
});

describe("the dialer", () => {
  function rest() {
    const created: CreateCallParams[] = [];
    const r: TwilioRest = {
      async createCall(p) {
        created.push(p);
        return { sid: "CA123" };
      },
      async updateCall() {},
    };
    return { r, created };
  }

  it("dials the rig's SIP address for the rig's number, with its credentials; nothing else about the call changes", async () => {
    const { r, created } = rest();
    const log = logSpy();
    const d = new TwilioDialer({ rest: r, from: PRODUCT, baseUrl: BASE, log, rigSip: { number: RIG, uri: SIP, username: "rig", password: "Secret-pass-123" } });
    await d.dial({ callId: "c-1", to: RIG, kind: "drill" });
    await d.dial({ callId: "c-2", to: "+84901234567", kind: "drill" });
    const [sip, phone] = created;
    expect(sip).toMatchObject({ to: SIP, from: PRODUCT, sipAuthUsername: "rig", sipAuthPassword: "Secret-pass-123" });
    expect(phone).toMatchObject({ to: "+84901234567" });
    expect(phone).not.toHaveProperty("sipAuthUsername");
    const { to: _a, sipAuthUsername: _b, sipAuthPassword: _c, ...sipRest } = sip!;
    const { to: _d, ...phoneRest } = phone!;
    expect(sipRest).toEqual({ ...phoneRest, url: `${BASE}/twiml/outbound?callId=c-1`, statusCallback: `${BASE}/twilio/status?callId=c-1`, asyncAmdStatusCallback: `${BASE}/twilio/amd?callId=c-1` });
    expect(sip).toMatchObject({ machineDetection: "DetectMessageEnd", asyncAmd: "true", timeLimit: 600 });
    expect(JSON.stringify(log.lines)).not.toContain("Secret-pass");
  });

  it("without credentials the SIP call carries none; without a route the rig's number is dialed as before", async () => {
    const a = rest();
    await new TwilioDialer({ rest: a.r, from: PRODUCT, baseUrl: BASE, log: logSpy(), rigSip: { number: RIG, uri: SIP } }).dial({ callId: "c", to: RIG, kind: "consent" });
    expect(a.created[0]).toMatchObject({ to: SIP });
    expect(a.created[0]).not.toHaveProperty("sipAuthUsername");
    const b = rest();
    await new TwilioDialer({ rest: b.r, from: PRODUCT, baseUrl: BASE, log: logSpy() }).dial({ callId: "c", to: RIG, kind: "consent" });
    expect(b.created[0]).toMatchObject({ to: RIG });
  });
});

describe("the rig answers the SIP leg", () => {
  async function server(config: Config) {
    const t = setup({ config });
    const rigLlm = new SpyLlm([{ text: ["Dạ, ai đấy ạ?"] }]);
    const app = buildServer({
      config, calls: t.stack, api: { signs: new EmptySigns(), clock: t.clock, log: t.log },
      rig: { llm: rigLlm, log: logSpy(), timing: { msPerChar: 1, maxEndDelayMs: 10 } },
    });
    await app.ready();
    apps.push(app);
    const post = (body: Record<string, string>) =>
      app.inject({
        method: "POST", url: "/rig/parent/twiml", payload: new URLSearchParams(body).toString(),
        headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sign(`${BASE}/rig/parent/twiml`, body) },
      });
    return { app, post, rigLlm };
  }
  const sipCall = (over: Record<string, string> = {}) => ({
    CallSid: "CA_sip_1", To: `${SIP};transport=udp`, From: `sip:${PRODUCT}@54.172.60.0`, SipDomain: "scamdrill-rig.sip.twilio.com", ...over,
  });

  it("a signed SIP call from the product's number to the rig's SIP address gets the AI parent", async () => {
    const t = await server(signedConfig({ RIG_PARENT_NUMBER: RIG, RIG_SIP_URI: SIP }));
    for (const body of [sipCall(), sipCall({ From: PRODUCT })]) {
      const res = await t.post(body);
      expect(res.body).toContain("ConversationRelay");
      expect(res.body).toContain('<Parameter name="rig" value="parent"/>');
    }
    // the rig's relay session accepts the SIP address as its destination
    const socket = await t.app.injectWS("/rig/relay", { headers: { "x-twilio-signature": sign("wss://drill.example/rig/relay", {}) } });
    sockets.push(socket);
    const sent: Record<string, unknown>[] = [];
    socket.on("message", (d) => sent.push(JSON.parse(String(d)) as Record<string, unknown>));
    socket.send(JSON.stringify({ type: "setup", sessionId: "VX", callSid: "CA_sip_1", to: SIP, customParameters: { rig: "parent", persona: "trusting_complies", lang: "vi", consent: "auto" } }));
    await new Promise((r) => setTimeout(r, 20));
    socket.send(JSON.stringify({ type: "prompt", voicePrompt: "Alô, tôi gọi từ ngân hàng.", last: true }));
    const end = Date.now() + 2000;
    while (sent.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    expect(sent[0]).toEqual({ type: "text", token: "Dạ, ai đấy ạ?", last: true });
  });

  it("refuses another SIP address, another caller, an unsigned request, and SIP at all without RIG_SIP_URI", async () => {
    const t = await server(signedConfig({ RIG_PARENT_NUMBER: RIG, RIG_SIP_URI: SIP }));
    for (const body of [
      sipCall({ To: "sip:parent@other.sip.twilio.com" }), sipCall({ To: "sip:admin@scamdrill-rig.sip.twilio.com" }),
      sipCall({ From: "sip:+84912345678@54.172.60.0" }), sipCall({ From: "sip:anonymous@anonymous.invalid" }),
    ]) {
      expect((await t.post(body)).body).toContain("<Reject/>");
    }
    const unsigned = await t.app.inject({ method: "POST", url: "/rig/parent/twiml", payload: new URLSearchParams(sipCall()).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(unsigned.statusCode).toBe(403);
    const off = await server(signedConfig({ RIG_PARENT_NUMBER: RIG }));
    expect((await off.post(sipCall())).body).toContain("<Reject/>");
  });
});
