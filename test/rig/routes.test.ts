import type { FastifyInstance } from "fastify";
import type WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { voiceFor } from "../../src/characters/voices.js";
import type { Config } from "../../src/config.js";
import { loadConfig } from "../../src/config.js";
import type { FakeStep } from "../../src/llm/fake.js";
import { EmptySigns } from "../../src/report/signs.js";
import type { RigRecorder } from "../../src/rig/recording.js";
import { rigVoice } from "../../src/rig/routes.js";
import { buildServer } from "../../src/server.js";
import { BASE, logSpy, OWNER_SECRET, setup, sign, signedConfig, testConfig } from "../calls/support.js";
import { SpyLlm } from "../support/spy-llm.js";

const RIG = "+12015550150";
const PRODUCT = "+15005550006"; // testConfig's TWILIO_PHONE_NUMBER
const ACCESS_CODE = "family-access-code-2026";

let apps: FastifyInstance[] = [];
let sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets = [];
  for (const a of apps) await a.close();
  apps = [];
});

class FakeRecorder implements RigRecorder {
  readonly started: string[] = [];
  async start(callSid: string): Promise<string> {
    this.started.push(callSid);
    return "RE0123456789abcdef0123456789abcdef";
  }
}

async function server(o: { config?: Config; steps?: FakeStep[] } = {}) {
  const config = o.config ?? testConfig({ RIG_PARENT_NUMBER: RIG, ACCESS_CODE });
  const t = setup({ config });
  const rigLlm = new SpyLlm(o.steps ?? []);
  const recorder = new FakeRecorder();
  const rigLog = logSpy();
  const app = buildServer({
    config, calls: t.stack, api: { signs: new EmptySigns(), clock: t.clock, log: t.log },
    rig: { llm: rigLlm, log: rigLog, recorder, timing: { msPerChar: 1, maxEndDelayMs: 10 } },
  });
  await app.ready();
  apps.push(app);
  const form = (url: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url, payload: new URLSearchParams(body).toString(), headers: { "content-type": "application/x-www-form-urlencoded", ...headers } });
  const owner = (method: "GET" | "POST", url: string, payload?: object, secret: string | null = OWNER_SECRET) =>
    app.inject({ method, url, ...(payload ? { payload } : {}), headers: secret === null ? {} : { "x-owner-secret": secret } });
  const ws = async () => {
    const sent: Record<string, unknown>[] = [];
    const socket = await app.injectWS("/rig/relay", {});
    sockets.push(socket);
    socket.on("message", (d) => sent.push(JSON.parse(String(d)) as Record<string, unknown>));
    return { socket, sent, frame: (x: unknown) => socket.send(JSON.stringify(x)) };
  };
  return { ...t, app, form, owner, ws, rigLlm, recorder, rigLog };
}

const call = (over: Record<string, string> = {}) => ({ CallSid: "CA_rig_1", From: PRODUCT, To: RIG, ...over });
const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const rigSetup = (over: Record<string, string> = {}) => ({
  type: "setup", sessionId: "VX_rig", callSid: "CA_rig_1", to: RIG, customParameters: { rig: "parent", persona: "trusting_complies", lang: "vi", consent: "auto", ...over },
});

describe("config", () => {
  it("RIG_PARENT_NUMBER is optional, E.164, never the product's own number; RIG_RECORD defaults to off", () => {
    expect(loadConfig({}).RIG_PARENT_NUMBER).toBeUndefined();
    expect(loadConfig({}).RIG_RECORD).toBe(false);
    expect(loadConfig({ RIG_RECORD: "true" }).RIG_RECORD).toBe(true);
    expect(() => loadConfig({ RIG_PARENT_NUMBER: "2015550150" })).toThrow(/E\.164/);
    expect(() => loadConfig({ RIG_PARENT_NUMBER: PRODUCT, TWILIO_PHONE_NUMBER: PRODUCT })).toThrow(/never TWILIO_PHONE_NUMBER/);
  });
});

