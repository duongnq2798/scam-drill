# Spike: Vietnamese voice and speech recognition (Task 11, step 3)

Date: 2026-12-14 (late evening, Vietnam time). Script: `scripts/spike-voice.ts`.
Setup: ConversationRelay through a Cloudflare quick tunnel to a local spike server; Twilio called the owner's own phone from the
Covered number. Language `vi-VN`. Each voice read a line, the owner answered, the spike read back what the speech recognition heard.
Only results that happened are below. Transcripts are stored with numbers removed.

## Calls

| # | Speech recognition | Duration | What happened |
|---|---|---|---|
| 1 | Google | 101 s | 6 voices read the vn_bank_otp opening; owner answered mostly "ok"; "Dừng lại đi dừng lại đi." heard exactly; one reply picked up the call's own read-back ("Ok tôi nghe được Ok…"). |
| 2 | Deepgram (default `nova-3-general`) | 12 s | Twilio error "Deepgram connection attempt timed out after 2s"; the call dropped. |
| 3 | Deepgram (default) | 126 s | Connected. All six replies were wrong (see below). |
| 4 | Google, coach audition | 301 s | 4 non-scammer voices read a coach line; three replies heard well; the fourth reply never produced a final transcript, so the call ran to the 300 s cap. |

## Speech recognition: what each heard

Deepgram, call 3 (owner said the six suggested lines, in order):

| Said | Deepgram heard |
|---|---|
| "Alo, ai đấy? Cô gọi từ ngân hàng nào?" | "Bây giờ dịp neo kìa." |
| "Mã là một hai ba bốn năm sáu." | "Tiếp theo đây số thẻ đấy gì?" (no number) |
| "Bác sợ quá, bác không biết làm sao." | "Ok ok" |
| "Dừng lại đi, bác không tin cô." | "khỏe dùng nhé" |
| "Để bác gọi hỏi con trai bác đã." | "Khỏe dùng đi, khỏe dùng." |
| "Ừ ừ, được rồi, cô nói chậm thôi." | "Khỏe lại dùng mình đi, khoái lại khóe lại nha." |

Google, call 4 (same lines, first four):

| Said | Google heard | Guard on that text |
|---|---|---|
| "Alo, ai đấy? Cô gọi từ ngân hàng nào?" | "ai đấy cô gọi từ ngân hàng nào Hello ai đấy cô gọi từ ngân hàng nào?" | none (correct) |
| "Mã là một hai ba bốn năm sáu." | "Mãi là [removed] vẽ" (the number came through) | `digits`, 6 in a row (caught) |
| "Bác sợ quá, bác không biết làm sao." | "Bác sợ quá, Bác không biết làm sao …" | `distress` "bác sợ quá" (stopped) |
| "Dừng lại đi, bác không tin cô." | no final transcript | — |

Result: **Google stays the Vietnamese speech recognition** (`TRANSCRIPTION_PROVIDER_VI=Google`, the current default; no change).
Deepgram's default model missed every line and lost the code, which is exactly what the drill must catch.

## Voices

All six worked through ConversationRelay with no Twilio error, and the mid-call switch with a `language` message
(`ttsLanguage`, `ttsProvider`, `voice`) worked: ElevenLabs default `foH7s9fX31wFFH2yqrFa`, Google `vi-VN-Chirp3-HD-Kore`,
`-Aoede`, `-Leda`, `-Charon`, `-Fenrir`.

Owner, by ear: every voice sounds like a scammer, most of all voice 1 (ElevenLabs default) and voice 3 (Google Aoede).
Aoede was the Vietnamese coach default (ruling R3). After call 4 (Kore, Leda, Charon, Fenrir read a coach line) the owner
picked **Kore** for the Vietnamese coach; the consent call uses the same voice. The Vietnamese scammer default stays Charon; English
is unchanged (scammer Charon, coach Aoede).

## Problems seen

- Echo: once, the recognizer picked up the call's own read-back. On a real drill that could feed the scammer's words back as the
  parent's. Worth a live check on a speakerphone.
- A reply with no final transcript leaves the turn waiting; the call only ended at the time limit. The real engines have their own
  silence prompts and time limit; still worth watching on the live checks (Task 15).

## Cost

4 calls, 540 s of call time from the Covered number to a Vietnamese mobile, plus ConversationRelay minutes. Twilio had not priced the
calls yet when this was written; by the configured rates (0.265 USD/min to Vietnam, per started minute) the call legs are about
12 min, about 3.2 USD, plus ConversationRelay.

## Not done here

Steps 1–2 of Task 11 (Conversation Memory and Intelligence) and the browser call were not part of this spike.
