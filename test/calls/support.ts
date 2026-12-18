import twilio from "twilio";
import { createCallStack, type CallStack, type CallStackDeps } from "../../src/calls/stack.js";
import { FakeDialer } from "../../src/calls/dialer.js";
import type { JudgeTarget } from "../../src/calls/call-context.js";
import { loadConfig, type Config } from "../../src/config.js";
import { openDb } from "../../src/domain/db.js";
import { Repo } from "../../src/domain/repo.js";
import type { NewEnrollment } from "../../src/domain/types.js";
import type { FakeStep } from "../../src/llm/fake.js";
import type { DrillObservation, ParentMemory } from "../../src/memory/types.js";
import type { Clock } from "../../src/shared/clock.js";
import { SpyLlm } from "../support/spy-llm.js";

export const OWNER_SECRET = "owner-secret-0123456789abcdef";
export const AUTH_TOKEN = "test_auth_token_0000000000000000";
export const BASE = "https://drill.example";

export class FakeClock implements Clock {
  constructor(public at: Date) {}
  now(): Date {
    return new Date(this.at);
  }
  setTimer(): { cancel(): void } {
    return { cancel() {} };
  }
  advance(ms: number): void {
    this.at = new Date(this.at.getTime() + ms);
  }
}

export class FakeMemory implements ParentMemory {
  readonly seen: DrillObservation[] = [];
  async record(_h: string, o: DrillObservation): Promise<void> {
    this.seen.push(o);
  }
  async recall(): Promise<DrillObservation[]> {
    return [...this.seen];
  }
}

export const logSpy = () => {
  const lines: { level: string; o: object; m?: string }[] = [];
  return {
    lines,
    info: (o: object, m?: string) => void lines.push({ level: "info", o, m }),
    warn: (o: object, m?: string) => void lines.push({ level: "warn", o, m }),
    error: (o: object, m?: string) => void lines.push({ level: "error", o, m }),
  };
};

export function testConfig(over: Record<string, string> = {}): Config {
  return loadConfig({
    TELEPHONY: "fake", PUBLIC_BASE_URL: BASE, OWNER_SECRET, TWILIO_PHONE_NUMBER: "+15005550006", ...over,
  } as NodeJS.ProcessEnv);
}

/** Real-telephony config (signatures checked); the dialer stays fake. */
export function signedConfig(over: Record<string, string> = {}): Config {
  return testConfig({ TELEPHONY: "twilio", TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000000", TWILIO_AUTH_TOKEN: AUTH_TOKEN, ...over });
}

export const sign = (url: string, params: Record<string, string>) => twilio.getExpectedTwilioSignature(AUTH_TOKEN, url, params);

/** 10:00 in Hanoi (03:00 UTC): inside the morning window, outside quiet hours. */
export const HANOI_MORNING = "2026-12-14T03:00:00.000Z";

export const enrollment = (over: Partial<NewEnrollment> = {}): NewEnrollment => ({
  phoneE164: "+84901234567", phoneHash: "hash-lan", parentFirstName: "Lan", childFirstName: "Minh", relationship: "son",
  lang: "vi", region: "VN", tz: "Asia/Ho_Chi_Minh", windows: ["morning", "afternoon"], ...over,
});

export function setup(o: { steps?: FakeStep[]; config?: Config; start?: string; dialer?: FakeDialer; judges?: Record<string, JudgeTarget>; over?: Partial<CallStackDeps> } = {}) {
  const repo = new Repo(openDb(":memory:"));
  const clock = new FakeClock(new Date(o.start ?? HANOI_MORNING));
  const memory = new FakeMemory();
  const dialer = o.dialer ?? new FakeDialer();
  const llm = new SpyLlm(o.steps ?? []);
  const log = logSpy();
  const config = o.config ?? testConfig();
  const judges = o.judges ?? {};
  const stack: CallStack = createCallStack({
    config, repo, llm, dialer, clock, memory, log, rng: () => 0.5,
    judges: { targetFor: (id) => judges[id] ?? null },
    hashPhone: (e164) => `hash:${e164}`,
    amdFallbackMs: 60_000,
    ...o.over,
  });
  return { repo, clock, memory, dialer, llm, log, config, stack };
}

/** An enrollment with stored consent, status active. */
export function activeEnrollment(repo: Repo, over: Partial<NewEnrollment> = {}): string {
  const { id } = repo.createEnrollment(enrollment(over));
  repo.addConsent({ enrollmentId: id, at: HANOI_MORNING, heardTextRedacted: "vâng", agreed: true, windows: ["morning", "afternoon"] });
  repo.setEnrollmentStatus(id, "active");
  return id;
}

/** Schedules a call due now and claims it, as the scheduler's tick would. */
export function claimed(repo: Repo, clock: FakeClock, c: { enrollmentId: string | null; kind: "consent" | "drill" | "coach_callback" | "judge"; scenarioId?: string; variant?: string; attempt?: number }) {
  const id = repo.scheduleCall({ dueAt: clock.now().toISOString(), scenarioId: c.scenarioId ?? null, variant: c.variant ?? null, ...c });
  if (!id) throw new Error("not scheduled");
  repo.claimDueCalls(clock.now(), 10);
  const row = repo.callById(id);
  if (!row) throw new Error("missing");
  return row;
}

export const flush = (ms = 5) => new Promise((r) => setTimeout(r, ms));
