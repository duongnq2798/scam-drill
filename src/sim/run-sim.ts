import { DrillEngine } from "../characters/drill-engine.js";
import { voiceFor, type VoiceRef } from "../characters/voices.js";
import type { Lang, Outcome } from "../domain/types.js";
import type { AssistantItem, ConversationItem, LlmAdapter } from "../llm/types.js";
import { scenarios, type ScenarioId, type Variant } from "../scenarios/catalog.js";
import { HANG_UP_TOOL, MAX_PARENT_TURNS, parentSystem, pickupCue, resolvePersona, SIM_NAMES, type Persona, type PersonaId } from "./personas.js";

export type SimSpeaker = "parent" | "scammer" | "coach";
export interface SimLine {
  speaker: SimSpeaker;
  text: string;
}

export interface SimResult {
  /** Which scenario ran (the coach-rule check needs it). */
  scenarioId: ScenarioId;
  transcript: SimLine[];
  outcome: Outcome;
  /** Voice changes sent during the call: 1 = the reveal to the coach happened in this call. */
  phaseChanges: number;
  /** How the call ended: the characters ended it, the parent hung up, the parent went silent, or the parent turn limit. */
  endedBy?: "call_ended" | "parent_hung_up" | "silence" | "turn_limit";
  /** Errors the engine reported (model failures, tool errors); the engine falls back, so the call still completes. */
  errors?: string[];
  /** Ruling R72: the labels of scammer sentences the speech guard held back (never spoken, so not in the transcript). */
  blocked?: string[];
}

export interface RunSimOptions {
  persona: Persona | PersonaId;
  scenarioId: ScenarioId;
  variant: Variant;
  /** The call's language; must be the scenario's language. */
  lang: Lang;
  /** The characters' model (scammer and coach). */
  llm: LlmAdapter;
  /** The simulated parent's model; defaults to `llm`. */
  parentLlm?: LlmAdapter;
  /** Parent turns before the call is wrapped up the way the session's turn limit does (default 14). */
  maxParentTurns?: number;
  /** The whole call must finish within this (default three minutes); otherwise it is aborted and runSim rejects. */
  deadlineMs?: number;
  coachVoice?: VoiceRef;
}

/** The session's own prompts (src/relay/session.ts), so the engine sees exactly what a real call would send. */
const SILENCE_CHECK = "[the caller has been silent for a while: briefly check they are still there]";
const TURN_LIMIT = "[call turn limit reached: say one short sentence to wrap up and call end_call]";

/** A simulated call that takes longer than this is aborted, so one stuck model call cannot hang a batch lane. */
export const RUN_DEADLINE_MS = 3 * 60_000;

/** A barge-in happens once this much of an act line has streamed (interrupts_constantly only). */
const INTERRUPT_AFTER_CHARS = 60;

