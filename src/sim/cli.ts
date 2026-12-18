import Anthropic from "@anthropic-ai/sdk";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, type Config } from "../config.js";
import type { Lang } from "../domain/types.js";
import { AnthropicAdapter, anthropicOptions } from "../llm/anthropic.js";
import type { LlmAdapter } from "../llm/types.js";
import { scenarios, type ScenarioId, type Variant } from "../scenarios/catalog.js";
import { checkSim } from "./checks.js";
import { PERSONA_IDS, personaById, type PersonaId } from "./personas.js";
import { passed, runTitle, simReport, transcriptLines, type RunRow, type RunSpec } from "./report.js";
import { runSim } from "./run-sim.js";

export const USAGE = `Usage:
  npm run sim -- --all [--persona <id>] [--scenario <id>] [--variant easy|hard] [--lang en|vi] [--concurrency <n>] [--deadline <seconds>]
      every persona x scenario x variant (filters optional); writes reports/sim-<YYYY-MM-DD>.md
  npm run sim -- --persona <id> --scenario <id> [--variant easy|hard] [--lang en|vi]
      one run, transcript and checks printed
Needs ANTHROPIC_API_KEY (in .env at the repo root, or in the environment). Twilio is never used.
Personas: ${PERSONA_IDS.join(", ")}
Scenarios: ${scenarios.map((s) => s.id).join(", ")}`;

export const NO_KEY_MESSAGE =
  "ANTHROPIC_API_KEY is not set, so the sim cannot call the model. Put ANTHROPIC_API_KEY=<your key> in .env at the repo root (or export it), then run: npm run sim -- --all. No request was made.";

export interface SimArgs {
  all: boolean;
  help: boolean;
  persona?: PersonaId;
  scenario?: ScenarioId;
  variant?: Variant;
  lang?: Lang;
  concurrency: number;
  /** Per-run deadline in seconds (default three minutes). */
  deadlineSec?: number;
}

export function parseSimArgs(argv: readonly string[]): SimArgs {
  const a: SimArgs = { all: false, help: false, concurrency: 4 };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case "--all": a.all = true; break;
      case "--help": case "-h": a.help = true; break;
      case "--persona": a.persona = personaById(value()).id; break;
      case "--scenario": {
        const v = value();
        if (!scenarios.some((s) => s.id === v)) throw new Error(`unknown scenario "${v}"`);
        a.scenario = v as ScenarioId;
        break;
      }
      case "--variant": {
        const v = value();
        if (v !== "easy" && v !== "hard") throw new Error(`--variant must be easy or hard, not "${v}"`);
        a.variant = v;
        break;
      }
      case "--lang": {
        const v = value();
        if (v !== "en" && v !== "vi") throw new Error(`--lang must be en or vi, not "${v}"`);
        a.lang = v;
        break;
      }
      case "--concurrency": {
        const n = Number(value());
        if (!Number.isInteger(n) || n < 1 || n > 16) throw new Error("--concurrency must be a whole number from 1 to 16");
        a.concurrency = n;
        break;
      }
      case "--deadline": {
        const n = Number(value());
        if (!Number.isFinite(n) || n <= 0) throw new Error("--deadline must be a number of seconds above zero");
        a.deadlineSec = n;
        break;
      }
      default: throw new Error(`unknown argument "${flag}"`);
    }
  }
  if (!a.help && !a.all && (!a.persona || !a.scenario)) throw new Error("give --all, or both --persona and --scenario");
  return a;
}

/** The runs a command asks for. A scenario's language is the call's language (VN → vi, US → en). */
export function planRuns(a: SimArgs): RunSpec[] {
  const scen = scenarios.filter((s) => (!a.scenario || s.id === a.scenario) && (!a.lang || s.lang === a.lang));
  if (a.scenario && a.lang && !scen.length) throw new Error(`scenario ${a.scenario} is not in ${a.lang}`);
  const personaIds = a.persona ? [a.persona] : [...PERSONA_IDS];
  const variants: Variant[] = a.variant ? [a.variant] : a.all ? ["easy", "hard"] : ["easy"];
  const out: RunSpec[] = [];
  for (const persona of personaIds) for (const s of scen) for (const variant of variants) out.push({ persona, scenarioId: s.id, variant, lang: s.lang });
  return out;
}

