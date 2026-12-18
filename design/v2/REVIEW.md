# Scam Drill v2: concept review (2026-12-18)

Contact sheets: `preview-top.jpg` (1440, first 900 px), `preview-full.jpg` (1440, whole pages), `preview-390-top.jpg` (390).

The facts changed during the round. The Twilio account cannot call +1 numbers (error 21216, permanent), so judges call in. Any "we call your phone" form in a concept becomes a call-in card in the build.

| Criterion | A: the call the parent hears | B: the family page | C: take the call yourself |
|---|---|---|---|
| Reads as a real company in 10 s | 4: calm and grown-up; centred hero, brass is quiet | 3: the pink and pastels feel consumer and playful, close to "prank" | 5: crisp editorial ink; reads like a serious tool |
| Real product UI is the hero, on real data | 4: a live drill window, marked as an example | 5: the real family page, the thing the child keeps | 4: try box plus example run log; the box is the product's front door |
| Journey complete (action, guarantees, evidence, FAQ) | 5: consent, outcomes, FAQ, eight rules with a trip log, tests | 5: all of it, plus the drill-memory table | 4: no FAQ section; the rest is strong (ledger, eight rules, family path, evidence) |
| Trust tone fits the trade | 4: light, warm, unalarming | 3: the pastel fields undercut "this protects your parent" | 5: light, black ink, teal only for safe states, no red |
| Type, palette, spacing made for this client | 4: Familjen Grotesk and brass | 3: Familjen too; the pink is generic | 5: Epilogue and IBM Plex Mono; the ledger and redaction bars carry the idea |
| Differs from the last three registry rows | 5 | 4: the dark band and tonal buttons echo Covered | 5: no moss or tangerine, no receipt, no stage |
| Mobile (390) as crafted as desktop | 4 | 4 | 4: the hero form is long on a phone; the call-in card shortens it |
| No visible defects | 3: "Four drill outcomes" repeats in the static capture (a pinned section) | 4 | 4: empty space under the pinned ledger in the static capture |
| Honesty: every number is real or marked | 5 | 5 | 5 |
| **Total** | **38** | **36** | **41** |

**Verdict**
- **Base: C.** Its hero, "Take the call yourself.", fits the call-in path even better than the form it was drawn with: the judge literally calls. Its ledger of one Vietnamese call (guard column, voice switch, redaction) shows how the product works without a diagram.
- **Borrow from A:** the consent-call card, the first call the parent hears, with the stop phrase. Also the FAQ answers, written plainly, because C has none.
- **Borrow from B:** the real family page as the visual of the "family path" section (C's example family page is a small table, B's is the product itself). Also the large stop phrase, "Stop the drill. / Dừng tập.", as a typographic moment.
- **Fix before building:**
  - The hero's "Try a drill on my phone" form becomes the call-in card (number from `/api/call-in`, the access-code note, what happens, scenario keys 1–3 and 0, `*` for Vietnamese).
  - Self-host the fonts (no Google Fonts call).
  - The pinned ledger must hold its height in the static layout.
  - The sign-up form keeps the real fields (time zone, relationship).
  - The primary action stays "Sign up your parent".
