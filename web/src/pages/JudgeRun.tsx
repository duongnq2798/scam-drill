import { useEffect, useRef, useState } from "react";
import { CallLine, type LineState } from "../components/CallLine";
import { Page } from "../components/Shell";
import { request, type DrillOutcome, type FamilyReport, type JudgeStatus, type Outcome } from "../lib/api";
import { JUDGE_SCENARIOS, STOP_PHRASE } from "../lib/fields";
import { OUTCOME, Signs } from "./Family";
import { useTitle } from "../lib/use-title";

export interface Timing {
  /** Between polls while the call is on. */
  poll: number;
  /** Between the extra checks for a report not built yet. */
  retry: number;
  /** After a 429. */
  backoff: number;
}
const TIMING: Timing = { poll: 2000, retry: 4000, backoff: 10_000 };
/** A drill that ended without its report yet (still building, or the build failed and is retried server-side) gets this many more checks. */
const REPORT_TRIES = 3;

const DRILL_OUTCOMES: readonly Outcome[] = ["passed", "caught", "stopped", "inconclusive"];
const isDrill = (o: Outcome): o is DrillOutcome => DRILL_OUTCOMES.includes(o);

/** The judge's own words: they were the parent, so "you", never "your parent"; no "please tell" line (it is for families). */
const JUDGE_OUTCOME: Record<DrillOutcome, string> = {
  passed: "You didn’t give the caller what they asked for.",
  caught: "You started to go along, so the coach stepped in.",
  stopped: "You stopped the call.",
  inconclusive: "The call ended before there was a clear result.",
};

/** Runs that never reached a drill: no coach spoke, so there is no report to wait for. */
const NOT_A_DRILL: Record<"no_answer" | "voicemail" | "skipped" | "failed", string> = {
  no_answer: "The call wasn’t answered.",
  voicemail: "Voicemail answered, so we hung up without leaving a message.",
  skipped: "The call couldn’t be placed.",
  failed: "The call couldn’t be completed.",
};

type Done = Extract<JudgeStatus, { phase: "done" }>;
type View =
  | { kind: "loading" }
  | { kind: "not_found" }
  | { kind: "status"; status: JudgeStatus; reconnecting: boolean; reportTries: number };

const PHASES = [
  { key: "calling", label: "Calling" },
  { key: "in_call", label: "In the call" },
  { key: "done", label: "Done" },
] as const;

