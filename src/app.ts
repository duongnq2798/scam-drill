import Anthropic from "@anthropic-ai/sdk";
import type { FastifyInstance } from "fastify";
import { judgeHooks } from "./api/judge.js";
import { FakeDialer, TwilioDialer, twilioRest, type Dialer } from "./calls/dialer.js";
import { createCallStack, type CallStack } from "./calls/stack.js";
import type { Config } from "./config.js";
import { openDb } from "./domain/db.js";
import { Repo } from "./domain/repo.js";
import { AnthropicAdapter, anthropicOptions } from "./llm/anthropic.js";
import type { LlmAdapter } from "./llm/types.js";
import { progressNoteFrom } from "./memory/progress.js";
import { SqliteMemory } from "./memory/sqlite-memory.js";
import type { MiniLog } from "./relay/session.js";
import { twilioRecorder } from "./rig/recording.js";
import { rigSipRoute } from "./rig/sip.js";
import { LlmSigns } from "./report/llm-signs.js";
import { PostDrill } from "./report/post-drill.js";
import { EmptySigns, type SignsExtractor } from "./report/signs.js";
import { serialTick, startTickLoop, type TickLoop } from "./schedule/loop.js";
import { buildServer } from "./server.js";
import { systemClock } from "./shared/clock.js";

/** The scheduler's tick (ruling R49). */
export const TICK_INTERVAL_MS = 30_000;
/** How long shutdown waits for a running tick (a placement between beginDial and setCallSid) and post-drill steps. */
export const SHUTDOWN_GRACE_MS = 20_000;

