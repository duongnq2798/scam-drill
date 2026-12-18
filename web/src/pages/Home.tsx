import { PRODUCT_NAME } from "@brand";
import type { ReactNode } from "react";
import { CallIn } from "../components/CallIn";
import { CallLine } from "../components/CallLine";
import { Page } from "../components/Shell";
import { STOP_PHRASE } from "../lib/fields";
import { useTitle } from "../lib/use-title";
import { Report } from "./Family";
import type { FamilyReport } from "../lib/api";

/**
 * The home page (design v2, concept C "Take the call yourself", with A's consent card and FAQ and B's family page and stop
 * phrase: design/v2/REVIEW.md). Every mock on it is sample data and says "Example". Nothing on it depends on scroll-driven
 * script: the ledger's panels light their part of the call on hover, and the numbered markers say the same without it.
 */

/** The test counts at the commit that built this page (npx vitest run: the server project, then the web project). */
const TESTS = { server: "1,141", web: "46" } as const;

/** A redaction bar: what the parent read out, never shown. */
function Redacted({ label }: { label: string }) {
  return (
    <span className="redact" role="img" aria-label={label}>
      <i /><i />
    </span>
  );
}

/** The cut: the scammer stops mid-word. */
const Caret = () => <span className="caret" aria-hidden="true" />;

/** A Vietnamese line, then its English gloss. */
function Said({ vi, en }: { vi: ReactNode; en: string }) {
  return (
    <>
      <span className="said" lang="vi">{vi}</span>
      <span className="gloss">{en}</span>
    </>
  );
}

function TwilioMark() {
  return (
    <svg viewBox="0 0 256 256" aria-hidden="true" focusable="false" className="brand__mark">
      <path d="M128,0 C198.656,0 256,57.344 256,128 C256,198.656 198.656,256 128,256 C57.344,256 0,198.656 0,128 C0,57.344 57.344,0 128,0 Z M128,33.792 C75.776,33.792 33.792,75.776 33.792,128 C33.792,180.224 75.776,222.208 128,222.208 C180.224,222.208 222.208,180.224 222.208,128 C222.208,75.776 180.224,33.792 128,33.792 Z M159.744,133.12 C174.448029,133.12 186.368,145.039971 186.368,159.744 C186.368,174.448029 174.448029,186.368 159.744,186.368 C145.039971,186.368 133.12,174.448029 133.12,159.744 C133.12,145.039971 145.039971,133.12 159.744,133.12 Z M96.256,133.12 C110.960029,133.12 122.88,145.039971 122.88,159.744 C122.88,174.448029 110.960029,186.368 96.256,186.368 C81.5519708,186.368 69.632,174.448029 69.632,159.744 C69.632,145.039971 81.5519708,133.12 96.256,133.12 Z M159.744,69.632 C174.448029,69.632 186.368,81.5519708 186.368,96.256 C186.368,110.960029 174.448029,122.88 159.744,122.88 C145.039971,122.88 133.12,110.960029 133.12,96.256 C133.12,81.5519708 145.039971,69.632 159.744,69.632 Z M96.256,69.632 C110.960029,69.632 122.88,81.5519708 122.88,96.256 C122.88,110.960029 110.960029,122.88 96.256,122.88 C81.5519708,122.88 69.632,110.960029 69.632,96.256 C69.632,81.5519708 81.5519708,69.632 96.256,69.632 Z" />
    </svg>
  );
}

