import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compose, type Composed } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { buildServer } from "../../src/server.js";
import { logSpy } from "../calls/support.js";

const INDEX = "<!doctype html><html lang=\"en\"><head><title>t</title></head><body><div id=\"root\"></div></body></html>";
const TOKEN = "a".repeat(43);
const RUN = "b".repeat(22);

let dir: string;
let app: FastifyInstance;
let composed: Composed;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "scamdrill-web-"));
  mkdirSync(join(dir, "assets"));
  mkdirSync(join(dir, "fonts"));
  writeFileSync(join(dir, "index.html"), INDEX);
  writeFileSync(join(dir, "assets", "index-AbC123.js"), "console.log('page');".repeat(50));
  writeFileSync(join(dir, "fonts", "sans.woff2"), Buffer.from([0x77, 0x4f, 0x46, 0x32]));
  writeFileSync(join(dir, "favicon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
  app = buildServer({ config: loadConfig({ DB_PATH: ":memory:" } as NodeJS.ProcessEnv), web: { dir } });
  composed = compose(loadConfig({ DB_PATH: ":memory:", TELEPHONY: "fake", WEB_DIR: dir, ACCESS_CODE: "family-access-code-2026" } as NodeJS.ProcessEnv), { log: logSpy() });
});

afterAll(async () => {
  await app.close();
  await composed.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: "GET", url, headers });

describe("web pages served by the server", () => {
  it("each page route answers the app's HTML, never cached, with strict headers", async () => {
    for (const url of ["/", "/sign-up", `/family/${TOKEN}`, `/judge/${RUN}`]) {
      const r = await get(url);
      expect(r.statusCode, url).toBe(200);
      expect(r.headers["content-type"]).toMatch(/^text\/html/);
      expect(r.body).toBe(INDEX);
      expect(r.headers["cache-control"]).toBe("no-cache");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(r.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    }
  });

  it("the private pages ask search engines not to index them", async () => {
    expect((await get(`/family/${TOKEN}`)).headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect((await get(`/judge/${RUN}`)).headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect((await get("/")).headers["x-robots-tag"]).toBeUndefined();
  });

  it("hashed assets are cached for good; fonts for a month; compressed when asked", async () => {
    const js = await get("/assets/index-AbC123.js");
    expect(js.statusCode).toBe(200);
    expect(js.headers["content-type"]).toMatch(/^text\/javascript/);
    expect(js.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    const br = await get("/assets/index-AbC123.js", { "accept-encoding": "gzip, br" });
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.headers.vary).toBe("accept-encoding");
    expect(brotliDecompressSync(br.rawPayload).toString()).toBe(js.body);
    const font = await get("/fonts/sans.woff2");
    expect(font.headers["content-type"]).toBe("font/woff2");
    expect(font.headers["cache-control"]).toBe("public, max-age=2592000");
    expect(font.headers["content-encoding"]).toBeUndefined();
    expect((await get("/favicon.svg")).headers["content-type"]).toMatch(/^image\/svg\+xml/);
  });

  it("only files that were in the build folder are served", async () => {
    for (const url of ["/assets/../../package.json", "/assets/%2e%2e/%2e%2e/package.json", "/assets/missing.js", "/fonts/../index.html"]) {
      const r = await get(url);
      expect(r.statusCode, url).toBe(404);
      expect(r.body, url).not.toContain("\"name\": \"scam-drill\"");
    }
  });

  it("an unknown page gets the app (its not-found page) with 404; an unknown API path stays JSON", async () => {
    const page = await get("/nope", { accept: "text/html" });
    expect(page.statusCode).toBe(404);
    expect(page.body).toBe(INDEX);
    for (const url of ["/api/nope", "/twiml/nope", "/twilio/nope", "/relay/nope"]) {
      const r = await get(url, { accept: "text/html" });
      expect(r.statusCode, url).toBe(404);
      expect(r.headers["content-type"], url).toMatch(/^application\/json/);
    }
    const post = await app.inject({ method: "POST", url: `/family/${TOKEN}`, payload: {} });
    expect(post.statusCode).toBe(404);
    expect(post.body).not.toBe(INDEX);
  });

  it("without a build folder the server still runs, with no pages", async () => {
    const bare = buildServer({ config: loadConfig({ DB_PATH: ":memory:" } as NodeJS.ProcessEnv), web: { dir: join(dir, "missing") } });
    expect((await bare.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    expect((await bare.inject({ method: "GET", url: "/" })).statusCode).toBe(404);
    await bare.close();
  });

  it("composed: the pages never shadow the API, the call routes or /healthz", async () => {
    const c = composed.app;
    const page = await c.inject({ method: "GET", url: `/family/${TOKEN}` });
    expect(page.statusCode).toBe(200);
    expect(page.body).toBe(INDEX);
    const api = await c.inject({ method: "GET", url: `/api/family/${TOKEN}` });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toMatchObject({ error: "not_found" });
    const judge = await c.inject({ method: "GET", url: `/api/judge/${RUN}` });
    expect(judge.json()).toMatchObject({ error: "not_found" });
    expect((await c.inject({ method: "GET", url: "/healthz" })).json()).toEqual({ ok: true });
    const twiml = await c.inject({ method: "POST", url: "/twiml/outbound?callId=nope", payload: "", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(twiml.body).toContain("<Hangup");
  });
});