/** Resolves when `p` settles or after `ms`; true if it settled in time. */
async function within(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((r) => {
    timer = setTimeout(() => r(false), ms);
  });
  try {
    return await Promise.race([p.then(() => true, () => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Refuses settings the server must never run with: real telephony without the Anthropic key (real calls with fixed lines
 * only), fake telephony in production (ruling R44: drills would be "placed" and nobody rung), or production without the key (R50).
 */
export function assertStartable(config: Config): void {
  // Ruling R67: the Twilio-backed memory and signs (Task 11) are not built; refusing beats silently running on SQLite / the LLM.
  if (config.MEMORY_BACKEND === "twilio") throw new Error("MEMORY_BACKEND=twilio is not available yet: set MEMORY_BACKEND=sqlite.");
  if (config.SIGNS_BACKEND === "twilio") throw new Error("SIGNS_BACKEND=twilio is not available yet: set SIGNS_BACKEND=llm.");
  if (config.TELEPHONY === "twilio" && !config.ANTHROPIC_API_KEY) {
    throw new Error("TELEPHONY=twilio needs ANTHROPIC_API_KEY: without it real numbers would be rung with fixed lines only.");
  }
  if (config.NODE_ENV !== "production") return;
  if (config.TELEPHONY === "fake") {
    throw new Error("TELEPHONY=fake is not allowed with NODE_ENV=production: set TELEPHONY=twilio (and the Twilio settings) or run outside production.");
  }
  if (!config.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is required in production.");
}

/** Development without a key: every character turn fails, so the engines fall back to their fixed lines. */
class MissingKeyLlm implements LlmAdapter {
  async *streamTurn(): AsyncIterable<never> {
    throw new Error("ANTHROPIC_API_KEY is not set");
  }
}

export interface Composed {
  app: FastifyInstance;
  stack: CallStack;
  dialer: Dialer;
  postDrill: PostDrill;
  /** One scheduler tick now (the loop's runOnce): never overlaps the loop's own ticks, never throws. */
  tickOnce(): Promise<void>;
  /** Starts the 30-second tick loop (main calls it once the server listens). */
  startLoop(): void;
  /**
   * Stops the loop, waits (bounded) for a running tick so a placement is never cut between beginDial and setCallSid, closes
   * the server, waits (bounded) for running post-drill steps, closes the database.
   */
  close(): Promise<void>;
}

/**
 * Everything main.ts runs, wired once (ruling R49): SQLite memory, report signs (LlmSigns on the Anthropic adapter; empty signs
 * and one log line when the key is unset outside production), the call stack with its scheduler (`place` = placeCall), the
 * post-drill step and the progress note, the dialer by TELEPHONY, and the server. Nothing listens and nothing ticks until main asks.
 */
export function compose(config: Config, o: { log: MiniLog; fastifyLog?: boolean | { level: string }; shutdownGraceMs?: number }): Composed {
  assertStartable(config);
  const { log } = o;
  const db = openDb(config.DB_PATH);
  const repo = new Repo(db);
  const memory = new SqliteMemory(db);

  let llm: LlmAdapter;
  let signs: SignsExtractor;
  if (config.ANTHROPIC_API_KEY) {
    const client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });
    llm = new AnthropicAdapter(client, anthropicOptions(config));
    signs = new LlmSigns({ llm: new AnthropicAdapter(client, anthropicOptions(config, { maxTokens: 1024 })), log });
  } else {
    llm = new MissingKeyLlm();
    signs = new EmptySigns();
    log.warn({}, "ANTHROPIC_API_KEY is not set: characters use their fixed lines and family reports have no signs");
  }

  const dialer: Dialer = config.TELEPHONY === "twilio"
    ? new TwilioDialer({
      rest: twilioRest(config.TWILIO_ACCOUNT_SID, config.TWILIO_AUTH_TOKEN), from: config.TWILIO_PHONE_NUMBER, baseUrl: config.baseUrl, log,
      rigSip: rigSipRoute(config),
    })
    : new FakeDialer();

  const postDrill = new PostDrill({ repo, memory, signs, log });
  const clock = systemClock({ onError: (err) => log.error({ err: err instanceof Error ? err.name : "error" }, "timer callback failed") });
  const stack = createCallStack({
    config, repo, llm, dialer, clock, memory, log, rng: Math.random,
    progressNote: progressNoteFrom(memory),
    postDrill: (call, outcome, x) => postDrill.run(call, outcome, x),
    // Task 12: judge runs give judge calls their number and name, and lose the number when the call closes.
    ...judgeHooks(repo, clock, log),
  });
  // The test rig (README, "Test rig (AI parent)"): only with RIG_PARENT_NUMBER; same model and adapter as the characters.
  const rig = config.RIG_PARENT_NUMBER
    ? { llm, log, recorder: config.TELEPHONY === "twilio" ? twilioRecorder(config.TWILIO_ACCOUNT_SID, config.TWILIO_AUTH_TOKEN) : null }
    : undefined;
  if (rig) log.info({ record: config.RIG_RECORD }, "test rig enabled: an AI parent answers the rig number");
  const app = buildServer({ config, calls: stack, api: { signs, clock, log }, web: { dir: config.WEB_DIR }, rig, log: o.fastifyLog ?? false });

  // One serial wrapper for the loop and manual ticks: never two ticks at once (Review Focus 5 has a second guard in beginDial).
  // Each tick also erases the number of any judge run whose call was closed outside CallEnd (a failed placement, a restart).
  const tickOnce = serialTick(async () => {
    try {
      await stack.scheduler.tick();
    } finally {
      repo.eraseEndedJudgeNumbers(clock.now().toISOString());
    }
  }, log);
  let loop: TickLoop | null = null;
  let closed = false;
  return {
    app, stack, dialer, postDrill,
    tickOnce: () => (closed ? Promise.resolve() : tickOnce()),
    startLoop() {
      if (loop || closed) return;
      loop = startTickLoop({ tick: tickOnce, intervalMs: TICK_INTERVAL_MS, log });
    },
    async close() {
      if (closed) return;
      closed = true;
      loop?.stop();
      const grace = o.shutdownGraceMs ?? SHUTDOWN_GRACE_MS;
      const tick = tickOnce.inFlight();
      if (tick && !(await within(tick, grace))) log.warn({ graceMs: grace }, "shutdown: a scheduler tick was still running");
      await app.close();
      if (!(await within(postDrill.idle(), grace))) log.warn({ graceMs: grace }, "shutdown: post-drill steps were still running");
      db.close();
    },
  };
}
