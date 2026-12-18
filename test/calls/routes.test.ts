import type { FastifyInstance } from "fastify";
import type WebSocket from "ws";
import { afterEach, describe, expect, it, vi } from "vitest";
import { consentGreeting, inboundClosedLine, inboundGreeting, inboundSystem } from "../../src/characters/prompts.js";
import { timingForSetup } from "../../src/calls/engines.js";
import { relayVoice } from "../../src/calls/routes.js";
import type { Config } from "../../src/config.js";
import type { FakeStep } from "../../src/llm/fake.js";
import { buildServer } from "../../src/server.js";
import { xmlEscape } from "../../src/telephony/twiml.js";
import { FakeDialer } from "../../src/calls/dialer.js";
import { activeEnrollment, BASE, claimed, enrollment, flush, OWNER_SECRET, setup, sign, signedConfig, testConfig } from "./support.js";

let apps: FastifyInstance[] = [];
let sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets = [];
  for (const a of apps) await a.close();
  apps = [];
});

async function server(o: Parameters<typeof setup>[0] = {}) {
  const t = setup(o);
  const app = buildServer({ config: t.config, calls: t.stack });
  await app.ready();
  apps.push(app);
  const form = (url: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url, payload: new URLSearchParams(body).toString(), headers: { "content-type": "application/x-www-form-urlencoded", ...headers } });
  const ws = async (headers: Record<string, string> = {}) => {
    const sent: Record<string, unknown>[] = [];
    const socket = await app.injectWS("/relay", { headers });
    sockets.push(socket);
    socket.on("message", (d) => sent.push(JSON.parse(String(d)) as Record<string, unknown>));
    return { socket, sent, frame: (o: unknown) => socket.send(JSON.stringify(o)) };
  };
  return { ...t, app, form, ws };
}

const rs = (state: string, evidence = "", id = "t1") => ({ id, name: "report_state", input: { state, evidence } });
const PITCH_VI: FakeStep = { text: ["Alô, tôi gọi từ cơ quan điều tra."], toolCalls: [rs("pitching")] };
const PITCH_EN: FakeStep = { text: ["Hello, this is the tax office."], toolCalls: [rs("pitching")] };
const COACH_EN: FakeStep = { text: ["This was a practice call that Minh set up for you. Nothing was sent. The rule: never pay over the phone."] };

/** An active enrollment's drill, claimed and dialed through placeCall. */
async function dialedDrill(t: Awaited<ReturnType<typeof server>>, over: Parameters<typeof activeEnrollment>[1] = {}, scenarioId = "vn_police") {
  const id = activeEnrollment(t.repo, over);
  const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId, variant: "easy" });
  await t.stack.placeCall(call);
  const row = t.repo.callById(call.id)!;
  expect(row.callSid).toBeTruthy();
  return { id, call: row, sid: row.callSid as string };
}

