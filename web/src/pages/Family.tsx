import { useCallback, useEffect, useRef, useState } from "react";
import { CallLine, type LineState } from "../components/CallLine";
import { Page } from "../components/Shell";
import { request, refusalWords, type DrillOutcome, type FamilyPage, type FamilyReport, type PauseReason } from "../lib/api";
import { day, possessive, when } from "../lib/format";
import { STOP_PHRASE } from "../lib/fields";
import { useTitle } from "../lib/use-title";

/** `weekUnknown`: the page was not read from the server after a change (a failed reload), so it says nothing about this week. */
type Load = { kind: "loading" } | { kind: "not_found" } | { kind: "error"; message: string } | { kind: "ready"; page: FamilyPage; weekUnknown?: boolean };

/** Outcome labels: the drawing's shape, a glyph and a word, never colour alone. */
export const OUTCOME: Record<DrillOutcome, { label: string; line: LineState }> = {
  passed: { label: "Said no", line: "passed" },
  caught: { label: "Went along, then the coach stepped in", line: "caught" },
  stopped: { label: "Stopped early", line: "stopped" },
  inconclusive: { label: "No clear result", line: "inconclusive" },
};

/** Why the calls are paused, in plain words (ruling R66). */
function pauseWords(name: string, reason: PauseReason | null): string {
  switch (reason) {
    case "distress":
      return `${name} said they were scared or upset on the last practice call, so we stopped it and paused the calls. Check in with ${name} first. If they want to keep practising, resume below.`;
    case "budget":
      return `This service’s budget for practice calls is spent, so no practice call will come to ${name}.`;
    case "failures":
      return `We could not place the last practice call after several tries, so practice calls are paused. Resume them when you want to try again.`;
    default:
      return "Practice calls are paused. Resume them below when you want.";
  }
}

function statusWords(p: FamilyPage, weekUnknown = false): { title: string; body: string; line: LineState } {
  const name = p.parentFirstName;
  switch (p.status) {
    case "awaiting_consent":
      return {
        title: `Waiting for ${name} to say yes`,
        body: `We call ${name} first to explain and ask. No practice call comes unless they say yes. If they don’t answer, we try once more on another day.`,
        line: "waiting",
      };
    case "active":
      if (weekUnknown) return { title: `${name} said yes`, body: "Practice calls are on again.", line: "ready" };
      return p.nextDrillThisWeek
        ? { title: `${name} said yes`, body: "A practice call will come this week.", line: "ready" }
        : { title: `${name} said yes`, body: "No practice call is planned for this week. We never share the exact time, so it can stay a surprise.", line: "ready" };
    case "paused":
      // Ruling R71: a spent budget cannot be resumed, so it is not called a pause on the page.
      if (p.pauseReason === "budget") return { title: "No more practice calls", body: pauseWords(name, p.pauseReason), line: "ended" };
      return { title: "Practice calls are paused", body: pauseWords(name, p.pauseReason), line: "waiting" };
    case "declined":
      return { title: `${name} said no`, body: "No practice calls will come. Thank you for asking them first.", line: "ended" };
    case "unreachable":
      return { title: `We couldn’t reach ${name}`, body: "We tried twice, on different days. No practice calls will come.", line: "ended" };
    case "stopped":
      return { title: "Practice calls are stopped.", body: `${possessive(name)} number will not be called again.`, line: "ended" };
  }
}

type Entry = { kind: "report"; at: string; report: FamilyReport } | { kind: "unconfirmed"; at: string };

