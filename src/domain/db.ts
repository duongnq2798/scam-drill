import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

// src/domain/db.ts and dist/src/domain/db.js both sit two levels below the folder that holds db/ (the build copies db/schema.sql into dist/db/).
const SCHEMA = readFileSync(new URL("../../db/schema.sql", import.meta.url), "utf8");

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  addMissingColumns(db);
  db.exec(SCHEMA);
  return db;
}

/** Columns added after a table first shipped: `CREATE TABLE IF NOT EXISTS` never adds them to a database file that already exists. */
const ADDED_COLUMNS: readonly [table: string, column: string, type: string][] = [
  ["judge_runs", "phone_e164", "TEXT"],
  ["judge_runs", "first_name", "TEXT"],
  ["judge_runs", "report_json", "TEXT"],
  // Ruling R66. An older file keeps its old status CHECK, so 'paused' needs a fresh DB there (R33: every deploy starts fresh).
  ["enrollments", "pause_reason", "TEXT"],
  // R76 review: the coach call-back after a refusal before the pitch praises the refusal.
  ["calls", "refused_early", "INTEGER NOT NULL DEFAULT 0"],
];

function addMissingColumns(db: Db): void {
  for (const [table, column, type] of ADDED_COLUMNS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (cols.length > 0 && !cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

const depth = new WeakMap<Db, number>();

/** Runs fn in a transaction; nested calls become SAVEPOINTs. fn must be synchronous. */
export function inTransaction<T>(db: Db, fn: () => T): T {
  const level = depth.get(db) ?? 0;
  const savepoint = `sp_${level}`;
  db.exec(level === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
  depth.set(db, level + 1);
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error("inTransaction callback must be synchronous");
    db.exec(level === 0 ? "COMMIT" : `RELEASE ${savepoint}`);
    return result;
  } catch (err) {
    db.exec(level === 0 ? "ROLLBACK" : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
    throw err;
  } finally {
    depth.set(db, level);
  }
}
