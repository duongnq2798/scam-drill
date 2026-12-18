import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { inTransaction, openDb } from "../../src/domain/db.js";

const setup = () => {
  const db = openDb(":memory:");
  db.exec("CREATE TABLE t (n INTEGER)");
  const count = () => Number((db.prepare("SELECT COUNT(*) AS c FROM t").get() as { c: number }).c);
  const add = (n: number) => db.prepare("INSERT INTO t VALUES (?)").run(n);
  return { db, count, add };
};

describe("inTransaction", () => {
  it("commits and returns the callback result", () => {
    const { db, count, add } = setup();
    expect(inTransaction(db, () => { add(1); return "ok"; })).toBe("ok");
    expect(count()).toBe(1);
  });

  it("rolls back on throw and rethrows", () => {
    const { db, count, add } = setup();
    expect(() => inTransaction(db, () => { add(1); throw new Error("boom"); })).toThrow("boom");
    expect(count()).toBe(0);
    inTransaction(db, () => add(2)); // depth was reset: a new transaction can begin
    expect(count()).toBe(1);
  });

  it("a failing nested block rolls back only its own writes", () => {
    const { db, count, add } = setup();
    inTransaction(db, () => {
      add(1);
      expect(() => inTransaction(db, () => { add(2); throw new Error("inner"); })).toThrow("inner");
      add(3);
    });
    expect(count()).toBe(2);
    expect((db.prepare("SELECT n FROM t ORDER BY n").all() as { n: number }[]).map((r) => r.n)).toEqual([1, 3]);
  });

  it("an outer failure rolls back committed nested work", () => {
    const { db, count, add } = setup();
    expect(() => inTransaction(db, () => { inTransaction(db, () => add(1)); throw new Error("outer"); })).toThrow("outer");
    expect(count()).toBe(0);
  });

  it("refuses an async callback, rolls back and leaves no open transaction", () => {
    const { db, count, add } = setup();
    expect(() => inTransaction(db, (async () => { add(1); }) as () => unknown)).toThrow("must be synchronous");
    expect(count()).toBe(0);
    inTransaction(db, () => add(2));
    expect(count()).toBe(1);
  });
});

describe("openDb", () => {
  it("adds the judge_runs columns to a database file made before they existed", () => {
    const dir = mkdtempSync(join(tmpdir(), "scamdrill-db-"));
    try {
      const path = join(dir, "old.db");
      const old = new DatabaseSync(path);
      old.exec("CREATE TABLE judge_runs (id TEXT PRIMARY KEY, phone_hash TEXT NOT NULL, call_id TEXT, created_at TEXT NOT NULL, erased_at TEXT)");
      old.close();
      const db = openDb(path);
      const cols = (db.prepare("PRAGMA table_info(judge_runs)").all() as { name: string }[]).map((c) => c.name);
      expect(cols).toEqual(expect.arrayContaining(["phone_e164", "first_name", "report_json"]));
      db.close();
      openDb(path).close(); // a second open changes nothing
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