/** A judge's run (spec §6): the live phase by polling, then the report and the rule the coach left. */
export function JudgeRun({ runId, timing = TIMING }: { runId: string; timing?: Timing }) {
  useTitle("Your practice call");
  const [view, setView] = useState<View>({ kind: "loading" });
  const last = useRef<JudgeStatus | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reportTries = 0;
    const poll = async () => {
      const res = await request<JudgeStatus>(`/api/judge/${encodeURIComponent(runId)}`);
      if (stopped) return;
      if (res.ok && res.body && "phase" in res.body) {
        const status = res.body;
        last.current = status;
        if (status.phase !== "done") {
          setView({ kind: "status", status, reconnecting: false, reportTries });
          timer = setTimeout(poll, timing.poll);
          return;
        }
        const waiting = !status.report && isDrill(status.outcome) && reportTries < REPORT_TRIES;
        if (waiting) reportTries += 1;
        setView({ kind: "status", status, reconnecting: false, reportTries: waiting ? reportTries : REPORT_TRIES + 1 });
        if (waiting) timer = setTimeout(poll, timing.retry);
        return;
      }
      if (res.status === 404) return setView({ kind: "not_found" });
      // A network failure or a busy server: keep the last phase on screen and try again.
      setView({ kind: "status", status: last.current ?? { phase: "calling" }, reconnecting: true, reportTries });
      timer = setTimeout(poll, res.status === 429 ? timing.backoff : timing.poll * 2);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [runId, timing]);

  if (view.kind === "not_found") {
    return (
      <Page>
        <div className="frame narrow state-page">
          <CallLine state="unknown" size="md" />
          <h1 className="h1">We can’t find this practice call</h1>
          <p className="lead">The link may be incomplete. You can start a new practice call from the home page.</p>
          <a className="button button--primary" href="/#try">Try a practice call</a>
        </div>
      </Page>
    );
  }

  const status = view.kind === "status" ? view.status : null;
  const phase = status?.phase ?? "calling";
  const done: Done | null = status?.phase === "done" ? status : null;
  const report = done?.report;
  const current = PHASES.findIndex((p) => p.key === phase);

  let line: LineState = view.kind === "loading" ? "unknown" : phase === "in_call" ? "in_call" : "calling";
  let headline = "Calling your phone now.";
  let detail = "Answer it. The caller will sound like a real scammer, using made-up names. It should ring within about 30 seconds.";
  if (phase === "in_call") {
    headline = "You’re in the call.";
    detail = `Go along with it or don’t. The moment you start to comply, the coach takes over. Say “${STOP_PHRASE.en}” to end it at any time.`;
  } else if (done) {
    const erased = "The call has ended and your number has been erased.";
    if (report) {
      line = OUTCOME[report.outcome].line;
      headline = JUDGE_OUTCOME[report.outcome];
      detail = erased;
    } else if (isDrill(done.outcome)) {
      line = OUTCOME[done.outcome].line;
      const stillChecking = view.kind === "status" && view.reportTries <= REPORT_TRIES;
      headline = stillChecking ? "The report is not ready yet." : "The call has ended, but its report isn’t ready.";
      detail = stillChecking ? "We’ll check again in a few seconds. Your number has been erased." : "Reload this page in a minute to check again. Your number has been erased.";
    } else {
      line = "ended";
      headline = NOT_A_DRILL[done.outcome as keyof typeof NOT_A_DRILL];
      detail = erased;
    }
  }
  const silent = report?.parentNeedsTelling === true;

  return (
    <Page busy={view.kind === "loading"} tall>
      <div className="frame narrow judge">
        <header className="page-head">
          <p className="eyebrow">Practice call</p>
          <h1 className="h1" tabIndex={-1}>Your practice call</h1>
        </header>

        <section className={`live live--${done ? "done" : phase}`} aria-labelledby="live-title">
          <ol className="phases" aria-label="Progress">
            {PHASES.map((p, i) => (
              <li key={p.key} className={i < current ? "phases__step is-past" : i === current ? "phases__step is-current" : "phases__step"} aria-current={i === current ? "step" : undefined}>
                <span className="phases__dot" aria-hidden="true" />
                {p.label}
              </li>
            ))}
          </ol>
          {/* Keyed by state: a new drawing is new marks, never marks sliding across the card (no layout shift). */}
          <CallLine key={`${line}-${silent}`} state={line} size="lg" silent={silent} />
          <div role="status" className="live__words">
            <h2 id="live-title" className="live__headline">{view.kind === "loading" ? "Checking the call…" : headline}</h2>
            <p className="live__detail">{view.kind === "loading" ? " " : detail}</p>
          </div>
          <p className="live__reconnect" aria-live="polite">{view.kind === "status" && view.reconnecting ? "Reconnecting to check the call…" : ""}</p>
        </section>

        {report && <JudgeReport report={report} rule={done?.rule} />}

        {done && (
          <section className="judge__after" aria-labelledby="after-title">
            <h2 id="after-title" className="judge__after-title">This is what a family sees</h2>
            <p>
              After each practice call, the person who signed a parent up gets a report like this on their private page, with one
              suggestion for talking it over together.
            </p>
            <div className="judge__after-actions">
              <a className="button button--primary" href="/sign-up">Sign up a parent</a>
              <a className="button button--quiet" href="/#try">Try another call</a>
            </div>
          </section>
        )}
      </div>
    </Page>
  );
}

function JudgeReport({ report, rule }: { report: FamilyReport; rule?: string }) {
  const scenario = JUDGE_SCENARIOS.find((s) => s.id === report.scenarioId);
  return (
    <article className={`report report--${report.outcome} judge__report`} aria-labelledby="jr-title">
      <header className="report__head">
        <p className="report__when">The scenario</p>
        <h2 id="jr-title" className="report__title">{scenario?.title ?? report.scenarioTitle}</h2>
        <div className="report__tags">
          <span className={`badge badge--${report.outcome}`}>{OUTCOME[report.outcome].label}</span>
          {report.variant === "hard" && <span className="badge badge--plain">Harder version: the caller used your name</span>}
        </div>
      </header>
      <Signs noticed={report.noticed} missed={report.missed} noticedTitle="Warning signs you noticed" missedTitle="Signs you missed" level={3} />
      {/* The rule comes from the API: the scenario's own coach rule, the words the coach leaves on the call (R59). */}
      {rule && (
        <div className="tip">
          <p className="tip__label">The rule to keep</p>
          <p className="tip__text">{rule}</p>
        </div>
      )}
    </article>
  );
}
