import { afterEach, describe, expect, it } from "vitest";
import { assertStartable, compose, type Composed } from "../src/app.js";
import { FakeDialer, TwilioDialer } from "../src/calls/dialer.js";
import { loadConfig } from "../src/config.js";
import { systemClock } from "../src/shared/clock.js";
import { logSpy } from "./calls/support.js";

const SECRET = "a-random-session-secret-of-forty-chars-x";
const env = (over: Record<string, string> = {}) =>
  loadConfig({ DB_PATH: ":memory:", TELEPHONY: "fake", PUBLIC_BASE_URL: "https://drill.example", ...over } as NodeJS.ProcessEnv);

let open: Composed[] = [];
afterEach(async () => {
  for (const c of open) await c.close();
  open = [];
});

describe("main wiring", () => {
  it("refuses to start with fake telephony in production (ruling R44)", () => {
    const config = env({ NODE_ENV: "production", SESSION_SECRET: SECRET, ANTHROPIC_API_KEY: "test-key-not-real" });
    expect(() => assertStartable(config)).toThrow(/TELEPHONY=fake/);
    expect(() => compose(config, { log: logSpy() })).toThrow(/TELEPHONY=fake/);
  });

  it("refuses to start in production without the Anthropic key", () => {
    const config = env({ NODE_ENV: "production", SESSION_SECRET: SECRET, TELEPHONY: "twilio", TWILIO_ACCOUNT_SID: "AC0", TWILIO_AUTH_TOKEN: "t", TWILIO_PHONE_NUMBER: "+15005550006" });
    expect(() => assertStartable(config)).toThrow(/ANTHROPIC_API_KEY/);
  });

  it("the composed server starts in fake mode without an Anthropic key and answers /healthz", async () => {
    const log = logSpy();
    const c = compose(env(), { log });
    open.push(c);
    expect(c.dialer).toBeInstanceOf(FakeDialer);
    const health = await c.app.inject({ method: "GET", url: "/healthz" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true });
    // the call routes are mounted: an unknown call gets a hang-up
    const twiml = await c.app.inject({ method: "POST", url: "/twiml/outbound?callId=nope", payload: "", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(twiml.statusCode).toBe(200);
    expect(twiml.body).toContain("<Hangup");
    expect(log.lines.filter((l) => /ANTHROPIC_API_KEY/.test(l.m ?? ""))).toHaveLength(1);
    expect(await c.tickOnce()).toBeUndefined();
  });

  it("TELEPHONY=twilio uses the Twilio dialer", async () => {
    const c = compose(env({ TELEPHONY: "twilio", TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000000", TWILIO_AUTH_TOKEN: "test_token", TWILIO_PHONE_NUMBER: "+15005550006", ANTHROPIC_API_KEY: "test-key-not-real" }), { log: logSpy() });
    open.push(c);
    expect(c.dialer).toBeInstanceOf(TwilioDialer);
  });

  it("R67: a Twilio memory or signs backend is refused at startup (not built yet), never silently replaced", () => {
    expect(() => assertStartable(env({ MEMORY_BACKEND: "twilio" }))).toThrow(/MEMORY_BACKEND=twilio/);
    expect(() => assertStartable(env({ SIGNS_BACKEND: "twilio" }))).toThrow(/SIGNS_BACKEND=twilio/);
    expect(() => compose(env({ MEMORY_BACKEND: "twilio" }), { log: logSpy() })).toThrow(/MEMORY_BACKEND=twilio/);
  });

  it("refuses real telephony without the Anthropic key, in any environment", () => {
    const config = env({ TELEPHONY: "twilio", TWILIO_ACCOUNT_SID: "AC0", TWILIO_AUTH_TOKEN: "t", TWILIO_PHONE_NUMBER: "+15005550006" });
    expect(() => assertStartable(config)).toThrow(/TELEPHONY=twilio needs ANTHROPIC_API_KEY/);
  });

  it("shutdown waits for a running tick before closing the server and the database", async () => {
    const c = compose(env(), { log: logSpy() });
    const order: string[] = [];
    let release: () => void = () => {};
    c.stack.scheduler.tick = () => new Promise<number>((r) => (release = () => { order.push("tick done"); r(0); }));
    const tick = c.tickOnce();
    const closing = c.close().then(() => order.push("closed"));
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual([]);
    release();
    await Promise.all([tick, closing]);
    expect(order).toEqual(["tick done", "closed"]);
  });

  it("shutdown's wait for a stuck tick is bounded, and logged", async () => {
    const log = logSpy();
    const c = compose(env(), { log, shutdownGraceMs: 20 });
    c.stack.scheduler.tick = () => new Promise<number>(() => {});
    void c.tickOnce();
    await c.close();
    expect(log.lines.some((l) => l.level === "warn" && /tick was still running/.test(l.m ?? ""))).toBe(true);
  });

  it("each tick erases the number of a judge run whose call was closed outside CallEnd", async () => {
    const c = compose(env(), { log: logSpy() });
    open.push(c);
    const { repo } = c.stack;
    const at = new Date().toISOString();
    const callId = repo.scheduleCall({ enrollmentId: null, kind: "judge", scenarioId: "us_tax", variant: "easy", dueAt: at })!;
    repo.claimCall(callId, new Date());
    repo.createJudgeRun({ id: "R".repeat(22), phoneHash: "h", phoneE164: "+12015550123", firstName: "", callId, createdAt: at });
    repo.finishCall(callId, { outcome: "failed" }); // e.g. a stale claim recovered after a restart
    expect(repo.judgeRun("R".repeat(22))?.hasNumber).toBe(true);
    await c.tickOnce();
    expect(repo.judgeRun("R".repeat(22))?.hasNumber).toBe(false);
  });

  it("the composed server serves the public API", async () => {
    const c = compose(env({ ACCESS_CODE: "family-access-code-2026" }), { log: logSpy() });
    open.push(c);
    const r = await c.app.inject({ method: "GET", url: `/api/family/${"A".repeat(43)}` });
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe("not_found");
  });

  it("the system clock reports a rejecting timer callback instead of leaving it unhandled", async () => {
    const errors: unknown[] = [];
    systemClock({ onError: (e) => errors.push(e) }).setTimer(new Date(), async () => { throw new Error("late"); });
    await new Promise((r) => setTimeout(r, 20));
    expect(errors).toHaveLength(1);
  });
});
