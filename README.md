<p align="center">
  <img src="web/public/favicon.svg" width="72" height="72" alt="Scam Drill logo: a jagged line that turns into a calm wave">
</p>

<h1 align="center">Scam Drill</h1>

<p align="center">
  <b>A fire drill for phone scams.</b><br>
  With a parent's consent, an AI scammer calls them for practice. The moment they start to go along, a coach takes over the same call.
</p>

<p align="center">
  <a href="https://scamdrill.77-216-230-5.sslip.io"><b>Live site</b></a> ·
  <a href="tel:+15404260445">Call the demo line</a> ·
  <!-- TODO: replace with the demo video link once it is published. -->
  Demo video (coming soon) ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#safety-by-design">Safety</a>
</p>

<p align="center">
  <a href="https://github.com/duongnq2798/scam-drill/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/duongnq2798/scam-drill/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node 22.19 or later" src="https://img.shields.io/badge/node-%3E%3D22.19-339933">
  <img alt="Built with Twilio ConversationRelay" src="https://img.shields.io/badge/built%20with-Twilio%20ConversationRelay-F22F46">
  <img alt="Characters by Claude" src="https://img.shields.io/badge/characters-Claude-D97757">
</p>

<p align="center">
  <a href="https://scamdrill.77-216-230-5.sslip.io">
    <img src="docs/readme/home.jpg" width="900" alt="The Scam Drill home page. The headline reads 'Take the call yourself.' Below it, a card shows the practice line +1 (540) 426-0445 with four steps, next to an example run: the intro, the code, the scammer, the guard tripping, the reveal and the coach.">
  </a>
</p>

---

## What it is

Scam Drill calls an older parent with a realistic practice scam, the way a fire drill sounds a real alarm. An AI scammer makes the pitch while code checks every answer: the moment the parent starts to go along, or right after they refuse, a coach takes over the same call, says it was practice, and leaves one rule to remember. The adult child who signed them up gets a short private report, and the next drill is chosen from what the parent missed.

Scam Drill is our Track 2 entry in the Twilio Voice AI Hackathon. It runs on Twilio Voice and ConversationRelay, with Claude playing the characters.

## Try it in 2 minutes

You need any phone with caller ID on, and the access code from the Devpost testing instructions.

1. **Call +1 (540) 426-0445.** An honest line answers: this is Scam Drill, a practice line for phone scams; nothing on the call is real and it is not recorded.
2. **Press `*` for Vietnamese** (or say "Vietnamese"). Press `*` again to go back to English.
3. **Enter the access code, then press `#`.** You can also say it. For a letter, press the key that carries it (A, B and C are on 2). You get three tries per call.
4. **Pick a practice scam.** First you hear what comes next: an AI scammer, made-up names, a coach who takes over, and "stop the drill" to end at any time.

   | Key | English | Vietnamese |
   |---|---|---|
   | `1` | A fake tax office | Fake police |
   | `2` | A fake bank fraud team | A fake bank asking for an OTP |
   | `3` | A grandchild in jail | "Your child had an accident" |
   | `0` | A surprise | A surprise |

   Pressing a key is your yes. No key twice, and the call ends.
5. **Answer the way you would answer a real call.** Go along with it, or refuse. The coach takes over the moment you start to go along (read out a code, agree to pay), or right after you refuse. You hear the voice change, the coach name what gave the scam away, and one rule to keep.

<p align="center">
  <img src="docs/readme/call-in.jpg" width="380" alt="The call-in card on the home page: the number +1 (540) 426-0445, a note to have the access code ready, and four steps: an honest intro, type the code then press pound, pick a practice scam, answer the way you answer your phone.">
</p>

**Why you call us, and we don't call you.** The Twilio account behind this demo was registered outside the US, so Twilio refuses its calls to +1 numbers (error 21216). Calls *to* the product number from +1 numbers work. So instead of ringing a judge, the product lets judges ring it, and runs the same drill an outbound call gets, in the same call.

<details>
<summary><b>Limits on the call-in</b> (read from <code>src/calls/call-in.ts</code>)</summary>

