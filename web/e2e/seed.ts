import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What scripts/e2e-server.ts seeded through the Repo, written next to its database once it listens. */
export interface E2eSeed {
  accessCode: string;
  /** Lan: active, three drills (caught with a report, stopped with "please tell", one unconfirmed) and a drill due this week. */
  familyPath: string;
  /** Mai: waiting for her yes, no drills yet. */
  waitingPath: string;
  /** Hoa: active, used by the stop test only. */
  stopPath: string;
  /** Thu: practice calls paused after she sounded upset; used by the resume test. */
  pausedPath: string;
  /** A finished judge run with its report. */
  judgeDonePath: string;
  /** Texts the family report must show. */
  expect: { scenarioTitle: string; noticed: string; missed: string; tip: string; tellParent: string };
}

export const SEED_FILE = join(tmpdir(), "scamdrill-e2e", "seed.json");

export const readSeed = (): E2eSeed => JSON.parse(readFileSync(SEED_FILE, "utf8")) as E2eSeed;