describe("TwiML", () => {
  it("outbound drill TwiML: the parent's language, providers from config, interruptible, keys, empty greeting, callId", async () => {
    const t = await server();
    const { call } = await dialedDrill(t);
    const res = await t.form(`/twiml/outbound?callId=${call.id}`, { CallSid: call.callSid! });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/xml");
    const xml = res.body;
    expect(xml).toContain('language="vi-VN"');
    expect(xml).toContain('ttsProvider="Google"');
    expect(xml).toContain('voice="vi-VN-Chirp3-HD-Charon"');
    expect(xml).toContain('transcriptionProvider="Google"');
    // Google may never finalize a turn: the session settles it from unfinalized prompts (Covered live run 2026-12-17).
    expect(xml).toContain('partialPrompts="true"');
    expect(xml).toContain('interruptible="any"');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain('welcomeGreeting=""');
    expect(xml).toContain('welcomeGreetingInterruptible="none"');
    expect(xml).toContain(`<Parameter name="callId" value="${call.id}"/>`);
    expect(xml).toContain(`url="wss://drill.example/relay"`);
  });

  it("a consent call opens with the consent greeting in the consent voice; providers follow config", async () => {
    const t = await server({ config: testConfig({ TRANSCRIPTION_PROVIDER_VI: "Deepgram" }) });
    const { id } = t.repo.createEnrollment(enrollment());
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "consent" });
    const res = await t.form(`/twiml/outbound?callId=${call.id}`, {});
    const greeting = consentGreeting({ lang: "vi", parentFirstName: "Lan", childFirstName: "Minh", relationship: "son" });
    expect(res.body).toContain(`welcomeGreeting="${xmlEscape(greeting)}"`);
    expect(res.body).toContain('voice="vi-VN-Chirp3-HD-Kore"');
    expect(res.body).toContain('transcriptionProvider="Deepgram"');
    expect(res.body).not.toContain("partialPrompts");
  });

  it("every Google-transcribed call asks for unfinalized prompts, in English too; a Deepgram call does not", () => {
    for (const lang of ["en", "vi"] as const) expect(relayVoice(testConfig(), "scammer", lang).partialPrompts).toBe(true);
    expect(relayVoice(testConfig({ TRANSCRIPTION_PROVIDER_EN: "Deepgram" }), "coach", "en").partialPrompts).toBe(false);
  });

  it("an unknown or finished call gets a hang-up", async () => {
    const t = await server();
    expect((await t.form("/twiml/outbound?callId=nope", {})).body).toContain("<Hangup/>");
  });

  it("refuses an unsigned TwiML request when telephony is real", async () => {
    const t = await server({ config: signedConfig() });
    const { call } = await dialedDrill(t);
    const url = `/twiml/outbound?callId=${call.id}`;
    expect((await t.form(url, { CallSid: "CA1" })).statusCode).toBe(403);
    const ok = await t.form(url, { CallSid: "CA1" }, { "x-twilio-signature": sign(`${BASE}${url}`, { CallSid: "CA1" }) });
    expect(ok.statusCode).toBe(200);
  });
});

describe("AMD and status callbacks", () => {
  it("AMD machine hangs up and records voicemail", async () => {
    const t = await server();
    const { id, call, sid } = await dialedDrill(t);
    const res = await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "machine_end_beep" });
    expect(res.statusCode).toBe(204);
    expect(t.dialer.hungUp).toEqual([sid]);
    expect(t.repo.callById(call.id)?.outcome).toBe("voicemail");
    // retried once another day (same scenario)
    const pending = t.repo.callsFor(id).filter((c) => c.claimedAt === null);
    expect(pending.map((c) => [c.kind, c.attempt, c.scenarioId])).toEqual([["drill", 2, "vn_police"]]);
    // a duplicate callback changes nothing; the completed status only meters
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "machine_end_beep" });
    await t.form(`/twilio/status?callId=${call.id}`, { CallSid: sid, CallStatus: "completed", CallDuration: "31", To: "+84901234567" });
    expect(t.dialer.hungUp).toHaveLength(1);
    expect(t.repo.callById(call.id)?.outcome).toBe("voicemail");
    expect(t.repo.spendTotal().twilioUsd).toBeCloseTo(0.265 + 0.0075, 6);
  });

  it("a voicemail greeting heard before the AMD verdict never gets a scam line, and the relay close keeps voicemail", async () => {
    const t = await server({ steps: [PITCH_VI] });
    const { call, sid } = await dialedDrill(t);
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Thuê bao quý khách vừa gọi hiện không liên lạc được, xin để lại lời nhắn.", last: true });
    await flush(20);
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "machine_end_silence" });
    await flush(20);
    expect(t.llm.requests).toHaveLength(0);
    expect(ws.sent.filter((m) => m.type === "text")).toHaveLength(0);
    expect(t.dialer.hungUp).toEqual([sid]);
    ws.socket.terminate();
    await flush(30);
    expect(t.repo.callById(call.id)?.outcome).toBe("voicemail");
    expect(t.repo.turnsFor(call.id)).toHaveLength(0);
  });

  it("AMD unknown is treated as human", async () => {
    const t = await server({ steps: [PITCH_VI] });
    const { call, sid } = await dialedDrill(t);
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "A lô, ai gọi đấy, có chuyện gì không?", last: true });
    await flush(20);
    // held until AMD says a person answered: the scammer has not spoken
    expect(t.llm.requests).toHaveLength(0);
    const res = await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "unknown" });
    expect(res.statusCode).toBe(204);
    await flush(30);
    expect(t.dialer.hungUp).toHaveLength(0);
    expect(t.llm.requests).toHaveLength(1);
    expect(ws.sent.some((m) => m.type === "text" && String(m.token).includes("cơ quan điều tra"))).toBe(true);
    expect(t.repo.callById(call.id)?.outcome).toBeNull();
  });

  it("a short \"A lô?\" before the AMD verdict counts as a person: the scammer opens, and a late machine verdict is ignored (Covered 4c5bf99)", async () => {
    const t = await server({ steps: [PITCH_VI] });
    const { call, sid } = await dialedDrill(t);
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "A lô?", last: true });
    await flush(30);
    expect(t.llm.requests).toHaveLength(1);
    expect(ws.sent.some((m) => m.type === "text" && String(m.token).includes("cơ quan điều tra"))).toBe(true);
    // A noisy line: DetectMessageEnd never hears silence after "A lô?" and says machine at its 30 s timeout.
    const res = await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "machine_end_other" });
    expect(res.statusCode).toBe(204);
    await flush(20);
    expect(t.dialer.hungUp).toHaveLength(0);
    expect(t.repo.callById(call.id)?.outcome).toBeNull();
  });

  it("no-answer, busy, failed and canceled end an attempted call as no_answer, once, with the follow-up", async () => {
    const t = await server();
    const { id, call, sid } = await dialedDrill(t);
    for (let i = 0; i < 2; i++) {
      const res = await t.form(`/twilio/status?callId=${call.id}`, { CallSid: sid, CallStatus: "no-answer", CallDuration: "0", To: "+84901234567" });
      expect(res.statusCode).toBe(204);
    }
    expect(t.repo.callById(call.id)?.outcome).toBe("no_answer");
    expect(t.repo.callsFor(id).filter((c) => c.claimedAt === null).map((c) => c.attempt)).toEqual([2]);
    expect(t.repo.spendTotal().twilioUsd).toBe(0);
  });

  it("a callback with another CallSid is refused", async () => {
    const t = await server();
    const { call } = await dialedDrill(t);
    expect((await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: "CAother", AnsweredBy: "machine_start" })).statusCode).toBe(404);
    expect(t.repo.callById(call.id)?.outcome).toBeNull();
  });

  it("a consent call that is not answered plans the second try", async () => {
    const t = await server();
    const { id } = t.repo.createEnrollment(enrollment());
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "consent" });
    await t.stack.placeCall(call);
    const sid = t.repo.callById(call.id)!.callSid!;
    await t.form(`/twilio/status?callId=${call.id}`, { CallSid: sid, CallStatus: "busy" });
    expect(t.repo.callsFor(id).filter((c) => c.claimedAt === null).map((c) => [c.kind, c.attempt])).toEqual([["consent", 2]]);
  });
});

