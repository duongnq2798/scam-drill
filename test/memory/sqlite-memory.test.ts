import { describe, expect, it } from "vitest";
import { openDb } from "../../src/domain/db.js";
import { Repo } from "../../src/domain/repo.js";
import { SqliteMemory } from "../../src/memory/sqlite-memory.js";
import type { DrillObservation } from "../../src/memory/types.js";

const obs = (over: Partial<DrillObservation> = {}): DrillObservation => ({
  scenarioId: "vn_police", variant: "easy", outcome: "passed", signsNoticed: ["Threatened arrest or a summons"], signsMissed: [],
  at: "2026-12-01T03:00:00.000Z", ...over,
});

describe("SqliteMemory", () => {
  it("SqliteMemory recalls what it recorded, newest last", async () => {
    const memory = new SqliteMemory(openDb(":memory:"));
    const second = obs({ scenarioId: "vn_bank_otp", outcome: "caught", at: "2026-12-09T03:00:00.000Z" });
    const first = obs({ at: "2026-12-01T03:00:00.000Z" });
    await memory.record("hash-a", second);
    await memory.record("hash-a", first);
    expect(await memory.recall("hash-a")).toEqual([first, second]);
  });

  it("keeps parents apart by phone hash and stores no number", async () => {
    const db = openDb(":memory:");
    const memory = new SqliteMemory(db);
    await memory.record("hash-a", obs());
    expect(await memory.recall("hash-b")).toEqual([]);
    const rows = db.prepare("SELECT * FROM observations").all();
    // call_id is a random UUID, which can hold 8 digits in a row by chance: it is not a number, so it is left out of the check.
    expect(JSON.stringify(rows, (k, v: unknown) => (k === "call_id" ? undefined : v))).not.toMatch(/\+?\d{8,}/);
  });

  it("a second record for the same call replaces the first (the outcome first, then the signs)", async () => {
    const memory = new SqliteMemory(openDb(":memory:"));
    await memory.record("hash-a", obs({ signsNoticed: [] }), "call-1");
    await memory.record("hash-a", obs({ signsNoticed: ["Rushed a decision"] }), "call-1");
    const all = await memory.recall("hash-a");
    expect(all).toHaveLength(1);
    expect(all[0]?.signsNoticed).toEqual(["Rushed a decision"]);
  });

  it("recalls only observations of drill calls (ruling R43) and skips rows that do not parse", async () => {
    const db = openDb(":memory:");
    const repo = new Repo(db);
    const consent = repo.scheduleCall({ enrollmentId: null, kind: "consent", dueAt: "2026-12-01T03:00:00.000Z" })!;
    const drill = repo.scheduleCall({ enrollmentId: null, kind: "drill", dueAt: "2026-12-02T03:00:00.000Z" })!;
    const memory = new SqliteMemory(db);
    await memory.record("hash-a", obs({ at: "2026-12-01T03:00:00.000Z" }), consent);
    await memory.record("hash-a", obs({ at: "2026-12-02T03:00:00.000Z", outcome: "caught" }), drill);
    db.prepare("INSERT INTO observations (phone_hash, call_id, json, at) VALUES (?,?,?,?)").run("hash-a", "junk", "{not json", "2026-12-03T00:00:00.000Z");
    const all = await memory.recall("hash-a");
    expect(all.map((o) => o.outcome)).toEqual(["caught"]);
  });

  it("the observations table is indexed by phone hash", () => {
    const db = openDb(":memory:");
    const idx = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'observations'").all() as { sql: string | null }[];
    expect(idx.some((i) => /phone_hash/.test(i.sql ?? ""))).toBe(true);
  });
});
