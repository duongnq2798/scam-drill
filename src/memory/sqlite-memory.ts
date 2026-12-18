import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db } from "../domain/db.js";
import { OUTCOMES } from "../domain/types.js";
import type { DrillObservation, ParentMemory } from "./types.js";

const Observation = z.object({
  scenarioId: z.enum(["vn_police", "vn_bank_otp", "vn_child_accident", "us_tax", "us_bank_fraud", "us_grandchild_bail"]),
  variant: z.enum(["easy", "hard"]),
  outcome: z.enum(OUTCOMES),
  signsNoticed: z.array(z.string()),
  signsMissed: z.array(z.string()),
  at: z.string(),
});

/**
 * Parent memory in our own SQLite (the `observations` table), keyed by the HMAC phone hash only. Writes are synchronous
 * statements inside the async methods, so a record has landed by the time `record` returns its promise.
 */
export class SqliteMemory implements ParentMemory {
  constructor(private readonly db: Db) {}

  async record(phoneHash: string, o: DrillObservation, callId?: string): Promise<void> {
    const obs = Observation.parse(o);
    this.db.prepare(`INSERT INTO observations (phone_hash, call_id, json, at) VALUES (?,?,?,?)
      ON CONFLICT(call_id) DO UPDATE SET phone_hash = excluded.phone_hash, json = excluded.json, at = excluded.at`).run(
      phoneHash, callId ?? `memory:${randomUUID()}`, JSON.stringify(obs), obs.at);
  }

  /**
   * Everything recorded for the parent, oldest first (newest last). Only observations of drill calls (ruling R43: consent and
   * coach call-back rows store `passed` too, and must never read as drills); rows that do not parse are skipped.
   */
  async recall(phoneHash: string): Promise<DrillObservation[]> {
    const rows = this.db.prepare(`SELECT o.json FROM observations o LEFT JOIN calls c ON c.id = o.call_id
      WHERE o.phone_hash = ? AND (c.id IS NULL OR c.kind = 'drill') ORDER BY o.at, o.rowid`).all(phoneHash) as { json: string }[];
    const out: DrillObservation[] = [];
    for (const r of rows) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(r.json);
      } catch {
        continue;
      }
      const ok = Observation.safeParse(parsed);
      if (ok.success) out.push(ok.data);
    }
    return out;
  }
}