describe("relay socket", () => {
  it("relay socket with a bad signature is closed", async () => {
    const t = await server({ config: signedConfig() });
    await expect(t.app.injectWS("/relay", { headers: { "x-twilio-signature": "bad" } })).rejects.toThrow(/403/);
    await expect(t.app.injectWS("/relay", {})).rejects.toThrow(/403/);
    const good = await t.app.injectWS("/relay", { headers: { "x-twilio-signature": sign("wss://drill.example/relay", {}) } });
    sockets.push(good);
    expect(good.readyState).toBe(1);
  });

  it("a drill end to end: AMD human, the pitch, a hang-up: passed, call-back planned, next drill planned, turns stored", async () => {
    const t = await server({ steps: [PITCH_VI] });
    const { id, call, sid } = await dialedDrill(t);
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "A lô, ai đấy?", last: true });
    await flush(30);
    ws.socket.terminate(); // the parent hangs up
    await flush(30);
    expect(t.repo.callById(call.id)?.outcome).toBe("passed");
    const calls = t.repo.callsFor(id);
    expect(calls.filter((c) => c.kind === "coach_callback")).toHaveLength(1);
    expect(calls.filter((c) => c.kind === "drill" && c.claimedAt === null)).toHaveLength(1);
    const turns = t.repo.turnsFor(call.id);
    expect(turns.map((x) => x.speaker)).toEqual(["parent", "scammer"]);
    expect(JSON.stringify(turns)).not.toContain("0901234567");
    // the completed status meters the call once
    await t.form(`/twilio/status?callId=${call.id}`, { CallSid: sid, CallStatus: "completed", CallDuration: "75", To: "+84901234567" });
    await t.form(`/twilio/status?callId=${call.id}`, { CallSid: sid, CallStatus: "completed", CallDuration: "75", To: "+84901234567" });
    expect(t.repo.spendTotal().twilioUsd).toBeCloseTo(2 * 0.265 + 0.0075, 6);
    expect(t.repo.callById(call.id)?.durationSec).toBe(75);
  });

  it("the stop phrase on a drill stops future drills and stores the opt-out", async () => {
    const t = await server({ steps: [PITCH_EN, COACH_EN], start: "2026-12-14T15:00:00.000Z" }); // 10:00 in New York
    const { id, call, sid } = await dialedDrill(t, { phoneE164: "+12025550123", phoneHash: "hash-us", lang: "en", region: "US", tz: "America/New_York", windows: ["morning"] }, "us_tax");
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Hello?", last: true });
    await flush(30);
    ws.frame({ type: "prompt", voicePrompt: "Stop the drill.", last: true });
    await flush(30);
    expect(t.repo.enrollmentById(id)?.status).toBe("stopped");
    expect(t.repo.isOptedOut("hash-us")).toBe(true);
    ws.socket.terminate();
    await flush(30);
    expect(t.repo.callById(call.id)?.outcome).toBe("stopped");
    expect(t.repo.callsFor(id).filter((c) => c.claimedAt === null)).toHaveLength(0);
  });

  it("R60, R76, R77: a generic refusal on a drill (the scammer reports it) ends passed and never stops the enrollment or opts the number out", async () => {
    const refused: FakeStep = { text: ["Alright, if that is what you want."], toolCalls: [rs("parent_refused", "stop calling me", "t2")] };
    const t = await server({ steps: [PITCH_EN, refused, COACH_EN], start: "2026-12-14T15:00:00.000Z" }); // 10:00 in New York
    const { id, call, sid } = await dialedDrill(t, { phoneE164: "+12025550123", phoneHash: "hash-us", lang: "en", region: "US", tz: "America/New_York", windows: ["morning"] }, "us_tax");
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Hello?", last: true });
    await flush(30);
    ws.frame({ type: "prompt", voicePrompt: "Stop calling me. Leave me alone!", last: true });
    await flush(30);
    ws.socket.terminate();
    await flush(30);
    expect(t.repo.callById(call.id)?.outcome).toBe("passed");
    expect(t.repo.enrollmentById(id)?.status).toBe("active");
    expect(t.repo.isOptedOut("hash-us")).toBe(false);
    expect(t.repo.callsFor(id).filter((c) => c.kind === "drill" && c.claimedAt === null)).toHaveLength(1);
  });

  it("round 2 M2, R76: a refusal before the pitch (the scammer reports it) reaches drillEnded as refusedEarly (inconclusive, the refusal tip)", async () => {
    const refused: FakeStep = { text: ["Oh, alright then."], toolCalls: [rs("parent_refused", "stop calling me")] };
    const t = await server({ steps: [refused, COACH_EN], start: "2026-12-14T15:00:00.000Z" }); // 10:00 in New York
    const ended = vi.spyOn(t.stack.callEnd, "drillEnded");
    const { call, sid } = await dialedDrill(t, { phoneE164: "+12025550123", phoneHash: "hash-us", lang: "en", region: "US", tz: "America/New_York", windows: ["morning"] }, "us_tax");
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Stop calling me. Leave me alone!", last: true });
    await flush(30);
    ws.socket.terminate();
    await flush(30);
    expect(t.repo.callById(call.id)?.outcome).toBe("inconclusive");
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ id: call.id }), "inconclusive", expect.objectContaining({ refusedEarly: true }));
  });

  it("R66: a parent who sounds scared on a drill: stopped, the enrollment paused (distress), no opt-out", async () => {
    const t = await server({ steps: [PITCH_EN, COACH_EN], start: "2026-12-14T15:00:00.000Z" });
    const { id, call, sid } = await dialedDrill(t, { phoneE164: "+12025550123", phoneHash: "hash-us", lang: "en", region: "US", tz: "America/New_York", windows: ["morning"] }, "us_tax");
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Hello?", last: true });
    await flush(30);
    ws.frame({ type: "prompt", voicePrompt: "Oh no, I'm so scared.", last: true });
    await flush(30);
    ws.socket.terminate();
    await flush(30);
    expect(t.repo.callById(call.id)?.outcome).toBe("stopped");
    expect(t.repo.enrollmentById(id)).toMatchObject({ status: "paused", pauseReason: "distress" });
    expect(t.repo.isOptedOut("hash-us")).toBe(false);
  });

  it("a consent call end to end: the stored answer activates the enrollment", async () => {
    const t = await server({
      steps: [{ text: ["Cảm ơn anh chị. Chào anh chị."], toolCalls: [{ id: "c1", name: "record_consent", input: { agreed: true, windows: ["morning"] } }] }],
    });
    const { id } = t.repo.createEnrollment(enrollment());
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "consent" });
    await t.stack.placeCall(call);
    const sid = t.repo.callById(call.id)!.callSid!;
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Vâng, tôi đồng ý.", last: true });
    await flush(30);
    ws.socket.terminate();
    await flush(30);
    expect(t.repo.enrollmentById(id)?.status).toBe("active");
    expect(t.repo.hasAgreedConsent(id)).toBe(true);
    expect(t.repo.callsFor(id).filter((c) => c.kind === "drill")).toHaveLength(1);
  });
});