/** The child's private page (spec §4.4): the parent's status, each practice call, and the stop button. */
export function Family({ token }: { token: string }) {
  useTitle("Family page");
  const [load, setLoad] = useState<Load>({ kind: "loading" });

  const fetchPage = useCallback(async () => {
    const res = await request<FamilyPage>(`/api/family/${encodeURIComponent(token)}`);
    if (res.ok && res.body && "status" in res.body) setLoad({ kind: "ready", page: res.body });
    else if (res.status === 404) setLoad({ kind: "not_found" });
    else setLoad({ kind: "error", message: refusalWords(res.status, null, "family") });
  }, [token]);

  /** Reads the page again in place; false (and nothing changed) when that fails. */
  const refresh = useCallback(async (): Promise<boolean> => {
    const res = await request<FamilyPage>(`/api/family/${encodeURIComponent(token)}`);
    if (!(res.ok && res.body && "status" in res.body)) return false;
    setLoad({ kind: "ready", page: res.body });
    return true;
  }, [token]);

  useEffect(() => {
    void fetchPage();
  }, [fetchPage]);

  if (load.kind === "loading") return <Page busy tall><Skeleton /></Page>;
  if (load.kind === "not_found") {
    return (
      <Page>
        <div className="frame narrow state-page">
          <CallLine state="unknown" size="md" />
          <h1 className="h1">This link isn’t valid</h1>
          <p className="lead">Check that you copied the whole link from the sign-up page. Family pages have long, private links.</p>
          <a className="button button--quiet" href="/">Go to the home page</a>
        </div>
      </Page>
    );
  }
  if (load.kind === "error") {
    return (
      <Page>
        <div className="frame narrow state-page">
          <CallLine state="unknown" size="md" />
          <h1 className="h1">We couldn’t load this page</h1>
          <p className="lead">{load.message}</p>
          <button type="button" className="button button--primary" onClick={() => { setLoad({ kind: "loading" }); void fetchPage(); }}>
            Try again
          </button>
        </div>
      </Page>
    );
  }
  return (
    <Page tall>
      <Ready
        page={load.page} weekUnknown={load.weekUnknown === true} token={token} reload={refresh}
        onStopped={(page, weekUnknown) => setLoad({ kind: "ready", page, weekUnknown })}
      />
    </Page>
  );
}

