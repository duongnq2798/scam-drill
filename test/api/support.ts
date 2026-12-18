import type { FastifyInstance } from "fastify";
import type WebSocket from "ws";
import { judgeHooks } from "../../src/api/judge.js";
import { FakeDialer } from "../../src/calls/dialer.js";
import { createCallStack } from "../../src/calls/stack.js";
import { DEV_SESSION_SECRET } from "../../src/config.js";
import { openDb } from "../../src/domain/db.js";
import { Repo } from "../../src/domain/repo.js";
import type { FakeStep } from "../../src/llm/fake.js";
import { phoneHash } from "../../src/phone.js";
import { SqliteMemory } from "../../src/memory/sqlite-memory.js";
import { PostDrill } from "../../src/report/post-drill.js";
import { EmptySigns, type SignsExtractor } from "../../src/report/signs.js";
import { buildServer } from "../../src/server.js";
import { FakeClock, HANOI_MORNING, logSpy, testConfig } from "../calls/support.js";
import { SpyLlm } from "../support/spy-llm.js";

export const ACCESS_CODE = "family-access-code-2026";
export const US_NUMBER = "+12015550123";
export const VN_NUMBER = "+84912345678";
/** The hash every part of the app must agree on: HMAC keyed by SESSION_SECRET (the dev secret in tests). */
export const hashOf = (e164: string) => phoneHash(DEV_SESSION_SECRET, e164);
/** 10:00 in New York (15:00 UTC). */
export const NY_MORNING = "2026-12-14T15:00:00.000Z";

export const enrollBody = (over: Record<string, unknown> = {}) => ({
  accessCode: ACCESS_CODE, parentFirstName: "Lan", parentPhone: "0912 345 678", lang: "vi", region: "VN", windows: ["morning", "afternoon"],
  childFirstName: "Minh", relationship: "son", ...over,
});

export const usEnrollBody = (over: Record<string, unknown> = {}) =>
  enrollBody({ parentFirstName: "Ruth", parentPhone: "(201) 555-0123", lang: "en", region: "US", tz: "America/New_York", windows: ["morning"], childFirstName: "Sam", relationship: "daughter", ...over });

export const judgeBody = (over: Record<string, unknown> = {}) => ({ accessCode: ACCESS_CODE, phone: "(201) 555-0123", confirm: true, ...over });

let apps: FastifyInstance[] = [];
let sockets: WebSocket[] = [];
export async function closeAll(): Promise<void> {
  for (const s of sockets) s.terminate();
  sockets = [];
  for (const a of apps) await a.close();
  apps = [];
}

export async function api(o: { start?: string; steps?: FakeStep[]; env?: Record<string, string>; signs?: SignsExtractor; dialer?: FakeDialer; rng?: () => number } = {}) {
  const db = openDb(":memory:");
  const repo = new Repo(db);
  const clock = new FakeClock(new Date(o.start ?? HANOI_MORNING));
  const config = testConfig({ ACCESS_CODE, ...o.env });
  const llm = new SpyLlm(o.steps ?? []);
  const dialer = o.dialer ?? new FakeDialer();
  const log = logSpy();
  const memory = new SqliteMemory(db);
  // The real post-drill step (as compose wires it), so tests can see that judge drills leave no memory record and no report row.
  const postDrill = new PostDrill({ repo, memory, signs: new EmptySigns(), log });
  const stack = createCallStack({
    config, repo, llm, dialer, clock, memory, log, rng: () => 0.5, amdFallbackMs: 60_000, ...judgeHooks(repo, clock, log),
    postDrill: (call, outcome, x) => postDrill.run(call, outcome, x),
  });
  const app = buildServer({ config, calls: stack, api: { signs: o.signs ?? new EmptySigns(), clock, log, rng: o.rng ?? (() => 0) } });
  await app.ready();
  apps.push(app);
  const post = (url: string, payload: unknown, ip = "203.0.113.5") => app.inject({ method: "POST", url, payload: payload as object, remoteAddress: ip });
  const get = (url: string, ip = "203.0.113.5") => app.inject({ method: "GET", url, remoteAddress: ip });
  const form = (url: string, body: Record<string, string>) =>
    app.inject({ method: "POST", url, payload: new URLSearchParams(body).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });
  const ws = async () => {
    const socket = await app.injectWS("/relay", {});
    sockets.push(socket);
    return { socket, frame: (x: unknown) => socket.send(JSON.stringify(x)) };
  };
  return { db, memory, postDrill, repo, clock, config, llm, dialer, log, stack, app, post, get, form, ws };
}

/** The token at the end of a family URL. */
export const tokenOf = (familyUrl: string) => familyUrl.split("/").at(-1) as string;