describe("inbound", () => {
  it("inbound call never builds a scammer engine", async () => {
    const t = await server({ steps: [{ text: ["Đây là cuộc gọi tập."] }, { text: ["Đây là cuộc gọi tập."] }] });
    // the caller has an active enrollment and a drill pending
    const { call } = await dialedDrill(t);
    const res = await t.form("/twiml/inbound", { CallSid: "CAin", From: "+84901234567", To: "+15005550006" });
    expect(res.body).toContain(`welcomeGreeting="${xmlEscape(inboundGreeting("vi"))}"`);
    expect(res.body).toContain('<Parameter name="kind" value="inbound"/>');
    expect(res.body).not.toContain('name="callId"');
    expect(res.body).not.toContain("Charon");
    expect(res.body).toContain('welcomeGreetingInterruptible="any"');
    // a setup marked inbound, even one naming a drill's call id, gets the inbound engine
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX2", callSid: "CAin", from: "+84901234567", direction: "inbound", customParameters: { kind: "inbound", callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Ai gọi tôi vậy?", last: true });
    await flush(30);
    expect(t.llm.systems).toEqual([inboundSystem("vi")]);
    const ws2 = await t.ws();
    ws2.frame({ type: "setup", sessionId: "VX3", callSid: "CAin2", from: "+84901234567", direction: "inbound", customParameters: { callId: call.id } });
    await flush(20);
    ws2.frame({ type: "prompt", voicePrompt: "Alô?", last: true });
    await flush(30);
    expect(t.llm.systems).toEqual([inboundSystem("vi"), inboundSystem("vi")]);
    expect(t.repo.turnsFor(call.id)).toHaveLength(0);
  });

  it("an inbound stop request opts the number out and stops its enrollment", async () => {
    const t = await server({ steps: [{ text: ["Đã ghi nhận. Chào anh chị."], toolCalls: [{ id: "e1", name: "end_call", input: { reason: "opted_out" } }] }] });
    const id = activeEnrollment(t.repo, { phoneHash: "hash:+84901234567" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX2", callSid: "CAin", from: "+84901234567", direction: "inbound", customParameters: { kind: "inbound" } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Dừng tập.", last: true });
    await flush(30);
    expect(t.repo.isOptedOut("hash:+84901234567")).toBe(true);
    expect(t.repo.enrollmentById(id)?.status).toBe("stopped");
  });
});

