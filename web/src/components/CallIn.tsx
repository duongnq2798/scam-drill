import { useEffect, useState } from "react";
import { request, type CallInInfo } from "../lib/api";
import { JUDGE_SCENARIOS, STOP_PHRASE } from "../lib/fields";

type State = { phase: "loading" } | { phase: "ready"; info: CallInInfo } | { phase: "error" };

/**
 * The judge call-in (src/calls/call-in.ts): the product number from the server's config (GET /api/call-in) and what to press.
 * Judges call us; the service never rings them (this Twilio account may not call +1 numbers).
 * The words of the intro are quoted from the call itself (CALL_IN_LINES.welcome).
 */
export function CallIn() {
  const [state, setState] = useState<State>({ phase: "loading" });

  useEffect(() => {
    let live = true;
    void request<CallInInfo>("/api/call-in").then((res) => {
      if (!live) return;
      const body = res.body as CallInInfo | null;
      setState(res.ok && body && "open" in body ? { phase: "ready", info: body } : { phase: "error" });
    });
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="call-in">
      <p className="call-in__label">Call the practice line from any phone</p>
      <div className="call-in__slot" aria-live="polite">
        {state.phase === "loading" && <p className="call-in__status">Loading the number…</p>}
        {state.phase === "error" && <p className="call-in__status">We couldn’t load the number. Reload the page to try again.</p>}
        {state.phase === "ready" && !state.info.open && <p className="call-in__status">The practice line is closed right now.</p>}
        {state.phase === "ready" && state.info.open && state.info.number && (
          <a className="call-in__number" href={`tel:${state.info.number}`}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="call-in__icon">
              <path d="M21 16.4v2.9a1.9 1.9 0 0 1-2.1 1.9A18.8 18.8 0 0 1 2.8 5.1 1.9 1.9 0 0 1 4.7 3h2.9a1.9 1.9 0 0 1 1.9 1.6c.1.9.4 1.8.7 2.7a1.9 1.9 0 0 1-.4 2L8.5 10.5a15.2 15.2 0 0 0 5 5l1.2-1.2a1.9 1.9 0 0 1 2-.4c.9.3 1.8.6 2.7.7a1.9 1.9 0 0 1 1.6 1.8z" />
            </svg>
            <span>{state.info.display ?? state.info.number}</span>
          </a>
        )}
      </div>
      <p className="call-in__ready"><strong>Have the access code ready.</strong> It is 12 digits.</p>
      <ol className="call-in__steps">
        <li>
          <span className="call-in__n" aria-hidden="true">1</span>
          <span>
            <strong>An honest intro.</strong> “A practice line for phone scams. Nothing on this call is real, and it is not recorded.”
          </span>
        </li>
        <li>
          <span className="call-in__n" aria-hidden="true">2</span>
          <span>
            <strong>Type the access code, then press #.</strong> You can also say it. For Vietnamese, press <kbd>*</kbd> first.
          </span>
        </li>
        <li>
          <span className="call-in__n" aria-hidden="true">3</span>
          <span>
            <strong>Pick a practice scam:</strong>{" "}
            {JUDGE_SCENARIOS.map((s, i) => `${i + 1} ${s.short.toLowerCase()}`).join(", ")}, or 0 for a surprise.
          </span>
        </li>
        <li>
          <span className="call-in__n" aria-hidden="true">4</span>
          <span>
            <strong>Answer the way you answer your phone.</strong> Go along with the pitch or refuse; the coach takes over the moment
            you start to go along.
          </span>
        </li>
      </ol>
      <p className="call-in__stop">Say “{STOP_PHRASE.en}” at any time to end the call. Three tries for the code per call.</p>
      <p className="call-in__note">
        A hackathon entry. Calling in with the code is your yes; we never call you. Nothing is recorded, and your number is dropped
        when the call ends.
      </p>
    </div>
  );
}