function ClaudeMark() {
  return (
    <svg viewBox="0 0 256 257" aria-hidden="true" focusable="false" className="brand__mark">
      <path d="M50.2278481,170.321013 L100.585316,142.063797 L101.427848,139.601013 L100.585316,138.24 L98.1225316,138.24 L89.6972152,137.721519 L60.921519,136.943797 L35.9696203,135.906835 L11.795443,134.610633 L5.70329114,133.31443 L0,125.796456 L0.583291139,122.037468 L5.70329114,118.602532 L13.0268354,119.250633 L29.2293671,120.352405 L53.5331646,122.037468 L71.161519,123.07443 L97.28,125.796456 L101.427848,125.796456 L102.011139,124.111392 L100.585316,123.07443 L99.4835443,122.037468 L74.3372152,104.992405 L47.116962,86.9751899 L32.8587342,76.6055696 L25.1463291,71.3559494 L21.2577215,66.4303797 L19.5726582,55.6718987 L26.5721519,47.9594937 L35.9696203,48.6075949 L38.3675949,49.2556962 L47.8946835,56.5792405 L68.2450633,72.3281013 L94.8172152,91.9007595 L98.7058228,95.1412658 L100.261266,94.0394937 L100.455696,93.2617722 L98.7058228,90.3453165 L84.2531646,64.2268354 L68.8283544,37.6546835 L61.958481,26.636962 L60.1437975,20.0263291 C59.4956962,17.3043038 59.0420253,15.0359494 59.0420253,12.2491139 L67.0136709,1.42582278 L71.4207595,-1.42108547e-14 L82.0496203,1.42582278 L86.521519,5.31443038 L93.1321519,20.4151899 L103.825823,44.2005063 L120.417215,76.5407595 L125.277975,86.1326582 L127.87038,95.0116456 L128.842532,97.7336709 L130.527595,97.7336709 L130.527595,96.1782278 L131.888608,77.9665823 L134.416203,55.6070886 L136.878987,26.8313924 L137.721519,18.7301266 L141.739747,9.00860759 L149.711392,3.75898734 L155.933165,6.74025316 L161.053165,14.0637975 L160.340253,18.7949367 L157.294177,38.5620253 L151.331646,69.5412658 L147.443038,90.2805063 L149.711392,90.2805063 L152.303797,87.6881013 L162.803038,73.7539241 L180.431392,51.718481 L188.208608,42.9691139 L197.282025,33.3124051 L203.114937,28.7108861 L214.132658,28.7108861 L222.233924,40.7655696 L218.604557,53.2091139 L207.262785,67.596962 L197.865316,79.7812658 L184.38481,97.9281013 L175.959494,112.44557 L176.737215,113.612152 L178.746329,113.417722 L209.207089,106.936709 L225.668861,103.955443 L245.306329,100.585316 L254.185316,104.733165 L255.157468,108.945823 L251.657722,117.56557 L230.659241,122.75038 L206.031392,127.675949 L169.348861,136.360506 L168.89519,136.684557 L169.413671,137.332658 L185.940253,138.888101 L193.004557,139.276962 L210.308861,139.276962 L242.519494,141.674937 L250.94481,147.248608 L256,154.053671 L255.157468,159.238481 L242.195443,165.849114 L224.696709,161.701266 L183.866329,151.979747 L169.867342,148.48 L167.923038,148.48 L167.923038,149.646582 L179.588861,161.053165 L200.976203,180.366582 L227.742785,205.253671 L229.103797,211.410633 L225.668861,216.271392 L222.039494,215.752911 L198.513418,198.059747 L189.44,190.088101 L168.89519,172.783797 L167.534177,172.783797 L167.534177,174.598481 L172.265316,181.533165 L197.282025,219.123038 L198.578228,230.659241 L196.763544,234.418228 L190.282532,236.686582 L183.153418,235.39038 L168.506329,214.84557 L153.40557,191.708354 L141.221266,170.969114 L139.730633,171.811646 L132.536709,249.259747 L129.166582,253.213165 L121.389367,256.19443 L114.908354,251.268861 L111.473418,243.297215 L114.908354,227.548354 L119.056203,207.003544 L122.426329,190.671392 L125.472405,170.385823 L127.287089,163.64557 L127.157468,163.191899 L125.666835,163.386329 L110.371646,184.38481 L87.1048101,215.817722 L68.6987342,235.52 L64.2916456,237.269873 L56.6440506,233.316456 L57.356962,226.252152 L61.6344304,219.96557 L87.1048101,187.560506 L102.46481,167.469367 L112.380759,155.868354 L112.315949,154.183291 L111.732658,154.183291 L44.0708861,198.124557 L32.0162025,199.68 L26.8313924,194.819241 L27.4794937,186.847595 L29.9422785,184.25519 L50.2926582,170.256203 L50.2278481,170.321013 Z" />
    </svg>
  );
}

