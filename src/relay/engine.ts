/** Where an engine's speech goes: the relay session turns each token into a ConversationRelay `text` message. */
export interface Speaker {
  say(token: string, last: boolean): void;
}

export interface UtteranceOptions {
  /** True for session-made prompts (silence check, wrap-up), not words the caller said. */
  synthetic?: boolean;
  /**
   * True for the session's wrap-up prompts (the final silence goodbye, the time limit, the turn limit): the call ends after
   * this turn whatever the engine does. Set only together with `synthetic`.
   */
  wrapUp?: boolean;
}

/**
 * Everything RelaySession calls on a call's engine. DrillEngine, ConsentEngine and InboundEngine implement it; the
 * session depends on this interface only, never on a concrete engine.
 */
export interface RelayEngine {
  /** Read once, right after the factory returns: the welcome greeting Twilio speaks first, used to time the first silence check. */
  readonly greeting: string;
  /** Read before re-arming silence timers and after each turn: true while a turn is queued or running. */
  readonly busy: boolean;
  /** Called with each finished caller utterance (or key press, or a session instruction such as a silence check); resolves when the turn is done. */
  handleUtterance(text: string, opts?: UtteranceOptions): Promise<void>;
  /** Called when Twilio reports the caller talked over the speech; `heard` is the part they heard. Must stop the turn in flight. */
  interrupt(heard: string): void;
  /** Called when the call closes or the session mutes the call (closeWith): stop any turn in flight and speak nothing more. */
  dispose(): void;
}
