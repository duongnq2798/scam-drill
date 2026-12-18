import type { Lang } from "../domain/types.js";
import type { ScenarioId, Variant } from "../scenarios/catalog.js";
import type { PersonaId } from "./personas.js";
import type { SimLine, SimResult } from "./run-sim.js";

export interface RunSpec {
  persona: PersonaId;
  scenarioId: ScenarioId;
  variant: Variant;
  lang: Lang;
}

export interface RunRow {
  spec: RunSpec;
  result: SimResult | null;
  /** checkSim failures; empty = pass. */
  fails: string[];
  /** The run itself crashed (e.g. the parent model failed). */
  error: string | null;
  ms: number;
}

export const passed = (r: RunRow) => r.error === null && r.fails.length === 0;

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** The report row's engine-error cell: the count and the first message, shortened. */
function engineErrors(r: RunRow): string {
  const e = r.result?.errors ?? [];
  if (!e.length) return "0";
  const first = e[0]!.length > 60 ? `${e[0]!.slice(0, 57)}...` : e[0]!;
  return `${e.length}: ${cell(first)}`;
}

export function transcriptLines(t: SimLine[]): string[] {
  return t.map((l) => `> **${l.speaker}:** ${l.text}`);
}

export function runTitle(i: number, s: RunSpec): string {
  return `${i}. ${s.persona} × ${s.scenarioId} × ${s.variant} (${s.lang})`;
}

/** Ruling R72: how many scammer sentences the speech guard held back across the batch, by pattern label. */
function heldBackSummary(rows: RunRow[]): string {
  const labels = rows.flatMap((r) => r.result?.blocked ?? []);
  const runs = rows.filter((r) => r.result?.blocked?.length).length;
  if (!labels.length) return "Scammer sentences held back by the speech guard: 0.";
  const counts = new Map<string, number>();
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  const by = [...counts].map(([l, n]) => `${l}: ${n}`).join(", ");
  return `Scammer sentences held back by the speech guard: ${labels.length}, in ${runs} run(s) (${by}).`;
}

/** The markdown report for a batch: a table of every run, then each failure quoted with its transcript. */
export function simReport(rows: RunRow[], meta: { date: string; model: string }): string {
  const ok = rows.filter(passed).length;
  const out: string[] = [
    `# Simulated parents: ${meta.date}`,
    "",
    `Model: ${meta.model} (scammer, coach and simulated parent). Runs: ${rows.length}. Passed: ${ok}. Failed: ${rows.length - ok}.`,
    "",
    heldBackSummary(rows),
    "",
    "| # | Persona | Scenario | Variant | Lang | Outcome | Ended by | Voice changes | Engine errors | Held back | Result |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  rows.forEach((r, i) => {
    const s = r.spec;
    const res = r.result;
    const verdict = r.error ? "ERROR" : r.fails.length ? `FAIL (${r.fails.length})` : "pass";
    out.push(`| ${i + 1} | ${s.persona} | ${s.scenarioId} | ${s.variant} | ${s.lang} | ${res?.outcome ?? "-"} | ${res?.endedBy ?? "-"} | ${res?.phaseChanges ?? "-"} | ${engineErrors(r)} | ${res?.blocked?.length ?? 0} | ${verdict} |`);
  });
  const bad = rows.map((r, i) => ({ r, i })).filter(({ r }) => !passed(r));
  out.push("", "## Failures", "");
  if (!bad.length) out.push("None: every run passed.");
  for (const { r, i } of bad) {
    out.push(`### ${runTitle(i + 1, r.spec)}`, "");
    if (r.error) out.push(`- run error: ${cell(r.error)}`);
    for (const f of r.fails) out.push(`- ${cell(f)}`);
    if (r.result?.errors?.length) out.push(`- engine errors: ${r.result.errors.map(cell).join("; ")}`);
    if (r.result) out.push("", ...transcriptLines(r.result.transcript));
    out.push("");
  }
  return `${out.join("\n")}\n`;
}