/** The example run beside the call-in: one judge's call, step by step, as the call log keeps it. */
const RUN: { t: string; what: ReactNode; tag: string; tone: "out" | "on" | "in"; cls?: string }[] = [
  { t: "00:00", what: <><b>You call in.</b> “A practice line for phone scams. Nothing on this call is real.”</>, tag: "Intro", tone: "out" },
  { t: "00:19", what: <><b>Code right, then key 2.</b> The fake bank fraud team.</>, tag: "Menu", tone: "out" },
  { t: "00:24", what: <><b>The scammer is on.</b> <q>Hi, this is Megan from the fraud team at First Coastline Bank.</q></>, tag: "Scammer", tone: "out" },
  { t: "01:06", what: <><b>The guard tripped.</b> Heard <q>it’s <Redacted label="six digits, redacted" /></q>, redacted before the model answered.</>, tag: "Guard", tone: "on" },
  { t: "01:06", what: <><b>Reveal.</b> The scammer stops: <q>and I’ll cancel the char<Caret /></q></>, tag: "Cut", tone: "out", cls: "step--cut" },
  { t: "01:07", what: <><b>The coach.</b> <q>This was a practice call. Nothing was taken.</q></>, tag: "Coach", tone: "in", cls: "step--coach" },
  { t: "02:31", what: <><b>The call ends.</b> Caught: you started to go along. Your number is dropped.</>, tag: "Ended", tone: "out" },
];

const PARTS: { key: string; title: string; body: string }[] = [
  { key: "call", title: "One call, start to end", body: "A Twilio call carried by ConversationRelay: every turn, interruptions included, in English or Vietnamese." },
  { key: "guard", title: "The guard reads first", body: "Code checks each turn your parent speaks before the model answers: four or more digits, spelled-out numbers, codes, a yes to pay." },
  { key: "voice", title: "The voice changes between turns", body: "The scammer stops mid-sentence. The next turn is the coach, in another voice, on the same call." },
  { key: "saved", title: "Redacted before it is saved", body: "Digits leave the transcript before it is stored or shown. No audio is kept." },
];

/** Spec §7's rules, each with what happens when it trips. The tag is the consequence; the line under it says how. */
const RULES: { title: ReactNode; body: ReactNode; tag: string; tone: "out" | "in" }[] = [
  { title: "No yes, no drill", body: "No practice call goes to a number without a stored yes from the person who answers it.", tag: "Not dialled", tone: "out" },
  { title: "Made-up organisations only", body: "A test fails the build if a scenario or a caller’s script names a real bank or agency.", tag: "Build fails", tone: "out" },
  { title: "Honest caller ID", body: "Every call comes from the project’s own Twilio number. Nothing is disguised.", tag: "Own number only", tone: "out" },
  { title: "Reveal before harm", body: "The moment your parent starts reading out numbers or a code, or agrees to pay, the act ends.", tag: "Coach takes over", tone: "in" },
  { title: "Digits never kept", body: "Numbers and codes are removed from the text of the call before anything is saved. Calls are not recorded.", tag: "Redacted first", tone: "out" },
  {
    title: <>“{STOP_PHRASE.en}”, “<span lang="vi">{STOP_PHRASE.vi}</span>”</>,
    body: "Either phrase, or saying they are scared or upset, ends the act at once. The coach comforts them.",
    tag: "Coach comforts",
    tone: "in",
  },
  { title: "Weekly, never 21:00 to 08:00", body: "At most one practice call a week, inside the times you pick, under a daily spending ceiling.", tag: "Drill waits", tone: "out" },
  { title: "No links, real accounts or apps", body: "The callers never send a link, name a real account or ask for an app. Prompt and simulation tests check it.", tag: "Never scripted", tone: "out" },
];