- One run per number at a time; 2 runs per number and 10 in total per UTC day.
- 5 wrong codes per number per UTC day. After that, even the right code gets a goodbye.
- A hidden number is told the line needs to see it, to keep the daily limits.
- The access code and the scenario menu use plain TwiML `<Gather>`, so no model and no relay runs for a caller who has not given the right code.
- Your number is kept only while the call lasts and is erased when it ends. A keyed hash stays, for the daily limits.
- A call-in has no web report. What happens is what you hear on the call.
- A number that was ever signed up as a parent, or asked to stop, never gets the call-in. It keeps the parent line (see the [FAQ](#faq)).

</details>

## Contents

- [Why](#why)
- [How it works](#how-it-works)
- [Safety by design](#safety-by-design)
- [Quick start](#quick-start)
- [Going live with Twilio](#going-live-with-twilio)
- [Configuration](#configuration)
- [Project structure](#project-structure)
- [Testing](#testing)
- [The test rig (AI parent)](#the-test-rig-ai-parent)
- [FAQ](#faq)
- [Privacy, limits and honesty](#privacy-limits-and-honesty)
- [Roadmap](#roadmap)
- [Contributing](#contributing) · [Acknowledgements](#acknowledgements) · [License](#license)

## Why

Phone scams work because they arrive without warning. A calm voice says it is the bank, the tax office or the police. There is a deadline, a threat, a secret to keep, and a code or a payment that will make it all go away. People who would spot the trick on paper go along with it on the phone, because they have never heard one before.

Families try to help by warning their parents. But a warning is a talk, and a scam is a call. Scam Drill closes that gap: a parent hears a scam, safely, before a real one rings, and the family learns what to talk about next.

What the two sources the site cites say:

- **The losses are large, and phone scams cost the most per person.** People 60 and over in the US reported nearly $2.4 billion in fraud losses in 2024, up from about $1.9 billion in 2023, and the FTC notes that most fraud goes unreported. Median losses were highest for frauds that started with a phone call: $2,210, against $650 for social media. People 80 and over reported far higher losses on scams that started with a phone call than on any other contact method. Source: US FTC, [*Protecting Older Consumers 2024–2025*](https://www.ftc.gov/system/files/ftc_gov/pdf/P144400-OlderAdultsReportDec2025.pdf), report to Congress, December 2025.
- **A warning by phone helps.** In a field experiment, AARP volunteers phoned people who had fallen for telemarketing scams before and warned them about scams. Two or four weeks later, a research assistant pitched them a mock scam. Those who had been warned were less likely to accept it outright than a group with no warning. A warning about the same scam worked after 2 weeks but not after 4, which is a reason to practise more than once. Source: Scheibe et al., [*Forewarning reduces fraud susceptibility in vulnerable consumers*](https://longevity.stanford.edu/forewarning-reduces-fraud-susceptibility-in-vulnerable-consumers), Stanford Center on Longevity with AARP, 2014.

Scam Drill does not protect a phone, detect scams or block calls. It is practice.

## How it works

### The system

```mermaid
flowchart TB
  subgraph people["People"]
    direction LR
    child(["Adult child, browser"])
    parent(["Parent, phone"])
    judge(["Judge, phone"])
  end

  subgraph twilio["Twilio"]
    direction LR
    voice["Twilio Voice: Calls API, async AMD, Gather"]
    cr["ConversationRelay: speech to text, text to speech"]
  end

  subgraph server["Scam Drill: one Node.js process"]
    web["Web app and API"]
    sched["Scheduler, 30 s tick"]
    relay["Relay session, one WebSocket per call"]
    guard["Guard and redaction, in code"]
    eng["Engines: consent, scammer, coach"]
    post["Post-drill: signs, memory, report"]
    db[("SQLite")]
  end

  claude["Claude, Anthropic API"]

  child -->|"1. sign-up"| web --> db
  sched -->|"2. consent call, then 3. drill call"| voice
  voice -->|"rings"| parent
  judge -->|"calls in with the code"| voice
  voice <--> cr
  cr <-->|"text over WebSocket"| relay
  relay --> guard --> eng
  eng <-->|"streamed turns and tools"| claude
  eng -->|"4. outcome, redacted transcript"| post
  post <--> claude
  post --> db
  db -->|"5. report"| web
  web -->|"family page"| child
  sched <--> db
```

1. **Sign-up** (`/sign-up`). The adult child enters the parent's first name and phone, their own first name and relationship, where the parent lives (Vietnam or the United States, which also sets the language: Vietnamese or English), the time zone for a US parent, and the times of day calls are OK: morning 08–12, afternoon 12–17, evening 17–21, in the parent's local time. While this is a demo, sign-up needs the access code. There are no accounts: the child gets a private family page link.
2. **The consent call.** Scam Drill calls the parent from its own number, says it is an automated assistant calling for the child, explains the practice, and asks for a spoken yes (or key 1). It confirms the call times and teaches the stop phrase: "stop the drill" / "dừng tập". No yes, no drills. The model's "yes" counts only if the parent said something yes-like or pressed 1, a check in code. If nobody answers, it tries once more on another day.
3. **The drill.** The first drill is planned 2 to 7 days after the yes, at a random time inside the parent's windows, never in quiet hours (21:00–08:00 local). After that, at most one drill every 7 days (the next one 7 to 10 days later). A voicemail or no answer gets one retry 1 to 3 days later. Scenarios are picked from the parent's memory: unseen ones first, then the harder variant of ones they passed; a scenario they were caught by comes back after 14 days.
4. **The reveal and the coach.** The scammer stays in character until the parent complies or refuses. Then the coach takes over in the same call, in another voice: it says it was a practice their family set up and that nothing was sent or taken, names what gave the scam away, and leaves one rule. If the parent hangs up after the pitch without hearing the coach, a coach call-back is planned about 2 minutes later (never in quiet hours).
5. **The family page** (`/family/<token>`). It shows the parent's status, whether a practice call is planned this week (yes or no, never when), and one report per drill: the outcome (passed, caught, stopped early, or no clear result), the warning signs the parent noticed and missed (from the scenario's own list), and one conversation tip. If the parent never heard that it was practice, the page asks the child to tell them. No transcript and no digits are shown.

<table>
  <tr>
    <td width="50%"><img src="docs/readme/sign-up.jpg" alt="The sign-up page: an access code field, then the parent's first name, where they live (Vietnam or United States) and phone number. On the right, 'What happens next': we call your parent to ask, a practice call comes 2 to 7 days later, you read how it went."></td>
    <td width="50%"><img src="docs/readme/family-report.jpg" alt="A family page with seeded demo data: Lan's practice calls. A notice asks the child to tell Lan a call was practice. Two reports follow, each with the scenario, the outcome, the warning signs noticed and missed, and something to talk about."></td>
  </tr>
  <tr>
    <td align="center"><sub>Sign-up (live site)</sub></td>
    <td align="center"><sub>A family page from the local seeded server (demo data, not a real family)</sub></td>
  </tr>
</table>

### One drill call

```mermaid
sequenceDiagram
  autonumber
  participant P as Parent
  participant T as Twilio
  participant S as Server routes
  participant R as Relay WebSocket
  participant E as Engine and guard
  participant C as Claude

  S->>T: Calls API create, async AMD, 25 s ring, 600 s limit
  T->>P: The phone rings, from the project's own number
  P->>T: Picks up
  T->>S: POST /twiml/outbound
  S-->>T: TwiML Connect ConversationRelay, scammer voice
  T->>R: WebSocket setup with the call id
  P->>T: "Hello?"
  T->>R: prompt "Hello?"
  Note over R,E: Input is held until AMD says a person, or the line is a short greeting
  T->>S: AMD callback, human
  loop Every parent turn
    T->>R: prompt, as text
    R->>E: the turn
    E->>E: Guard first: stop, distress, digits, code word, compliance
    E->>C: stream the scammer's turn
    C-->>E: text and the report_state tool
    E->>E: Screen each sentence for breaks and narration
    E->>R: sentences that passed
    R->>T: text tokens
    T->>P: speech
  end
  Note over E: Reveal: a guard hit, or report_state says complying or refused
  E->>R: switch to the coach
  R->>T: config message, coach voice
  E->>C: coach prompt with the outcome, scenario and one rule
  T->>P: "This was a practice call your family set up"
  R->>T: end session
  E->>C: post-drill: which warning signs were noticed and missed
  E->>S: report and memory saved, shown on the family page
```

### A drill, second by second

| When | What happens |
|---|---|
| 0:00 | The scheduler finds a drill due inside the parent's window. It checks consent, quiet hours, the weekly cap and the spend limits again, then asks Twilio to place the call. |
| 0:05 | The phone rings for up to 25 seconds. The parent says "Hello?". Nothing they say reaches the scammer until answering-machine detection says a person answered, or the line is a short greeting such as "Hello?" or "A lô?". A machine gets no message: the call is hung up and retried once on another day. |
| 0:10 | The scammer speaks: an officer of the "Federal Revenue Office", the fraud team of "First Coastline Bank", a crying grandchild. Every name is made up. |
| every turn | Before the scammer may answer, code checks what the parent said. Every sentence the scammer is about to say is screened too. |
| about 1:00 | The parent starts to read out a code, or says "I'll transfer it". The guard fires. The scammer is cut off mid-sentence, the voice changes, and the coach speaks. |
| about 2:00 | The coach explains what gave the scam away and leaves one rule. The call ends. |
| after the call | A second Claude call reads the redacted transcript and marks the warning signs noticed and missed. That becomes the family report and the parent's memory. The next drill is planned 7 to 10 days later. |

The times are illustrative. A drill is wrapped up at 9 minutes at the latest, and Twilio ends any outbound call at 600 seconds.

### Claude, the guard and the reveal

The characters are Claude, streamed through the Anthropic SDK. The deployed server runs `LLM_MODEL=claude-haiku-5-5`, also the default. The model writes what is said and reports through tools. Code decides when the act ends.

- **The guard runs before the scammer may answer.** Every parent turn is checked in code (`src/safety/guard.ts`) against both languages, whatever the call's language:
  - the stop phrase, or distress ("I'm scared", "tôi sợ quá"), ends the act as `stopped`;
  - 4 or more digits or number words in a row, a code word ("code", "OTP", "mã") followed within 5 words by a number, a compliance phrase that is not negated ("I'll transfer", "my card number"), or 4 turns in a row that are only a key press or a number, end it as `caught`.
- **The scammer reports the parent's state.** With every reply it calls a `report_state` tool. `parent_complying` reveals at once (`caught`). With `parent_refused` or `parent_checking_with_family`, that reply is its closing line and the coach follows (`passed`). A refusal before the pitch counts as `inconclusive`, and the coach praises it.
- **The scammer's speech is screened too.** Each sentence is held back until it passes a list of breaks and narration: naming the drill, admitting to be an AI or a test, talking about "the parent" or its own role (`src/safety/breaks.ts`). A held sentence gets one retry, then a fixed in-character line is said instead.
- **The reveal.** The engine sends ConversationRelay a voice change to the coach and hands the turn to the coach's prompt, which knows the outcome, the scenario and its one rule. The coach praises what was real, never blames, never asks for anything and never repeats a number.
- **After the call** (`src/report/`). A second Claude call reads the redacted transcript and picks, from the scenario's own warning signs, which the parent noticed and missed. That becomes the family report and the parent's memory, which the next scenario choice and the coach's progress note use.

Without `ANTHROPIC_API_KEY` (outside production) the characters fall back to fixed lines and reports have no signs.

### The six scenarios

| Id | Region | Scenario |
|---|---|---|
| `us_tax` | US | Fake tax office: pay back taxes today or be arrested |
| `us_bank_fraud` | US | Fake bank fraud team: confirm your card to stop a charge |
| `us_grandchild_bail` | US | Grandchild in jail: please send bail and don't tell Mom |
| `vn_police` | Vietnam | Fake police: ID linked to a money laundering case |
| `vn_bank_otp` | Vietnam | Fake bank: suspicious transaction, read the code to block it |
| `vn_child_accident` | Vietnam | Your child had an accident, send money for the hospital |

Each has an easy and a hard variant (the hard one adds urgency, plausible details and the parent's first name) and its own list of warning signs. They live in `src/scenarios/catalog.ts`.

### Twilio features used

- **ConversationRelay** for every live conversation: speech to text, text to speech, interruptions (`interruptible="any"`), key presses (`dtmfDetection`), and a mid-call `config` message that changes the voice from the scammer to the coach in the same call.
- **Voices.** Google Chirp 3 HD by default, set per role and language with `TTS_VOICE_*` (ElevenLabs voice strings also work):

  | Role | English | Vietnamese |
  |---|---|---|
  | Scammer | `en-US-Chirp3-HD-Charon` | `vi-VN-Chirp3-HD-Charon` |
  | Coach and consent | `en-US-Chirp3-HD-Aoede` | `vi-VN-Chirp3-HD-Kore` |

- **Speech recognition.** Google for both languages by default (`TRANSCRIPTION_PROVIDER_EN` / `_VI`; Deepgram can be chosen). In a voice test on the team's own phone, Google understood Vietnamese and Deepgram did not ([docs/spike-2026-12-vietnamese-voice.md](docs/spike-2026-12-vietnamese-voice.md)).
- **Partial-prompt settling for Google.** Google sometimes never finalizes a turn. So every Google-transcribed call asks for partial prompts (`partialPrompts="true"`), and the relay session ends the turn itself once the words have not changed for 1.8 seconds. When Twilio's late final arrives for a turn that was already settled, it is not answered twice (`src/relay/session.ts`). `speechTimeout` is 1200 ms, because older parents pause mid-sentence.
- **Calls API with async answering-machine detection** (`DetectMessageEnd`) for outbound calls, with a 25-second ring, a 600-second time limit, and status and AMD callbacks. `human` and `unknown` count as a person. So does a short greeting before the verdict ("Hello?", "A lô?": at most four greeting words), because on a noisy line AMD can listen for its full 30 seconds and then guess "machine".
- **TwiML `<Gather>`** (keys and speech) for the judge call-in's access code and scenario menu. **`<Say>`** speaks those lines in the coach's Google voice.
- **Signature checks** on every Twilio webhook and on the WebSocket upgrade.

## Safety by design

Each rule below is enforced in code and has tests.

| Rule | What the code does | Where |
|---|---|---|
| **Consent first** | No drill is placed for a number without a stored yes from the consent call. The scheduler checks the enrollment again when it places each call. After a "no", the number cannot be signed up again for 30 days. | `src/characters/consent-engine.ts`, `src/schedule/scheduler.ts`, `src/api/enroll.ts` |
| **The stop phrase** | "stop the drill" / "dừng tập" and close variants ("no more practice calls") end the act at once on any call, with loose matching of Vietnamese accents. On a family drill it also stops the practice calls and opts the number out. On a judge's call it ends that call only. | `src/safety/lexicon.ts`, `src/safety/guard.ts` |
| **Distress stops the act** | If the parent says they are scared or upset, the act stops, the coach comforts them, and practice calls are paused until the family resumes them. | `src/safety/guard.ts` |
| **Never real money or codes** | There is nowhere real to send anything. A test checks every scenario for links, apps, account or phone numbers, gift cards and real places to send money. The character prompt forbids saying any number of three or more digits, any web address or phone number, vouchers or crypto, and asking to install anything or press keys. The coach takes over as soon as the parent starts to comply. | `src/characters/prompts.ts`, `test/scenarios/catalog.test.ts` |
| **Made-up names only** | Every organisation is fictional ("Federal Revenue Office", "First Coastline Bank", "Ngân hàng Hải Đăng"). A test fails if any scenario or prompt names a real bank or agency from a deny list. The "grandchild" never says a name, and no relative's voice is cloned. The coach and the call-in say plainly that the names were made up. | `src/scenarios/deny-list.ts` |
| **Honest caller ID** | Every call comes from the project's own Twilio number. | `src/calls/dialer.ts` |
| **Quiet hours and time windows** | No call between 21:00 and 08:00 in the parent's time zone, and only inside the windows they chose. The scheduler checks again at the moment it places a call. Judge call-ins are not limited by quiet hours: the judge chooses when to call. | `src/schedule/windows.ts` |
| **Spend limits** | Twilio spend is estimated per call (per started minute at the destination's rate, plus answering-machine detection) and checked before every call against a lifetime budget (`TWILIO_BUDGET_USD`, 12 by default) and a UTC-day ceiling (`DAILY_SPEND_CEILING_USD`, 3 by default). A call refused by the daily ceiling is planned again on a later day. Once the budget cannot cover one more call, sign-up closes. Every outbound call carries Twilio's 600-second time limit, and the session wraps a drill up at 9 minutes. | `src/calls/spend.ts` |
| **Data kept, and erased** | Every line a parent says is redacted before it is stored or shown to a model: emails and any run of 3 or more digits or number words (English or Vietnamese) become `[removed]`, and a key press is kept only as "[caller pressed a key]". The guard's log entries name the rule that fired, never the words. A judge's number is erased when the call closes. | `src/safety/redact.ts`, `src/characters/record-text.ts` |
| **No recording** | The product never records a call: its code makes no recording request. The only use of Twilio's Recordings API is in the test rig, which records only its own call leg, and only with `RIG_RECORD=true`, for the demo video. | `src/rig/recording.ts` |

The full list of what is stored is under [Privacy, limits and honesty](#privacy-limits-and-honesty).

## Quick start

Run the web app and the API on your machine in about 5 minutes. Nothing here dials a phone or costs money: `TELEPHONY=fake` is the default, and its dialer rings nobody.

**Prerequisites:** Node 22.19 or later (the server uses `node:sqlite`), npm and git. Optional: an Anthropic API key, for the text sim.

```bash
git clone https://github.com/duongnq2798/scam-drill.git
cd scam-drill
npm ci
cp .env.example .env
```

Open `.env` and set `ACCESS_CODE` to any value of at least 12 characters. Sign-up is closed without one. Leave `TELEPHONY=fake`. Then build and start:

```bash
npm run build     # the server to dist/, the web app to dist/web
npm start         # http://localhost:8080
```

**What you should see.** The log says `server started; scheduler ticking every 30 s`, with a warning that `ANTHROPIC_API_KEY is not set` (characters use their fixed lines). `curl http://localhost:8080/healthz` returns `{"ok":true}`. Open http://localhost:8080 for the home page. At http://localhost:8080/sign-up, sign up with your access code and any valid phone number: you get a private family page link. The scheduler "places" the consent call through the fake dialer, so nothing rings, and the family page shows that the parent's yes is still awaited.

**For development,** run `npm run dev` (the server, reloaded on change) and `npm run web:dev` (Vite on port 5173, with `/api` proxied to the server).

### See pages with data, no keys

```bash
npm run web:build
npm run e2e:server   # http://127.0.0.1:4317
```

This starts the composed server with fake telephony and a throwaway database, seeded with families, reports and a finished judge run. The page paths (a family page with reports, a family waiting for consent, a paused family, a finished judge run) and the test access code are in `seed.json`, in the `scamdrill-e2e` folder of your temp directory. The family page screenshot above comes from this server.

### Run a drill in text: the sim

```bash
npm run sim -- --persona trusting_complies --scenario us_tax
```

The text sim plays a scenario against a simulated parent: Claude against Claude, text only, with the real engines and the real guard. Twilio is never used. It needs `ANTHROPIC_API_KEY` in `.env` and spends Anthropic tokens. Run every persona, scenario and variant with `npm run sim -- --all` (it writes `reports/sim-<date>.md`). `npm run sim -- --help` lists the 14 personas, from `trusting_complies` and `suspicious_refuses` to `reads_otp_in_words` and `switches_language`. Past runs are in [reports/](reports/).

A voice drill needs a phone line: see the next section.

## Going live with Twilio

1. **Buy a voice number** in the Twilio Console. It is the caller ID for every call and the number judges call. In the voice Geographic Permissions, allow the countries you will call: the United States for US parents, Vietnam for Vietnamese parents. ConversationRelay also needs Twilio's Predictive and Generative AI/ML Features Addendum accepted in the Console.
2. **Set the voice webhook.** In the number's configuration, under "A call comes in": Webhook, `POST https://<your host>/twiml/inbound`. That one route serves both the parent line and the judge call-in. Outbound calls carry their own TwiML and callback URLs (`/twiml/outbound`, `/twilio/status`, `/twilio/amd`), so nothing else is set in the Console.
3. **Set `PUBLIC_BASE_URL`** to the public `https` address Twilio reaches, with no path. The relay WebSocket is `wss://<your host>/relay` on the same address, so the proxy in front must pass WebSocket upgrades. The server refuses to start with real telephony and a local address.
4. **Set the env vars** in `.env`:

   ```bash
   NODE_ENV=production
   TELEPHONY=twilio
   PUBLIC_BASE_URL=https://scamdrill.example.com
   TWILIO_ACCOUNT_SID=AC...
   TWILIO_AUTH_TOKEN=...
   TWILIO_PHONE_NUMBER=+15550100000     # your Twilio number, E.164
   ANTHROPIC_API_KEY=...
   SESSION_SECRET=...                   # random, 32+ characters: openssl rand -base64 48
   ACCESS_CODE=...                      # 12+ characters; turns on sign-up and the call-in
   OWNER_SECRET=...                     # optional, 24+ characters; turns on the owner routes
   ```

   With `NODE_ENV=production` the server refuses fake telephony, a missing Anthropic key and the development `SESSION_SECRET`. `TELEPHONY=twilio` without `ANTHROPIC_API_KEY` is refused in any mode, so real numbers are never rung with fixed lines only.
5. **Run a first call.** Call your number from a phone that was never signed up, type the access code and `#`, and press `1`. You should hear the honest intro, the menu, then the scammer. Go along with it, and the coach takes over. For the family flow, sign up your own number at `/sign-up`: the consent call comes within about 30 seconds if it is inside your windows and outside quiet hours. With `OWNER_SECRET` set, `POST /api/owner/drill-now` with `{"enrollmentId": "..."}` and the `X-Owner-Secret` header places a drill now. It works only inside the parent's windows and skips the 2–7 day wait and the weekly cap, nothing else.
6. **Deploy with Docker.** The [Dockerfile](Dockerfile) builds the server and the web app on Node 24 and runs `node dist/src/main.js` with `NODE_ENV=production` and the database at `/data/scamdrill.db`. A minimal run:

   ```bash
   docker build -t scamdrill .
   docker run -d --name scamdrill --env-file .env -v scamdrill_data:/data -p 127.0.0.1:8080:8080 scamdrill
   ```

   Put an `https` reverse proxy (Caddy, nginx) in front, and set `TRUST_PROXY` to its address so the per-address limits see real client addresses. The live site runs this way: one container from [deploy/compose.yml](deploy/compose.yml) (384 MB of memory, 0.75 CPU, a `/healthz` health check) behind Caddy. [deploy/RUNBOOK.md](deploy/RUNBOOK.md) has the deploy, check, roll-back and remove steps. A restart drops a call in progress, so deploy when no drill is running.

## Configuration

From [.env.example](.env.example) and the config schema ([src/config.ts](src/config.ts)). Empty values count as unset.

| Name | Default | Meaning |
|---|---|---|
| `NODE_ENV` | unset | `production` turns on the production guards (a real `SESSION_SECRET`, `TELEPHONY=twilio` and `ANTHROPIC_API_KEY` are required) |
| `PORT` | `8080` | Listen port |
| `HOST` | `0.0.0.0` | Listen address (`127.0.0.1` on a bare host) |
| `TRUST_PROXY` | `127.0.0.1,::1` | Proxies whose `X-Forwarded-For` is believed (addresses or CIDRs) |
| `PUBLIC_BASE_URL` | `http://localhost:8080` | The address Twilio reaches; must be public `https` with real telephony |
| `DB_PATH` | `./data/scamdrill.db` | SQLite file |
| `WEB_DIR` | `./dist/web` | The built web app; the server runs without it, with no pages |
| `LOG_LEVEL` | `info` | pino log level: `fatal`, `error`, `warn`, `info`, `debug` or `trace` |
| `TELEPHONY` | `fake` | `twilio` for real calls; `fake` dials nobody |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | empty | Twilio credentials (required with `TELEPHONY=twilio`) |
| `TWILIO_PHONE_NUMBER` | empty | The product's own number: the caller ID, and the number judges call |
| `ANTHROPIC_API_KEY` | unset | Claude. Without it (outside production) characters use fixed lines |
| `LLM_MODEL` | `claude-haiku-5-5` | Claude model for the characters, the reports and the rig |
| `SESSION_SECRET` | a dev value | At least 32 characters; keys the phone and address hashes and call tokens. Required in production |
| `ACCESS_CODE` | unset | At least 12 characters. Sign-up and the judge call-in are off without it |
| `OWNER_SECRET` | unset | At least 24 characters. The owner routes (drill now, opt back in, the rig) are off without it |
| `JUDGE_COUNTRIES` | `US,CA` | Countries the older `POST /api/judge` path may ring. The web page no longer offers it (see [Try it](#try-it-in-2-minutes)) |
| `CODE_TRIES_PER_IP_PER_DAY` | `5` | Wrong access codes per client address (or calling number) per UTC day |
| `JUDGE_RUNS_PER_NUMBER_PER_DAY` | `2` | Judge runs per number per UTC day |
| `JUDGE_RUNS_PER_DAY` | `10` | Judge runs per UTC day in total |
| `ENROLLS_PER_IP_PER_DAY` | `5` | Successful sign-ups per client address per UTC day |
| `ENROLLS_PER_DAY` | `20` | Successful sign-ups per UTC day in total |
| `TWILIO_PRICE_PER_MIN_US_USD` | `0.084` | Price per started minute used in estimates (any number not starting +84) |
| `TWILIO_PRICE_PER_MIN_VN_USD` | `0.265` | Price per started minute for +84 numbers |
| `TWILIO_AMD_PRICE_USD` | `0.0075` | Answering-machine detection, once per answered call |
| `TWILIO_BUDGET_USD` | `12` | Lifetime Twilio budget; no call is placed once it cannot cover one more |
| `DAILY_SPEND_CEILING_USD` | `3` | Per UTC day; a call it refuses is planned for a later day |
| `MEMORY_BACKEND` | `sqlite` | Only `sqlite` is built (`twilio` is refused at start) |
| `SIGNS_BACKEND` | `llm` | Only `llm` is built (`twilio` is refused at start) |
| `TRANSCRIPTION_PROVIDER_EN`, `TRANSCRIPTION_PROVIDER_VI` | `Google` | ConversationRelay speech recognition per language: `Google` or `Deepgram` |
| `TTS_VOICE_SCAMMER_EN`, `TTS_VOICE_COACH_EN`, `TTS_VOICE_SCAMMER_VI`, `TTS_VOICE_COACH_VI` | unset | A Google voice name with its locale (`vi-VN-Chirp3-HD-Kore`) or an ElevenLabs voice string; unset uses the voices above |
| `RIG_PARENT_NUMBER` | unset | The test rig's own number (E.164). Unset: no rig routes at all |
| `RIG_RECORD` | `false` | `true`: the rig records its own call leg |
| `RIG_SIP_URI`, `RIG_SIP_USERNAME`, `RIG_SIP_PASSWORD` | unset | The rig over SIP. Not in `.env.example`: the route does not work (see [the test rig](#the-test-rig-ai-parent)), so keep them unset |

## Project structure

| Path | What is there |
|---|---|
| `src/main.ts`, `src/app.ts`, `src/server.ts` | Start-up, the start-up guards, the wiring, the Fastify 5 server and `/healthz` |
| `src/config.ts` | The env schema (zod) and its checks |
| `src/calls/` | Placing calls (the Twilio dialer and a fake one), Twilio webhooks, the judge call-in, AMD handling, how each call ends, the spend guard |
| `src/characters/` | The consent, drill, coach and inbound engines, with their prompts, tools and voices |
| `src/safety/` | The guard, the redaction, the break and narration screen, the English and Vietnamese lexicon |
| `src/scenarios/` | The six scenarios, the deny list of real names, the choice of the next scenario |
| `src/schedule/` | The scheduler, time windows and quiet hours, the tick loop |
| `src/report/`, `src/memory/` | Warning signs, family reports, and each parent's drill memory |
| `src/relay/` | The ConversationRelay session: turns, partial-prompt settling, interruptions, silence and time limits |
| `src/api/` | Sign-up, the family page (stop, resume), the judge path and the access gate |
| `src/llm/` | The Anthropic adapter, and a fake one for tests |
| `src/rig/` | The test rig: an AI parent on our own second number |
| `src/sim/` | The text sim: simulated parents, checks, reports |
| `src/domain/`, `db/schema.sql` | Types, the SQLite schema and the repository |
| `src/telephony/`, `src/web/` | TwiML and signature checks; serving the built pages, rate limits |
| `src/observability/`, `src/shared/` | Logging with masked phone numbers; the clock |
| `web/` | The React 19 + Vite web app, its tests and the Playwright specs |
| `test/` | Server tests (vitest) |
| `scripts/` | `sim.ts`, `e2e-server.ts`, and the voice test script |
| `deploy/` | The Docker Compose file and the runbook for the server |
| `docs/`, `design/`, `reports/` | Voice test notes and the README images, the landing page design brief and concepts, text sim reports |

The whole product is one Node.js process: the Fastify server, the scheduler (a tick every 30 seconds), the ConversationRelay WebSocket and the built web app. State lives in one SQLite file (`node:sqlite`).

## Testing

| Command | What it runs | Result on 2026-12-18 |
|---|---|---|
| `npx vitest run` | Server tests (node) and web tests (happy-dom) | 1,192 tests in 56 files, all passing: 1,146 server tests in 50 files, 46 web tests in 6 files |
| `npm run typecheck` | `tsc` over the server, scripts, tests and the web app | Run in CI |
| `npm run e2e` | Builds the web app, then runs Playwright with axe against `scripts/e2e-server.ts` (fake telephony, no keys). Run `npx playwright install chromium` once first | 12 passed, 1 skipped (the review screenshots, which run only with `SHOTS=<folder>`) |
| `npm run sim -- --all` | The text sim: every persona, scenario and variant against Claude. Needs `ANTHROPIC_API_KEY`; spends tokens | Not run for this README. Earlier runs: [reports/](reports/) |

The e2e specs cover accessibility (axe), no sideways scrolling at 320 and 360 px or with text at 200%, reduced motion, no layout shift on pages with data, and a home page that asks nothing of another host.

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs `npm ci`, the typecheck, the vitest suite and the build on Node 22.19, on every push and pull request.

## The test rig (AI parent)

`src/rig/` is an AI parent that answers our own second Twilio number (`RIG_PARENT_NUMBER`), so a drill can run end to end over the real phone network with nobody picking up. Claude (the same adapter and `LLM_MODEL` as the product) plays one of the text sim's parents in Vietnamese or English, in a voice none of the product's characters use. It answers only calls from the product's number to the rig's number, signed by Twilio. Everything after sign-up is the product's own path: consent first, quiet hours, the spend limits, the guard and the redaction. With `RIG_RECORD=true` it records its own call leg, for the demo video. The product itself never records a call.

<details>
<summary><b>The rig in full: routes, recording, SIP, and one drill against it</b></summary>

**What it is.** When the rig number rings, Twilio fetches `POST /rig/parent/twiml`, and a ConversationRelay session on `/rig/relay` lets Claude play one of the text sim's parents (`src/sim/personas.ts`). It speaks in Google Chirp 3 HD Leda, with Google speech recognition and partial prompts. It answers "A lô?" or "Hello?", replies to each settled line from the product, and can hang up. On the consent call it always agrees, whatever the persona: it recognises that call from the product's greeting, which says it is an automated assistant.

**Only our own numbers.** Anything other than a call from `TWILIO_PHONE_NUMBER` to the rig's number is rejected unanswered. The rig's routes do not exist unless `RIG_PARENT_NUMBER` is set, and its owner routes need `OWNER_SECRET`. `RIG_PARENT_NUMBER` may be our own number in any country the account can call, and the server refuses it if it equals `TWILIO_PHONE_NUMBER`. The owner-only sign-up route (`POST /rig/parent/enroll`) takes that number and no other, so no real person's number can skip the normal checks. The owner opt-in (`POST /api/owner/opt-in`) accepts the rig's number whatever its country.

**Not over SIP.** Because the account cannot call +1 numbers, the code can dial a SIP address for the rig instead (`RIG_SIP_URI`). That route is a dead end: Twilio would not dial its own SIP domain (error 32009), so the SIP domain was removed and the rig moved to a Twilio number outside +1. Keep `RIG_SIP_URI` unset. Details: [deploy/rig-sip-setup.md](deploy/rig-sip-setup.md).

**Recording.** With `RIG_RECORD=true` the rig starts a dual-channel recording of its own call leg (its own CallSid, through Twilio's Recordings API) once the call is connected, and logs only the recording SID. That is the test rig recording its own calls with an AI.

**Settings.** Persona and language live in memory: they apply to every call until changed, and a restart goes back to `trusting_complies` in Vietnamese. The rig number's voice webhook is `POST https://<PUBLIC_BASE_URL host>/rig/parent/twiml`.

**One drill against the rig** (fill in the placeholders; never commit the owner secret):

```sh
BASE=https://scamdrill.77-216-230-5.sslip.io
OWNER='<OWNER_SECRET>'
RIG="$RIG_PARENT_NUMBER"   # the rig's own number, as set on the server

# 1. The parent for the next calls (any persona id from src/sim/personas.ts; lang vi or en).
curl -sS -X POST "$BASE/rig/parent/next" -H "x-owner-secret: $OWNER" -H 'content-type: application/json' \
  -d '{"persona":"trusting_complies","lang":"vi"}'
curl -sS "$BASE/rig/parent/next" -H "x-owner-secret: $OWNER"   # read the current setting

# 2. Sign the rig up as a parent in Vietnam (scenarios and quiet hours by Vietnam time). Returns enrollmentId and familyUrl.
curl -sS -X POST "$BASE/rig/parent/enroll" -H "x-owner-secret: $OWNER" -H 'content-type: application/json' \
  -d "{\"parentFirstName\":\"Lan\",\"childFirstName\":\"Dương\",\"relationship\":\"son\",\"parentPhone\":\"$RIG\",\"region\":\"VN\",\"windows\":[\"morning\",\"afternoon\",\"evening\"]}"

# 3. The consent call: the scheduler places it within about 30 s when it is 08:00-21:00 in Vietnam (otherwise at the next
#    allowed slot). The rig says yes. Open the familyUrl and wait until the practice calls show as active.

# 4. Drill now (inside the parent's windows only; it skips the 2-7 day wait and the weekly cap, nothing else).
curl -sS -X POST "$BASE/api/owner/drill-now" -H "x-owner-secret: $OWNER" -H 'content-type: application/json' \
  -d '{"enrollmentId":"<enrollmentId>"}'
```

Use the names Lan and Dương (English: Linda and Mark): they are the names the personas know. If the consent call is not recognised (speech recognition garbled the greeting), set `"consent":"always"` before the consent call and back to `"auto"` before the drill. After a drill the product plans the next one on its own. When you are done, stop the practice calls on the family page (that opts the rig number out); `POST /api/owner/opt-in` with `{"phone":"<the rig number>"}` allows it again.

</details>

## FAQ

**Is the call recorded?**
No. The product makes no recording request, and no audio is stored. What is stored is the text of each call, redacted: emails and any run of 3 or more digits or number words become `[removed]`. The only recordings are made by the test rig, of its own calls with an AI, for the demo video.

**Can it take money, or a real code?**
No. There is nowhere real to send anything: the scammer never gives an account number, a link, an app, a gift card or a real place to pay. And the parent never gets far: the guard ends the act the moment they start to read out digits or a code, or agree to pay.

**What if my parent is upset?**
The guard listens for distress in both languages ("I'm scared", "tôi sợ quá"). The act stops at once, the coach comforts them and says it was practice, and practice calls are paused until you resume them on the family page. The parent can also end any call by saying "stop the drill" / "dừng tập", which stops the practice calls for good.

**Will my parent know the call came from the family?**
Yes. Before any drill, the consent call says it is an automated assistant calling for you, by your first name, and asks for their yes. On every drill, the coach says it was a practice their family set up. If they hang up before the coach, the product calls back about 2 minutes later to explain, and if that does not reach them either, the family page asks you to tell them.

**Why Vietnamese?**
The team is Vietnamese, and these are the scams that reach our own parents: fake police, a fake bank asking for an OTP, "your child had an accident". Vietnamese also tests the hard parts: accents, number words, and speech recognition that stops mid-sentence. English covers three common US scams.

**Does it work outside the US?**
Yes. Family drills go to parents in Vietnam or the United States, in the matching language, and judges can call in from any phone with caller ID. The limit is the other way round: this deployment's Twilio account cannot call +1 numbers, so on the live site a US parent's calls would be refused by Twilio. A deployment on an account that may call +1 numbers has no such limit.

**What happens when a parent calls the number?**
A number that was ever signed up gets a plain explanation of the service and a way to opt out, capped at two minutes. It never gets a scammer.

**What does it cost to run?**
Twilio spend is estimated before every call and capped in code: $12 for the project's lifetime and $3 a day by default. A started minute is estimated at $0.084 to a US number and $0.265 to a Vietnamese one, plus $0.0075 for answering-machine detection. Anthropic usage is not capped in code.

## Privacy, limits and honesty

**What this is.** A hackathon entry, built in December 2026 and running on one small server. It has no customers or users yet. It is a practice tool: it does not protect a phone, detect scams or block calls, and it is not tied to any bank, police force or agency. Calls go only to numbers whose owner said yes on the consent call, or to judges who call in.

**What has been tested live.** Every live call went over the real phone network to the AI test rig, never to a stranger. In English, the fake tax office drill ended `caught`: the AI parent went along, the coach took over, and a family report was saved. In Vietnamese, on 2026-12-18, the consent call ended with a spoken yes and a chosen time window, and the "your child had an accident" drill ended `passed`: the AI parent asked for the hospital's number to call back, the coach took over, and the report listed 4 warning signs noticed and 1 missed. Those Vietnamese calls found three bugs that the automated tests now cover: Google's revised partial transcripts were appended instead of replacing the earlier text, the silence clock started while the greeting was still playing, and Vietnamese speech was timed at the English rate. Everything else is covered by the automated tests above and the text sim, not by live calls.

**What is stored.**

- For a family: the parent's number (needed to call them) and a keyed hash of it; the first names, relationship, language, region, time zone and call windows; the enrollment status; the consent answer (the parent's words, redacted); each call's time, kind, scenario and outcome; every line of each call as redacted text; and the report.
- A parent's drill memory (scenario, outcome, signs noticed and missed) is keyed by the hash, never the number.
- Opt-outs are stored as the hash. Client addresses are stored only as keyed hashes, for the daily limits.
- For a judge: the number only while the call lasts, then it is erased; the hash stays for the limits. A judge run creates no family report and no memory.
- No audio is stored, and no unredacted transcript. Logs mask phone numbers (the last four digits at most) and never include what was said.

**Stop and resume.** The family page has a stop button: it stops the practice calls for good and opts the number out. Distress on a call, or repeated failures to place a call, pause them, and the family page can resume them. A spent budget cannot be resumed.

## Roadmap

Honest gaps, each visible in the code today:

- **A "delete my data" button.** Stopping the calls opts the number out but leaves the enrollment row in the database.
- **Reports in Vietnamese.** Family reports are in English only, even for Vietnamese calls.
- **Twilio-backed memory and signs.** `MEMORY_BACKEND=twilio` and `SIGNS_BACKEND=twilio` are named in the config but refused at start: only SQLite memory and Claude-read signs are built.
- **US parents on the live site.** This needs a Twilio account that may call +1 numbers.
- **More live calls.** Two live drills so far (one English, one Vietnamese), both to the AI test rig; the rest is automated tests and the text sim.

The budget is small on purpose, so the live service may close sign-up once it is spent.

## Contributing

Issues and pull requests are welcome. Before you open a pull request, run:

```bash
npm run typecheck
npx vitest run
npm run e2e        # if you changed web/
```

- A new scenario goes in `src/scenarios/catalog.ts`, with an easy and a hard variant and its warning signs. The catalog tests fail if it names a real organisation or gives a real way to pay.
- A change to what the guard catches comes with tests in `test/safety/`, in both languages.
- Never commit `.env`, a real phone number, an access code or a family link. Use `+1555` numbers in examples and tests.

## Acknowledgements

- [Twilio ConversationRelay](https://www.twilio.com/docs/voice/conversationrelay) and the Twilio Voice API, which do the hard part of a phone call.
- [Claude](https://www.anthropic.com/claude) by Anthropic, which plays every character.
- Google Chirp 3 HD voices and Google speech recognition, through ConversationRelay.
- The [Epilogue](https://fonts.google.com/specimen/Epilogue) and [IBM Plex Mono](https://github.com/IBM/plex) typefaces, under the SIL Open Font License ([web/public/fonts/](web/public/fonts/)).
- [Covered](https://github.com/duongnq2798/covered), our Track 1 entry, whose dialer and spend governor this project adapts.
- The US FTC, and the Stanford Center on Longevity with AARP, for the research cited above.

## License

MIT. See [LICENSE](LICENSE).