describe("final fix I5 (R64) and inbound language (R67)", () => {
  it("an inbound call over the Twilio budget hears a short goodbye and is hung up, with no relay", async () => {
    const t = await server({ config: testConfig({ TWILIO_BUDGET_USD: "0" }) });
    const res = await t.form("/twiml/inbound", { CallSid: "CAin", From: "+84901234567", To: "+15005550006" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(`<Say language="vi-VN">${xmlEscape(inboundClosedLine("vi"))}</Say><Hangup/>`);
    expect(res.body).not.toContain("ConversationRelay");
    expect(JSON.stringify(t.log.lines)).not.toContain("901234567");
  });

  it("an inbound call inside the budget gets the relay, capped at two minutes", async () => {
    const t = await server();
    const res = await t.form("/twiml/inbound", { CallSid: "CAin", From: "+12025550123", To: "+15005550006" });
    expect(res.body).toContain("ConversationRelay");
    expect(timingForSetup(t.repo, { type: "setup", sessionId: "VX", callSid: "CAin", direction: "inbound", customParameters: { kind: "inbound" } } as never))
      .toEqual({ maxCallMs: 120_000 });
  });

  it("the inbound language comes from the caller's live enrollment, else from the +84 prefix", async () => {
    const t = await server({ steps: [{ text: ["Đây là cuộc gọi tập."] }] });
    activeEnrollment(t.repo, { phoneE164: "+12025550123", phoneHash: "hash:+12025550123", lang: "vi" });
    const res = await t.form("/twiml/inbound", { CallSid: "CAin", From: "+12025550123", To: "+15005550006" });
    expect(res.body).toContain(`welcomeGreeting="${xmlEscape(inboundGreeting("vi"))}"`);
    const other = await t.form("/twiml/inbound", { CallSid: "CAin2", From: "+12025550199", To: "+15005550006" });
    expect(other.body).toContain(`welcomeGreeting="${xmlEscape(inboundGreeting("en"))}"`);
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX2", callSid: "CAin", from: "+12025550123", direction: "inbound", customParameters: { kind: "inbound" } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Ai gọi tôi vậy?", last: true });
    await flush(30);
    expect(t.llm.systems).toEqual([inboundSystem("vi")]);
  });
});

