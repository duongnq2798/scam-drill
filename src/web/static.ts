import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * The built web app (dist/web, from `npm run web:build`), served by the Fastify server. Every file is read once at boot into
 * memory (the build is small): only files that were in the folder then can ever be served, so a crafted path cannot reach
 * anything else. Text files are compressed once (brotli and gzip) and the variant picked from Accept-Encoding.
 *
 * Page routes answer index.html (the app routes on the client): `/`, `/sign-up`, `/family/<token>`, `/judge/<runId>`. An unknown
 * GET outside the server's own prefixes gets index.html with 404 (the app shows its not-found page). The server's own paths
 * (/api, /twiml, /twilio, /relay, /healthz) are never shadowed: they keep their JSON 404.
 */

export const PAGE_ROUTES = ["/", "/sign-up", "/family/:token", "/judge/:runId"] as const;
/** Paths that belong to the server; the app never answers for them. */
const SERVER_PREFIXES = ["/api", "/twiml", "/twilio", "/relay", "/healthz", "/owner"];

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".svg", ".json", ".txt", ".webmanifest"]);

/**
 * The pages' security headers. No inline script or style is needed (Vite emits files); `no-referrer` keeps the family token in
 * the page address from leaking to any other site.
 */
const PAGE_HEADERS: Record<string, string> = {
  "content-security-policy": [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "connect-src 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; "),
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
};

interface Asset {
  type: string;
  body: Buffer;
  br?: Buffer;
  gzip?: Buffer;
  cache: string;
}

function cacheFor(path: string): string {
  if (path.startsWith("/assets/")) return "public, max-age=31536000, immutable"; // Vite's hashed file names
  if (path.startsWith("/fonts/")) return "public, max-age=2592000";
  if (path.endsWith(".html")) return "no-cache";
  return "public, max-age=86400";
}

function readAll(dir: string): Map<string, Asset> {
  const files = new Map<string, Asset>();
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      const path = "/" + relative(dir, full).split(sep).join("/");
      const ext = extname(name).toLowerCase();
      const body = readFileSync(full);
      const asset: Asset = { type: TYPES[ext] ?? "application/octet-stream", body, cache: cacheFor(path) };
      if (COMPRESSIBLE.has(ext) && body.length > 512) {
        asset.br = brotliCompressSync(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } });
        asset.gzip = gzipSync(body, { level: 9 });
      }
      files.set(path, asset);
    }
  };
  walk(dir);
  return files;
}

function send(req: FastifyRequest, reply: FastifyReply, a: Asset, extra: Record<string, string> = {}): FastifyReply {
  const accept = String(req.headers["accept-encoding"] ?? "");
  reply.header("content-type", a.type).header("cache-control", a.cache);
  for (const [k, v] of Object.entries(extra)) reply.header(k, v);
  if (a.br || a.gzip) reply.header("vary", "accept-encoding");
  if (a.br && /\bbr\b/.test(accept)) return reply.header("content-encoding", "br").send(a.br);
  if (a.gzip && /\bgzip\b/.test(accept)) return reply.header("content-encoding", "gzip").send(a.gzip);
  return reply.send(a.body);
}

const isServerPath = (url: string): boolean => SERVER_PREFIXES.some((p) => url === p || url.startsWith(`${p}/`) || url.startsWith(`${p}?`));

/** Registers the pages and their files. False (and nothing registered) when the build folder or its index.html is missing. */
export function registerWeb(app: FastifyInstance, o: { dir: string }): boolean {
  if (!existsSync(join(o.dir, "index.html"))) return false;
  const files = readAll(o.dir);
  const index = files.get("/index.html") as Asset;

  const page = (req: FastifyRequest, reply: FastifyReply, status = 200) => {
    const extra: Record<string, string> = { ...PAGE_HEADERS };
    // The family page and the judge's run are private links: never indexed, never followed.
    if (/^\/(family|judge)\//.test(req.url)) extra["x-robots-tag"] = "noindex, nofollow";
    return send(req, reply.code(status), index, extra);
  };
  for (const route of PAGE_ROUTES) app.get(route, (req, reply) => page(req, reply));

  for (const [path, asset] of files) {
    if (path === "/index.html") continue;
    app.get(path, (req, reply) => send(req, reply, asset, { "x-content-type-options": "nosniff" }));
  }

  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split("?")[0] ?? "/";
    if (req.method === "GET" && !isServerPath(path) && !path.startsWith("/assets/") && !path.startsWith("/fonts/")) return page(req, reply, 404);
    return reply.code(404).send({ error: "not_found", message: `Route ${req.method}:${path} not found` });
  });
  return true;
}
