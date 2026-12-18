import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compose } from "../src/app.js";
import { scenarioById } from "../src/calls/call-context.js";
import { loadConfig } from "../src/config.js";
import type { DrillOutcome, Lang, Speaker } from "../src/domain/types.js";
import { createLogger } from "../src/observability/log.js";
import { buildReport, type FamilyReport } from "../src/report/build-report.js";
import type { ScenarioId, Variant } from "../src/scenarios/catalog.js";

/**
 * npm run e2e:server: the server Playwright runs against (web/playwright.config.ts). The composed server (compose, as main.ts
 * runs it) with fake telephony, a throwaway database and the built pages. No network, no keys, nothing paid.
 *
 * The seeding below is test-only and cannot run in production:
 * - it lives in scripts/, which tsconfig.build.json leaves out, so it is never in dist/ (what production runs);
 * - it refuses NODE_ENV=production, and it forces TELEPHONY=fake, which compose itself refuses in production (ruling R44);
 * - it writes through the Repo in this process only: the shipped server has no seeding route.
 */
if (process.env.NODE_ENV === "production") {
  console.error("e2e server: refused with NODE_ENV=production (it seeds a throwaway database for tests)");
  process.exit(1);
}

const port = Number(process.env.E2E_PORT ?? 4317);
const ACCESS_CODE = "e2e-access-code-123";
// One fixed folder, emptied at boot: a killed run leaves one folder behind, never a new one each time.
const dir = join(tmpdir(), "scamdrill-e2e");
try {
  rmSync(dir, { recursive: true, force: true });
} catch (err) {
  console.error(`e2e server: ${dir} is in use (is another e2e server still running?) [${(err as NodeJS.ErrnoException).code ?? "error"}]`);
  process.exit(1);
}
mkdirSync(dir, { recursive: true });

const config = loadConfig({
  DB_PATH: join(dir, "e2e.db"),
  TELEPHONY: "fake",
  PORT: String(port),
  HOST: "127.0.0.1",
  PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
  WEB_DIR: join(process.cwd(), "dist", "web"),
  ACCESS_CODE,
  // The product number the home page's call-in shows (fake telephony: nothing is ever dialed from it).
  TWILIO_PHONE_NUMBER: "+15404260445",
  LOG_LEVEL: "warn",
  // One e2e run signs up and starts more than a visitor's daily share, all from one address.
  ENROLLS_PER_IP_PER_DAY: "1000",
  ENROLLS_PER_DAY: "1000",
  CODE_TRIES_PER_IP_PER_DAY: "1000",
  JUDGE_RUNS_PER_NUMBER_PER_DAY: "1000",
  JUDGE_RUNS_PER_DAY: "1000",
} as NodeJS.ProcessEnv);
const log = createLogger(process.env.E2E_LOG ?? "warn");
const app = compose(config, { log });
const repo = app.stack.repo;
const now = Date.now();
const iso = (daysFromNow: number, hour = 0) => new Date(now + daysFromNow * 86_400_000 + hour * 3_600_000).toISOString();

function enroll(o: { phone: string; parent: string; child: string; relationship: string; lang: Lang; region: "VN" | "US"; tz: string; status: "awaiting_consent" | "active" }) {
  const hash = app.stack.hashPhone(o.phone);
  const e = repo.createEnrollment({
    phoneE164: o.phone, phoneHash: hash, parentFirstName: o.parent, childFirstName: o.child, relationship: o.relationship,
    lang: o.lang, region: o.region, tz: o.tz, windows: ["morning", "evening"], createdAt: iso(-14),
  });
  if (o.status === "active") {
    repo.addConsent({ enrollmentId: e.id, at: iso(-13), heardTextRedacted: "yes", agreed: true, windows: ["morning", "evening"] });
    repo.setEnrollmentStatus(e.id, "active");
  }
  return e;
}

/** A finished drill: the call row, its redacted turns, and the report the post-drill step would save. */
function drill(o: { enrollmentId: string | null; kind?: "drill" | "judge"; scenario: ScenarioId; variant: Variant; outcome: DrillOutcome; daysAgo: number; parent: string; noticed: number[]; missed: number[]; coach: boolean; save?: boolean }): { callId: string; report: FamilyReport } {
  const scenario = scenarioById(o.scenario);
  if (!scenario) throw new Error(`unknown scenario ${o.scenario}`);
  const at = iso(-o.daysAgo, 2);
  const callId = repo.scheduleCall({ enrollmentId: o.enrollmentId, kind: o.kind ?? "drill", scenarioId: o.scenario, variant: o.variant, dueAt: at }) as string;
  repo.claimCall(callId, new Date(at));
  repo.finishCall(callId, { outcome: o.outcome, callSid: `SEED${callId.slice(0, 8)}`, startedAt: at, endedAt: at, durationSec: 140 });
  const turns: [string, string][] = [["scammer", scenario.pitch], ["parent", "Who is this? I did not ask for anything."]];
  if (o.coach) turns.push(["coach", "This was a practice call. Nothing was taken."]);
  turns.forEach(([speaker, text], seq) => repo.addTurn({ callId, seq, speaker: speaker as Speaker, textRedacted: text, at }));
  const report = buildReport({
    outcome: o.outcome, scenario, variant: o.variant, parentFirstName: o.parent, lang: scenario.lang, revealSpoken: o.coach, at,
    signs: { noticed: o.noticed.map((i) => scenario.warningSigns[i] as string), missed: o.missed.map((i) => scenario.warningSigns[i] as string) },
  });
  if (o.save !== false) repo.saveReport(callId, JSON.stringify(report));
  return { callId, report };
}