function Ready({ page, weekUnknown, token, onStopped, reload }: {
  page: FamilyPage; weekUnknown: boolean; token: string; onStopped: (p: FamilyPage, weekUnknown?: boolean) => void; reload: () => Promise<boolean>;
}) {
  const name = page.parentFirstName;
  // Lives above the stop section, which leaves once the calls are stopped: the announcement must outlive it.
  const [announce, setAnnounce] = useState("");
  // After a stop, focus goes to the status heading (the stop section and its buttons are gone).
  const statusHeading = useRef<HTMLHeadingElement>(null);
  const [focusStatus, setFocusStatus] = useState(false);
  useEffect(() => {
    if (!focusStatus) return;
    setFocusStatus(false);
    statusHeading.current?.focus();
  }, [focusStatus]);
  const status = statusWords(page, weekUnknown);
  const entries: Entry[] = [
    ...page.reports.map((r): Entry => ({ kind: "report", at: r.at, report: r })),
    ...page.unconfirmed.map((u): Entry => ({ kind: "unconfirmed", at: u.at })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const needTelling = page.reports.filter((r) => r.parentNeedsTelling && r.tellParent);

  return (
    <div className="frame family">
      <header className="page-head family__head">
        <p className="eyebrow">Family page · private link</p>
        <h1 className="h1">{possessive(name)} practice calls</h1>
        <p className="family__keep">Bookmark this page. It is the only way back here, and anyone with the link can see it.</p>
      </header>

      {needTelling.map((r) => (
        <div key={r.at} className="tell" role="note" aria-label={`Please tell ${name}`}>
          <svg viewBox="0 0 24 24" className="tell__icon" aria-hidden="true" focusable="false">
            <path d="M4 5.5 H20 V16 H11 L6.5 19.5 V16 H4 Z" />
            <path d="M12 8.5 V11.5 M12 13.6 V13.7" />
          </svg>
          <div>
            <p className="tell__line">{r.tellParent}</p>
            <p className="tell__why">
              {name} didn’t hear the coach explain that the call on {day(r.at)} was practice, and no call-back from us reached them.
              A few words from you will put {possessive(name)} mind at rest.
            </p>
          </div>
        </div>
      ))}

      <section className={`status status--${page.status}`} aria-labelledby="status-title">
        <CallLine state={status.line} size="md" />
        <div className="status__words">
          <h2 id="status-title" ref={statusHeading} tabIndex={-1} className="status__title">{status.title}</h2>
          <p className="status__body">{status.body}</p>
        </div>
      </section>

      <section className="calls" aria-labelledby="calls-title">
        <h2 id="calls-title" className="h2">Practice calls</h2>
        {entries.length === 0 ? (
          <div className="empty">
            <CallLine state="unknown" size="sm" />
            <h3 className="empty__title">No practice calls yet</h3>
            <p>When a practice call ends, how it went shows up here: what {name} noticed, what they missed, and one thing to talk about.</p>
          </div>
        ) : (
          <ol className="calls__list">
            {entries.map((e) => (
              <li key={`${e.kind}-${e.at}`}>
                {e.kind === "report" ? <Report report={e.report} name={name} /> : <Unconfirmed at={e.at} />}
              </li>
            ))}
          </ol>
        )}
      </section>

      {page.status === "paused" && page.pauseReason !== "budget" && (
        <ResumeCalls
          token={token}
          onResumed={async () => {
            // Owner fix N2: the status and whether a call comes this week are the server's, read again after the resume. If that
            // read fails, the resume itself still succeeded: show the calls on (round 2 M5), not a page error, and make no claim
            // about this week (round 3: the planned drill may well be inside it).
            if (!(await reload())) onStopped({ ...page, status: "active", pauseReason: null, nextDrillThisWeek: false }, true);
            setAnnounce("Practice calls are on again.");
            setFocusStatus(true);
          }}
        />
      )}

      {page.status !== "stopped" && (
        <StopCalls
          name={name} token={token}
          onStopped={() => {
            setAnnounce(`Practice calls are stopped. ${possessive(name)} number will not be called again.`);
            onStopped({ ...page, status: "stopped", pauseReason: null, nextDrillThisWeek: false });
            setFocusStatus(true);
          }}
        />
      )}
      <p role="status" className={announce ? "notice" : "sr-only"}>{announce}</p>
    </div>
  );
}

export function Signs({ noticed, missed, noticedTitle, missedTitle, level = 4 }: { noticed: string[]; missed: string[]; noticedTitle: string; missedTitle: string; level?: 3 | 4 }) {
  const H = level === 3 ? "h3" : "h4";
  if (noticed.length === 0 && missed.length === 0) return <p className="signs__none">No warning signs were recorded for this call.</p>;
  return (
    <div className="signs">
      <div className="signs__col signs__col--noticed">
        <H className="signs__title">{noticedTitle}</H>
        {noticed.length ? (
          <ul>{noticed.map((s) => <li key={s}><Glyph kind="noticed" />{s}</li>)}</ul>
        ) : (
          <p className="signs__empty">None this time.</p>
        )}
      </div>
      <div className="signs__col signs__col--missed">
        <H className="signs__title">{missedTitle}</H>
        {missed.length ? (
          <ul>{missed.map((s) => <li key={s}><Glyph kind="missed" />{s}</li>)}</ul>
        ) : (
          <p className="signs__empty">None this time.</p>
        )}
      </div>
    </div>
  );
}

function Glyph({ kind }: { kind: "noticed" | "missed" }) {
  return (
    <svg viewBox="0 0 16 16" className={`glyph glyph--${kind}`} aria-hidden="true" focusable="false">
      {kind === "noticed" ? <path d="M3.5 8.4 L6.6 11.3 L12.5 4.9" /> : <circle cx="8" cy="8" r="4.2" />}
    </svg>
  );
}

export function Report({ report, name }: { report: FamilyReport; name: string }) {
  const o = OUTCOME[report.outcome];
  return (
    <article className={`report report--${report.outcome}`} aria-labelledby={`r-${report.at}`}>
      <header className="report__head">
        <p className="report__when"><time dateTime={report.at}>{when(report.at)}</time></p>
        <h3 id={`r-${report.at}`} className="report__title">{report.scenarioTitle}</h3>
        <div className="report__tags">
          <span className={`badge badge--${report.outcome}`}>{o.label}</span>
          {report.variant === "hard" && <span className="badge badge--plain">Harder version</span>}
          {report.parentNeedsTelling && <span className="badge badge--tell">{name} still needs telling</span>}
        </div>
      </header>
      <CallLine state={o.line} size="sm" className="report__line" silent={report.parentNeedsTelling} />
      <Signs noticed={report.noticed} missed={report.missed} noticedTitle={`Warning signs ${name} noticed`} missedTitle={`Signs ${name} missed`} />
      <div className="tip">
        <p className="tip__label">Something to talk about</p>
        <p className="tip__text">{report.conversationTip}</p>
      </div>
    </article>
  );
}

function Unconfirmed({ at }: { at: string }) {
  return (
    <div className="unconfirmed">
      <p className="report__when"><time dateTime={at}>{when(at)}</time></p>
      <CallLine state="unknown" size="sm" />
      <p className="unconfirmed__title">We could not confirm this call was answered</p>
      <p className="unconfirmed__body">Nothing was recorded, so there is no report for it.</p>
    </div>
  );
}

/** Ruling R66: paused calls come back only when the family says so. */
function ResumeCalls({ token, onResumed }: { token: string; onResumed: () => Promise<void> }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function resume() {
    if (sending) return;
    setSending(true);
    setError(null);
    const res = await request<{ status: "active" }>(`/api/family/${encodeURIComponent(token)}/resume`, { method: "POST" });
    if (res.ok) {
      await onResumed();
      setSending(false);
      return;
    }
    setError(refusalWords(res.status, (res.body ?? null) as never, "family"));
    setSending(false);
  }

  return (
    <section className="resume" aria-labelledby="resume-title">
      <h2 id="resume-title" className="h2">Resume practice calls</h2>
      <p>
        The next practice call comes at least two days after you resume and at least a week after the last one, at a random time
        inside the times your parent agreed to.
      </p>
      {error && <p role="alert" className="field-error">{error}</p>}
      <button type="button" className="button button--primary" onClick={resume} aria-disabled={sending || undefined}>
        {sending ? "Resuming…" : "Resume practice calls"}
      </button>
    </section>
  );
}

function StopCalls({ name, token, onStopped }: { name: string; token: string; onStopped: () => void }) {
  const [step, setStep] = useState<"idle" | "confirm" | "sending">("idle");
  const [error, setError] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const question = useRef<HTMLParagraphElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (step === "confirm") question.current?.focus();
    if (step === "idle" && returnFocus.current) {
      returnFocus.current = false;
      trigger.current?.focus();
    }
  }, [step]);

  const cancel = () => {
    returnFocus.current = true;
    setStep("idle");
  };

  async function stop() {
    if (step === "sending") return;
    setStep("sending");
    setError(null);
    const res = await request<{ status: "stopped" }>(`/api/family/${encodeURIComponent(token)}/stop`, { method: "POST" });
    if (res.ok) return onStopped();
    setError(refusalWords(res.status, (res.body ?? null) as never, "family"));
    setStep("confirm");
  }

  return (
    <section className="stop" aria-labelledby="stop-title">
      <h2 id="stop-title" className="stop__title">Stop practice calls</h2>
      <p className="stop__lead">
        You can stop at any time. {name} can also stop by saying “{STOP_PHRASE.en}” (or “<span lang="vi">{STOP_PHRASE.vi}</span>” in
        Vietnamese) on any practice call. If {name} says they are scared or upset on a practice call, it stops and practice calls pause
        until you resume them here.
      </p>
      {step === "idle" ? (
        <button ref={trigger} type="button" className="button button--danger-quiet" onClick={() => setStep("confirm")}>
          Stop all practice calls
        </button>
      ) : (
        <div
          role="group" aria-labelledby="stop-question" className="stop__confirm"
          onKeyDown={(e) => {
            if (e.key === "Escape" && step !== "sending") {
              e.preventDefault();
              cancel();
            }
          }}
        >
          <p id="stop-question" ref={question} tabIndex={-1} className="stop__question">Stop all practice calls for {name}?</p>
          <p>{possessive(name)} number will get no more calls from us, including from a new sign-up. This can’t be undone.</p>
          {error && <p role="alert" className="field-error">{error}</p>}
          <div className="stop__actions">
            <button type="button" className="button button--danger" onClick={stop} aria-disabled={step === "sending" || undefined}>
              {step === "sending" ? "Stopping…" : "Yes, stop all calls"}
            </button>
            <button type="button" className="button button--quiet" onClick={() => step !== "sending" && cancel()}>
              Keep them
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Skeleton() {
  return (
    <>
    <p className="sr-only" role="status">Loading…</p>
    <div className="frame family" aria-hidden="true">
      <div className="page-head family__head">
        <div className="skel skel--eyebrow" />
        <div className="skel skel--h1" />
        <div className="skel skel--line" />
      </div>
      <div className="skel skel--status" />
      <div className="skel skel--h2" />
      <div className="skel skel--card" />
    </div>
    </>
  );
}
