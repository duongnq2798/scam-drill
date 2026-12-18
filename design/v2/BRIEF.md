# Scam Drill: landing page brief

## What is sold
Scam Drill is a fire drill for phone scams. An adult child signs up a parent. After the parent says yes on a plain consent call, a scammer character calls them days later and plays the scam for real. The moment the parent starts to go along (reads digits out, agrees to pay), the scammer stops mid-sentence. A warm coach, in another voice in the same call, says it was a drill the child arranged and that nothing was taken. The coach names the warning signs and leaves one rule to remember. The child gets a report with one thing to talk about with the parent. Each drill is remembered, so the next one tries what the parent has not yet faced. Calls are in English or Vietnamese.

Status: a hackathon entry (Twilio Voice AI Hackathon, Track 2 "The Voice-First NPC"). Built and tested; the first live drills run during the contest. MIT licence. Not a security product and not affiliated with any bank or police.

How it works:
- **The child signs up** on the web: the parent's first name, phone, language (English or Vietnamese), country (Vietnam or United States), and the windows when calls are OK. They get a private family page link; there are no accounts.
- **The consent call:** Scam Drill calls the parent, says plainly what it is and who asked for it, and asks for a spoken yes (or key 1). It teaches the stop phrase: "stop the drill" / "dừng tập". No yes, no drills.
- **The drill:** 2 to 7 days later, inside the parent's window, the scammer calls: fake police, a fake bank asking for an OTP, a "your child had an accident" call (Vietnam); a fake tax office, a fake bank fraud team, the "grandma, it's me" call (US). Every organisation is fictional.
- **The reveal:** the moment the parent complies, the character stops and the coach takes over in the same call (ConversationRelay voice change). If the parent refuses, that is a pass and the coach takes over after the caller's closing line. If they hang up after the pitch without hearing the coach, the coach calls back about 2 minutes later.
- **The report:** the family page shows the outcome (passed, caught, stopped, inconclusive), the signs the parent spotted and missed, and one conversation to have. Digits are never shown.
- **Judges call in:** a judge calls the product number (+1 540 426 0445), enters the access code and picks a practice scam on the keypad (1 to 3, or 0 for a random one); the drill runs in the same call. Calls go this way because the Twilio account cannot call +1 numbers (error 21216). A call-in has no web report.

## Guarantees / rules (each enforced in code and tested)
1. **No drill without consent.** No drill is placed for a number without a stored yes from the person who answers it (a judge who calls in, enters the access code and picks a scam consents for that call only).
2. **Fictional organisations only.** A test fails if a scenario script names a real bank or agency from a deny list.
3. **Honest caller ID.** Every call comes from the project's own Twilio number.
4. **The reveal comes before the harm.** Code checks every caller turn before the model answers: runs of 4+ digits, spelled-out numbers, OTP-like codes and compliance phrases trigger the reveal at once.
5. **What the parent reads out is never stored.** Transcripts are redacted before they are saved or shown. No audio is recorded.
6. **The stop phrase works.** "stop the drill" / "dừng tập", or distress ("I'm scared"), ends the act at once; the coach comforts. Opting out is permanent.
7. **Limits.** At most one drill a week per parent, never in the parent's quiet hours (21:00–08:00 local), a daily spend ceiling, a lifetime budget, and Twilio's 600-second time limit on each outbound call.
8. **The scammer never sends a link, names a real account or asks to install a real app.**

## Who buys
- **Primary:** the adult child, often abroad or in another city, who worries that an ageing parent will fall for a phone scam and does not know how to bring it up.
- **Second reader:** the parent, who lives with the call without having chosen the scenario. They must come out of it proud or calmer, never frightened or embarrassed.
- Third: a hackathon judge who wants to feel it on their own phone in under 3 minutes.

## Main action
"Sign up your parent". Secondary: "Call the practice line".

## Real evidence (use as-is, never invent more)
- 1,141 server tests and 46 web tests pass (vitest, 1,187 in all, measured 2026-12-18).
- Simulated drills: Claude played many kinds of parent (trusting, suspicious, confused, hard of hearing, panicking, interrupting, switching language) against the scammer and coach: 168/168 checks passed on Claude Opus, 165/168 on Claude Haiku (the 3 misses: a simulated parent went off its own persona). Source: reports/sim-2026-12-14.md and reports/sim-2026-12-15.md.
- Voice test on 2026-12-14/15: 4 real calls to the team's own phone in Vietnamese. Google speech recognition understood Vietnamese; Deepgram missed every line. The coach voice is Google `vi-VN-Chirp3-HD-Kore`. Source: docs/spike-2026-12-vietnamese-voice.md.
- Outside facts the page may cite, with the source named (as of the brief, 2026-12-17; not re-checked): reported fraud losses by people aged 60+ were about $2.4 billion in 2024 (US FTC, Protecting Older Consumers report, Dec 2025). People forewarned about a scam were less likely to accept a mock scam call later (Stanford Center on Longevity with AARP, Scheibe et al., 2014).
- The stop phrases, verbatim: "stop the drill", "dừng tập".
- Built on Twilio ConversationRelay (voice change mid-call, interruptions), outbound calls with answering-machine detection, and Claude.
- Example scenario lines must use the fictional names: "Ngân hàng Hải Đăng", "First Coastline Bank".

## Honesty rules (hard)
- No invented customers, families, logos, testimonials, user counts, "drills run", revenue or "trusted by". No fake stats.
- Example data inside a UI mock is clearly a mock (an example report, an example family page): label it "Example".
- Never make the product look like a prank, a fraud tool or a real scam. Never use a real bank, police force or agency name or logo.
- No audio-recording claims. No "AI detects scams" claims: the drill teaches; it does not protect a phone.
- State it is a hackathon entry and that calls go only to people who agreed, near the sign-up and try boxes. No scary banner.
- No violet or lavender (taste-skill rule). No red "danger" palette as the whole page: the tone is warm and protective, not alarming.
- Real full-colour icons only for things really used (`icons.mjs`): Twilio, Anthropic/Claude.

## Kind for taste-skill
- page type `software`, site-kind `software`, kind `software` (a consumer web app with a phone service).
- radius `round` (consumer, families).
- Language: English (the page); the product's calls are English and Vietnamese, so Vietnamese lines may appear inside the UI with an English gloss.
