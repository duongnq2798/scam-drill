import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { registerApi, type ApiDeps } from "./api/register.js";
import { registerCalls } from "./calls/routes.js";
import type { CallStack } from "./calls/stack.js";
import type { Config } from "./config.js";
import { registerRig, type RigDeps } from "./rig/routes.js";
import { registerWeb } from "./web/static.js";

export interface ServerDeps {
  config: Config;
  log?: boolean | { level: string };
  /** The call stack (createCallStack): Twilio routes, the relay socket and the owner's drill-now. Absent: none of them. */
  calls?: CallStack;
  /** The public API (sign-up, family page, judge path); needs `calls`. Absent: none of it. */
  api?: ApiDeps;
  /** The built web app (dist/web): the pages and their files. Absent, or the folder missing: no pages. */
  web?: { dir: string };
  /** The test rig's AI parent (src/rig/); needs `calls`, and is registered only when RIG_PARENT_NUMBER is set. */
  rig?: RigDeps;
}

/** A request URL as logged: the family token and the judge run id are keys, so they never reach a log line. */
export function maskUrl(url: string): string {
  return url
    .replace(/^\/api\/family\/[^/?#]+/, "/api/family/[token]")
    .replace(/^\/family\/[^/?#]+/, "/family/[token]")
    .replace(/^\/api\/judge\/[^/?#]+/, "/api/judge/[run]");
}

/** TRUST_PROXY as Fastify's trustProxy: the listed addresses/CIDRs only; empty means trust nobody. */
export const trustedProxies = (list: string): string[] | false => {
  const xs = list.split(",").map((x) => x.trim()).filter((x) => x.length > 0);
  return xs.length > 0 ? xs : false;
};

/** Fastify's request log line without the client address and with keys masked. */
const reqSerializer = (req: FastifyRequest) => ({ method: req.method, url: maskUrl(req.url) });

export function buildServer(deps: ServerDeps): FastifyInstance {
  const logger = deps.log ? { level: typeof deps.log === "object" ? deps.log.level : "info", serializers: { req: reqSerializer } } : false;
  const app = Fastify({
    logger,
    // Only the configured proxy (Caddy) may set req.ip through X-Forwarded-For: the per-address limits count the real client.
    trustProxy: trustedProxies(deps.config.TRUST_PROXY),
  });
  app.get("/healthz", async () => ({ ok: true }));
  if (deps.calls) registerCalls(app, deps.calls);
  if (deps.calls && deps.api) registerApi(app, deps.calls, deps.api);
  if (deps.calls && deps.rig && deps.config.RIG_PARENT_NUMBER) registerRig(app, deps.calls, deps.rig);
  // Last, so the page routes and the not-found fallback never shadow the routes above.
  if (deps.web) registerWeb(app, deps.web);
  return app;
}