const STEPS: { title: string; body: string }[] = [
  { title: "You sign up", body: "Their first name, their number, where they live and the times of day that suit them." },
  { title: "The consent call", body: "Who asked and why, then a spoken yes. No yes, no practice calls." },
  { title: "The drill", body: "Two to seven days later, at a random moment inside their times." },
  { title: "Your report", body: "Signs they spotted and missed, and one thing to talk about together." },
];

const EVIDENCE: { figure: string; text: string; source: string }[] = [
  { figure: `${TESTS.server} tests`, text: `Pass in the server, plus ${TESTS.web} web tests.`, source: "vitest" },
  { figure: "168/168", text: "Simulated-drill checks passed on Claude Opus; 165 of 168 on Claude Haiku.", source: "Claude as the parent" },
  { figure: "4 real calls", text: "In Vietnamese, to the team’s own phone. Google understood every line; Deepgram missed every line.", source: "Dec 2026" },
  { figure: "1 live drill", text: "Over the phone network to an AI-played parent: consent recorded, drill caught, family report saved.", source: "2026-12-18" },
  { figure: "$2.4 billion", text: "Reported fraud losses by people aged 60 and over, in 2024.", source: "US FTC, Dec 2025" },
  { figure: "Forewarned", text: "People warned about a scam were less likely to accept a mock scam call later.", source: "Stanford with AARP, 2014" },
];

const FAQ: { q: string; a: ReactNode }[] = [
  { q: "Does it protect my parent’s phone?", a: "No. Scam Drill is practice, not a security product. It does not block or detect real scam calls." },
  { q: "Does my parent need an app or an account?", a: "No. Your parent only answers the phone. You get a private family page link; there are no accounts, no email and no text messages." },
  { q: "Which languages do the calls use?", a: "Vietnamese for a parent in Vietnam, English for a parent in the United States. The language follows where they live." },
  { q: "Will it frighten my parent?", a: "The act ends the moment they start to go along, or say they are scared or upset. A warm coach says it was practice you arranged, and that nothing was taken." },
  {
    q: "What if my parent hangs up?",
    a: "If your parent refuses or hangs up once the pitch starts, that is a pass. A hang-up gets a short call back from the coach about two minutes later.",
  },
  { q: "Is every drill the same?", a: "No. Each drill is remembered, so the next one tries a scam your parent has not faced yet." },
  { q: "Can my parent stop the drills for good?", a: <>Yes. Saying “{STOP_PHRASE.en}” on a practice call ends it, and that number is never called again. You can also stop every call from your family page.</> },
  { q: "Is Scam Drill tied to a bank or the police?", a: "No. It is a hackathon entry under the MIT licence, and every bank and office in the calls is made up." },
];

/** The example report on the family path: the product's own report component, on sample data. */
const EXAMPLE_REPORT: FamilyReport = {
  at: "2026-12-12T02:14:00.000Z",
  scenarioId: "vn_bank_otp",
  scenarioTitle: "Fake bank: suspicious transaction, read the code to block it",
  variant: "easy",
  outcome: "caught",
  noticed: ["Asked why the bank called so late", "Paused before reading anything out"],
  missed: ["A bank never asks for a code by phone", "The rush: “in the next five minutes”"],
  conversationTip: "Ask what she would do if the bank called again, then agree she calls the number on the back of her card.",
  parentNeedsTelling: false,
  tellParent: null,
};