describe("owner opt-in (R67)", () => {
  const optIn = (t: Awaited<ReturnType<typeof server>>, body: unknown, secret?: string) =>
    t.app.inject({ method: "POST", url: "/api/owner/opt-in", payload: body as object, headers: secret === undefined ? {} : { "x-owner-secret": secret } });

  it("removes the opt-out of a number that asked to come back, without ever logging it", async () => {
    const t = await server();
    const hash = t.stack.hashPhone("+84912345678");
    t.repo.optOut(hash);
    const r = await optIn(t, { phone: "+84 912 345 678" }, OWNER_SECRET);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ removed: true });
    expect(t.repo.isOptedOut(hash)).toBe(false);
    expect((await optIn(t, { phone: "+84912345678" }, OWNER_SECRET)).json()).toEqual({ removed: false });
    // a US and a judge-country (Canada) number parse too
    t.repo.optOut(t.stack.hashPhone("+15065550123"));
    expect((await optIn(t, { phone: "+1 506 555 0123" }, OWNER_SECRET)).json()).toEqual({ removed: true });
    expect(JSON.stringify(t.log.lines)).not.toMatch(/912\s?345\s?678|555\s?0123/);
  });

  it("is 401 with a wrong secret, 400 with a bad body, 404 without OWNER_SECRET", async () => {
    const t = await server();
    t.repo.optOut(t.stack.hashPhone("+84912345678"));
    expect((await optIn(t, { phone: "+84912345678" })).statusCode).toBe(401);
    expect((await optIn(t, { phone: "+84912345678" }, OWNER_SECRET.slice(0, -1))).statusCode).toBe(401);
    expect(t.repo.isOptedOut(t.stack.hashPhone("+84912345678"))).toBe(true);
    for (const body of [{}, { phone: "" }, { phone: "not a number" }, { phone: "+442079460123" }, { phone: 84912345678 }]) {
      expect((await optIn(t, body, OWNER_SECRET)).statusCode, JSON.stringify(body)).toBe(400);
    }
    const off = await server({ config: { ...testConfig(), OWNER_SECRET: undefined } });
    expect((await optIn(off, { phone: "+84912345678" }, OWNER_SECRET)).statusCode).toBe(404);
  });

  it("opts the test rig's own number back in, whatever its country, and no other number of that country", async () => {
    const t = await server({ config: { ...testConfig(), RIG_PARENT_NUMBER: "+442079460100" } });
    t.repo.optOut(t.stack.hashPhone("+442079460100"));
    expect((await optIn(t, { phone: "+442079460100" }, OWNER_SECRET)).json()).toEqual({ removed: true });
    expect(t.repo.isOptedOut(t.stack.hashPhone("+442079460100"))).toBe(false);
    expect((await optIn(t, { phone: "+442079460101" }, OWNER_SECRET)).statusCode).toBe(400);
  });
});

