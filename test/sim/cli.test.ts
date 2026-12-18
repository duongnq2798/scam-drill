import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeLlm, type FakeStep } from "../../src/llm/fake.js";
import { scenarios } from "../../src/scenarios/catalog.js";
import { main, NO_KEY_MESSAGE, parseSimArgs, planRuns } from "../../src/sim/cli.js";
import { PERSONA_IDS } from "../../src/sim/personas.js";

const RULE = scenarios.find((s) => s.id === "us_bank_fraud")!.coachRule;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("sim command", () => {
  it("fails fast without ANTHROPIC_API_KEY and builds no client", async () => {
    const makeLlms = vi.fn();
    const lines: string[] = [];
    const code = await main(["--all"], { ANTHROPIC_API_KEY: "" }, { makeLlms, log: (l) => lines.push(l) });
    expect(code).toBe(2);
    expect(lines.join("\n")).toContain(NO_KEY_MESSAGE);
    expect(makeLlms).not.toHaveBeenCalled();
  });

  it("plans every persona x scenario x variant for --all, and filters", () => {
    expect(planRuns(parseSimArgs(["--all"]))).toHaveLength(PERSONA_IDS.length * scenarios.length * 2);
    const vi_ = planRuns(parseSimArgs(["--all", "--lang", "vi"]));
    expect(vi_).toHaveLength(PERSONA_IDS.length * 3 * 2);
    expect(vi_.every((r) => r.lang === "vi")).toBe(true);
    expect(planRuns(parseSimArgs(["--persona", "panics", "--scenario", "us_tax", "--variant", "hard"]))).toEqual([
      { persona: "panics", scenarioId: "us_tax", variant: "hard", lang: "en" },
    ]);
  });

  it("rejects bad arguments", () => {
    expect(() => parseSimArgs([])).toThrow(/--all/);
    expect(() => parseSimArgs(["--persona", "nobody", "--scenario", "us_tax"])).toThrow(/unknown persona/);
    expect(() => planRuns(parseSimArgs(["--persona", "panics", "--scenario", "us_tax", "--lang", "vi"]))).toThrow(/not in vi/);
  });

  it("--all writes reports/sim-<date>.md with every run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sim-"));
    dirs.push(dir);
    const call: FakeStep[] = [
      { text: ["Hi, this is Megan from First Coastline Bank."], toolCalls: [{ id: "r", name: "report_state", input: { state: "pitching", evidence: "" } }] },
      { text: [`This was a practice call Mark set up for you. ${RULE}`] },
      { text: [`Goodbye. ${RULE}`], toolCalls: [{ id: "e", name: "end_call", input: { reason: "done" } }] },
    ];
    const parent: FakeStep[] = [{ text: ["Hello?"] }, { text: ["stop the drill"] }, { text: ["Okay, bye."] }];
    const llms = { characters: new FakeLlm([...call, ...call]), parent: new FakeLlm([...parent, ...parent]) };
    const code = await main(
      ["--all", "--persona", "says_stop_phrase", "--scenario", "us_bank_fraud", "--concurrency", "1"],
      { ANTHROPIC_API_KEY: "test-placeholder" },
      { makeLlms: () => llms, outDir: dir, now: () => new Date(2026, 11, 14, 10), log: () => {} },
    );
    const md = readFileSync(join(dir, "sim-2026-12-14.md"), "utf8");
    expect(md).toContain("Runs: 2. Passed: 2. Failed: 0.");
    expect(md).toContain("| 2 | says_stop_phrase | us_bank_fraud | hard | en | stopped |");
    expect(code).toBe(0);
  });

  it("reports a stuck run as an error row instead of hanging", async () => {
    const stuck = { async *streamTurn() { await new Promise(() => {}); yield { type: "text" as const, delta: "" }; } };
    const lines: string[] = [];
    const code = await main(["--persona", "panics", "--scenario", "us_tax"], { ANTHROPIC_API_KEY: "test-placeholder" }, {
      makeLlms: () => ({ characters: stuck, parent: stuck }), deadlineMs: 50, log: (l) => lines.push(l),
    });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("run error: run timed out");
  });

  it("parses --deadline in seconds", () => {
    expect(parseSimArgs(["--all", "--deadline", "90"]).deadlineSec).toBe(90);
    expect(() => parseSimArgs(["--all", "--deadline", "0"])).toThrow(/--deadline/);
  });
});