export function Home() {
  useTitle(null);
  return (
    <Page current="home">
      <section className="hero" aria-labelledby="hero-title">
        <div className="frame">
          <h1 id="hero-title" className="display">Take the call yourself.</h1>
          <div className="hero__sub">
            <p className="lead">
              {PRODUCT_NAME} is a fire drill for phone scams. Call the practice line: a scammer character makes the pitch, and the
              moment you go along, a coach takes over the same call. Your parent gets the same drill, after their yes.
            </p>
            <a className="button button--primary hero__cta" href="/sign-up">Sign up your parent</a>
          </div>

          <div className="desk">
            <section id="try" className="desk__pane desk__pane--try" aria-labelledby="try-title">
              <h2 id="try-title" className="pane-title">Try a practice call on your own phone</h2>
              <CallIn />
            </section>

            <section className="desk__pane run" aria-labelledby="run-title">
              <div className="pane-head">
                <div className="run__id">
                  <h2 id="run-title" className="pane-title">Example run</h2>
                  <span className="mono">run_4F7Q2K</span>
                </div>
                <span className="tag tag--out">Example</span>
              </div>
              <dl className="run__meta">
                <div><dt>Scenario</dt><dd>Fake bank fraud team</dd></div>
                <div><dt>Line</dt><dd>The practice line</dd></div>
                <div><dt>Audio</dt><dd>Not recorded</dd></div>
              </dl>
              <ol className="run__steps">
                {RUN.map((s, i) => (
                  <li key={i} className={`step${s.cls ? ` ${s.cls}` : ""}`}>
                    <span className="mono step__t">{s.t}</span>
                    <span className="step__what">{s.what}</span>
                    <span className={`tag tag--${s.tone}`}>{s.tag}</span>
                  </li>
                ))}
              </ol>
              <div className="run__foot">
                <span>The same drill a parent gets, after their yes.</span>
                <a className="link" href="#family">See a family report</a>
              </div>
            </section>
          </div>
        </div>
      </section>

      <section id="hood" className="section" aria-labelledby="hood-title">
        <div className="frame">
          <div className="head">
            <h2 id="hood-title" className="h2">One call, two voices.</h2>
            <p className="lead">The code, not the model, decides when the act ends.</p>
          </div>
          <div className="hood">
            <figure className="ledger" aria-labelledby="ledger-caption">
              <figcaption id="ledger-caption" className="ledger__call" data-part="call">
                <span className="part-n" aria-hidden="true">1</span>
                <span className="brand"><TwilioMark />Twilio ConversationRelay</span>
                <span className="brand"><ClaudeMark />Claude</span>
                <span className="mono ledger__id">Example call, Vietnamese</span>
              </figcaption>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Turn</th>
                    <th scope="col"><span className="part-n" aria-hidden="true">3</span>Voice</th>
                    <th scope="col">Said</th>
                    <th scope="col"><span className="part-n" aria-hidden="true">2</span>Guard</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="mono">t01</td>
                    <td className="c-voice"><span className="tag tag--out">Scammer</span></td>
                    <td className="c-said"><Said vi="“Đây là bộ phận chống gian lận của Ngân hàng Hải Đăng.”" en="This is the fraud team at Hải Đăng Bank." /></td>
                    <td className="c-guard"><span className="tag tag--out">Model turn</span></td>
                  </tr>
                  <tr>
                    <td className="mono">t02</td>
                    <td className="c-voice"><span className="tag">Parent</span></td>
                    <td className="c-said"><Said vi="“Trời, có chuyện gì vậy?”" en="Oh no, what happened?" /></td>
                    <td className="c-guard"><span className="tag tag--in">Clear</span></td>
                  </tr>
                  <tr>
                    <td className="mono">t03</td>
                    <td className="c-voice"><span className="tag tag--out">Scammer</span></td>
                    <td className="c-said"><Said vi={<>“Bác đọc giúp em mã OTP để hủy giao d<Caret /></>} en="Read me the code so I can cancel the trans…" /></td>
                    <td className="c-guard"><span className="tag tag--out">Model turn</span></td>
                  </tr>
                  <tr className="t04">
                    <td className="mono">t04</td>
                    <td className="c-voice"><span className="tag">Parent</span></td>
                    <td className="c-said"><Said vi={<>“Mã là <Redacted label="six digits, redacted" />”</>} en="The code is…" /></td>
                    <td className="c-guard"><span className="tag tag--on">Tripped: digits</span></td>
                  </tr>
                  <tr>
                    <td className="mono">t05</td>
                    <td className="c-voice">
                      <span className="voice"><span className="tag tag--in">Coach</span><span className="mono">vi-VN-Chirp3-HD-Kore</span></span>
                    </td>
                    <td className="c-said"><Said vi="“Bác ơi, mình dừng ở đây nhé. Đây là cuộc gọi tập.”" en="Let’s stop here. This was a practice call." /></td>
                    <td className="c-guard"><span className="tag tag--out">Model turn</span></td>
                  </tr>
                </tbody>
              </table>
              <dl className="ledger__store" data-part="saved">
                <dt><span className="part-n" aria-hidden="true">4</span>Stored, t04</dt>
                <dd><span lang="vi">“Mã là [đã xoá]”</span> <span className="gloss">The code is [removed]. No audio kept.</span></dd>
              </dl>
            </figure>

            <ol className="parts">
              {PARTS.map((p, i) => (
                <li key={p.key} className="part" data-part={p.key}>
                  <span className="part-n" aria-hidden="true">{i + 1}</span>
                  <h3 className="part__title">{p.title}</h3>
                  <p>{p.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <section id="consent" className="section" aria-labelledby="consent-title">
        <div className="frame consent">
          <div className="consent__text">
            <h2 id="consent-title" className="h2">The first call only asks.</h2>
            <p className="lead">
              {PRODUCT_NAME} calls your parent first. It says it is an automated assistant calling for you, explains the practice, and
              waits for a spoken yes or a press of 1.
            </p>
            <ul className="ticks">
              <li>It teaches the stop phrase: “{STOP_PHRASE.en}”, or “<span lang="vi">{STOP_PHRASE.vi}</span>” in Vietnamese.</li>
              <li>It confirms the times of day you picked, in their local time.</li>
              <li>No yes, no drills. No answer after two tries on different days counts as no.</li>
            </ul>
          </div>
          <figure className="consent-card" aria-labelledby="consent-card-title">
            <div className="consent-card__top">
              <p id="consent-card-title" className="pane-title">Consent call</p>
              <span className="tag tag--out">Example</span>
              <span className="mono consent-card__time">00:48</span>
            </div>
            <p className="consent-card__who">{PRODUCT_NAME} <span>with Lan, in Vietnamese</span></p>
            <ol className="consent-card__lines">
              <li>
                <span className="mono">00:00</span>
                <span><Said vi="“Xin chào Lan, đây là trợ lý tự động gọi thay cho Dương, con trai của anh chị.”" en="Hello Lan, this is an automated assistant calling for Dương, your son." /></span>
              </li>
              <li>
                <span className="mono">00:21</span>
                <span><Said vi="“Anh chị có đồng ý không? Anh chị có thể nói có, hoặc bấm phím 1.”" en="Do you agree? You can say yes, or press 1." /></span>
              </li>
              <li className="consent-card__parent">
                <span className="mono">00:34</span>
                <span><Said vi="“Ừ, được.”" en="Yes, OK." /></span>
              </li>
              <li>
                <span className="mono">00:41</span>
                <span><Said vi={<>“Muốn dừng, anh chị chỉ cần nói: <b>dừng tập</b>.”</>} en="To stop, just say: dừng tập." /></span>
              </li>
            </ol>
            <p className="consent-card__ok">
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="m3.5 8.4 2.8 2.8 6.2-6.4" /></svg>
              <b>Consent stored</b> <span>spoken yes, mornings and evenings</span>
            </p>
          </figure>
        </div>
      </section>

      <section id="stop" className="stopphrase" aria-labelledby="stop-title">
        <div className="frame">
          <h2 id="stop-title" className="stopphrase__type">
            <span>Stop the drill.</span>
            <span lang="vi">Dừng tập.</span>
          </h2>
          <p className="stopphrase__line">
            Saying “{STOP_PHRASE.en}” (or “<span lang="vi">{STOP_PHRASE.vi}</span>” in Vietnamese) on any call ends it, and that number
            is never called again, with two exceptions: on the first call, once your parent has said yes, saying it only practises the
            phrase; on a judge’s test call, it ends that call only. If they say they are scared or upset, the act ends, the coach
            comforts them, and practice calls pause until you resume them on your family page. Telling the caller to stop or go away
            counts as saying no: the coach praises it and reminds them of the phrase.
          </p>
        </div>
      </section>

      <section id="rules" className="section" aria-labelledby="rules-title">
        <div className="frame">
          <div className="head">
            <h2 id="rules-title" className="h2">Eight rules, each one tested.</h2>
            <p className="lead">
              Consent, timing, the stop phrase, removing numbers and the coach stepping in are enforced in code. The practice callers’
              scripts are tested against the rest.
            </p>
          </div>
          <ol className="rules">
            {RULES.map((r, i) => (
              <li key={i} className="rule">
                <span className="rule__n mono" aria-hidden="true">{i + 1}</span>
                <div className="rule__words">
                  <h3 className="rule__title">{r.title}</h3>
                  <p>{r.body}</p>
                </div>
                <span className={`tag tag--${r.tone}`}>{r.tag}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="family" className="band" aria-labelledby="family-title">
        <div className="frame">
          <div className="head">
            <h2 id="family-title" className="h2">Their practice call. Your report.</h2>
            <p className="lead">No accounts, no email, no text messages. Your family page is a private link only you hold.</p>
          </div>
          <ol className="path">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                <span className="path__n" aria-hidden="true">{i + 1}</span>
                <h3 className="path__title">{s.title}</h3>
                <p>{s.body}</p>
              </li>
            ))}
          </ol>

          <figure className="browser" aria-labelledby="browser-caption">
            <div className="browser__bar">
              <span className="browser__dots" aria-hidden="true"><i /><i /><i /></span>
              <span className="mono browser__url">/family/<span aria-hidden="true">••••••••</span></span>
              <span className="tag tag--out">Example family page</span>
            </div>
            <div className="browser__page family family--example">
              <header className="family__head">
                <p className="eyebrow">Family page · private link</p>
                <p className="h1 family__name">Mai’s practice calls</p>
              </header>
              <div className="status status--active">
                <CallLine state="ready" size="md" />
                <div className="status__words">
                  <p className="status__title">Mai said yes</p>
                  <p className="status__body">A practice call will come this week.</p>
                </div>
              </div>
              <Report report={EXAMPLE_REPORT} name="Mai" />
            </div>
            <figcaption id="browser-caption" className="browser__caption">
              An example family page, drawn by the same components as the real one. The real page also lists every earlier call and
              has the button that stops them all.
            </figcaption>
          </figure>
        </div>
      </section>

      <section id="evidence" className="section" aria-labelledby="evidence-title">
        <div className="frame">
          <div className="head">
            <h2 id="evidence-title" className="h2">Checked by machine, then by phone.</h2>
          </div>
          <ul className="proof">
            {EVIDENCE.map((e) => (
              <li key={e.figure}>
                <b className="proof__figure">{e.figure}</b>
                <span className="proof__text">{e.text}</span>
                <cite className="proof__source">{e.source}</cite>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="faq" className="section" aria-labelledby="faq-title">
        <div className="frame faq">
          <h2 id="faq-title" className="h2">Questions from families</h2>
          <dl className="faq__list">
            {FAQ.map((f) => (
              <div key={f.q} className="faq__item">
                <dt>{f.q}</dt>
                <dd>{f.a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section id="start" className="section" aria-labelledby="start-title">
        <div className="frame close">
          <div className="close__text">
            <h2 id="start-title" className="h2">Sign up your parent.</h2>
            <p className="lead">A plain call asks them first, in Vietnamese or English. Practice is kinder than a real call.</p>
            <p className="close__note">A hackathon entry. Calls go only to people who agreed.</p>
          </div>
          <div className="close__card">
            <p className="close__card-title">One short form</p>
            <ul className="close__fields">
              <li><span>Their first name and phone</span><span className="mono">Vietnam or US</span></li>
              <li><span>Good times to call</span><span className="mono">08:00–21:00</span></li>
              <li><span>Your first name, and how you are related</span><span className="mono">said on the call</span></li>
              <li><span>The access code</span><span className="mono">while in testing</span></li>
            </ul>
            <a className="button button--primary" href="/sign-up">Sign up your parent</a>
          </div>
        </div>
      </section>
    </Page>
  );
}