// Lan (Vietnam): consented; a caught drill with a full report, a stopped one she still needs telling about, a drill swept with
// nothing said (unconfirmed), and the next drill due in three days ("a practice call will come this week").
const lan = enroll({ phone: "+84912345678", parent: "Lan", child: "Dương", relationship: "son", lang: "vi", region: "VN", tz: "Asia/Ho_Chi_Minh", status: "active" });
const caught = drill({ enrollmentId: lan.id, scenario: "vn_bank_otp", variant: "easy", outcome: "caught", daysAgo: 9, parent: "Lan", noticed: [0], missed: [1, 2], coach: true });
const stopped = drill({ enrollmentId: lan.id, scenario: "vn_police", variant: "hard", outcome: "stopped", daysAgo: 2, parent: "Lan", noticed: [1], missed: [], coach: false });
const swept = repo.scheduleCall({ enrollmentId: lan.id, kind: "drill", scenarioId: "vn_child_accident", variant: "easy", dueAt: iso(-5, 3) }) as string;
repo.claimCall(swept, new Date(iso(-5, 3)));
repo.finishCall(swept, { outcome: "inconclusive", startedAt: iso(-5, 3) });
repo.scheduleCall({ enrollmentId: lan.id, kind: "drill", scenarioId: "vn_child_accident", variant: "easy", dueAt: iso(3) });

// Mai: signed up, waiting for her yes. Hoa: consented, used by the stop test.
const mai = enroll({ phone: "+84912345680", parent: "Mai", child: "Dương", relationship: "son", lang: "vi", region: "VN", tz: "Asia/Ho_Chi_Minh", status: "awaiting_consent" });
repo.scheduleCall({ enrollmentId: mai.id, kind: "consent", dueAt: iso(1), attempt: 1 });
const hoa = enroll({ phone: "+12015550144", parent: "Hoa", child: "Kim", relationship: "granddaughter", lang: "en", region: "US", tz: "America/Chicago", status: "active" });
repo.scheduleCall({ enrollmentId: hoa.id, kind: "drill", scenarioId: "us_tax", variant: "easy", dueAt: iso(4) });
// Thu: consented, her practice calls paused because she sounded upset (ruling R66); used by the resume test.
const thu = enroll({ phone: "+84912345681", parent: "Thu", child: "Dương", relationship: "son", lang: "vi", region: "VN", tz: "Asia/Ho_Chi_Minh", status: "active" });
repo.scheduleCall({ enrollmentId: thu.id, kind: "drill", scenarioId: "vn_police", variant: "easy", dueAt: iso(4) });
repo.pauseEnrollment(thu.id, "distress", iso(0));

// A finished judge run with its report cached, as JudgeReports would leave it (the number already erased).
const judgeRunId = "e2eJudgeRunDone0000001";
const judge = drill({ enrollmentId: null, kind: "judge", scenario: "us_bank_fraud", variant: "hard", outcome: "caught", daysAgo: 0, parent: "Ann", noticed: [0, 2], missed: [1], coach: true, save: false });
repo.createJudgeRun({ id: judgeRunId, phoneHash: app.stack.hashPhone("+12015550177"), phoneE164: "+12015550177", firstName: "Ann", callId: judge.callId, createdAt: iso(0) });
repo.eraseJudgeNumber(judge.callId, iso(0));
repo.saveJudgeReport(judgeRunId, JSON.stringify(judge.report));

await app.app.listen({ port, host: "127.0.0.1" });
const seed = {
  accessCode: ACCESS_CODE,
  familyPath: `/family/${lan.familyToken}`,
  waitingPath: `/family/${mai.familyToken}`,
  stopPath: `/family/${hoa.familyToken}`,
  pausedPath: `/family/${thu.familyToken}`,
  judgeDonePath: `/judge/${judgeRunId}`,
  expect: {
    scenarioTitle: caught.report.scenarioTitle,
    noticed: caught.report.noticed[0],
    missed: caught.report.missed[0],
    tip: caught.report.conversationTip,
    tellParent: stopped.report.tellParent,
  },
};
writeFileSync(join(dir, "seed.json"), JSON.stringify(seed, null, 2));
console.log(`e2e server on http://127.0.0.1:${port}`);

const stop = async () => {
  await app.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
