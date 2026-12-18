type Interrupt = "any" | "speech" | "dtmf" | "none";
/** <ConversationRelay> attributes (https://www.twilio.com/docs/voice/twiml/connect/conversationrelay). */
export interface RelayVoice {
  ttsProvider: string; voice?: string; language: string; speechTimeout: number; interruptible: Interrupt; welcomeGreetingInterruptible: Interrupt; dtmfDetection: boolean;
  /** Speech recognition provider; Deepgram when not given. */
  transcriptionProvider?: string;
  /** Ask Twilio for unfinalized prompts (last=false); the relay session then ends a turn itself once the words stop changing. */
  partialPrompts?: boolean;
}

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** One spoken line for <Say>: its language and, optionally, a named voice (e.g. "Google.en-US-Chirp3-HD-Aoede"). */
export interface SayLine {
  text: string;
  language: string;
  voice?: string;
}

function sayXml(l: SayLine): string {
  const voice = l.voice ? ` voice="${xmlEscape(l.voice)}"` : "";
  return `<Say language="${xmlEscape(l.language)}"${voice}>${xmlEscape(l.text)}</Say>`;
}

/**
 * `before`: lines Twilio speaks before it connects the relay (the judge call-in's "here it comes"), in the same call.
 */
export function buildRelayTwiml(o: { wsUrl: string; actionUrl: string; greeting: string; parameters: Record<string, string>; voice: RelayVoice; before?: SayLine[] }): string {
  const v = o.voice;
  const attrs: [string, string][] = [
    ["url", o.wsUrl],
    ["welcomeGreeting", o.greeting],
    ["welcomeGreetingInterruptible", v.welcomeGreetingInterruptible],
    ["interruptible", v.interruptible],
    ["dtmfDetection", String(v.dtmfDetection)],
    ["speechTimeout", String(v.speechTimeout)],
    ["language", v.language],
    ["ttsProvider", v.ttsProvider],
    ...(v.voice ? ([["voice", v.voice]] as [string, string][]) : []),
    ["transcriptionProvider", v.transcriptionProvider ?? "Deepgram"],
    ...(v.partialPrompts ? ([["partialPrompts", "true"]] as [string, string][]) : []),
  ];
  const attrText = attrs.map(([k, val]) => `${k}="${xmlEscape(val)}"`).join(" ");
  const params = Object.entries(o.parameters)
    .map(([name, value]) => `<Parameter name="${xmlEscape(name)}" value="${xmlEscape(value)}"/>`)
    .join("");
  const before = (o.before ?? []).map(sayXml).join("");
  return `${XML_HEADER}<Response>${before}<Connect action="${xmlEscape(o.actionUrl)}"><ConversationRelay ${attrText}>${params}</ConversationRelay></Connect></Response>`;
}

/** Refuse an incoming call without answering it (nothing is billed for the answer). */
export function rejectTwiml(): string {
  return `${XML_HEADER}<Response><Reject/></Response>`;
}

export function hangupTwiml(): string {
  return `${XML_HEADER}<Response><Hangup/></Response>`;
}

/** Speak one line and hang up (voicemail): replaces the live call's TwiML through a Calls update. */
export function sayTwiml(line: string, voice: RelayVoice): string {
  return `${XML_HEADER}<Response><Say language="${xmlEscape(voice.language)}">${xmlEscape(line)}</Say><Hangup/></Response>`;
}

/** Speak lines, then hang up. */
export function sayLinesTwiml(lines: SayLine[]): string {
  return `${XML_HEADER}<Response>${lines.map(sayXml).join("")}<Hangup/></Response>`;
}

/**
 * <Gather> (https://www.twilio.com/docs/voice/twiml/gather): speaks `lines` while it listens for keys (and speech with
 * `input: "dtmf speech"`), then posts Digits or SpeechResult to `action`. With no input at all it falls through to the
 * <Redirect>, which posts to the same action with nothing in it, so the action decides what silence means.
 */
export function gatherTwiml(o: {
  action: string; input: "dtmf" | "dtmf speech"; language: string; lines: SayLine[]; timeout: number; finishOnKey?: string; numDigits?: number;
}): string {
  const attrs: [string, string][] = [
    ["action", o.action], ["method", "POST"], ["input", o.input], ["language", o.language], ["timeout", String(o.timeout)],
    ...(o.input === "dtmf speech" ? ([["speechTimeout", "auto"]] as [string, string][]) : []),
    ...(o.finishOnKey !== undefined ? ([["finishOnKey", o.finishOnKey]] as [string, string][]) : []),
    ...(o.numDigits !== undefined ? ([["numDigits", String(o.numDigits)]] as [string, string][]) : []),
  ];
  const attrText = attrs.map(([k, v]) => `${k}="${xmlEscape(v)}"`).join(" ");
  return `${XML_HEADER}<Response><Gather ${attrText}>${o.lines.map(sayXml).join("")}</Gather><Redirect method="POST">${xmlEscape(o.action)}</Redirect></Response>`;
}
