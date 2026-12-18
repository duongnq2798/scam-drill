import { useEffect, useRef, useState, type FormEvent } from "react";
import { CallLine } from "../components/CallLine";
import { describedBy, ErrorSummary, FieldError, Hint } from "../components/Form";
import { Page } from "../components/Shell";
import { request, refusalWords, type Refusal } from "../lib/api";
import {
  emptySignUp, LANG_NAME, langForRegion, normalizeName, RELATIONSHIPS, SIGN_UP_ORDER, toEnrollBody, US_TIME_ZONES, validateSignUp, WINDOWS,
  type Errors, type Lang, type Region, type SignUpField, type SignUpValues,
} from "../lib/fields";
import { useTitle } from "../lib/use-title";

const LABELS: Record<SignUpField, string> = {
  accessCode: "Access code",
  parentFirstName: "Parent’s first name",
  parentPhone: "Phone number",
  region: "Where they live",
  tz: "Time zone",
  windows: "Good times to call",
  childFirstName: "Your first name",
  relationship: "You are their",
};

/** The element focus goes to for each field (a group's first control). */
const id = (k: SignUpField): string =>
  k === "region" ? "su-region-VN" : k === "windows" ? "su-window-morning" : `su-${k}`;
const err = (k: SignUpField) => `su-${k}-error`;

/** Server field errors (400 invalid) in words for each field. */
const SERVER_FIELD: Partial<Record<SignUpField, string>> = {
  parentFirstName: "Use one to three words of letters, up to 30 characters.",
  childFirstName: "Use one to three words of letters, up to 30 characters.",
  parentPhone: "Check this number.",
  tz: "Choose your parent’s time zone.",
  windows: "Pick at least one time of day.",
  relationship: "Choose how you are related.",
  region: "Choose where your parent lives.",
};