describe("POST /rig/parent/twiml", () => {
  it("answers our own call with ConversationRelay: the parent's greeting, an older Google voice, Google speech recognition", async () => {
    const t = await server({ config: signedConfig({ RIG_PARENT_NUMBER: RIG }) });
    const url = `${BASE}/rig/parent/twiml`;
    const res = await t.form("/rig/parent/twiml", call(), { "x-twilio-signature": sign(url, call()) });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/xml");
    const xml = res.body;
    expect(xml).toContain('url="wss://drill.example/rig/relay"');
    expect(xml).toContain('welcomeGreeting="A lô?"');
    expect(xml).toContain('language="vi-VN"');
    expect(xml).toContain('ttsProvider="Google"');
    expect(xml).toContain('voice="vi-VN-Chirp3-HD-Leda"');
    expect(xml).toContain('transcriptionProvider="Google"');
    expect(xml).toContain('partialPrompts="true"');
    expect(xml).toContain(`<Connect action="${BASE}/rig/parent/ended">`);
    expect(xml).toContain('<Parameter name="rig" value="parent"/>');
    expect(xml).toContain('<Parameter name="persona" value="trusting_complies"/>');
    expect(xml).toContain('<Parameter name="lang" value="vi"/>');
  });

  it("a request without a valid Twilio signature is 403", async () => {
    const t = await server({ config: signedConfig({ RIG_PARENT_NUMBER: RIG }) });
    expect((await t.form("/rig/parent/twiml", call())).statusCode).toBe(403);
    expect((await t.form("/rig/parent/twiml", call(), { "x-twilio-signature": sign(`${BASE}/rig/parent/twiml`, call({ To: "+15550000000" })) })).statusCode).toBe(403);
    expect((await t.form("/rig/parent/ended", {})).statusCode).toBe(403);
  });

  it("a call to another number, or from anyone but the product's number, is rejected unanswered", async () => {
    const t = await server({ config: signedConfig({ RIG_PARENT_NUMBER: RIG }) });
    const url = `${BASE}/rig/parent/twiml`;
    for (const body of [call({ To: "+15404260445" }), call({ From: "+84912345678" }), call({ From: "" })]) {
      const res = await t.form("/rig/parent/twiml", body, { "x-twilio-signature": sign(url, body) });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain("<Reject/>");
      expect(res.body).not.toContain("ConversationRelay");
    }
    // the numbers never reach a log line in full
    expect(JSON.stringify(t.rigLog.lines)).not.toMatch(/912345678/);
  });

  it("the rig's voices differ from the product's scammer, coach and consent voices", () => {
    for (const lang of ["vi", "en"] as const) {
      const product = (["scammer", "coach", "consent"] as const).map((r) => voiceFor(r, lang, {}).voice);
      expect(product).not.toContain(rigVoice(lang).voice);
    }
    expect(rigVoice("en")).toMatchObject({ language: "en-US", voice: "en-US-Chirp3-HD-Leda", transcriptionProvider: "Google", partialPrompts: true });
  });

  it("no RIG_PARENT_NUMBER: no rig routes at all", async () => {
    const t = await server({ config: testConfig() });
    expect((await t.form("/rig/parent/twiml", call())).statusCode).toBe(404);
    expect((await t.owner("POST", "/rig/parent/next", { persona: "panics" })).statusCode).toBe(404);
    expect((await t.owner("POST", "/rig/parent/enroll", { parentPhone: RIG })).statusCode).toBe(404);
  });
});