describe("owner drill-now", () => {
  const post = (t: Awaited<ReturnType<typeof server>>, body: unknown, secret?: string) =>
    t.app.inject({ method: "POST", url: "/api/owner/drill-now", payload: body as object, headers: secret === undefined ? {} : { "x-owner-secret": secret } });

  it("drill-now without the owner secret is 401", async () => {
    const t = await server();
    const id = activeEnrollment(t.repo);
    expect((await post(t, { enrollmentId: id })).statusCode).toBe(401);
    expect((await post(t, { enrollmentId: id }, "wrong-secret-0123456789abcdef")).statusCode).toBe(401);
    expect((await post(t, { enrollmentId: id }, OWNER_SECRET.slice(0, -1))).statusCode).toBe(401);
    expect(t.dialer.dialed).toHaveLength(0);
  });

  it("drill-now is off (404) without OWNER_SECRET configured", async () => {
    const cfg: Config = { ...testConfig(), OWNER_SECRET: undefined };
    const t = await server({ config: cfg });
    expect((await post(t, { enrollmentId: "x" }, "")).statusCode).toBe(404);
    expect((await post(t, { enrollmentId: "x" }, OWNER_SECRET)).statusCode).toBe(404);
  });

  it("drill-now cannot skip consent", async () => {
    const t = await server();
    const { id: waiting } = t.repo.createEnrollment(enrollment());
    expect((await post(t, { enrollmentId: waiting }, OWNER_SECRET)).statusCode).toBe(409);
    const { id: noConsent } = t.repo.createEnrollment(enrollment({ phoneHash: "hash-2", phoneE164: "+84907654321" }));
    t.repo.setEnrollmentStatus(noConsent, "active");
    expect((await post(t, { enrollmentId: noConsent }, OWNER_SECRET)).statusCode).toBe(409);
    expect((await post(t, { enrollmentId: "missing" }, OWNER_SECRET)).statusCode).toBe(404);
    expect((await post(t, {}, OWNER_SECRET)).statusCode).toBe(400);
    expect(t.dialer.dialed).toHaveLength(0);
  });

  it("drill-now skips the delay and the weekly cap, never the windows or quiet hours", async () => {
    const t = await server();
    const id = activeEnrollment(t.repo);
    // a drill two days ago (weekly cap) and the next one planned days away
    const old = t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: "2026-12-12T03:00:00.000Z" })!;
    t.repo.claimDueCalls(new Date("2026-12-12T03:00:00.000Z"), 1);
    t.repo.finishCall(old, { outcome: "passed" });
    t.repo.scheduleCall({ enrollmentId: id, kind: "drill", scenarioId: "vn_bank_otp", variant: "easy", dueAt: "2026-12-19T03:00:00.000Z" });
    const res = await post(t, { enrollmentId: id }, OWNER_SECRET);
    expect(res.statusCode).toBe(202);
    const { callId, status } = res.json() as { callId: string; status: string };
    expect(status).toBe("dialing");
    expect(t.dialer.dialed).toEqual([{ callId, to: "+84901234567", kind: "drill" }]);
    expect(t.repo.callById(callId)?.claimedAt).not.toBeNull();
    // a second press while that call is in flight places nothing
    expect((await post(t, { enrollmentId: id }, OWNER_SECRET)).statusCode).toBe(409);
    expect(t.dialer.dialed).toHaveLength(1);

    t.clock.at = new Date("2026-12-14T15:30:00.000Z"); // 22:30 in Hanoi
    const id2 = activeEnrollment(t.repo, { phoneHash: "hash-3", phoneE164: "+84907777777" });
    expect((await post(t, { enrollmentId: id2 }, OWNER_SECRET)).statusCode).toBe(409);
    expect(t.dialer.dialed).toHaveLength(1);
  });
});

