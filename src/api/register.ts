import type { FastifyInstance } from "fastify";
import type { CallStack } from "../calls/stack.js";
import type { MiniLog } from "../relay/session.js";
import type { SignsExtractor } from "../report/signs.js";
import type { Clock } from "../shared/clock.js";
import { RATE_LIMITED, TokenBuckets } from "../web/rate-limit.js";
import { AccessGate } from "./access.js";
import { registerEnroll } from "./enroll.js";
import { registerFamily } from "./family.js";
import { JudgeReports, registerJudge } from "./judge.js";

export interface ApiDeps {
  /** Report signs for the judge's report (LlmSigns, or EmptySigns without a key). */
  signs: SignsExtractor;
  clock: Pick<Clock, "now">;
  log: MiniLog;
  /** Picks the judge's scenario when none is chosen. Default Math.random. */
  rng?: () => number;
}

/** What every API route uses, wired once. */
export interface ApiContext {
  stack: CallStack;
  gate: AccessGate;
  clock: Pick<Clock, "now">;
  log: MiniLog;
  rng: () => number;
  judgeReports: JudgeReports;
}

/** Bursts per client address, in this process (Covered's TokenBuckets): reads are polled by the judge page, writes are rare. */
const READS = { capacity: 120, refillPerSec: 2 };
const WRITES = { capacity: 20, refillPerSec: 20 / 3600 };
/** Every API body is a small form: anything larger is refused (413) before it is parsed. */
export const API_BODY_LIMIT = 16 * 1024;

/**
 * The public API (Task 12): sign-up, the family page and its stop, the judge path. Registered in its own plugin scope so the
 * burst limiter only covers these routes. Daily limits (access-code tries, judge runs) live in the database.
 */
export function registerApi(app: FastifyInstance, stack: CallStack, deps: ApiDeps): void {
  const now = () => deps.clock.now().getTime();
  const reads = new TokenBuckets({ ...READS, now });
  const writes = new TokenBuckets({ ...WRITES, now });
  const ctx: ApiContext = {
    stack, clock: deps.clock, log: deps.log, rng: deps.rng ?? Math.random,
    gate: new AccessGate({ repo: stack.repo, config: stack.config, clock: deps.clock }),
    judgeReports: new JudgeReports({ repo: stack.repo, signs: deps.signs, log: deps.log }),
  };
  void app.register(async (scope) => {
    // Added before the routes below, so each of them gets the limit.
    scope.addHook("onRoute", (route) => {
      route.bodyLimit = Math.min(route.bodyLimit ?? API_BODY_LIMIT, API_BODY_LIMIT);
    });
    scope.addHook("onRequest", async (req, reply) => {
      const bucket = req.method === "GET" || req.method === "HEAD" ? reads : writes;
      if (!bucket.take(req.ip)) return reply.code(429).send(RATE_LIMITED);
    });
    registerEnroll(scope, ctx);
    registerFamily(scope, ctx);
    registerJudge(scope, ctx);
  });
}
