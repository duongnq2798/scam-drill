import { z } from "zod";
import type { Lang } from "../domain/types.js";
import type { AssistantItem, LlmAdapter, LlmToolDef } from "../llm/types.js";
import type { MiniLog } from "../relay/session.js";
import { redact } from "../safety/redact.js";
import type { Scenario } from "../scenarios/catalog.js";
import { cleanSigns, noSigns, type Signs, type SignsExtractor } from "./signs.js";

const TOOL = "report_signs";
const DEFAULT_TIMEOUT_MS = 60_000;

const Answer = z.object({ noticed: z.array(z.string()).default([]), missed: z.array(z.string()).default([]) });

const LABEL: Record<string, string> = { parent: "Parent", scammer: "Caller" };

function tool(scenario: Scenario): LlmToolDef {
  const list = { type: "array", items: { type: "string", enum: [...scenario.warningSigns] } };
  return {
    name: TOOL,
    description: "Report which of the listed warning signs the parent noticed and which they missed.",
    inputSchema: { type: "object", properties: { noticed: list, missed: list }, required: ["noticed", "missed"], additionalProperties: false },
  };
}

function system(scenario: Scenario, lang: Lang): string {
  return [
    "You review a practice scam phone call that a family set up for an older parent, to write a short report for their adult child.",
    `The call was in ${lang === "vi" ? "Vietnamese" : "English"}. The practice scenario: ${scenario.title}. Numbers were removed from the transcript.`,
    "The transcript ends where the practice caller's act ended. Lines start with Caller: (the practice scammer) or Parent:.",
    "",
    "These are the only warning signs you may use, written exactly like this:",
    ...scenario.warningSigns.map((s) => `- ${s}`),
    "",
    "For each sign the caller actually used in this call, decide:",
    "- noticed: the parent questioned it, pushed back, refused, said they would check with family or call the real number, or named it;",
    "- missed: the parent went along with it or did not react to it.",
    "Leave out signs the caller never used. When unsure, leave the sign out.",
    `Call ${TOOL} exactly once. If you cannot call it, reply with only a JSON object: {"noticed": [...], "missed": [...]}.`,
  ].join("\n");
}

/** The JSON a model wrote as text, with or without a code fence; null when there is none. */
function jsonFromText(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Report signs from our own model (the fallback of spec §5 approach B): one Claude call over the redacted transcript up to the
 * reveal, answered through a strict tool whose labels are the scenario's `warningSigns`, validated with zod and filtered again
 * with cleanSigns. A failed call or an unusable answer gives empty signs, so the report is still saved.
 */
export class LlmSigns implements SignsExtractor {
  constructor(private readonly o: { llm: LlmAdapter; timeoutMs?: number; log?: MiniLog }) {}

  async extract(o: { turns: { speaker: string; text: string }[]; scenario: Scenario; lang: Lang }): Promise<Signs> {
    const coachAt = o.turns.findIndex((t) => t.speaker === "coach");
    const act = (coachAt < 0 ? o.turns : o.turns.slice(0, coachAt)).filter((t) => LABEL[t.speaker] && t.text.trim());
    if (act.length === 0) return noSigns();
    const transcript = act.map((t) => `${LABEL[t.speaker]}: ${redact(t.text)}`).join("\n");
    try {
      let done: AssistantItem | null = null;
      for await (const ev of this.o.llm.streamTurn({
        system: system(o.scenario, o.lang), tools: [tool(o.scenario)], items: [{ kind: "user", text: transcript }],
        signal: AbortSignal.timeout(this.o.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      })) {
        if (ev.type === "done") done = ev.assistant;
      }
      if (!done) return noSigns();
      const call = done.toolCalls.find((c) => c.name === TOOL);
      const parsed = Answer.safeParse(call ? call.input : jsonFromText(done.spoken));
      if (!parsed.success) {
        this.o.log?.warn({ scenario: o.scenario.id }, "report signs answer was not usable; no signs");
        return noSigns();
      }
      return cleanSigns(parsed.data, o.scenario);
    } catch (err) {
      this.o.log?.warn({ scenario: o.scenario.id, err: err instanceof Error ? err.name : "error" }, "report signs call failed; no signs");
      return noSigns();
    }
  }
}