describe("owner: /rig/parent/next", () => {
  it("is refused without the owner secret, or with a wrong one; off without OWNER_SECRET", async () => {
    const t = await server();
    expect((await t.owner("POST", "/rig/parent/next", { persona: "panics" }, null)).statusCode).toBe(401);
    expect((await t.owner("POST", "/rig/parent/next", { persona: "panics" }, "wrong-secret-wrong-secret-0")).statusCode).toBe(401);
    expect((await t.owner("GET", "/rig/parent/next", undefined, null)).statusCode).toBe(401);
    const off = await server({ config: loadConfig({ TELEPHONY: "fake", PUBLIC_BASE_URL: BASE, TWILIO_PHONE_NUMBER: PRODUCT, RIG_PARENT_NUMBER: RIG }) });
    expect((await off.owner("POST", "/rig/parent/next", { persona: "panics" })).statusCode).toBe(404);
  });

  it("sets the persona and language for the next calls; defaults to trusting_complies in Vietnamese", async () => {
    const t = await server();
    expect((await t.owner("GET", "/rig/parent/next")).json()).toEqual({ persona: "trusting_complies", lang: "vi", consent: "auto" });
    const set = await t.owner("POST", "/rig/parent/next", { persona: "suspicious_refuses", lang: "en" });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toEqual({ persona: "suspicious_refuses", lang: "en", consent: "auto" });
    const xml = (await t.form("/rig/parent/twiml", call())).body;
    expect(xml).toContain('welcomeGreeting="Hello?"');
    expect(xml).toContain('voice="en-US-Chirp3-HD-Leda"');
    expect(xml).toContain('<Parameter name="persona" value="suspicious_refuses"/>');
    // the setting stays for later calls too
    expect((await t.form("/rig/parent/twiml", call())).body).toContain('<Parameter name="persona" value="suspicious_refuses"/>');
  });

  it("an unknown persona or field is 400", async () => {
    const t = await server();
    expect((await t.owner("POST", "/rig/parent/next", { persona: "a_real_person" })).statusCode).toBe(400);
    expect((await t.owner("POST", "/rig/parent/next", { lang: "fr" })).statusCode).toBe(400);
    expect((await t.owner("POST", "/rig/parent/next", { phone: RIG })).statusCode).toBe(400);
  });
});

describe("owner: /rig/parent/enroll", () => {
  const body = (over: Record<string, unknown> = {}) => ({
    parentFirstName: "Lan", childFirstName: "Dương", relationship: "son", parentPhone: RIG, region: "VN", lang: "vi",
    windows: ["morning", "afternoon", "evening"], ...over,
  });

  it("signs the rig's US number up as a parent in Vietnam: Vietnamese, Hanoi time, consent call first", async () => {
    const t = await server();
    const r = await t.owner("POST", "/rig/parent/enroll", body());
    expect(r.statusCode).toBe(201);
    const { enrollmentId, familyUrl } = r.json() as { enrollmentId: string; familyUrl: string };
    expect(familyUrl).toMatch(new RegExp(`^${BASE}/family/`));
    const e = t.repo.enrollmentById(enrollmentId)!;
    expect(e).toMatchObject({ phoneE164: RIG, lang: "vi", region: "VN", tz: "Asia/Ho_Chi_Minh", status: "awaiting_consent" });
    const calls = t.repo.callsFor(enrollmentId);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: "consent" });
    // the drill path still needs the consent first
    expect(await t.stack.scheduler.drillNow(enrollmentId)).toEqual({ ok: false, reason: "no_consent" });
    // the public sign-up still refuses the same number for region VN (the bypass is only here)
    const pub = await t.app.inject({ method: "POST", url: "/api/enroll", payload: { ...body(), accessCode: ACCESS_CODE } });
    expect(pub.statusCode).toBe(400);
    expect(pub.json().error).toBe("country");
    expect(JSON.stringify(t.rigLog.lines) + JSON.stringify(t.log.lines)).not.toMatch(/2015550150/);
  });

  it("any other number is refused, real people's numbers included, and nothing is created", async () => {
    const t = await server();
    for (const phone of ["+84912345678", "0912 345 678", "+12015550123", "+12015550151", `${RIG}0`, PRODUCT, " +1 201 555 0150"]) {
      const r = await t.owner("POST", "/rig/parent/enroll", body({ parentPhone: phone }));
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toBe("not_rig_number");
    }
    expect((await t.owner("POST", "/rig/parent/enroll", body({ parentPhone: undefined }))).statusCode).toBe(403);
    expect(t.repo.countSignupsSince("2000-01-01T00:00:00.000Z")).toBe(0);
  });

  it("is refused without the owner secret", async () => {
    const t = await server();
    expect((await t.owner("POST", "/rig/parent/enroll", body(), null)).statusCode).toBe(401);
    expect((await t.owner("POST", "/rig/parent/enroll", body(), "wrong-secret-wrong-secret-0")).statusCode).toBe(401);
    expect(t.repo.countSignupsSince("2000-01-01T00:00:00.000Z")).toBe(0);
  });

  it("the other sign-up rules stay: fields, region language, one live enrollment per number", async () => {
    const t = await server();
    expect((await t.owner("POST", "/rig/parent/enroll", body({ lang: "en" }))).statusCode).toBe(400);
    expect((await t.owner("POST", "/rig/parent/enroll", body({ parentFirstName: "the IRS about your taxes" }))).statusCode).toBe(400);
    expect((await t.owner("POST", "/rig/parent/enroll", body())).statusCode).toBe(201);
    const again = await t.owner("POST", "/rig/parent/enroll", body());
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("already_enrolled");
  });
});

