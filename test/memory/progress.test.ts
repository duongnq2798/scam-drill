import { describe, expect, it } from "vitest";
import { progressNote, progressNoteFrom } from "../../src/memory/progress.js";
import type { DrillObservation, ParentMemory } from "../../src/memory/types.js";

const obs = (over: Partial<DrillObservation> = {}): DrillObservation => ({
  scenarioId: "us_tax", variant: "easy", outcome: "passed", signsNoticed: ["Threatened arrest"], signsMissed: [], at: "2026-12-01T15:00:00.000Z", ...over,
});

describe("progressNote", () => {
  it("progressNote is null on the first drill", () => {
    expect(progressNote([], "en")).toBeNull();
    expect(progressNote([], "vi")).toBeNull();
  });

  it("praises when the last drill passed, naming what they noticed", () => {
    const note = progressNote([obs({ outcome: "caught", at: "2026-11-20T15:00:00.000Z" }), obs()], "en");
    expect(note).toMatch(/last practice call/i);
    expect(note).toContain("Threatened arrest");
  });

  it("is null when the last drill was not passed; calls that never reached the parent do not count", () => {
    expect(progressNote([obs(), obs({ outcome: "caught", at: "2026-12-09T15:00:00.000Z" })], "en")).toBeNull();
    expect(progressNote([obs(), obs({ outcome: "no_answer", at: "2026-12-09T15:00:00.000Z" })], "vi")).not.toBeNull();
  });

  it("progressNoteFrom reads memory and ignores the drill being coached (at or after `before`)", async () => {
    const memory: ParentMemory = { record: async () => {}, recall: async () => [obs({ at: "2026-12-10T15:00:00.000Z" })] };
    const note = progressNoteFrom(memory);
    expect(await note("hash", "en", new Date("2026-12-10T15:00:00.000Z"))).toBeNull();
    expect(await note("hash", "en", new Date("2026-12-11T15:00:00.000Z"))).not.toBeNull();
  });
});