export function SignUp() {
  useTitle("Sign up a parent");
  const [v, setV] = useState<SignUpValues>(emptySignUp);
  const [errors, setErrors] = useState<Errors<SignUpField>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<{ url: string; parent: string; lang: Lang } | null>(null);
  // A second click while the first request runs sends nothing (the button stays focusable: aria-disabled, never disabled).
  const inFlight = useRef(false);

  const set = <K extends SignUpField>(k: K, value: SignUpValues[K]) => {
    setV((old) => ({ ...old, [k]: value }));
    if (errors[k]) setErrors((old) => ({ ...old, [k]: undefined }));
  };

  const chooseRegion = (region: Region) => {
    // Vietnam has one time zone; the call language follows the region (ruling R65).
    setV((old) => ({ ...old, region, tz: region === "VN" ? "" : old.tz }));
    setErrors((old) => ({ ...old, region: undefined, tz: undefined }));
  };

  const toggleWindow = (w: string, on: boolean) =>
    set("windows", on ? [...v.windows.filter((x) => x !== w), w] : v.windows.filter((x) => x !== w));

  const focusFirst = (e: Errors<SignUpField>) => {
    const first = SIGN_UP_ORDER.find((k) => e[k]);
    if (first) requestAnimationFrame(() => document.getElementById(id(first))?.focus());
  };

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (inFlight.current) return;
    const e = validateSignUp(v);
    setErrors(e);
    setMessage(null);
    if (Object.keys(e).length > 0) return focusFirst(e);
    const body = toEnrollBody(v);
    inFlight.current = true;
    setSending(true);
    const res = await request<{ familyUrl: string }>("/api/enroll", { method: "POST", body });
    inFlight.current = false;
    setSending(false);
    if (res.ok && res.body && "familyUrl" in res.body) {
      setDone({ url: res.body.familyUrl, parent: body.parentFirstName, lang: body.lang });
      return;
    }
    const r = (res.body ?? null) as Refusal | null;
    const fieldErrors: Errors<SignUpField> = {};
    if (r?.error === "invalid") {
      // "lang" never fails for a form that sends the region's language; were it to, the region is the field to fix.
      for (const f of r.fields ?? []) {
        const k = (f === "lang" ? "region" : f) as SignUpField;
        if (k in SERVER_FIELD) fieldErrors[k] = SERVER_FIELD[k];
      }
    } else if (r?.error === "country") {
      fieldErrors.parentPhone = r.message ?? "This number is not in the country you chose.";
    } else if (r?.error === "bad_number") {
      fieldErrors.parentPhone = "That number can’t be called. Check it and try again.";
    } else if (r?.error === "bad_code") {
      fieldErrors.accessCode = "That access code isn’t right.";
    }
    if (Object.keys(fieldErrors).length > 0) {
      setErrors(fieldErrors);
      return focusFirst(fieldErrors);
    }
    setMessage(refusalWords(res.status, r, "signup"));
  }

  const parentName = normalizeName(v.parentFirstName) || "your parent";

  return (
    <Page current="signup">
      <div className="frame signup">
        <header className="page-head">
          <h1 className="h1">Sign up a parent</h1>
          <p className="lead">One short form. The first call only asks your parent for their yes.</p>
        </header>
        {done ? (
          <Done url={done.url} parent={done.parent} lang={done.lang} />
        ) : (
          <div className="signup__grid">
            <form className="signup__form" noValidate onSubmit={submit} aria-describedby="su-form-note">
              <ErrorSummary errors={errors} order={SIGN_UP_ORDER} labels={LABELS} message={message} idFor={id} />

              <div className="field">
                <label htmlFor="su-accessCode">{LABELS.accessCode}</label>
                <Hint id="su-accessCode-hint">Sign-up is limited while practice calls are being tested.</Hint>
                <input
                  id="su-accessCode" type="text" autoComplete="off" spellCheck={false} maxLength={200} value={v.accessCode}
                  onChange={(e) => set("accessCode", e.target.value)}
                  aria-invalid={errors.accessCode ? true : undefined}
                  aria-describedby={describedBy("su-accessCode-hint", errors.accessCode && err("accessCode"))}
                />
                <FieldError id={err("accessCode")} message={errors.accessCode} />
              </div>

              <fieldset className="panel">
                <legend className="panel__legend">Your parent</legend>
                <div className="field">
                  <label htmlFor="su-parentFirstName">First name (up to 3 words)</label>
                  <Hint id="su-parentFirstName-hint">Said on the call, for example “Lan” or “Mary Ann”.</Hint>
                  <input
                    id="su-parentFirstName" type="text" autoComplete="off" maxLength={60} value={v.parentFirstName}
                    onChange={(e) => set("parentFirstName", e.target.value)}
                    aria-invalid={errors.parentFirstName ? true : undefined}
                    aria-describedby={describedBy("su-parentFirstName-hint", errors.parentFirstName && err("parentFirstName"))}
                  />
                  <FieldError id={err("parentFirstName")} message={errors.parentFirstName} />
                </div>

                <fieldset className="choice" aria-describedby={describedBy("su-region-hint", errors.region && err("region"))}>
                  <legend>{LABELS.region}</legend>
                  <Hint id="su-region-hint">This picks the practice scams and the language of the calls: Vietnamese for Vietnam, English for the US.</Hint>
                  <div className="choice__row">
                    {(["VN", "US"] as const).map((r) => (
                      <label key={r} className="choice__option">
                        <input
                          id={`su-region-${r}`} type="radio" name="region" value={r} checked={v.region === r}
                          onChange={() => chooseRegion(r)} aria-invalid={errors.region ? true : undefined}
                        />
                        <span>{r === "VN" ? "Vietnam" : "United States"}</span>
                      </label>
                    ))}
                  </div>
                  {v.region && <p className="hint hint--static">Calls will be in {LANG_NAME[langForRegion(v.region)]}.</p>}
                  <FieldError id={err("region")} message={errors.region} />
                </fieldset>

                <div className="field">
                  <label htmlFor="su-parentPhone">{LABELS.parentPhone}</label>
                  <Hint id="su-parentPhone-hint">
                    {v.region === "US" ? "A US or Canadian number, with or without +1." : v.region === "VN" ? "A Vietnamese number, with or without +84." : "Choose where they live first, then their number."}
                  </Hint>
                  <input
                    id="su-parentPhone" type="tel" inputMode="tel" autoComplete="off" maxLength={32} value={v.parentPhone}
                    onChange={(e) => set("parentPhone", e.target.value)}
                    aria-invalid={errors.parentPhone ? true : undefined}
                    aria-describedby={describedBy("su-parentPhone-hint", errors.parentPhone && err("parentPhone"))}
                  />
                  <FieldError id={err("parentPhone")} message={errors.parentPhone} />
                </div>

                {v.region === "US" && (
                  <div className="field">
                    <label htmlFor="su-tz">{LABELS.tz}</label>
                    <Hint id="su-tz-hint">So calls come at the right hour where your parent lives.</Hint>
                    <select
                      id="su-tz" value={v.tz} onChange={(e) => set("tz", e.target.value)}
                      aria-invalid={errors.tz ? true : undefined}
                      aria-describedby={describedBy("su-tz-hint", errors.tz && err("tz"))}
                    >
                      <option value="">Choose a time zone</option>
                      {US_TIME_ZONES.map((z) => (
                        <option key={z.value} value={z.value}>{z.label}</option>
                      ))}
                    </select>
                    <FieldError id={err("tz")} message={errors.tz} />
                  </div>
                )}
                {v.region === "VN" && <p className="hint hint--static">Calls follow Vietnam time.</p>}

                <fieldset className="choice" aria-describedby={describedBy("su-windows-hint", errors.windows && err("windows"))}>
                  <legend>{LABELS.windows} <span className="optional">(their local time)</span></legend>
                  <Hint id="su-windows-hint">Pick one or more. Never between 21:00 and 08:00.</Hint>
                  <div className="choice__row choice__row--three">
                    {WINDOWS.map((w) => (
                      <label key={w.value} className="choice__option choice__option--stack">
                        <input
                          id={`su-window-${w.value}`} type="checkbox" value={w.value} checked={v.windows.includes(w.value)}
                          onChange={(e) => toggleWindow(w.value, e.target.checked)} aria-invalid={errors.windows ? true : undefined}
                        />
                        <span>
                          {w.label} <span className="choice__hours">{w.hours}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                  <FieldError id={err("windows")} message={errors.windows} />
                </fieldset>
              </fieldset>

              <fieldset className="panel">
                <legend className="panel__legend">You</legend>
                <div className="field">
                  <label htmlFor="su-childFirstName">First name (up to 3 words)</label>
                  <Hint id="su-childFirstName-hint">Your parent hears it on the first call: “your son Dương asked for this”.</Hint>
                  <input
                    id="su-childFirstName" type="text" autoComplete="given-name" maxLength={60} value={v.childFirstName}
                    onChange={(e) => set("childFirstName", e.target.value)}
                    aria-invalid={errors.childFirstName ? true : undefined}
                    aria-describedby={describedBy("su-childFirstName-hint", errors.childFirstName && err("childFirstName"))}
                  />
                  <FieldError id={err("childFirstName")} message={errors.childFirstName} />
                </div>
                <div className="field">
                  <label htmlFor="su-relationship">{LABELS.relationship}</label>
                  <select
                    id="su-relationship" value={v.relationship} onChange={(e) => set("relationship", e.target.value)}
                    aria-invalid={errors.relationship ? true : undefined}
                    aria-describedby={describedBy(errors.relationship && err("relationship"))}
                  >
                    <option value="">Choose one</option>
                    {RELATIONSHIPS.map((r) => (
                      <option key={r.value} value={r.value}>{r.label}</option>
                    ))}
                  </select>
                  <FieldError id={err("relationship")} message={errors.relationship} />
                </div>
              </fieldset>

              <div className="signup__submit">
                <button type="submit" className="button button--primary" aria-disabled={sending || undefined}>
                  {sending ? "Signing up…" : "Sign up"}
                </button>
                <p id="su-form-note" className="hint">
                  Only sign up a parent who would want this. They are asked for their yes before any practice call.
                </p>
              </div>
            </form>

            <aside className="next" aria-labelledby="next-title">
              <h2 id="next-title" className="next__title">What happens next</h2>
              <ol className="next__steps">
                <li>
                  <CallLine state="waiting" size="sm" />
                  <p>
                    <strong>We call {parentName} to ask.</strong> In {v.region ? LANG_NAME[langForRegion(v.region)] : "the language for where they live"}, inside the times you
                    pick. No yes, no practice calls. No answer: one more try on another day.
                  </p>
                </li>
                <li>
                  <CallLine state="caught" size="sm" />
                  <p>
                    <strong>A practice call comes 2 to 7 days later.</strong> Never more than one a week. You won’t know when, so you
                    can’t give it away.
                  </p>
                </li>
                <li>
                  <CallLine state="ready" size="sm" />
                  <p>
                    <strong>You read how it went.</strong> On a private page that only you have the link to.
                  </p>
                </li>
              </ol>
            </aside>
          </div>
        )}
      </div>
    </Page>
  );
}

function Done({ url, parent, lang }: { url: string; parent: string; lang: Lang }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => heading.current?.focus(), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <section className="done" aria-labelledby="done-title">
      <CallLine state="waiting" size="md" />
      <h2 id="done-title" ref={heading} tabIndex={-1} className="h2">Your private family page</h2>
      <p className="lead">
        We’ll call {parent} first, in {LANG_NAME[lang]}, to ask for their yes. Nothing else happens until they agree.
      </p>
      <div className="done__link">
        <a href={url} className="done__url">{url}</a>
        <button type="button" className="button button--quiet button--small" onClick={copy}>Copy link</button>
      </div>
      <p className="done__status" role="status">
        {copied === "copied" ? "Link copied." : copied === "failed" ? "Couldn’t copy. Select the link and copy it yourself." : ""}
      </p>
      <div className="done__keep">
        <p>
          <strong>Bookmark this page</strong> when it opens. We have no accounts and send no email, so this link is the only way back to
          {" "}{parent}’s reports. Keep it to yourself: anyone with it can read the reports and stop the calls.
        </p>
      </div>
    </section>
  );
}