export interface SimDeps {
  /** Builds the models (default: AnthropicAdapter on LLM_MODEL). Only called once the key is known to be set. */
  makeLlms?: (config: Config) => { characters: LlmAdapter; parent: LlmAdapter };
  now?: () => Date;
  /** Where --all writes its report (default ./reports). */
  outDir?: string;
  log?: (line: string) => void;
  /** Per-run deadline when --deadline is not given (default: runSim's three minutes). */
  deadlineMs?: number;
}

function defaultLlms(config: Config): { characters: LlmAdapter; parent: LlmAdapter } {
  const client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });
  return {
    characters: new AnthropicAdapter(client, anthropicOptions(config)),
    parent: new AnthropicAdapter(client, anthropicOptions(config, { maxTokens: 512 })),
  };
}

const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

async function runOne(spec: RunSpec, llms: { characters: LlmAdapter; parent: LlmAdapter }, deadlineMs?: number): Promise<RunRow> {
  const t0 = Date.now();
  try {
    const result = await runSim({ persona: spec.persona, scenarioId: spec.scenarioId, variant: spec.variant, lang: spec.lang, llm: llms.characters, parentLlm: llms.parent, deadlineMs });
    return { spec, result, fails: checkSim(result, spec.persona), error: null, ms: Date.now() - t0 };
  } catch (err) {
    return { spec, result: null, fails: [], error: err instanceof Error ? err.message : String(err), ms: Date.now() - t0 };
  }
}

/** Runs `work` over `items` with at most `n` at a time, keeping the input order in the output. */
async function pool<T, R>(items: readonly T[], n: number, work: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, lane));
  return out;
}

/** The sim command. Returns the exit code: 0 all runs passed, 1 a run failed, 2 bad arguments or no API key. */
export async function main(argv: readonly string[], env: NodeJS.ProcessEnv, deps: SimDeps = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.log(l));
  let args: SimArgs;
  let specs: RunSpec[];
  try {
    args = parseSimArgs(argv);
    if (args.help) {
      log(USAGE);
      return 0;
    }
    specs = planRuns(args);
  } catch (err) {
    log(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 2;
  }
  // Fail fast, before any client exists: no key, no request (ruling R24).
  if (!env.ANTHROPIC_API_KEY?.trim()) {
    log(NO_KEY_MESSAGE);
    return 2;
  }
  const config = loadConfig(env);
  const llms = (deps.makeLlms ?? defaultLlms)(config);
  const deadlineMs = args.deadlineSec !== undefined ? args.deadlineSec * 1000 : deps.deadlineMs;

  if (!args.all) {
    const row = await runOne(specs[0]!, llms, deadlineMs);
    log(`# ${runTitle(1, row.spec)}`);
    if (row.result) log([...transcriptLines(row.result.transcript), "", `outcome: ${row.result.outcome}, ended by: ${row.result.endedBy}, voice changes: ${row.result.phaseChanges}`].join("\n"));
    if (row.error) log(`run error: ${row.error}`);
    for (const f of row.fails) log(`FAIL ${f}`);
    if (row.result?.errors?.length) log(`engine errors: ${row.result.errors.join("; ")}`);
    log(passed(row) ? "PASS" : "FAILED");
    return passed(row) ? 0 : 1;
  }

  log(`Running ${specs.length} simulated calls on ${config.LLM_MODEL}, ${args.concurrency} at a time...`);
  let done = 0;
  const rows = await pool(specs, args.concurrency, async (spec, i) => {
    const row = await runOne(spec, llms, deadlineMs);
    done++;
    log(`[${done}/${specs.length}] ${runTitle(i + 1, spec)}: ${row.result?.outcome ?? "error"} ${passed(row) ? "pass" : "FAIL"}`);
    return row;
  });
  const date = localDate((deps.now ?? (() => new Date()))());
  const dir = deps.outDir ?? "reports";
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `sim-${date}.md`);
  writeFileSync(file, simReport(rows, { date, model: config.LLM_MODEL }), "utf8");
  const ok = rows.filter(passed).length;
  log(`${ok}/${rows.length} passed. Report: ${file}`);
  return ok === rows.length ? 0 : 1;
}