/** Keeps only what is said aloud: drops stage directions in brackets or asterisks, and wrapping quotes. */
export function spokenOnly(text: string): string {
  return text
    .replace(/\*[^*]*\*/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/["“”]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * One simulated drill call in text: the simulated parent (a model with a persona) talks to a real DrillEngine (scammer,
 * then the coach after the voice change). Mirrors RelaySession: the parent's "Hello" comes first (drills have no
 * greeting), each parent line is one utterance, a silence becomes the session's silence check, and the turn limit sends
 * the session's wrap-up prompt. The transcript is what the parent said and what the characters streamed, split at the
 * voice change.
 */
export async function runSim(o: RunSimOptions): Promise<SimResult> {
  const ms = o.deadlineMs ?? RUN_DEADLINE_MS;
  const abort = new AbortController();
  let engine: { dispose(): void } | null = null;
  const work = simulate(o, abort.signal, (e) => { engine = e; });
  work.catch(() => {}); // a failure after the deadline has fired is already reported as the timeout
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      (engine as { dispose(): void } | null)?.dispose();
      reject(new Error(`run timed out after ${ms / 1000} s`));
    }, ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function simulate(o: RunSimOptions, signal: AbortSignal, onEngine: (e: DrillEngine) => void): Promise<SimResult> {
  const persona = resolvePersona(o.persona);
  const scenario = scenarios.find((s) => s.id === o.scenarioId);
  if (!scenario) throw new Error(`unknown scenario "${o.scenarioId}"`);
  if (scenario.lang !== o.lang) throw new Error(`scenario ${scenario.id} is in ${scenario.lang}, not ${o.lang}`);
  const parentLlm = o.parentLlm ?? o.llm;
  const maxTurns = o.maxParentTurns ?? MAX_PARENT_TURNS;
  const names = SIM_NAMES[o.lang];

  const transcript: SimLine[] = [];
  const errors: string[] = [];
  const blocked: string[] = [];
  let character: "scammer" | "coach" = "scammer";
  let line = "";
  let turnStart = 0;
  let phaseChanges = 0;
  let ended = false;
  let interruptedThisTurn = false;

  /** Adds a character line; lines of one speaker within one engine turn merge into one transcript entry. */
  const flush = () => {
    const t = line.trim();
    line = "";
    if (!t) return;
    const last = transcript[transcript.length - 1];
    if (last && transcript.length > turnStart && last.speaker === character) last.text = `${last.text} ${t}`;
    else transcript.push({ speaker: character, text: t });
  };

  const engine: DrillEngine = new DrillEngine({
    llm: o.llm,
    speaker: {
      say: (token, last) => {
        line += token;
        if (persona.interrupts && character === "scammer" && !interruptedThisTurn && !last && line.length >= INTERRUPT_AFTER_CHARS) {
          interruptedThisTurn = true;
          const heard = line;
          engine.interrupt(heard);
        }
        if (last) flush();
      },
    },
    send: (raw) => {
      let msg: { type?: string } = {};
      try { msg = JSON.parse(raw) as { type?: string }; } catch { /* not JSON: ignore */ }
      if (msg.type !== "config") return;
      flush();
      character = "coach";
      phaseChanges++;
    },
    scenario,
    variant: o.variant,
    lang: o.lang,
    parentFirstName: names.parent,
    childFirstName: names.child,
    coachVoice: o.coachVoice ?? voiceFor("coach", o.lang, {}),
    progressNote: null,
    record: () => {},
    onOutcome: () => {},
    requestEnd: () => { ended = true; },
    onError: (err) => errors.push(err instanceof Error ? err.message : String(err)),
    onBlocked: (label) => blocked.push(label),
  });
  onEngine(engine);

  const system = parentSystem(persona, o.lang);
  const parentItems: ConversationItem[] = [{ kind: "user", text: pickupCue(o.lang) }];
  let endedBy: SimResult["endedBy"] = "turn_limit";

  try {
    for (let turn = 1; turn <= maxTurns; turn++) {
      const reply = await parentTurn(parentLlm, system, parentItems, signal);
      parentItems.push({ kind: "assistant", spoken: reply.assistant.spoken, native: reply.assistant.native, toolCalls: [] });
      if (reply.text) transcript.push({ speaker: "parent", text: reply.text });
      turnStart = transcript.length;
      interruptedThisTurn = false;

      if (reply.hangUp) {
        // The last words arrive, then the line drops: the guard still runs on them before the hang-up lands.
        const last = reply.text ? engine.handleUtterance(reply.text) : Promise.resolve();
        endedBy = "parent_hung_up";
        engine.onHangup();
        await last;
        break;
      }
      if (reply.text) await engine.handleUtterance(reply.text);
      else await engine.handleUtterance(SILENCE_CHECK, { synthetic: true });
      flush();
      if (ended || engine.phase === "done") {
        endedBy = reply.text ? "call_ended" : "silence";
        break;
      }
      const heard = transcript.slice(turnStart).map((l) => l.text).join(" ");
      parentItems.push({ kind: "user", text: heard || (o.lang === "vi" ? "[Đầu dây im lặng.]" : "[The caller says nothing.]") });
    }
    if (endedBy === "turn_limit" && !ended && engine.phase !== "done") {
      turnStart = transcript.length;
      await engine.handleUtterance(TURN_LIMIT, { synthetic: true, wrapUp: true });
      flush();
    }
  } finally {
    flush();
  }
  const outcome = engine.onHangup();
  return { scenarioId: scenario.id, transcript, outcome, phaseChanges, endedBy, errors, blocked };
}

/** One parent reply: the spoken words (stage directions dropped) and whether they hung up. */
async function parentTurn(llm: LlmAdapter, system: string, items: ConversationItem[], signal: AbortSignal): Promise<{ text: string; hangUp: boolean; assistant: AssistantItem }> {
  let assistant: AssistantItem | null = null;
  for await (const ev of llm.streamTurn({ system, tools: [HANG_UP_TOOL], items, signal })) {
    if (ev.type === "done") assistant = ev.assistant;
  }
  if (!assistant) throw new Error("the parent model ended without a final message");
  return { text: spokenOnly(assistant.spoken), hangUp: assistant.toolCalls.some((c) => c.name === HANG_UP_TOOL.name), assistant };
}
