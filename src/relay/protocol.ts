import { z } from "zod";

const Setup = z.looseObject({
  type: z.literal("setup"),
  sessionId: z.string(),
  callSid: z.string(),
  from: z.string().optional(),
  to: z.string().optional(),
  direction: z.string().optional(),
  customParameters: z.record(z.string(), z.string()).optional(),
});
const Prompt = z.looseObject({ type: z.literal("prompt"), voicePrompt: z.string(), lang: z.string().optional(), last: z.boolean().optional() });
const Interrupt = z.looseObject({
  type: z.literal("interrupt"),
  utteranceUntilInterrupt: z.string().optional().default(""),
  durationUntilInterruptMs: z.number().optional(),
});
const Dtmf = z.looseObject({ type: z.literal("dtmf"), digit: z.string().regex(/^[0-9*#A-D]$/) });
const ErrorMsg = z.looseObject({ type: z.literal("error"), description: z.string().optional() });
const Info = z.looseObject({ type: z.literal("info") });

const Inbound = z.discriminatedUnion("type", [Setup, Prompt, Interrupt, Dtmf, ErrorMsg, Info]);

export type SetupMessage = z.infer<typeof Setup>;
export type InboundMessage = z.infer<typeof Inbound>;

export function parseInbound(raw: string): InboundMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = Inbound.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export function textMessage(token: string, last: boolean): string {
  return JSON.stringify({ type: "text", token, last });
}

export function endMessage(handoff: Record<string, unknown>): string {
  return JSON.stringify({ type: "end", handoffData: JSON.stringify(handoff) });
}

/** Changes the TTS voice (and language) for the rest of the call; sent between turns, e.g. when the coach takes over. */
export function configVoiceMessage(o: { code: "en-US" | "vi-VN"; ttsProvider: "ElevenLabs" | "Google" | "Amazon"; voice: string }): string {
  return JSON.stringify({ type: "config", language: { code: o.code, ttsProvider: o.ttsProvider, voice: o.voice } });
}

/** Plays an audio file to the caller (played once). */
export function playMessage(o: { source: string; interruptible?: boolean }): string {
  return JSON.stringify({ type: "play", source: o.source, loop: 1, interruptible: o.interruptible ?? true });
}