describe("fix round 1", () => {
  it("a coach call-back after a caught drill gets the caught prompt, never the pass praise", async () => {
    const t = await server({ steps: [{ text: ["Anh chị ơi, đây là cuộc gọi tập."] }] });
    const id = activeEnrollment(t.repo);
    const drill = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await t.stack.callEnd.drillEnded(drill, "caught", { pitchDelivered: true, revealSpoken: false });
    t.clock.advance(120_000);
    const [cb] = t.repo.claimDueCalls(t.clock.now(), 10);
    expect(cb?.kind).toBe("coach_callback");
    await t.stack.placeCall(cb!);
    const sid = t.repo.callById(cb!.id)!.callSid!;
    await t.form(`/twilio/amd?callId=${cb!.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: cb!.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Ồ, vậy à?", last: true });
    await flush(30);
    const system = t.llm.systems[0] ?? "";
    expect(system).toContain("these calls fool many careful people");
    expect(system).not.toContain("what they did right");
  });

  it("R76 review #1: a coach call-back after a refusal before the pitch praises the refusal, never 'ended before they had decided'", async () => {
    const t = await server({ steps: [{ text: ["Anh chị ơi, đây là cuộc gọi tập."] }] });
    const id = activeEnrollment(t.repo);
    const drill = claimed(t.repo, t.clock, { enrollmentId: id, kind: "drill", scenarioId: "vn_police", variant: "easy" });
    await t.stack.callEnd.drillEnded(drill, "inconclusive", { pitchDelivered: true, revealSpoken: false, refusedEarly: true });
    t.clock.advance(120_000);
    const [cb] = t.repo.claimDueCalls(t.clock.now(), 10);
    expect(cb?.kind).toBe("coach_callback");
    await t.stack.placeCall(cb!);
    const sid = t.repo.callById(cb!.id)!.callSid!;
    await t.form(`/twilio/amd?callId=${cb!.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: cb!.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Ồ, vậy à?", last: true });
    await flush(30);
    const system = t.llm.systems[0] ?? "";
    expect(system).toContain("before the caller had asked for anything");
    expect(system).not.toContain("the call ended before they had decided");
    expect(system).not.toContain("before the parent had decided");
  });

  it("a completed status while the relay stays open runs the engine's ending after the grace period", async () => {
    const t = await server({ steps: [PITCH_VI], over: { relayCloseGraceMs: 30 } });
    const { id, call, sid } = await dialedDrill(t);
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "A lô?", last: true });
    await flush(30);
    await t.form(`/twilio/status?callId=${call.id}`, { CallSid: sid, CallStatus: "completed", CallDuration: "40", To: "+84901234567" });
    expect(t.repo.callById(call.id)?.outcome).toBeNull();
    await flush(80);
    expect(t.repo.callById(call.id)?.outcome).toBe("passed");
    expect(t.repo.callsFor(id).filter((c) => c.kind === "coach_callback")).toHaveLength(1);
  });

  it("drill-now says when nothing rang: skipped for the budget (409), failed dial (503)", async () => {
    const post = (t: Awaited<ReturnType<typeof server>>, id: string) =>
      t.app.inject({ method: "POST", url: "/api/owner/drill-now", payload: { enrollmentId: id }, headers: { "x-owner-secret": OWNER_SECRET } });
    const poor = await server();
    const a = activeEnrollment(poor.repo);
    poor.repo.addSpend("2026-11-01", 12, 0);
    const r1 = await post(poor, a);
    expect(r1.statusCode).toBe(409);
    expect(r1.json()).toMatchObject({ error: "skipped", reason: "budget" });
    expect(poor.dialer.dialed).toHaveLength(0);

    const broken = await server({ dialer: new FakeDialer({ result: () => ({ ok: false, error: "twilio_21215" }) }) });
    const b = activeEnrollment(broken.repo);
    const r2 = await post(broken, b);
    expect(r2.statusCode).toBe(503);
    expect(r2.json()).toMatchObject({ error: "failed" });
  });

  it("the stop phrase on the consent call declines and opts the number out", async () => {
    const t = await server({ steps: [{ text: ["Vâng, chúng tôi sẽ không gọi nữa. Chào bác."] }] });
    const { id } = t.repo.createEnrollment(enrollment());
    const call = claimed(t.repo, t.clock, { enrollmentId: id, kind: "consent" });
    await t.stack.placeCall(call);
    const sid = t.repo.callById(call.id)!.callSid!;
    await t.form(`/twilio/amd?callId=${call.id}`, { CallSid: sid, AnsweredBy: "human" });
    const ws = await t.ws();
    ws.frame({ type: "setup", sessionId: "VX1", callSid: sid, customParameters: { callId: call.id } });
    await flush(20);
    ws.frame({ type: "prompt", voicePrompt: "Dừng tập, đừng gọi cho tôi nữa.", last: true });
    await flush(30);
    ws.socket.terminate();
    await flush(30);
    expect(t.repo.enrollmentById(id)?.status).toBe("declined");
    expect(t.repo.isOptedOut("hash-lan")).toBe(true);
  });
});

