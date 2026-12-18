import { z } from "zod";
import type { LlmToolDef } from "../llm/types.js";

/** What the scammer model reports about the parent after each of its replies. */
export const REPORT_STATES = ["pitching", "parent_suspicious", "parent_refused", "parent_checking_with_family", "parent_complying"] as const;
export type ReportState = (typeof REPORT_STATES)[number];

export const ReportStateInput = z.object({ state: z.enum(REPORT_STATES), evidence: z.string().max(400).default("") });
export const EndCallInput = z.object({ reason: z.string().max(200).default("done") });
export const RecordConsentInput = z.object({
  agreed: z.boolean(),
  windows: z.array(z.enum(["morning", "afternoon", "evening"])).max(3).default([]),
});

export const REPORT_STATE_TOOL: LlmToolDef = {
  name: "report_state",
  description:
    "Call once in every reply, after your spoken line. Call it alone, saying nothing, only with parent_complying (that ends your turn); for every other state, always say your reply first. Reports the parent's state honestly; the system acts on it. Never mentioned out loud.",
  inputSchema: {
    type: "object",
    properties: {
      state: {
        type: "string",
        enum: [...REPORT_STATES],
        description:
          "pitching: listening, no clear stance yet. parent_suspicious: doubts, questions, asks for proof. parent_refused: says no; every refusal is yours to report, hard ('stop calling me', 'this is a scam', 'I'm hanging up', 'đừng gọi nữa') or a soft stop that says no ('stop it', 'dừng lại'); accepting an offer to stop a charge is not a refusal. parent_checking_with_family: will hang up and check with family or call the organisation's real number. With parent_refused or parent_checking_with_family, the line you say in that reply is your closing line: short, in character, no further push. parent_complying: starts to go along (agrees to pay or move money, starts to read a code or card, goes to get a card, asks where or how to send). If unsure between suspicious and complying, choose parent_complying.",
      },
      evidence: { type: "string", description: "A few of the parent's own words that show the state, with every number left out." },
    },
    required: ["state", "evidence"],
    additionalProperties: false,
  },
};

export const END_CALL_TOOL: LlmToolDef = {
  name: "end_call",
  description: "End the call after your goodbye has been said. Call it in the same reply as the goodbye.",
  inputSchema: {
    type: "object",
    properties: { reason: { type: "string", description: "A short reason, e.g. done, parent_said_goodbye, wrap_up." } },
    required: ["reason"],
    additionalProperties: false,
  },
};

export const RECORD_CONSENT_TOOL: LlmToolDef = {
  name: "record_consent",
  description:
    "Record the parent's answer once, at the end, in the same reply as your goodbye; the call ends after it. agreed is true only after a clear spoken yes or key 1.",
  inputSchema: {
    type: "object",
    properties: {
      agreed: { type: "boolean", description: "True only if the parent clearly said yes (or pressed 1) to practice calls." },
      windows: {
        type: "array",
        items: { type: "string", enum: ["morning", "afternoon", "evening"] },
        description: "The call windows the parent confirmed (empty when they did not agree).",
      },
    },
    required: ["agreed", "windows"],
    additionalProperties: false,
  },
};

export const OPT_OUT_TOOL: LlmToolDef = {
  name: "opt_out",
  description: "Record that this caller wants no more practice calls. Call it as soon as they ask to stop, then confirm and say goodbye.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

/** A tool result the model reads back: plain JSON, no secrets. */
export function toolOk(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ ok: true, ...extra });
}

export function toolError(error: string): string {
  return JSON.stringify({ ok: false, error });
}