describe("the rig's relay socket", () => {
  it("answers each settled prompt with the parent model's line; hang_up says it and ends the call", async () => {
    const t = await server({
      steps: [
        { text: ["Dạ, ai đấy ạ?"] },
        { text: ["Không, tôi không chuyển gì hết."], toolCalls: [{ id: "h1", name: "hang_up", input: { reason: "refused" } }] },
      ],
    });
    const s = await t.ws();
    s.frame(rigSetup());
    await new Promise((r) => setTimeout(r, 20));
    s.frame({ type: "prompt", voicePrompt: "Alô, tôi gọi từ ngân hàng.", last: true });
    await until(() => s.sent.length >= 1);
    expect(s.sent[0]).toEqual({ type: "text", token: "Dạ, ai đấy ạ?", last: true });
    s.frame({ type: "prompt", voicePrompt: "Bác chuyển tiền ngay cho tôi.", last: true });
    await until(() => s.sent.some((m) => m.type === "end"));
    expect(s.sent[1]).toEqual({ type: "text", token: "Không, tôi không chuyển gì hết.", last: true });
    expect(s.sent[2]).toMatchObject({ type: "end" });
    expect(t.rigLlm.toolNames[0]).toEqual(["hang_up"]);
  });

  it("with real telephony the upgrade needs Twilio's signature for the rig's path", async () => {
    const t = await server({ config: signedConfig({ RIG_PARENT_NUMBER: RIG }) });
    await expect(t.app.injectWS("/rig/relay", {})).rejects.toThrow(/403/);
    await expect(t.app.injectWS("/rig/relay", { headers: { "x-twilio-signature": sign("wss://drill.example/relay", {}) } })).rejects.toThrow(/403/);
    const good = await t.app.injectWS("/rig/relay", { headers: { "x-twilio-signature": sign("wss://drill.example/rig/relay", {}) } });
    sockets.push(good);
  });

  it("a session that is not the rig's is closed with no engine", async () => {
    const t = await server();
    const s = await t.ws();
    let closed = false;
    s.socket.on("close", () => { closed = true; });
    s.frame({ ...rigSetup(), customParameters: { callId: "someone-else" } });
    await until(() => closed);
    expect(t.rigLlm.requests).toHaveLength(0);
  });

  it("RIG_RECORD on: the rig records its own call leg once the call is connected; only the recording SID is logged", async () => {
    const t = await server({ config: testConfig({ RIG_PARENT_NUMBER: RIG, RIG_RECORD: "true" }) });
    const s = await t.ws();
    s.frame(rigSetup());
    await until(() => t.recorder.started.length === 1);
    expect(t.recorder.started).toEqual(["CA_rig_1"]);
    await until(() => t.rigLog.lines.some((l) => l.m === "rig recording started"));
    expect(t.rigLog.lines.find((l) => l.m === "rig recording started")!.o).toEqual({ recordingSid: "RE0123456789abcdef0123456789abcdef" });
  });

  it("RIG_RECORD off (the default): nothing is recorded", async () => {
    const t = await server();
    const s = await t.ws();
    s.frame(rigSetup());
    await new Promise((r) => setTimeout(r, 20));
    s.frame({ type: "prompt", voicePrompt: "Alô.", last: true });
    await until(() => s.sent.length >= 1);
    expect(t.recorder.started).toEqual([]);
  });
});
