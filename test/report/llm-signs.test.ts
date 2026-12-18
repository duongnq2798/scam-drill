import { describe, expect, it } from "vitest";
import { FakeLlm } from "../../src/llm/fake.js";
import { LlmSigns } from "../../src/report/llm-signs.js";
import { scenarios } from "../../src/scenarios/catalog.js";
import { SpyLlm } from "../support/spy-llm.js";

const tax = scenarios.find((s) => s.id === "us_tax")!;
const turns = [
  { speaker: "scammer", text: "This is the Federal Revenue Office. A warrant has been prepared." },
  { speaker: "parent", text: "Arrest me? I will call my son first." },
  { speaker: "coach", text: "This was a practice call. The caller threatened arrest and rushed you." },
];
const signsCall = (input: unknown) => ({ toolCalls: [{ id: "s1", name: "report_signs", input }] });

describe("LlmSigns", () => {
  it("LlmSigns drops signs not in the scenario's list", async () => {
    const llm = new FakeLlm([signsCall({ noticed: ["Threatened arrest", "Asked for a gift card"], missed: ["Rushed a decision"] })]);
    const signs = await new LlmSigns({ llm }).extract({ turns, scenario: tax, lang: "en" });
    expect(signs).toEqual({ noticed: ["Threatened arrest"], missed: ["Rushed a decision"] });
  });

  it("makes one call, offers only the scenario's labels and never shows the coach's lines", async () => {
    const llm = new SpyLlm([signsCall({ noticed: [], missed: [] })]);
    await new LlmSigns({ llm }).extract({ turns, scenario: tax, lang: "en" });
    expect(llm.systems).toHaveLength(1);
    expect(llm.toolNames[0]).toEqual(["report_signs"]);
    const prompt = JSON.stringify(llm.requests[0]);
    expect(prompt).toContain("A warrant has been prepared");
    expect(prompt).not.toContain("This was a practice call");
    for (const s of tax.warningSigns) expect(llm.systems[0]).toContain(s);
  });

  it("accepts the JSON as text too, matching labels without regard to case", async () => {
    const llm = new FakeLlm([{ text: ['```json\n{"noticed":["threatened ARREST"],"missed":[]}\n```'] }]);
    expect(await new LlmSigns({ llm }).extract({ turns, scenario: tax, lang: "en" })).toEqual({ noticed: ["Threatened arrest"], missed: [] });
  });

  it("falls back to empty signs when the call fails or returns nothing valid", async () => {
    const empty = { noticed: [], missed: [] };
    const failing = new FakeLlm([{ throws: new Error("overloaded") }]);
    expect(await new LlmSigns({ llm: failing }).extract({ turns, scenario: tax, lang: "en" })).toEqual(empty);
    const junk = new FakeLlm([{ text: ["I think they did well."] }]);
    expect(await new LlmSigns({ llm: junk }).extract({ turns, scenario: tax, lang: "en" })).toEqual(empty);
    const wrong = new FakeLlm([signsCall({ noticed: "Threatened arrest" })]);
    expect(await new LlmSigns({ llm: wrong }).extract({ turns, scenario: tax, lang: "en" })).toEqual(empty);
  });

  it("no turns: no call", async () => {
    const llm = new SpyLlm([]);
    expect(await new LlmSigns({ llm }).extract({ turns: [], scenario: tax, lang: "en" })).toEqual({ noticed: [], missed: [] });
    expect(llm.systems).toHaveLength(0);
  });
});
